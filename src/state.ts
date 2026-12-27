/** Everything the visual is, in one object. Serialisable, so a look is a preset. */

import { defaultPalette, type PaletteParams } from "./render/palette.ts";

/** What the composition's motion is locked to. */
export type Clock = "beat" | "bar" | "2bar" | "free";

/** 0 grain · 1 line screen · 2 halftone. */
export type Screen = 0 | 1 | 2;

/**
 * How the frame is divided.
 *
 * `score` — the whole piece at once: each section holds a band as wide as its
 * share of the running time, nothing slides, and the section playing now is
 * the one that moves.
 * `scatter` — the same musical units, but as separate turned bars on a
 * ground, with space between them. An abstract piece rather than a score.
 * `scroll` — an endless partition sliding past, one column per clock cycle.
 */
export type Layout = "score" | "scatter" | "scroll";

export type Params = {
  palette: PaletteParams;

  layout: Layout;

  /** The direction the columns are laid along, in degrees. */
  angle: number;
  /**
   * How many columns across the frame. In the score layout they are shared
   * out between the sections by length, so a long section gets more of them.
   */
  repeat: number;
  /** The page the scatter layout sits on. A light page is the reference. */
  darkPage: boolean;
  /**
   * How much the music is allowed to break the frame up, 0..1.
   *
   * Not a cell count. How many cells a section gets, and where they divide,
   * comes from where the sound actually changes inside it; this moves the
   * bar a change has to clear — at 1 roughly any above-average change cuts,
   * at 0 only the stark ones do — and with it how far a cut will go against
   * the grain of the rectangle it is dividing.
   *
   * Those were two dials. The second only got a say when the two halves of a
   * cut sounded alike, since brightness decides the direction otherwise, so
   * it was doing far less than its own slider implied. One dial for how
   * freely the music cuts the frame is the honest shape.
   *
   * It opens at 1, which is the track's own resolution: every change the
   * analysis found gets a cell. The dial is there to simplify from that, not
   * to be turned up to reach it. It used to open at 0.55, from when the
   * threshold bottomed out at the mean and 0.55 was most of what the dial
   * could reach.
   */
  detail: number;
  /**
   * How much of a live input's past counts as "now", in seconds.
   *
   * A file has a whole arc; an input has no end, so the last stretch of it is
   * made into the track everything else reads. This is how long that stretch
   * is — and it is the one real decision about live input, because it sets
   * what the frame is *about*. Short, and the picture is this phrase, turning
   * over fast and carrying no memory of the mix. Long, and it is the arc of
   * the set, slow to notice that anything has changed.
   *
   * Does nothing with a file loaded, where the track is the whole track.
   */
  window: number;
  /**
   * How many detected beats make a bar.
   *
   * A manual setting, not a detected one. Nothing here can tell 6/8 from 3/4
   * — that is a question of feel, not of signal — so this says how to count
   * the beats the detector did find. Four is right for most records and
   * wrong for a waltz.
   */
  beatsPerBar: number;
  /**
   * How far the transitions inside a cell stretch.
   *
   * At 1 every stop blends into the next and a cell is one continuous sweep;
   * low values collapse transitions into hard chromatic edges. The smooth end
   * is the default because that is what a long sweep through several hues
   * wants to look like — but the hard end is a real register too, and the
   * early poster references live there.
   */
  soft: number;
  /** Mid-ramp chroma lift — the anti-mud knob. */
  bump: number;

  /** How much transients are allowed to show, 0..1. */
  flash: number;

  /**
   * How far a cell's colour drifts from the one beside it.
   *
   * 0 makes a section one continuous field that happens to be cut into
   * rectangles; 1 makes every cell its own colour. The cut between sections
   * is always hard — that is where the music changes.
   */
  seam: number;

  /** How far the boundary inside a column wanders. 0 is a straight edge. */
  flow: number;
  /** Size of the undulations: low is broad and slow, high is choppy. */
  flowScale: number;

  /** Degrees the palette turns at each section boundary. 0 holds one palette. */
  sectionTurn: number;

  /** How much of the frame is allowed to be type, 0..1. */
  labels: number;

  texture: Screen;
  /** Grain in 1/255 units when texture is 0; strength of the screen otherwise. */
  textureAmt: number;
  /** Gauge of the line or dot screen, in pixels. */
  textureScale: number;
  vignette: number;

  clock: Clock;
  /** Speed multiplier on top of the clock. */
  speed: number;
  /** Manual BPM. 0 = follow the detector. */
  bpm: number;

  /** Reseeds the cut: which columns fall where, and which fields they take. */
  seed: number;
  reduceMotion: boolean;
};

export const defaultParams = (): Params => ({
  palette: defaultPalette(),
  layout: "score",
  angle: 0,
  repeat: 6,
  darkPage: false,
  detail: 1,
  window: 120,
  beatsPerBar: 4,
  soft: 0.92,
  bump: 0.03,
  flash: 0.7,
  seam: 0.22,
  flow: 0.45,
  flowScale: 2.4,
  sectionTurn: 48,
  labels: 0.25,
  texture: 0,
  textureAmt: 3.2,
  textureScale: 3,
  vignette: 0,
  clock: "bar",
  speed: 1,
  bpm: 0,
  seed: 7,
  reduceMotion: false,
});

export const beatsPerCycle = (c: Clock, beatsPerBar = 4): number =>
  c === "beat" ? 1 : c === "bar" ? beatsPerBar : c === "2bar" ? beatsPerBar * 2 : 0;

/** Canvas presets, because "what size?" is the first thing you hit on export. */
export const SIZES: { name: string; w: number; h: number }[] = [
  { name: "Screen 16:9", w: 1920, h: 1080 },
  { name: "4K wallpaper", w: 3840, h: 2160 },
  { name: "Phone 9:16", w: 1179, h: 2556 },
  { name: "Square", w: 2048, h: 2048 },
  { name: "Poster A3 300dpi", w: 3508, h: 4961 },
  { name: "Ultrawide", w: 3440, h: 1440 },
];
