/** grades — wiring. Audio in, params in the middle, p5 drawing the result. */

import { AudioEngine, emptyFrame, idleFrame, type Frame } from "./audio/engine.ts";
import { analyseFile, type TrackAnalysis } from "./audio/offline.ts";
import { LiveTrack, WINDOW_MAX, WINDOW_MIN } from "./audio/live.ts";
import { MidiClock, listenForClock, type MidiHandle } from "./audio/midi-clock.ts";
import { buildSections, cellFeatures, cellGroupsForTrack, sectionAt } from "./audio/sections.ts";
import { Visual } from "./render/sketch.ts";
import { buildJourney, journeyWidth, readJourney } from "./render/journey.ts";
import { momentColour, palette as paletteFields } from "./render/palette.ts";
import { momentToFrame } from "./render/journey.ts";
import { MAX_BANDS, type ScoreSection } from "./render/composition.ts";
import { oklchToRgb } from "./render/color.ts";
import { defaultParams, SIZES, type Clock, type Layout, type Screen } from "./state.ts";
import { decode, encode, link } from "./share.ts";
import { buildRail, type Group } from "./ui/controls.ts";
import { layoutLabels, timecode, type Meta } from "./render/labels.ts";
import { LabelLayer } from "./ui/label-layer.ts";
import { placeBlocks, drawBlocks, forgetMeasurements } from "./render/label-layout.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const params = defaultParams();

/** A `#p=` link arrived with a look in it. Read before anything is built. */
const openedFromLink = decode(location.hash, params);
params.reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const engine = new AudioEngine();
let frame: Frame = emptyFrame();
let analysis: TrackAnalysis | null = null;

/**
 * The last couple of minutes of a live input, kept as a track.
 *
 * A file is analysed once and the whole arc is known; an input has no end, so
 * nothing downstream had anything to read and every layout collapsed to one
 * flat band. The window is the track, so it reads through the same code.
 */
const live = new LiveTrack();
engine.onMoment = (m) => live.push(m);
/** The build of the window the rest of this is currently showing. */
let liveBuild = -1;
let hadTempo = false;

/**
 * The beat grid, where the DJ software is willing to send one.
 *
 * Detection is an inference from the signal; this is the grid the music is
 * being played to. It holds through a breakdown with no drums in it, which
 * is exactly where a detector drifts.
 */
const midi = new MidiClock();
let midiHandle: MidiHandle | null = null;
let midiWas = false;
// No handle means no ticks ever arrived, and closing one resets the clock —
// so whether ticks are arriving is the whole question.
const midiLocked = () => midi.locked(performance.now());

engine.externalClock = (now) =>
  midi.locked(now) ? { bpm: midi.bpm, beats: midi.beatsAt(now) } : null;
let journey: Uint8Array | null = null;
let posterMode = false;

const host = $<HTMLDivElement>("canvas-host");
const labelLayer = new LabelLayer($("label-layer"));

const FONT = '"Roboto Flex", system-ui, sans-serif';

/** What each visible column decided to say, kept while it is on screen. */
const wordMemory = new Map<number, string[]>();

/** Where we are in the track's structure. 0 when there is nothing to go on. */
function currentSection(): number {
  const src = engine.source;
  if (!analysis) return 0;
  // Live, now is always the end of the window — which is the point of the
  // window. The last section is the one playing.
  if (src?.kind === "live") return analysis.sections.length - 1;
  if (src?.kind !== "file") return 0;
  return sectionAt(analysis.sections, src.el.currentTime);
}

/** The loudest transient in the track, for scaling a section's mean onset. */
let peakOnset = 1;

/** Seconds in a bar, or 0 when there is no tempo worth gridding to. */
function barSeconds(): number {
  // A grid someone gave us beats one worked out from the audio, in both
  // senses: a manual BPM is a correction, and MIDI clock is the tempo the
  // music is actually being played at rather than a reading of it.
  if (params.bpm > 0) return (60 / params.bpm) * params.beatsPerBar;
  if (midiLocked()) return (60 / midi.bpm) * params.beatsPerBar;
  if (!analysis) return 0;
  return analysis.bpmConfidence > 0.3 && analysis.bpm > 0
    ? (60 / analysis.bpm) * params.beatsPerBar
    : 0;
}

/**
 * Re-snap the sections to the current meter.
 *
 * Only the snapping is redone: the boundaries themselves were found once, by
 * the expensive part, and they do not move when someone decides the track is
 * in three.
 */
function resnap() {
  if (!analysis) return;
  analysis.sections = buildSections(
    analysis.moments,
    analysis.duration,
    analysis.boundaries,
    barSeconds(),
  );
}

/**
 * The bar the live window snaps to.
 *
 * Read off the last build, so it settles after one rebuild rather than
 * needing the analysis before it can ask for it. A meter the user set wins,
 * as it does for a file.
 */
function liveBar(): number {
  if (params.bpm > 0) return (60 / params.bpm) * params.beatsPerBar;
  if (midiLocked()) return (60 / midi.bpm) * params.beatsPerBar;
  const a = engine.source?.kind === "live" ? analysis : null;
  return (a?.bpmConfidence ?? 0) > 0.3 && (a?.bpm ?? 0) > 0
    ? (60 / a!.bpm) * params.beatsPerBar
    : 0;
}

/** How many cells the track's own changes came to, for the readout. */
function cellsNow(): number {
  const s = score();
  return s ? s.sections.reduce((a, x) => a + Math.max(1, x.groups.length), 0) : 0;
}

/** The palette for one section: the base, turned by how far in it sits. */
const palAt = (i: number) =>
  params.sectionTurn === 0
    ? params.palette
    : { ...params.palette, bias: params.palette.bias + params.sectionTurn * i };

/**
 * The track's structure for the score layout.
 *
 * Every section gets a band as wide as its share of the running time. The
 * section playing now draws from the live frame, so it changes as the music
 * does; the others draw from their own average, so they stay settled.
 */
function score(): { sections: ScoreSection[]; liveIndex: number } | null {
  if (!analysis) return null;
  const liveIndex = currentSection();

  // Bars, so the cells can be musical units rather than arbitrary slices.
  // Zero where the tempo is not worth trusting, which makes the layout fall
  // back to even slices instead of inventing a grid.
  const bar = barSeconds();

  // Where the music changes inside each section decides how many cells it
  // gets and where they divide. Nothing here picks a number.
  const groups =
    bar > 0
      ? cellGroupsForTrack(analysis.moments, analysis.sections, bar, params.detail, MAX_BANDS)
      : analysis.sections.map(() => []);

  const track = analysis;
  const sections = track.sections.map((sec, i) => {
    // What each cell of this section actually sounds like, for the geometry
    // to read: its size, its shape and where it sits all come from here.
    const cells = [];
    let at = sec.start;
    for (const g of groups[i].length ? groups[i] : [1]) {
      const span = groups[i].length ? g * bar : sec.end - sec.start;
      cells.push(cellFeatures(track.moments, at, at + span));
      at += span;
    }
    return {
    share: sec.share,
    groups: groups[i],
    cells,
    stops:
      i === liveIndex
        ? paletteFields(frame, palAt(i), frame.t)
        : paletteFields(momentToFrame(sec.mean, peakOnset), palAt(i), sec.start),
    };
  });
  return { sections, liveIndex };
}

/**
 * How much of the frame is allowed to be type, right now.
 *
 * Two cases take it to nothing. The scatter layout is textless by
 * definition: it is the abstract one, and type on a turned bar would make it
 * a poster again. And with no source at all the drop panel is up and is the
 * message — a block of type underneath it is both unreadable and saying
 * nothing, since there is no music for it to be about.
 */
function labelDensity(): number {
  if (params.layout === "scatter" || !engine.source) return 0;
  return params.labels;
}

/** What the text bands are allowed to say. Real values only. */
function meta(): Meta {
  return {
    title: $("track-name").textContent || "GRADES",
    // The analysed tempo, not the live detector's running guess: a cell holds
    // the words it entered with, and one that entered before the file had
    // been read would otherwise sit there stating the idle clock's 72 BPM.
    bpm: params.bpm > 0 ? params.bpm : (analysis?.bpm ?? frame.bpm),
    duration: analysis?.duration ?? 0,
    barSeconds: barSeconds(),
    // Live, the window slides: its zero moves forward every couple of
    // seconds as the oldest audio falls out. Everything a cell says about
    // when it was is measured from when listening began instead, so the
    // times and the bar numbers go on climbing through a set.
    timeOffset: engine.source?.kind === "live" ? live.offset : 0,
    beatsPerBar: params.beatsPerBar,
    section: currentSection(),
    sections: analysis?.sections.length ?? 1,
  };
}

const visual = new Visual(host, {
  frame: () => frame,
  params: () => params,
  journey: () => (posterMode ? journey : null),
  hueTurn: () => currentSection() * params.sectionTurn,
  paused: () => player()?.paused ?? false,
  score,
  onCompose: (bands, w, h) => {
    labelLayer.render(
      layoutLabels(bands, meta(), labelDensity(), params.seed, wordMemory),
      w, h, params.angle,
    );
  },
});
visual.start();

// ---------------------------------------------------------------- the rail

const pct = (v: number) => `${Math.round(v * 100)}%`;
const deg = (v: number) => `${Math.round(v)}°`;

/**
 * Is there a tempo worth gridding to? Decides which of the cut controls mean
 * anything: with one, cells are groups of bars; without, they are even slices.
 */
const hasTempo = () => barSeconds() > 0;

/** Is the sound coming from an input rather than a file? */
const isLive = () => engine.source?.kind === "live";

/** Does this track have a structure to turn the palette at? */
const hasSections = () => (analysis?.sections.length ?? 0) > 1;

/**
 * The rail, in the order you actually work: choose how the frame is cut,
 * then its colour, then how that colour moves, then the clock it moves on,
 * then the finish. Controls that do nothing in the current layout stay
 * visible but out of play, saying why.
 */
const groups: Group[] = [
  {
    label: "Cut",
    controls: [
      { kind: "segment", label: "Layout", options: [
          { value: "score", label: "Score" },
          { value: "scatter", label: "Scatter" },
          { value: "scroll", label: "Scroll" }],
        get: () => params.layout, set: (v) => (params.layout = v as Layout) },
      { kind: "slider", label: "Beats a bar", min: 2, max: 9, step: 1,
        format: (v) => `${Math.round(v)}/4`,
        enabled: hasTempo, why: "No tempo",
        get: () => params.beatsPerBar,
        set: (v) => {
          params.beatsPerBar = v;
          resnap();
        } },
      { kind: "slider", label: "Detail", min: 0, max: 1, step: 0.01,
        // The count is the music's; this moves the bar a change has to clear
        // to become a cut, and how far that cut goes against the grain.
        format: (v) => {
          const n = cellsNow();
          return n > 0 ? `${pct(v)} \u00b7 ${n} cells` : pct(v);
        },
        enabled: () => hasTempo() && params.layout !== "scroll",
        why: () => (hasTempo() ? "Scroll uses cells" : "No tempo"),
        get: () => params.detail, set: (v) => (params.detail = v) },
      { kind: "slider", label: "Window", min: WINDOW_MIN, max: WINDOW_MAX, step: 5,
        // What the frame is *about*, live: this phrase, or the arc of the
        // set. The one real decision about an input, so it is on the rail
        // rather than buried as a constant.
        format: (v) => timecode(v),
        enabled: isLive, why: "Live input only",
        get: () => params.window, set: (v) => (params.window = v) },
      { kind: "slider", label: "Cells", min: 1, max: 14, step: 1,
        format: (v) => `${Math.round(v)}`,
        enabled: () => !hasTempo() || params.layout === "scroll",
        why: "Set by the bars",
        get: () => params.repeat, set: (v) => (params.repeat = v) },
      { kind: "slider", label: "Angle", min: 0, max: 360, step: 1, format: deg,
        get: () => params.angle, set: (v) => (params.angle = v) },
      { kind: "segment", label: "Page", options: [
          { value: "light", label: "Light" }, { value: "dark", label: "Dark" }],
        enabled: () => params.layout === "scatter", why: "Scatter only",
        get: () => (params.darkPage ? "dark" : "light"),
        set: (v) => (params.darkPage = v === "dark") },
    ],
  },
  {
    label: "Colour",
    controls: [
      { kind: "slider", label: "Tune", min: 0, max: 360, step: 1, format: deg,
        get: () => params.palette.bias, set: (v) => (params.palette.bias = v) },
      { kind: "slider", label: "Spread", min: 0, max: 360, step: 1, format: deg,
        get: () => params.palette.spread, set: (v) => (params.palette.spread = v) },
      { kind: "slider", label: "Chroma", min: 0.02, max: 0.33, step: 0.005,
        get: () => params.palette.chroma, set: (v) => (params.palette.chroma = v) },
      { kind: "slider", label: "Contrast", min: 0, max: 0.95, step: 0.01,
        get: () => params.palette.contrast, set: (v) => (params.palette.contrast = v) },
      { kind: "slider", label: "Fields", min: 2, max: 8, step: 1,
        get: () => params.palette.stops, set: (v) => (params.palette.stops = v) },
      { kind: "slider", label: "Section turn", min: 0, max: 180, step: 1,
        format: (v) => (v < 1 ? "One palette" : deg(v)),
        enabled: hasSections, why: "One section",
        get: () => params.sectionTurn, set: (v) => (params.sectionTurn = v) },
      { kind: "slider", label: "Drift", min: 0, max: 60, step: 1,
        format: (v) => `${Math.round(v)}\u00b0/min`,
        get: () => params.palette.drift, set: (v) => (params.palette.drift = v) },
    ],
  },
  {
    label: "Gradient",
    controls: [
      { kind: "slider", label: "Blend", min: 0, max: 1, step: 0.01,
        format: (v) => (v < 0.02 ? "All hard cuts" : v > 0.95 ? "All smooth" : pct(v)),
        get: () => params.soft, set: (v) => (params.soft = v) },
      { kind: "slider", label: "Seam", min: 0, max: 1, step: 0.01,
        format: (v) => (v < 0.01 ? "One field" : v > 0.95 ? "Every cell its own" : pct(v)),
        enabled: () => params.layout !== "scatter", why: "Bars do not touch",
        get: () => params.seam, set: (v) => (params.seam = v) },
      { kind: "slider", label: "Mid lift", min: 0, max: 0.08, step: 0.002,
        get: () => params.bump, set: (v) => (params.bump = v) },
      { kind: "slider", label: "Flow", min: 0, max: 1, step: 0.01,
        format: (v) => (v < 0.01 ? "Straight" : pct(v)),
        get: () => params.flow, set: (v) => (params.flow = v) },
      { kind: "slider", label: "Current", min: 0.4, max: 8, step: 0.1,
        format: (v) => `${v.toFixed(1)}\u00d7`,
        enabled: () => params.flow > 0.01, why: "Flow is off",
        get: () => params.flowScale, set: (v) => (params.flowScale = v) },
    ],
  },
  {
    label: "Time",
    controls: [
      { kind: "segment", label: "A cell is", options: [
          { value: "beat", label: "Beat" }, { value: "bar", label: "Bar" },
          { value: "2bar", label: "2 bars" }, { value: "free", label: "Free" }],
        get: () => params.clock, set: (v) => (params.clock = v as Clock) },
      { kind: "slider", label: "Speed", min: 0.1, max: 3, step: 0.05,
        format: (v) => `${v.toFixed(2)}\u00d7`,
        get: () => params.speed, set: (v) => (params.speed = v) },
      { kind: "slider", label: "Tempo", min: 0, max: 200, step: 1,
        format: (v) => (v === 0 ? "Follow track" : `${Math.round(v)} BPM`),
        get: () => params.bpm,
        set: (v) => {
          params.bpm = v;
          resnap();
        } },
      { kind: "slider", label: "Transients", min: 0, max: 1, step: 0.01, format: pct,
        get: () => params.flash, set: (v) => (params.flash = v) },
    ],
  },
  {
    label: "Finish",
    controls: [
      { kind: "segment", label: "Screen", options: [
          { value: "0", label: "Grain" }, { value: "1", label: "Lines" }, { value: "2", label: "Dots" }],
        get: () => String(params.texture), set: (v) => (params.texture = Number(v) as Screen) },
      { kind: "slider", label: "Amount", min: 0, max: 6, step: 0.1,
        get: () => params.textureAmt, set: (v) => (params.textureAmt = v) },
      { kind: "slider", label: "Gauge", min: 1.5, max: 16, step: 0.5,
        format: (v) => `${v.toFixed(1)} px`,
        enabled: () => params.texture !== 0, why: "Grain has none",
        get: () => params.textureScale, set: (v) => (params.textureScale = v) },
      { kind: "slider", label: "Type", min: 0, max: 1, step: 0.01,
        format: (v) => (v < 0.01 ? "None" : pct(v)),
        enabled: () => params.layout !== "scatter", why: "Scatter is textless",
        get: () => params.labels, set: (v) => (params.labels = v) },
      { kind: "slider", label: "Vignette", min: 0, max: 0.6, step: 0.01, format: pct,
        get: () => params.vignette, set: (v) => (params.vignette = v) },
    ],
  },
];

const rail = buildRail($("rail-scroll"), groups, () => {
  syncHash();
  // Columns hold the palette they entered with, so a knob would otherwise take
  // a whole screen-width to show its effect. Let them all take the new one.
  visual.repaint();
  // The poster is baked from the palette, so a colour change must rebake it.
  if (journey && analysis) rebuildJourney();
  else drawTake();
});

// ---------------------------------------------------------------- sizes

const sizeSelect = $<HTMLSelectElement>("size");
for (const s of SIZES) {
  const o = document.createElement("option");
  o.value = `${s.w}x${s.h}`;
  o.textContent = s.name;
  sizeSelect.append(o);
}

// ---------------------------------------------------------------- the take

const takeCanvas = $<HTMLCanvasElement>("take-canvas");
const takeStrip = $<HTMLDivElement>("take-strip");
const playhead = $<HTMLDivElement>("playhead");

function rebuildJourney(width?: number) {
  if (!analysis) return;
  journey = buildJourney(analysis, params.palette, width, params.sectionTurn);
  visual.markJourneyDirty();
  drawTake();
}

/** The whole track as one gradient. Same colour rules as the live visual. */
function drawTake() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(takeStrip.clientWidth * dpr));
  const h = Math.max(1, Math.round(takeStrip.clientHeight * dpr));
  takeCanvas.width = w;
  takeCanvas.height = h;
  const ctx = takeCanvas.getContext("2d");
  if (!ctx) return;

  if (!journey) {
    // An empty block keeps its frame and shows reference data: here, the ramp
    // the current knobs produce. You can set up a look before loading a track.
    const stops = paletteFields(idleFrame(performance.now() / 1000), params.palette, 0);
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    stops.forEach((st, i) => {
      const { r, g, b } = oklchToRgb(st);
      grad.addColorStop(i / Math.max(1, stops.length - 1),
        `rgb(${r * 255} ${g * 255} ${b * 255})`);
    });
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  const n = journeyWidth(journey);
  const img = ctx.createImageData(w, h);
  for (let x = 0; x < w; x++) {
    const m = readJourney(journey, Math.min(n - 1, Math.floor((x / w) * n)));
    // Onsets read as a fine vertical striation: the track's rhythm as texture.
    const lift = m.onset * 0.22;
    const R = Math.min(255, (m.r + lift) * 255);
    const G = Math.min(255, (m.g + lift) * 255);
    const B = Math.min(255, (m.b + lift) * 255);
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      img.data[i] = R;
      img.data[i + 1] = G;
      img.data[i + 2] = B;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Mark where the track turns. One hairline per boundary, in ink, so the
  // structure is readable without a legend.
  if (analysis && analysis.sections.length > 1 && analysis.duration > 0) {
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    for (const sec of analysis.sections.slice(1)) {
      const x = Math.round((sec.start / analysis.duration) * w);
      ctx.fillRect(x, 0, Math.max(1, Math.round(dpr)), h);
    }
  }
}

function scrubTo(ratio: number) {
  const src = engine.source;
  if (src?.kind !== "file" || !Number.isFinite(src.el.duration)) return;
  src.el.currentTime = Math.max(0, Math.min(1, ratio)) * src.el.duration;
}

takeStrip.addEventListener("pointerdown", (e) => {
  const r = takeStrip.getBoundingClientRect();
  scrubTo((e.clientX - r.left) / r.width);
});

takeStrip.addEventListener("keydown", (e) => {
  const src = engine.source;
  if (src?.kind !== "file") return;
  const step = e.shiftKey ? 0.1 : 0.02;
  if (e.key === "ArrowRight") scrubTo(src.el.currentTime / src.el.duration + step);
  else if (e.key === "ArrowLeft") scrubTo(src.el.currentTime / src.el.duration - step);
  else return;
  e.preventDefault();
});

/** The tempo, and whether it is worth believing. Said once, in one place. */
function showTempo() {
  const pill = $<HTMLSpanElement>("tempo-pill");
  if (midiLocked()) {
    pill.hidden = false;
    // Named, because which clock is driving this is the thing worth knowing
    // when a set is running and the picture is a beat out.
    pill.textContent = `${midi.bpm.toFixed(1)} BPM · ${midi.portName || "MIDI"}`;
    return;
  }
  if (!analysis || !(analysis.bpm > 0)) {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  pill.textContent =
    analysis.bpmConfidence > 0.25
      ? `${Math.round(analysis.bpm)} BPM`
      : `${Math.round(analysis.bpm)} BPM · unsure`;
}

// ---------------------------------------------------------------- loading

const fileInput = $<HTMLInputElement>("file");
const empty = $<HTMLDivElement>("empty");
const analysing = $<HTMLParagraphElement>("analysing");
const analysingPct = $<HTMLSpanElement>("analysing-pct");

async function load(file: File) {
  try {
    status(`Reading ${file.name}`);
    const el = await engine.loadFile(file);

    // Before play(), not after. A browser that refuses to autoplay pauses the
    // element somewhere between the call resolving and the next line, and a
    // listener attached afterwards never hears it — which left the transport
    // showing a pause button for a track that was not playing.
    el.addEventListener("play", syncTransport);
    el.addEventListener("pause", syncTransport);
    el.addEventListener("ended", syncTransport);

    // The columns on screen belong to the last track; let them go. So does
    // any window built from an input that was open a moment ago.
    live.clear();
    liveBuild = -1;
    inputField.hidden = true;
    visual.repaint();
    wordMemory.clear();
    $("track-name").textContent = file.name.replace(/\.[^.]+$/, "");
    empty.hidden = true;
    analysing.hidden = false;

    analysis = await analyseFile(file, (p) => {
      analysingPct.textContent = `${Math.round(p * 100)}%`;
    });
    analysing.hidden = true;

    peakOnset = Math.max(1e-9, ...analysis.moments.map((m) => m.onset));
    // Labels written while the file was still being read were based on the
    // idle clock; let them be written again now there is something to say.
    wordMemory.clear();
    engine.setDetectedTempo(analysis.bpm, analysis.bpmConfidence);

    // A tempo and a structure just arrived, and they decide which of the cut
    // controls mean anything. Without this the rail keeps saying "No tempo"
    // over a track whose tempo is on the screen beside it.
    rail.refresh();
    rebuildJourney();

    showTempo();

    try {
      await el.play();
      status("Playing");
    } catch {
      // Autoplay refused until someone interacts. Not an error: the canvas
      // shows the play button and the first frame is already drawn.
      status("Press play to start");
    }
    syncTransport();
  } catch (err) {
    analysing.hidden = true;
    empty.hidden = engine.source !== null;
    status(err instanceof Error ? err.message : "Could not read that file");
  }
}

fileInput.addEventListener("change", () => {
  const f = fileInput.files?.[0];
  if (f) void load(f);
  fileInput.value = "";
});

const pick = () => fileInput.click();
$("btn-load").addEventListener("click", pick);
$("btn-empty-load").addEventListener("click", pick);

const inputSelect = $<HTMLSelectElement>("input-device");
const inputField = $<HTMLLabelElement>("input-field");

/**
 * Open an input and start building a window from it.
 *
 * With no id this is the room microphone. The other case is DJ software: it
 * plays out as normal and a loopback device (BlackHole, Loopback, an
 * interface's own loopback) carries the same signal back in, so the device
 * list is how this reaches anything but a microphone.
 */
async function listen(deviceId?: string) {
  try {
    await engine.useInput(deviceId);
    const src = engine.source;
    live.clear();
    liveBuild = -1;
    analysis = null;
    journey = null;
    hadTempo = false;
    syncTransport();
    $("track-name").textContent = src?.kind === "live" ? src.label : "Input";
    $<HTMLSpanElement>("tempo-pill").hidden = true;
    empty.hidden = true;
    visual.repaint();
    wordMemory.clear();
    rail.refresh();
    setPoster(false);
    drawTake();
    await showInputs();
    status("Listening. Nothing is recorded.");
  } catch {
    status("No audio input");
  }
}

/**
 * Fill the device list.
 *
 * Only worth doing once an input is open: until the page holds a microphone
 * permission every device comes back with an empty label, so the list would
 * be a row of blanks. That is the privacy rule, not a bug — which is why the
 * first click opens the default device and the picker appears after it.
 */
async function showInputs() {
  const list = await engine.inputs();
  const src = engine.source;
  inputField.hidden = list.length === 0 || src?.kind !== "live";
  if (src?.kind !== "live" || inputField.hidden) return;
  inputSelect.replaceChildren(
    ...list.map((d) => {
      const o = document.createElement("option");
      o.value = d.deviceId;
      o.textContent = d.label;
      return o;
    }),
  );
  if (src.deviceId) inputSelect.value = src.deviceId;
}

inputSelect.addEventListener("change", () => void listen(inputSelect.value));
// Plugging in an interface, or starting a loopback driver, should show up
// without a reload — that is exactly when someone is setting a DJ rig up.
navigator.mediaDevices?.addEventListener?.("devicechange", () => void showInputs());

$("btn-mic").addEventListener("click", () => void listen());
$("btn-empty-mic").addEventListener("click", () => void listen());

// ---------------------------------------------------------------- MIDI clock

async function toggleMidi() {
  const btn = $<HTMLButtonElement>("btn-midi");
  if (midiHandle) {
    midiHandle.close();
    midiHandle = null;
    midiWas = false;
    btn.setAttribute("aria-pressed", "false");
    showTempo();
    rail.refresh();
    status("MIDI clock off — back to reading the tempo");
    return;
  }
  try {
    // Asked for on a click, never on load: it is a permission prompt, and one
    // that appears unbidden is one people refuse.
    midiHandle = await listenForClock(midi);
    btn.setAttribute("aria-pressed", "true");
    status("Listening for MIDI clock. Start your DJ software's clock output.");
  } catch (err) {
    status(err instanceof Error ? err.message : "MIDI is not available here");
  }
}
$("btn-midi").addEventListener("click", () => void toggleMidi());

// Drop anywhere on the canvas.
const panel = $("canvas-panel");
for (const type of ["dragenter", "dragover"]) {
  panel.addEventListener(type, (e) => {
    e.preventDefault();
    panel.classList.add("dropping");
  });
}
for (const type of ["dragleave", "drop"]) {
  panel.addEventListener(type, () => panel.classList.remove("dropping"));
}
panel.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = (e as DragEvent).dataTransfer?.files?.[0];
  if (f) void load(f);
});

/**
 * `?track=<url>` loads a file on startup.
 *
 * For the unattended cases the brief names — a projection, a screensaver, a
 * display in a room — nobody is there to drop a file in. Same-origin only:
 * this must not become a way to make someone's browser fetch an arbitrary URL.
 */
async function loadFromQuery() {
  const raw = new URLSearchParams(location.search).get("track");
  if (raw) await loadTrackURL(raw);
}

/** Fetch a track this site serves and play it. Same-origin only. */
async function loadTrackURL(raw: string) {
  try {
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin) {
      status("A ?track= link has to be on this site");
      return;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not fetch that track (${res.status})`);
    const blob = await res.blob();
    const name = url.pathname.split("/").pop() || "track";
    await load(new File([blob], name, { type: blob.type || "audio/wav" }));
  } catch (err) {
    status(err instanceof Error ? err.message : "Could not load that track");
  }
}

// ---------------------------------------------------------------- transport

const transport = $("transport");
const clock = $("clock");

const fmt = (t: number) => {
  if (!Number.isFinite(t)) return "0:00";
  const m = Math.floor(t / 60);
  return `${m}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
};

/** The file element, when there is one playing. */
function player(): HTMLAudioElement | null {
  const src = engine.source;
  return src?.kind === "file" ? src.el : null;
}

function syncTransport() {
  const el = player();
  transport.hidden = !el;
  $("btn-resume").hidden = !el || !el.paused;
  if (!el) return;

  const playing = !el.paused;
  const btn = $<HTMLButtonElement>("btn-play");
  btn.setAttribute("aria-pressed", String(playing));
  btn.title = playing ? "Pause (space)" : "Play (space)";
  $("play-label").textContent = playing ? "Pause" : "Play";
  $("icon-pause").hidden = !playing;
  $("icon-play").hidden = playing;
  $<HTMLButtonElement>("btn-loop").setAttribute("aria-pressed", String(el.loop));
}

function togglePlay() {
  const el = player();
  if (!el) return;
  if (el.paused) void el.play();
  else el.pause();
  syncTransport();
}

$("btn-play").addEventListener("click", togglePlay);
$("btn-resume").addEventListener("click", togglePlay);

// The canvas is the obvious thing to click when the picture has stopped.
$("canvas-panel").addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("button, .empty")) return;
  if (player()) togglePlay();
});

$("btn-back").addEventListener("click", () => {
  const el = player();
  if (el) el.currentTime = 0;
});

$("btn-loop").addEventListener("click", () => {
  const el = player();
  if (!el) return;
  el.loop = !el.loop;
  syncTransport();
  status(el.loop ? "Looping" : "Plays once");
});

$("btn-full").addEventListener("click", () => void toggleFullscreen());

/**
 * Full screen shows the canvas alone.
 *
 * The chrome is hidden rather than removed, so the canvas keeps its element
 * and p5 just resizes — tearing the panel out of the layout would lose the
 * WebGL context and the ramp texture with it.
 */
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    status("Full screen was refused");
  }
}

document.addEventListener("fullscreenchange", () => {
  document.body.classList.toggle("bare", !!document.fullscreenElement);
  // p5 reads the host's size on resize; give the layout a frame to settle.
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
});

/**
 * Keys, for the cases where the mouse is the wrong instrument: a projection,
 * a long session, or someone standing away from the machine.
 */
document.addEventListener("keydown", (e) => {
  // While the intro is up the app is inert, so its shortcuts are not the
  // user's to press. Escape still closes it, but only once it is an about —
  // on a first visit there is nothing behind it to go back to.
  if (introOpen()) {
    if (e.key === "Escape" && !$("intro-close").hidden) hideIntro();
    return;
  }

  // Never steal a key from a control the user is actually using.
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.isContentEditable)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  const audio = player();
  switch (e.key) {
    case " ":
      e.preventDefault();
      togglePlay();
      break;
    case "Home":
      if (audio) audio.currentTime = 0;
      break;
    case "ArrowLeft":
    case "ArrowRight":
      if (!audio) return;
      e.preventDefault();
      scrubTo(audio.currentTime / audio.duration + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 0.1 : 0.02));
      break;
    case "f":
      void toggleFullscreen();
      break;
    case "p":
      $("btn-poster").click();
      break;
    case "n":
      $("btn-reseed").click();
      break;
    default:
      return;
  }
});

// ---------------------------------------------------------------- poster

function setPoster(on: boolean) {
  posterMode = on && journey !== null;
  const btn = $<HTMLButtonElement>("btn-poster");
  btn.setAttribute("aria-pressed", String(posterMode));
}

$("btn-poster").addEventListener("click", () => {
  if (!journey) {
    status("Load a track first — the poster is made from the whole file.");
    return;
  }
  setPoster(!posterMode);
});

// ---------------------------------------------------------------- export

$("btn-export").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("btn-export");
  const [w, h] = sizeSelect.value.split("x").map(Number);
  btn.disabled = true;
  btn.textContent = "Rendering";
  try {
    const m = meta();
    const density = labelDensity();
    const blob = await visual.exportPNG(w, h, (ctx, cw, ch, bands) => {
      drawBlocks(ctx, placeBlocks(layoutLabels(bands, m, density, params.seed, wordMemory), cw, ch, params.angle, FONT), FONT);
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const name = ($("track-name").textContent || "grades").replace(/[^\w- ]+/g, "");
    a.href = url;
    a.download = `${name} — ${posterMode ? "take" : "frame"} ${w}×${h}.png`;
    a.click();
    // Revoke on the next turn of the loop, not immediately: the download is
    // started asynchronously and pulling the URL out from under it in the same
    // tick can cancel it.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    status(`Saved ${w}×${h}`);
  } catch (err) {
    status(err instanceof Error ? err.message : "Export failed");
  } finally {
    btn.disabled = false;
    btn.textContent = "Export PNG";
  }
});

$("btn-reseed").addEventListener("click", () => {
  params.seed = Math.floor(Math.random() * 1e9);
  syncHash();
  visual.repaint();
  if (journey && analysis) rebuildJourney();
  status("New cut");
});

// ---------------------------------------------------------------- toast

let statusTimer = 0;
function status(text: string) {
  const el = $("status");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => el.classList.remove("show"), 2600);
}

// ----------------------------------------------------------------- intro

/**
 * The landing and the about page are the same surface.
 *
 * It opens over the running app rather than in front of it, so the hero's
 * backdrop is the real visual drifting. First visit gets it unasked; after
 * that it is reached from the bar, because a tool should not explain itself
 * to the same person twice.
 */
const intro = $("intro");
const appEl = document.querySelector(".app") as HTMLElement;
const SEEN = "grades:seen";

const introOpen = () => !intro.hidden;

/**
 * The look the hero drifts on, and the user's own look kept safe under it.
 *
 * The idle drift opens quiet, which is right for a tool someone is setting up
 * and wrong for the one frame that has to argue the thing is worth a track.
 * So the landing borrows the canvas and turns it up. Only on the first visit,
 * with nothing loaded — reopening the about must not rewrite the composition
 * someone is in the middle of.
 */
let introSnapshot: string | null = null;

function lendCanvasToHero() {
  introSnapshot = JSON.stringify(params);
  params.repeat = 10;
  params.palette.chroma = 0.3;
  params.palette.spread = 330;
  params.palette.contrast = 0.84;
  params.palette.drift = 40;
  params.palette.stops = 7;
  rail.refresh();
  visual.repaint();
}

function giveCanvasBack() {
  if (!introSnapshot) return;
  Object.assign(params, JSON.parse(introSnapshot) as typeof params);
  introSnapshot = null;
  rail.refresh();
  visual.repaint();
}

function showIntro(asAbout: boolean) {
  intro.hidden = false;
  $("intro-close").hidden = !asAbout;
  // Everything but the canvas goes, so the hero's backdrop is the visual
  // alone and not a ghost of the controls showing through the scrim.
  document.body.classList.add("intro-up");
  document.body.classList.toggle("intro-about", asAbout);
  if (!asAbout && !engine.source) lendCanvasToHero();
  // Nothing behind it should be reachable by tab or by pointer while it is up.
  appEl.setAttribute("inert", "");
  window.scrollTo(0, 0);
}

function hideIntro() {
  if (intro.hidden) return;
  giveCanvasBack();
  intro.hidden = true;
  // An anchor on this page overwrites `#p=`, so the look is put back as soon
  // as the page is left; otherwise reading the about would quietly cost
  // someone the composition their link was carrying.
  history.replaceState(null, "", encode(params) || location.pathname + location.search);
  document.body.classList.remove("intro-up", "intro-about");
  appEl.removeAttribute("inert");
  // Remembered per browser, not per look: a link to a composition should open
  // on the composition.
  try {
    localStorage.setItem(SEEN, "1");
  } catch {
    // Private browsing refuses storage. The intro showing twice is not a fault.
  }
}

for (const id of ["intro-demo", "intro-demo-2", "intro-demo-3"]) {
  $(id).addEventListener("click", () => {
    hideIntro();
    void loadTrackURL("demo.mp3");
  });
}

for (const id of ["intro-open", "intro-open-2"]) {
  $(id).addEventListener("click", () => {
    hideIntro();
    $("file").click();
  });
}

$("btn-about").addEventListener("click", () => showIntro(true));
$("intro-close").addEventListener("click", hideIntro);

// ----------------------------------------------------------------- share

/**
 * Keep the address bar showing the look on screen.
 *
 * `replaceState`, not a navigation: dragging a slider would otherwise bury the
 * back button under a hundred history entries. Debounced for the same reason a
 * drag is one edit and not sixty.
 */
let hashTimer = 0;
function syncHash() {
  clearTimeout(hashTimer);
  hashTimer = window.setTimeout(() => {
    history.replaceState(null, "", encode(params) || location.pathname + location.search);
  }, 400);
}

$("btn-share").addEventListener("click", async () => {
  const url = link(params);
  try {
    await navigator.clipboard.writeText(url);
    status("Link copied — it opens on this look");
  } catch {
    // Clipboard access can be refused, and over plain http there is none.
    history.replaceState(null, "", encode(params) || location.pathname + location.search);
    status("Copy the address bar — it holds this look");
  }
});

// ---------------------------------------------------------------- loop

const readingEl = $("reading");
const warmthWord = (w: number) =>
  w > 0.35 ? "warm" : w < -0.35 ? "cool" : "even";

let lastReading = 0;
let wasPaused = false;
function tick(now: number) {
  // Three states, and they are not the same thing. With no source at all the
  // instrument idles, because a still black canvas reads as broken. Paused
  // holds the last frame exactly — switching to the idle pattern would change
  // the picture, which is the one thing pause must not do. Otherwise, listen.
  const src0 = engine.source;
  const paused = src0?.kind === "file" && src0.el.paused;
  const idling = !src0;

  // Reconcile the transport with what is actually true. Media events can be
  // missed — autoplay refusals, a track ending while the tab was asleep — and
  // a play button that does not appear is worse than one checked every frame.
  if (paused !== wasPaused) {
    wasPaused = paused;
    syncTransport();
  }
  if (idling) frame = idleFrame(now / 1000);
  else if (!paused) frame = engine.tick(now);

  // A clock arriving, or going away, changes which controls mean anything
  // and what the pill should say. Checked here because MIDI gives no event
  // for "stopped sending" — silence is the only signal there is.
  const locked = midiLocked();
  if (locked !== midiWas) {
    midiWas = locked;
    hadTempo = hasTempo();
    showTempo();
    rail.refresh();
    if (locked) status(`Locked to ${midi.portName || "MIDI clock"}`);
  }

  // A live input has no track, so the last couple of minutes become one. The
  // window rebuilds on its own schedule — this only notices when it has, so
  // the poster and the rail are not redone sixty times a second for a
  // structure that changes twice a minute.
  if (src0?.kind === "live") {
    live.setWindow(params.window);
    const a = live.analysis(liveBar());
    if (a && live.version !== liveBuild) {
      liveBuild = live.version;
      analysis = a;
      peakOnset = live.peakOnset;
      engine.setDetectedTempo(a.bpm, a.bpmConfidence);
      // Narrower than a file's poster: this is rebuilt every couple of
      // seconds and the strip is nowhere near 2048 pixels wide.
      rebuildJourney(1024);
      showTempo();
      // Only when it has actually changed which controls mean anything.
      // Re-reading the whole rail on a timer would fight whoever is using it.
      if (hasTempo() !== hadTempo) {
        hadTempo = hasTempo();
        rail.refresh();
      }
    }
  }

  // The one data hue, taken from the music itself.
  const lead = momentColour(frame, params.palette, frame.t);
  const { r, g, b } = oklchToRgb({ l: Math.min(0.8, lead.l + 0.22), c: lead.c, h: lead.h });
  document.documentElement.style.setProperty(
    "--accent",
    `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`,
  );

  const src = engine.source;
  if (src?.kind === "file" && Number.isFinite(src.el.duration) && src.el.duration > 0) {
    const ratio = src.el.currentTime / src.el.duration;
    playhead.hidden = false;
    playhead.style.left = `${ratio * 100}%`;
    takeStrip.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    clock.textContent = `${fmt(src.el.currentTime)} / ${fmt(src.el.duration)}`;
  } else if (src?.kind === "live") {
    // Now is the right-hand edge, always: the strip is the window, and the
    // window ends at the present. Pinning the playhead there says so.
    playhead.hidden = false;
    playhead.style.left = "100%";
    clock.textContent = fmt(frame.t);
  } else {
    playhead.hidden = true;
  }

  // Twice a second is plenty; this is a reading, not a meter.
  if (now - lastReading > 500) {
    lastReading = now;
    // What the instrument is reading, not what the interface can do. The
    // tempo is already on its own pill and the frame rate is for me, not for
    // anybody using this.
    const parts = [`${warmthWord(frame.warmth)} tone`];
    if (analysis && analysis.sections.length > 1) {
      parts.push(`section ${currentSection() + 1} of ${analysis.sections.length}`);
    }
    readingEl.textContent = idling ? "Idling" : paused ? "Held" : parts.join(" · ");
  }

  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------------------------------------------------------------- resize

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(drawTake, 120);
});

// Text measured before the webfont lands is measured in the fallback face.
void document.fonts.ready.then(() => forgetMeasurements());

drawTake();
rail.refresh();
setPoster(false);
if (openedFromLink) status("Opened a shared look");

{
  let seen = false;
  try {
    seen = localStorage.getItem(SEEN) === "1";
  } catch {
    // No storage, so every visit is a first visit. Still better than nothing.
  }
  const hasTrack = new URLSearchParams(location.search).has("track");
  if (seen || hasTrack) hideIntro();
  else showIntro(false);
}

void loadFromQuery();
