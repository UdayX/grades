/**
 * The p5 sketch: one fullscreen plane carrying the band shader.
 *
 * p5 runs in WEBGL mode because a per-pixel perceptual composition has to be a
 * shader — wallpapers are 4K, and p5's 2D pixel loop cannot do that at 60fps.
 * What p5 gives us here is the canvas, the loop, the resize handling and a
 * clean offscreen render for export, without hand-rolling any of it.
 */

import p5 from "p5";
import { VERT, FRAG } from "./glsl.ts";
import { palette } from "./palette.ts";
import {
  axisRange,
  composeScatter,
  composeScore,
  composeScroll,
  groundFor,
  packBands,
  MAX_BANDS,
  type Band,
  type ScoreSection,
} from "./composition.ts";
import { oklchToRgb } from "./color.ts";
import { beatsPerCycle, type Params } from "../state.ts";
import type { Oklch } from "./color.ts";
import { rampKey, rasterise } from "./ramp.ts";
import type { Frame } from "../audio/engine.ts";

/** Samples across one cell's ramp. Wide enough that a hard stop stays hard. */
const RAMP_WIDTH = 1024;

export type Hooks = {
  frame: () => Frame;
  params: () => Params;
  /** Non-null switches to poster mode: the whole track in one frame. */
  journey: () => Uint8Array | null;
  /** Called with the cut for this frame, so the text bands can follow it. */
  onCompose?: (bands: Band[], w: number, h: number) => void;
  /** Degrees to turn the palette by — the current section's offset. */
  hueTurn?: () => number;
  /** True while the track is paused: the clock holds and the frame freezes. */
  paused?: () => boolean;
  /**
   * The track's structure for the score layout: one entry per section, each
   * with its share of the running time and the fields it draws from, plus
   * which one is playing. Null when there is nothing analysed to go on.
   */
  score?: () => { sections: ScoreSection[]; liveIndex: number } | null;
};

export class Visual {
  private host: HTMLElement;
  private hooks: Hooks;
  private p: p5 | null = null;
  private sh: p5.Shader | null = null;
  private timeline: p5.Image | null = null;
  private timelineDirty = true;

  /** Composition scroll position, in clock cycles. */
  private phase = 0;
  private lastMs = 0;
  private lastBands: Band[] = [];
  /** The palette each visible column entered with. See composeScroll(). */
  private paletteMemo = new Map<number, Oklch[]>();

  /**
   * One row per cell, holding that cell's ramp as finished sRGB.
   *
   * Each row is stored twice. Texture filtering is linear, and sampling a
   * one-row-per-cell texture would blend a sliver of the neighbouring cell's
   * ramp into every read; with the rows doubled, the sample sits on the
   * boundary between two identical texels and comes back exact.
   */
  private lut: p5.Image | null = null;
  private lutKeys: string[] = [];
  fps = 0;

  constructor(host: HTMLElement, hooks: Hooks) {
    this.host = host;
    this.hooks = hooks;
  }

  start() {
    this.p = new p5((s: p5) => {
      s.setup = () => {
        s.createCanvas(this.host.clientWidth, this.host.clientHeight, s.WEBGL);
        s.pixelDensity(Math.min(2, window.devicePixelRatio || 1));
        s.noStroke();
        this.sh = s.createShader(VERT, FRAG);
      };
      s.windowResized = () => s.resizeCanvas(this.host.clientWidth, this.host.clientHeight);
      s.draw = () => this.drawFrame(s);
    }, this.host);
  }

  markJourneyDirty() {
    this.timelineDirty = true;
  }

  /** Let every column take the current palette again — after a knob moves. */
  repaint() {
    this.paletteMemo.clear();
    this.lutKeys = [];
  }

  /**
   * Keep the ramp texture up to date, rewriting only the rows that changed.
   *
   * Rasterising every cell every frame would mean 16,000 gamut-clipped colour
   * conversions per frame. In the score layout one section is live and the
   * rest are settled, so in practice this rewrites one or two rows.
   */
  private updateRamps(s: p5, bands: Band[], bump: number): p5.Image {
    if (!this.lut) {
      this.lut = s.createImage(RAMP_WIDTH, MAX_BANDS * 2);
      this.lut.loadPixels();
      this.lutKeys = [];
    }
    const img = this.lut;
    let dirty = false;

    for (let i = 0; i < Math.min(bands.length, MAX_BANDS); i++) {
      const key = `${bump.toFixed(3)}|${rampKey(bands[i].ramp)}`;
      if (this.lutKeys[i] === key) continue;
      this.lutKeys[i] = key;
      dirty = true;

      const row = i * 2 * RAMP_WIDTH * 4;
      rasterise(bands[i].ramp, img.pixels as unknown as Uint8ClampedArray, row, RAMP_WIDTH, bump);
      // The duplicate row, so a linear sample lands between identical texels.
      img.pixels.copyWithin(row + RAMP_WIDTH * 4, row, row + RAMP_WIDTH * 4);
    }

    if (dirty) img.updatePixels();
    return img;
  }

  private advanceClock(P: Params, f: Frame, dt: number) {
    // Paused means paused: the composition holds exactly where it was rather
    // than drifting on, and the flow stops with it, because the flow is
    // advected by this clock.
    if (P.reduceMotion || this.hooks.paused?.()) return;
    if (P.clock === "free") {
      this.phase += dt * 0.08 * P.speed;
      return;
    }
    const bpm = P.bpm > 0 ? P.bpm : f.bpm;
    this.phase += ((dt * bpm) / 60 / beatsPerCycle(P.clock, P.beatsPerBar)) * P.speed;
  }

  private setUniforms(s: p5, P: Params, f: Frame, w: number, h: number, journey: Uint8Array | null) {
    const sh = this.sh!;
    s.shader(sh);

    sh.setUniform("uRes", [w, h]);
    sh.setUniform("uTime", s.millis() / 1000);
    sh.setUniform("uAngle", (P.angle * Math.PI) / 180);
    sh.setUniform("uTexture", P.texture);
    sh.setUniform("uTextureAmt", P.textureAmt);
    sh.setUniform("uTexScale", P.textureScale);
    sh.setUniform("uVignette", P.vignette);

    // The section turn is an offset on the palette's own tune, so a boundary
    // moves the whole set of fields together rather than recolouring one.
    const turn = this.hooks.hueTurn?.() ?? 0;
    const pal = turn === 0 ? P.palette : { ...P.palette, bias: P.palette.bias + turn };
    const stops = palette(f, pal, f.t);

    const range = axisRange(w, h, P.angle);
    // The range across the columns — the rows live here.
    const cross = axisRange(w, h, P.angle + 90);

    let bands: Band[];
    let ground = { r: 0.04, g: 0.04, b: 0.04 };

    if (P.layout === "score" || P.layout === "scatter") {
      const score = this.hooks.score?.() ?? null;
      // With nothing analysed — the microphone, or a file still being read —
      // the whole frame is one section that is live throughout. Static bands
      // updating in place, which is the right behaviour for live input.
      const sections: ScoreSection[] = score?.sections.length
        ? score.sections
        : [{ share: 1, groups: [], cells: [], stops }];
      const liveIndex = score?.sections.length ? score.liveIndex : 0;

      if (P.layout === "scatter") {
        ground = oklchToRgb(groundFor(P.darkPage));
        bands = composeScatter(
          sections, f, P, this.phase,
          range.min, range.max, cross.min, cross.max,
          liveIndex,
        );
      } else {
        bands = composeScore(
          sections, f, P, this.phase,
          range.min, range.max, cross.min, cross.max,
          liveIndex, P.detail,
        );
      }
    } else {
      bands = composeScroll(
        stops, f, P, this.phase,
        range.min, range.max, cross.min, cross.max,
        this.paletteMemo,
      );
    }
    this.lastBands = bands;
    const packed = packBands(bands);

    sh.setUniform("uBandRect", Array.from(packed.rect));
    sh.setUniform("uBandTime", Array.from(packed.time));
    sh.setUniform("uBandCount", Math.min(packed.count, MAX_BANDS));
    sh.setUniform("uGround", [ground.r, ground.g, ground.b]);
    sh.setUniform("uRamps", this.updateRamps(s, bands, P.bump));
    sh.setUniform("uFlow", P.flow * (0.5 + 0.5 * Math.min(1, f.level)));
    sh.setUniform("uFlowScale", P.flowScale);
    // Advected by the beat clock, not the wall clock: the current runs with
    // the music, and a paused or poster frame is genuinely still.
    sh.setUniform("uFlowTime", this.phase * 0.9);


    if (journey) {
      if (!this.timeline || this.timelineDirty) {
        const img = s.createImage(journey.length / 8, 2);
        img.loadPixels();
        for (let i = 0; i < journey.length; i++) img.pixels[i] = journey[i];
        img.updatePixels();
        this.timeline = img;
        this.timelineDirty = false;
      }
      sh.setUniform("uTimeline", this.timeline);
      sh.setUniform("uJourney", 1);
    } else {
      sh.setUniform("uJourney", 0);
      // A sampler left unbound is undefined behaviour on some drivers; give it
      // something real even when we are not reading from it.
      if (this.timeline) sh.setUniform("uTimeline", this.timeline);
    }
  }

  private drawFrame(s: p5) {
    if (!this.sh) return;
    const now = s.millis();
    const dt = this.lastMs ? Math.min(0.1, (now - this.lastMs) / 1000) : 1 / 60;
    this.lastMs = now;
    this.fps = this.fps * 0.9 + (1 / Math.max(dt, 1e-4)) * 0.1;

    const P = this.hooks.params();
    const f = this.hooks.frame();
    const journey = this.hooks.journey();

    if (!journey) this.advanceClock(P, f, dt);

    this.setUniforms(s, P, f, s.width, s.height, journey);
    s.noStroke();
    s.plane(s.width, s.height);
    s.resetShader();

    this.hooks.onCompose?.(this.lastBands, s.width, s.height);
  }

  /**
   * Render one frame at an arbitrary size and hand back a PNG.
   *
   * ponytail: resizes the live canvas rather than rendering into an offscreen
   * p5.Graphics. One canvas, one shader, ~10 lines — the cost is a single
   * frame of flicker during export. Move it offscreen if that ever annoys.
   */
  async exportPNG(
    w: number,
    h: number,
    decorate?: (ctx: CanvasRenderingContext2D, w: number, h: number, bands: Band[]) => void,
  ): Promise<Blob> {
    const s = this.p;
    if (!s) throw new Error("Visual not started");
    const prevW = s.width;
    const prevH = s.height;
    const prevDensity = s.pixelDensity();

    s.pixelDensity(1);
    s.resizeCanvas(w, h);
    this.drawFrame(s);

    const canvas = (s as unknown as { drawingContext: { canvas: HTMLCanvasElement } }).drawingContext
      .canvas;

    // The text bands live in the DOM for the live view, so the export has to
    // draw them itself — onto a 2D copy, from the same layout code.
    let source: HTMLCanvasElement = canvas;
    if (decorate) {
      const flat = document.createElement("canvas");
      flat.width = w;
      flat.height = h;
      const ctx = flat.getContext("2d");
      if (ctx) {
        ctx.drawImage(canvas, 0, 0, w, h);
        decorate(ctx, w, h, this.lastBands);
        source = flat;
      }
    }

    const blob = await new Promise<Blob>((res, rej) =>
      source.toBlob((b) => (b ? res(b) : rej(new Error("Canvas could not produce a PNG"))), "image/png"),
    );

    s.pixelDensity(prevDensity);
    s.resizeCanvas(prevW, prevH);
    return blob;
  }
}
