/**
 * The single frame that is the whole piece.
 *
 * Position along the gradient axis IS time: the left edge is the first bar,
 * the right edge is the last. Each column carries that moment's colour, chosen
 * by exactly the same rules as the live visual, so the poster and the thing you
 * watched are the same instrument.
 *
 * Output is a two-row RGBA image:
 *   row 0 — the moment's colour, as finished sRGB, a=255
 *   row 1 — onset strength in r, a=255
 *
 * Two rows, and alpha pinned at 255, for a reason that cost an hour: a texture
 * uploaded through p5 is premultiplied by its alpha. Carrying the onset value
 * in the alpha channel multiplied every colour by it, so every column without
 * a transient came back black and the poster was a few bright lines on
 * nothing. Data does not go in the alpha channel.
 *
 * sRGB rather than OKLCH, to match the ramp texture: the perceptual work is
 * done here, and the shader only reads a colour.
 */

import { momentColour, type PaletteParams } from "./palette.ts";
import { oklchToRgb, rgbToOklch } from "./color.ts";
import { sectionAt } from "../audio/sections.ts";
import { emptyFrame, type Frame } from "../audio/engine.ts";
import { resampleMoments, type Moment, type TrackAnalysis } from "../audio/offline.ts";

export const JOURNEY_WIDTH = 2048;

/** A moment of the track, dressed up as a Frame so the palette can read it. */
export function momentToFrame(m: Moment, peakOnset: number): Frame {
  const f = emptyFrame();
  f.t = m.t;
  f.level = m.level;
  f.peak = m.level;
  f.warmth = m.warmth;
  f.brightness = m.brightness;
  f.flatness = m.flatness;
  f.bands = m.bands;
  // Onsets in the poster are texture, not flashes: scale them down so the
  // striations read as rhythm rather than as a row of white bars.
  const hit = peakOnset > 1e-9 ? Math.min(1, m.onset / peakOnset) : 0;
  // Which kind of transient it was, by share of the moment's energy rather
  // than by raw magnitude — the magnitudes depend on the mastering level.
  const b = m.bands;
  const total = b.sub + b.low + b.mid + b.high + b.air;
  const share = (v: number) => (total > 1e-9 ? v / total : 0);
  f.kick = hit * Math.min(1, share(b.sub + b.low * 0.5) * 2.2);
  f.clap = hit * Math.min(1, share(b.high + b.air * 0.6) * 2.2);
  f.silent = m.level < 0.01;
  return f;
}

/**
 * Build the timeline. `drift` is honoured, so a long track still turns colour
 * corners across the poster rather than sitting on one hue.
 */
export function buildJourney(
  analysis: TrackAnalysis,
  p: PaletteParams,
  width = JOURNEY_WIDTH,
  /** Degrees the palette turns at each section boundary. */
  sectionTurn = 0,
): Uint8Array {
  const moments = resampleMoments(analysis.moments, width);
  // Two rows: colour, then onset.
  const out = new Uint8Array(width * 2 * 4);
  if (moments.length === 0) return out;

  let peakOnset = 0;
  for (const m of moments) if (m.onset > peakOnset) peakOnset = m.onset;

  for (let i = 0; i < width; i++) {
    const m = moments[Math.min(moments.length - 1, i)];
    const f = momentToFrame(m, peakOnset);
    // The poster turns its colour where the track turns, so the arc of the
    // piece is legible as bands of palette and not only as a slow drift.
    const turn = sectionTurn * sectionAt(analysis.sections, m.t);
    const c = momentColour(f, turn === 0 ? p : { ...p, bias: p.bias + turn }, m.t);
    const hit = peakOnset > 1e-9 ? Math.min(1, m.onset / peakOnset) : 0;

    const rgb = oklchToRgb(c);
    out[i * 4] = Math.round(rgb.r * 255);
    out[i * 4 + 1] = Math.round(rgb.g * 255);
    out[i * 4 + 2] = Math.round(rgb.b * 255);
    out[i * 4 + 3] = 255;

    const onset = Math.round(hit * 255);
    const row1 = (width + i) * 4;
    out[row1] = onset;
    out[row1 + 1] = onset;
    out[row1 + 2] = onset;
    out[row1 + 3] = 255;
  }
  return out;
}

/** Columns in a journey buffer (it holds two rows). */
export const journeyWidth = (data: Uint8Array) => data.length / 8;

/** Read one column back — used by the take strip and by the tests. */
export const readJourney = (data: Uint8Array, i: number) => {
  const w = journeyWidth(data);
  const r = data[i * 4] / 255;
  const g = data[i * 4 + 1] / 255;
  const b = data[i * 4 + 2] / 255;
  return { r, g, b, onset: data[(w + i) * 4] / 255, ...rgbToOklch({ r, g, b }) };
};
