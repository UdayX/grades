/**
 * The composition: how the frame is cut.
 *
 * Two layouts, one painter.
 *
 * **Score** lays the whole piece out at once. Every section of the track holds
 * a rectangle whose AREA is its share of the running time — a section that is
 * a third of the piece takes a third of the canvas — packed into rows in
 * chronological order, so the image reads left to right and top to bottom like
 * a page. Nothing slides. The section playing now is the one that moves.
 *
 * **Scroll** is the older idea: an endless partition sliding past the frame,
 * one column per clock cycle. Kept because it is a different instrument.
 *
 * Everything that makes a rectangle look like one — the seam rule, the
 * greyscale members, the drifting split, the transient flash — lives in
 * `paint`, which has no opinion about where the rectangles came from.
 */

import { deltaE, gamutClip, maxChroma, peakLightness, type Oklch } from "./color.ts";
import { buildRamp, deviate, sliceRamp, type Stop } from "./ramp.ts";
import type { Frame } from "../audio/engine.ts";
import type { CellFeatures } from "../audio/sections.ts";
import { beatsPerCycle, type Params } from "../state.ts";

export const MAX_BANDS = 32;

/**
 * How different two neighbouring fields have to be, in Oklab.
 *
 * Below about 0.12 the hard edge between them stops reading and the frame goes
 * back to being one wash — which is exactly what the first build did wrong.
 */
const SEAM_MIN = 0.16;

/** A hair of overlap at the frame's edge, so no pixel falls between rectangles. */
const EPS = 1e-3;

export type Band = {
  /** Stable across frames, so a text block stays with its rectangle. */
  k: number;
  /** Along the axis. */
  x0: number;
  x1: number;
  /** Across it. */
  y0: number;
  y1: number;
  /** This rectangle's span of the track, 0..1. Used by the poster. */
  t0: number;
  t1: number;
  /**
   * The fields at the two ends of the cell. These are what the seam rule
   * works on: the colour where this rectangle meets its neighbours.
   */
  a: Oklch;
  b: Oklch;
  /**
   * What happens between them — several stops, unevenly spaced, sometimes
   * with a black or white core in the middle. See ramp.ts.
   */
  ramp: Stop[];
  /**
   * Rotation about the rectangle's centre, in radians.
   *
   * Zero for the layouts that tile the frame. The scatter layout turns each
   * bar, which is the whole character of it.
   */
  rot: number;
  /** What this cell's stretch of music is like. The type reads it. */
  features?: CellFeatures;
  /** Transient lift baked into the ramp. Kept for the tests to read. */
  flash: number;
  /**
   * Whether this is the part of the track playing right now.
   *
   * In the score layout only one section is live: its fields follow the audio
   * from moment to moment while the rest of the frame stays settled.
   */
  live: boolean;
};

const clampL = (v: number) => Math.min(0.95, Math.max(0.08, v));

/**
 * Last resort for a weak seam: push a field's lightness away from its
 * neighbour until the edge reads.
 *
 * With a small palette there is sometimes no field far enough from the
 * previous one — every hue is already in use next door. Lightness is the axis
 * that always has somewhere to go, and separating on lightness is what the
 * reference posters do when two cells share a hue family.
 */
function separate(c: Oklch, from: Oklch[]): Oklch {
  if (from.length === 0) return c;
  const out = { ...c };
  for (let pass = 0; pass < 6; pass++) {
    const near = from.reduce((best, x) => (deltaE(x, out) < deltaE(best, out) ? x : best));
    const d = deltaE(near, out);
    if (d >= SEAM_MIN) break;
    const away = out.l >= near.l ? 1 : -1;
    const moved = clampL(out.l + away * (SEAM_MIN - d + 0.05));
    // Ran out of room going that way: jump to the other end instead.
    out.l = moved === out.l ? clampL(near.l + (near.l > 0.5 ? -0.45 : 0.45)) : moved;
  }
  return out;
}

/**
 * How far the axis has to reach to cover the frame.
 *
 * The shader measures position in units of the canvas HEIGHT, from the centre
 * — so on a 16:9 frame at 0 degrees the visible range along the columns is
 * about -0.39 to 1.39, not 0 to 1. Generating cells for 0..1 and assuming that
 * is the frame leaves black bars down both sides, which is exactly what it did.
 *
 * Pass `angle + 90` for the range across the columns.
 */
export function axisRange(w: number, h: number, angleDeg: number): { min: number; max: number } {
  const a = (angleDeg * Math.PI) / 180;
  const half = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / (2 * h);
  return { min: 0.5 - half, max: 0.5 + half };
}

/** Integer hash. Same k and salt always give the same number. */
function hash(k: number, salt: number): number {
  let x = Math.imul(k ^ salt, 2246822519);
  x = Math.imul(x ^ (x >>> 13), 3266489917);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Edge position of column k in the scrolling layout, before scrolling.
 *
 * Deliberately NOT a cumulative sum of random widths: at k in the thousands a
 * running total drifts and the columns slowly stop matching the music. Each
 * edge is computed from k alone, and stays monotonic because the jitter is
 * held under half a column.
 */
const edgeAt = (k: number, density: number, seed: number) =>
  (k + (hash(k, seed) - 0.5) * 0.72) / density;

/** A place on the frame, with the palette it draws from. */
export type Slot = {
  k: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  t0: number;
  t1: number;
  rot?: number;
  /** What this cell's stretch of music is like, for the type to describe. */
  features?: CellFeatures;
  /**
   * Choose the two ends for the widest sweep within the cell, rather than for
   * contrast with the neighbouring one.
   *
   * A tiled layout lives or dies on the edge between two cells, so its fields
   * are picked to differ from next door. Scattered bars do not touch: what
   * matters is the range inside each one, which is why the reference bars run
   * green to yellow to orange to red along their length.
   */
  sweep?: boolean;
  /**
   * One ramp shared with the cells beside it, and this cell's part of it.
   *
   * Cells in the same section are slices of a single long ramp, so colour
   * carries across the rectangles instead of restarting in each one. The hard
   * cut is then reserved for where the music actually changes.
   */
  groupRamp?: Stop[];
  groupT0?: number;
  groupT1?: number;
  stops: Oklch[];
  live: boolean;
};

/** Colour a set of slots. */
export function paint(slots: Slot[], f: Frame, p: Params, phase: number): Band[] {
  const bands: Band[] = [];
  const seed = p.seed | 0;

  // Noise has no pitch to be faithful to, so noisy passages spend more of the
  // frame on greys. This is why a cymbal wash reads as silver and a held chord
  // reads as colour.
  const neutralChance = 0.1 + f.flatness * 0.45;
  // Quiet passages hold still: more flat fields, fewer events.
  const flatChance = 0.34 + (1 - f.level) * 0.22;

  let prevFields: Oklch[] = [];
  let prevPrevFields: Oklch[] = [];

  for (const slot of slots) {
    const k = slot.k;
    const stops = slot.stops;
    const h = (n: number) => hash(k, seed + n * 7919);

    // Choose this cell's fields for distance from its neighbours, not just for
    // difference of index. Candidates are tried in a hashed order so the
    // result still varies; the first one far enough away wins, and if none is,
    // the farthest does. That is what guarantees the edge reads.
    const pickFar = (from: Oklch[], salt: number): { i: number; d: number } => {
      const start = Math.floor(h(salt) * stops.length);
      if (from.length === 0) return { i: start % stops.length, d: Infinity };
      let best = { i: start % stops.length, d: -1 };
      for (let n = 0; n < stops.length; n++) {
        const i = (start + n) % stops.length;
        const d = Math.min(...from.map((c) => deltaE(c, stops[i])));
        if (d > SEAM_MIN) return { i, d };
        if (d > best.d) best = { i, d };
      }
      return best;
    };

    const ia = pickFar([...prevFields, ...prevPrevFields], 1).i;

    if (slot.sweep) {
      /**
       * A strip is drawn from the palette at full colour.
       *
       * The fields carry the lightness their slot in the palette gave them,
       * and the deep slot bottoms out near 0.18 — right for a panel meeting
       * another panel, wrong for a stroke lying on a bare page, where it
       * reads as a dirty smear with the colour drained out of one end. Each
       * field is lifted most of the way to the lightness its own hue can
       * actually hold, so yellow sits bright, blue sits deep, and every
       * stretch of the strip is a colour rather than a shade of mud.
       */
      const lit = stops.map((c) => {
        const l = c.l + (peakLightness(c.h) - c.l) * 0.75;
        return { l, c: Math.min(c.c * 1.25, maxChroma(l, c.h)), h: c.h };
      });

      // The far end is whichever field is furthest round the hue circle, not
      // merely the most different. A strip is meant to run through the
      // spectrum — red into yellow into green into blue — and the pair that
      // differ most perceptually are usually the lightest and the darkest,
      // which gives a long fade and no journey. Hue travel is the thing;
      // where two fields are equally far round, the more contrasted wins.
      let far = ia;
      let best = -1;
      for (let i = 0; i < lit.length; i++) {
        const arc = Math.abs(((lit[i].h - lit[ia].h + 540) % 360) - 180);
        const score = arc + deltaE(lit[ia], lit[i]) * 8;
        if (score > best) {
          best = score;
          far = i;
        }
      }
      const a = { ...lit[ia] };
      const b = { ...lit[far] };
      // How many colours it passes through on the way: a noisy, eventful
      // stretch runs through more of them than a held tone.
      const c = slot.features;
      const through = c ? Math.max(4, Math.min(7, Math.round(4 + c.flatness * 2 + c.onset))) : undefined;
      bands.push({
        k, x0: slot.x0, x1: slot.x1, y0: slot.y0, y1: slot.y1,
        t0: slot.t0, t1: slot.t1, rot: slot.rot ?? 0, features: slot.features,
        a: gamutClip(a), b: gamutClip(b),
        ramp: buildRamp(gamutClip(a), gamutClip(b), k, seed, {
          fields: lit,
          bands: through,
          soft: Math.min(1, p.soft * 1.4),
          // Few cores: these are meant to read as colour, not as silhouettes.
          cores: 0.08,
          flash: slot.live && hash(Math.floor(phase * 4) + k, seed + 31) < 0.3
            ? f.kick * p.flash * 0.16 : 0,
        }),
        flash: 0,
        live: slot.live,
      });
      continue;
    }

    // A cell either sweeps between two fields that are genuinely apart, or it
    // is flat. The second field has to clear the previous cell too — a sweep
    // that passes through the neighbour's colour re-joins it halfway down and
    // the edge vanishes from there.
    //
    // With a small palette there may be no such field, and then flat is the
    // correct answer rather than a near-miss: fewer colours means more flat
    // panels, which is what a three-colour poster actually looks like.
    const alt = pickFar([stops[ia], ...prevFields], 4);
    const ib = h(3) < flatChance || alt.d <= SEAM_MIN ? ia : alt.i;

    const a: Oklch = { ...stops[ia] };
    const b: Oklch = { ...stops[ib] };

    // A greyscale cell: black, white and grey are members of the palette in
    // every one of the references, not the absence of a decision. Which end of
    // the greyscale it takes follows the previous cell, so a black panel never
    // lands against a black field.
    if (h(5) < neutralChance) {
      const prevL = prevFields.length ? prevFields[prevFields.length - 1].l : 0.5;
      const dark = prevL > 0.52;
      const l = dark ? 0.08 + h(7) * 0.14 : 0.78 + h(7) * 0.19;
      a.c = b.c = 0.004;
      a.l = l;
      b.l = h(8) < 0.45 ? l : dark ? l + 0.55 : l - 0.6;
    }

    const fieldA = separate(a, prevFields);
    const fieldB = ib === ia && a.l === b.l && a.h === b.h ? fieldA : separate(b, prevFields);

    // Transients land on the part of the track that is actually playing, one
    // panel at a time, so a kick reads as a panel lighting up rather than as
    // the whole screen gaining gain. Which beat it is depends on the meter:
    // phase counts clock cycles, and a cycle is a bar unless told otherwise.
    const beat = Math.floor(phase * Math.max(1, beatsPerCycle(p.clock, p.beatsPerBar))) + k;
    const flash = slot.live && hash(beat, seed + 31) < 0.3 ? f.kick * p.flash * 0.16 : 0;

    const a2 = gamutClip(fieldA);
    const b2 = gamutClip(fieldB);

    // A cell that belongs to a run takes its slice of the run's ramp, then
    // drifts from it by however much `seam` allows.
    const ramp = slot.groupRamp
      ? deviate(
          sliceRamp(slot.groupRamp, slot.groupT0 ?? 0, slot.groupT1 ?? 1),
          p.seam,
          k,
          seed,
        )
      : buildRamp(a2, b2, k, seed, {
          fields: stops,
          soft: Math.min(1, p.soft * (0.65 + 0.7 * Math.abs(Math.sin(phase * 0.6 + k * 2.3) * p.flow + 0.5))),
          cores: 0.34 + f.flatness * 0.26,
          flash,
        });

    bands.push({
      k,
      x0: slot.x0,
      x1: slot.x1,
      y0: slot.y0,
      y1: slot.y1,
      t0: slot.t0,
      t1: slot.t1,
      rot: slot.rot ?? 0,
      // The cell's own reading has to survive into the band: it is what the
      // type reads to say anything true. Dropping it here is silent — the
      // labels simply fall back to the timecode and look plausible.
      features: slot.features,
      a: slot.groupRamp ? ramp[0].c : a2,
      b: slot.groupRamp ? ramp[ramp.length - 1].c : b2,
      ramp,
      flash,
      live: slot.live,
    });

    prevPrevFields = prevFields;
    prevFields = [gamutClip(fieldA), gamutClip(fieldB)];
  }

  return bands;
}

// ---------------------------------------------------------------- scroll

export function composeScroll(
  stops: Oklch[],
  f: Frame,
  p: Params,
  phase: number,
  uMin = 0,
  uMax = 1,
  vMin = 0,
  vMax = 1,
  /**
   * The palette each visible column entered with.
   *
   * Without this, changing the palette — which is what happens at a section
   * boundary — repaints every column on screen at once, and the change reads
   * as a glitch rather than as the music turning a corner.
   */
  paletteMemo?: Map<number, Oklch[]>,
): Band[] {
  const density = Math.max(0.5, p.repeat);
  const seed = p.seed | 0;
  const offset = phase / density;
  const first = Math.floor((offset + uMin) * density) - 2;

  const seen = new Set<number>();
  const slots: Slot[] = [];
  const span = Math.max(1e-6, uMax - uMin);

  for (let k = first; slots.length < MAX_BANDS; k++) {
    const x0 = edgeAt(k, density, seed) - offset;
    const x1 = edgeAt(k + 1, density, seed) - offset;
    if (x1 <= uMin) continue;
    if (x0 >= uMax) break;

    let fields = stops;
    if (paletteMemo) {
      const held = paletteMemo.get(k);
      if (held && held.length === stops.length) fields = held;
      else paletteMemo.set(k, stops);
      seen.add(k);
    }
    slots.push({
      k,
      x0,
      x1,
      y0: vMin,
      y1: vMax,
      t0: (x0 - uMin) / span,
      t1: (x1 - uMin) / span,
      stops: fields,
      live: true,
    });
  }

  if (paletteMemo) for (const k of paletteMemo.keys()) if (!seen.has(k)) paletteMemo.delete(k);

  if (slots.length > 0) {
    slots[0].x0 = Math.min(slots[0].x0, uMin) - EPS;
    const last = slots[slots.length - 1];
    last.x1 = Math.max(last.x1, uMax) + EPS;
    for (const s of slots) {
      s.y0 = vMin - EPS;
      s.y1 = vMax + EPS;
    }
  }

  return paint(slots, f, p, phase);
}

// ---------------------------------------------------------------- score

/** What the score layout needs to know about a stretch of the track. */
export type ScoreSection = {
  /** Its share of the running time, 0..1. These should sum to about 1. */
  share: number;
  /**
   * Cell sizes in bars, decided by where the music inside this section
   * changes (see cellGroups in audio/sections.ts). Empty when there is no
   * tempo to divide by, and then the layout falls back to even slices.
   */
  groups: number[];
  /**
   * What each of those cells sounds like, in the same order.
   *
   * The layouts read these rather than a hash: how large a cell is, what
   * shape, and where it sits all come from the music it holds.
   */
  cells: CellFeatures[];
  /** The fields this stretch draws from. */
  stops: Oklch[];
};

/** What a cell with nothing measured falls back to: the middle of everything. */
const NEUTRAL: CellFeatures = {
  level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.3, onset: 0.3,
  sub: 0.2, air: 0.2, key: "", root: "",
};

export type Rect = { x0: number; x1: number; y0: number; y1: number };

/**
 * Cut a rectangle up by weight, recursively.
 *
 * Rows of columns give a regular grid: every row spans the full width, so the
 * vertical edges line up all the way down and the composition reads as a
 * table. Splitting recursively — divide the frame, then divide each half,
 * alternating direction — gives rectangles that line up with their own
 * neighbours and nothing else, which is what the reference posters do.
 *
 * Area stays exactly proportional to weight, because every split divides both
 * the weight and the rectangle in the same ratio. Order is preserved: at every
 * node the earlier music takes the left or upper part, so the piece still
 * reads left to right and top to bottom.
 *
 * `weave` is how often the split goes against the rectangle's longer side.
 * At 0 it always halves the long way, which stays tidy; turned up, the cuts
 * start crossing each other and the composition loses its regularity. It is
 * fed by `Detail`, so one dial governs both how finely the music is read and
 * how freely it cuts.
 */
export function splitRects(
  weights: number[],
  rect: Rect,
  weave: number,
  seed: number,
  /**
   * How bright each cell's music is, 0..1, in the same order as the weights.
   *
   * Brightness decides which way a cut runs: a stretch that is bright at one
   * end and dark at the other reads better split across that difference, so
   * the brighter half sits above the darker one. Where the two halves sound
   * alike there is nothing to say, and the cut falls back to halving the
   * long way.
   */
  brightness: number[] = [],
  node = 1,
  out: Rect[] = [],
): Rect[] {
  if (weights.length === 0) return out;
  if (weights.length === 1) {
    out.push(rect);
    return out;
  }

  const total = weights.reduce((a, b) => a + b, 0) || 1;

  // Split where the running weight is nearest to half: the two sides then
  // hold about as much music as each other, and neither gets a sliver.
  let acc = 0;
  let at = 1;
  let best = Infinity;
  for (let i = 1; i < weights.length; i++) {
    acc += weights[i - 1];
    const diff = Math.abs(acc / total - 0.5);
    if (diff < best) {
      best = diff;
      at = i;
    }
  }

  const head = weights.slice(0, at);
  const tail = weights.slice(at);
  const frac = head.reduce((a, b) => a + b, 0) / total;

  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  let vertical = w >= h;

  // The music gets first say: where the two halves differ in brightness, cut
  // across that difference so the brighter one sits on top.
  const mean = (xs: number[]) =>
    xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0.5;
  const gap = brightness.length
    ? mean(brightness.slice(0, at)) - mean(brightness.slice(at))
    : 0;
  if (Math.abs(gap) > 0.12) vertical = false;
  else if (Math.abs(gap) < 0.03 && brightness.length) vertical = true;

  // Then a little against the grain, for the asymmetry.
  if (hash(node, seed + 5003) < weave * 0.45) vertical = !vertical;
  // Never slice something that is already a sliver the thin way.
  if (vertical && w < h * 0.35) vertical = false;
  if (!vertical && h < w * 0.35) vertical = true;

  const cut = vertical ? rect.x0 + w * frac : rect.y0 + h * frac;
  const first: Rect = vertical
    ? { ...rect, x1: cut }
    : { ...rect, y1: cut };
  const second: Rect = vertical
    ? { ...rect, x0: cut }
    : { ...rect, y0: cut };

  splitRects(head, first, weave, seed, brightness.slice(0, at), node * 2, out);
  splitRects(tail, second, weave, seed, brightness.slice(at), node * 2 + 1, out);
  return out;
}

/**
 * The score layout: the whole piece at once, nothing sliding.
 *
 * The frame is cut recursively rather than into rows of columns, so the
 * rectangles line up with their own neighbours and nothing else. A
 * rectangle's AREA is its share of the track, exactly, because every split
 * divides the weight and the space in the same ratio.
 */
/**
 * How each section divides into cells.
 *
 * The groups come from the music — where the sound actually changes inside
 * the section, decided upstream in audio/sections.ts — so the count is the
 * track's, not a setting's. Without a tempo to divide by, even slices are
 * the most that can be said honestly.
 */
function sectionCells(sections: ScoreSection[], p: Params): number[][] {
  if (sections.every((s) => s.groups.length > 0)) return sections.map((s) => s.groups);

  const total = sections.reduce((a, s) => a + s.share, 0) || 1;
  const density = Math.max(1, p.repeat);
  return sections.map((s) => {
    const n = Math.max(1, Math.round((s.share / total) * density));
    return Array.from({ length: n }, () => 1);
  });
}

export function composeScore(
  sections: ScoreSection[],
  f: Frame,
  p: Params,
  phase: number,
  uMin = 0,
  uMax = 1,
  vMin = 0,
  vMax = 1,
  liveIndex = -1,
  /**
   * How freely the music cuts the frame — `Detail`, the same dial that
   * decides how many cells there are. It reaches `splitRects` as how often a
   * cut goes against the grain of the rectangle it divides.
   */
  detail = 0.5,
): Band[] {
  if (sections.length === 0) return [];

  const total = sections.reduce((a, s) => a + s.share, 0) || 1;
  const cells = sectionCells(sections, p);

  // One ramp per section, so its cells flow into one another. The ends are
  // the section's own two fields, chosen as before; everything between is the
  // sweep that the cells divide up.
  const seed = p.seed | 0;
  const sectionRamps = sections.map((sec, i) => {
    const fieldsOf = sec.stops;
    const a = fieldsOf[i % fieldsOf.length];
    const b = fieldsOf[(i + Math.max(1, Math.floor(fieldsOf.length / 2))) % fieldsOf.length];
    const voice = sec.cells.length
      ? sec.cells.reduce((acc, c) => acc + c.flatness * 2.4 + c.level * 1.6, 0) / sec.cells.length
      : f.flatness * 2.4 + Math.min(1, f.level) * 1.6;
    return buildRamp(a, b, i * 101, seed, {
      fields: fieldsOf,
      bands: 3 + Math.round(voice),
      soft: Math.min(1, p.soft * 1.25),
      // Where two distant hues meet, the sweep passes through a dark or a
      // light zone rather than through some intermediate hue — which is what
      // gives the reference tiles their black middles.
      cores: 0.34 + f.flatness * 0.26,
      flash: 0,
    });
  });

  // Every cell of every section, in time order, each weighted by the music it
  // holds. One flat list, because the split does not care about sections —
  // it only needs the weights and the order.
  type Unit = { section: number; index: number; weight: number; t0: number; t1: number; f0: number; f1: number };
  const units: Unit[] = [];
  let runningShare = 0;

  for (let i = 0; i < sections.length; i++) {
    const groups = cells[i];
    const unitTotal = groups.reduce((a, b) => a + b, 0) || 1;
    let run = 0;
    for (let j = 0; j < groups.length && units.length < MAX_BANDS; j++) {
      const f0 = run / unitTotal;
      run += groups[j];
      const f1 = run / unitTotal;
      units.push({
        section: i,
        index: j,
        weight: (sections[i].share / total) * (groups[j] / unitTotal),
        t0: runningShare + (sections[i].share / total) * f0,
        t1: runningShare + (sections[i].share / total) * f1,
        f0,
        f1,
      });
    }
    runningShare += sections[i].share / total;
  }
  if (units.length === 0) return [];

  const rects = splitRects(
    units.map((u) => u.weight),
    { x0: uMin, x1: uMax, y0: vMin, y1: vMax },
    detail,
    seed,
    units.map((u) => (sections[u.section].cells[u.index] ?? NEUTRAL).brightness),
  );

  const slots: Slot[] = units.map((u, n) => ({
    // Stable across frames, and far enough apart between sections that their
    // hashes do not collide.
    k: u.section * 997 + u.index,
    ...rects[n],
    t0: u.t0,
    t1: u.t1,
    groupRamp: sectionRamps[u.section],
    groupT0: u.f0,
    groupT1: u.f1,
    features: sections[u.section].cells[u.index],
    stops: sections[u.section].stops,
    live: u.section === liveIndex,
  }));

  // Bleed the outer cells a hair past the frame so no pixel falls between two
  // rectangles and lands on the shader's fallback colour.
  for (const s of slots) {
    if (s.x0 <= uMin + EPS) s.x0 = uMin - EPS;
    if (s.y0 <= vMin + EPS) s.y0 = vMin - EPS;
  }
  for (const s of slots) if (s.y1 >= vMax - EPS) s.y1 = vMax + EPS;
  if (slots.length > 0) slots[slots.length - 1].y1 = vMax + EPS;

  return paint(slots, f, p, phase);
}

/**
 * Flatten for the shader: a rectangle and a (time span + liveness) per cell.
 *
 * The colours do not come through here any more — each cell's ramp is
 * rasterised into a row of a lookup texture, so the shader reads a colour
 * rather than computing one.
 */
export function packBands(bands: Band[]) {
  const rect = new Float32Array(MAX_BANDS * 4);
  const time = new Float32Array(MAX_BANDS * 4);

  for (let i = 0; i < Math.min(bands.length, MAX_BANDS); i++) {
    const n = bands[i];
    rect[i * 4] = n.x0; rect[i * 4 + 1] = n.x1; rect[i * 4 + 2] = n.y0; rect[i * 4 + 3] = n.y1;
    time[i * 4] = n.t0;
    time[i * 4 + 1] = n.t1;
    time[i * 4 + 2] = n.live ? 1 : 0;
    time[i * 4 + 3] = n.rot;
  }
  return { rect, time, count: Math.min(bands.length, MAX_BANDS) };
}

/**
 * The scatter layout: the bars as separate objects on a ground.
 *
 * Not a tiling, and not a scatter of separate objects either: a stack. Each
 * musical unit becomes one filled rectangle, turned, sized by how hard that
 * stretch hits, and they overlap — the ground shows through where nothing
 * covers it and the rest is layers, biggest at the back.
 *
 * Overlap is the point rather than an accident to be designed out. Twenty
 * rectangles held apart from each other read as a diagram of the track; the
 * same twenty laid over each other read as one image with a track inside it,
 * and a loud short passage sitting on top of a long quiet one is a true
 * thing to say about the music.
 */
export function composeScatter(
  sections: ScoreSection[],
  f: Frame,
  p: Params,
  phase: number,
  uMin = 0,
  uMax = 1,
  vMin = 0,
  vMax = 1,
  liveIndex = -1,
): Band[] {
  if (sections.length === 0) return [];

  const seed = p.seed | 0;
  const cells = sectionCells(sections, p);
  const flat: { section: number; unit: number; units: number; of: number; index: number }[] = [];
  for (let i = 0; i < sections.length; i++) {
    const groups = cells[i];
    const totalUnits = groups.reduce((a, b) => a + b, 0) || 1;
    let run = 0;
    for (let j = 0; j < groups.length; j++) {
      if (flat.length >= MAX_BANDS) break;
      flat.push({ section: i, unit: run, units: groups[j], of: totalUnits, index: j });
      run += groups[j];
    }
  }
  if (flat.length === 0) return [];

  // Barely inset. The strips are meant to use the whole frame, so their
  // centres run almost to the edge and the long ones cross out over it — a
  // composition that sits politely inside a margin reads as a diagram.
  const margin = 0.04;
  const uLo = uMin + (uMax - uMin) * margin;
  const uHi = uMax - (uMax - uMin) * margin;
  const vLo = vMin + (vMax - vMin) * margin;
  const vHi = vMax - (vMax - vMin) * margin;
  const uSpan = uHi - uLo;
  const vSpan = vHi - vLo;
  // Lengths measured against the short side: against the long one every
  // strip crosses the whole frame whichever way it is turned.
  const frame = Math.min(uSpan, vSpan);

  const longest = Math.max(...flat.map((x) => x.units));

  /**
   * How much each cell weighs: mostly how hard it hits, with a smaller say
   * from how much music it holds.
   */
  const weights = flat.map((item) => {
    const cell = sections[item.section].cells[item.index] ?? NEUTRAL;
    const intensity = Math.min(1, cell.level * 0.75 + cell.onset * 0.25);
    return 0.75 * intensity + 0.25 * (item.units / longest);
  });

  /**
   * Size comes from the weight's RANK, not from the weight itself.
   *
   * The sizes have to differ visibly or there is no stack — just a pile of
   * rectangles at one size with their edges showing. Scaled straight off the
   * weight, a record whose passages all hit about as hard gives eight boxes
   * within a few per cent of each other, which is exactly what it gave. By
   * rank there is always a largest and always a smallest, and which cell is
   * which is still entirely the music's decision.
   */
  const rankOf = (vs: number[], descending: boolean) => {
    const out = new Array<number>(vs.length).fill(0);
    vs.map((_, i) => i)
      .sort((a, b) => (descending ? vs[b] - vs[a] : vs[a] - vs[b]) || a - b)
      .forEach((idx, r) => (out[idx] = vs.length > 1 ? r / (vs.length - 1) : 0));
    return out;
  };
  const rank = rankOf(weights, true);

  /**
   * And the lean is a fan, ordered by how noisy each cell is.
   *
   * A held tone standing upright and a wash lying over is the right reading,
   * but taken as an absolute angle it puts a whole section of a record at
   * one angle — thirty-two strips in a parallel bundle, which is a texture
   * rather than a composition. Ranked, the fan always opens across the same
   * span and the most tonal cell is always the most upright one.
   */
  const lean = rankOf(
    flat.map((x) => (sections[x.section].cells[x.index] ?? NEUTRAL).flatness),
    false,
  );

  /**
   * Timbre space, stretched to the track that is actually playing.
   *
   * Warmth and brightness read in absolute terms put a whole record inside a
   * narrow patch of the page — this one lands every cell in two corners —
   * and the layers then pile on one spot instead of composing. Against the
   * track's own range a dull record still spreads across the frame, and the
   * reading stays true: it says where this passage sits among the others,
   * which is the only comparison a single piece can support.
   *
   * Below a real spread the absolute value is kept, so a track that genuinely
   * does not move does not get a fake composition out of rounding noise.
   */
  const axisOf = (read: (c: CellFeatures) => number) => {
    const vs = flat.map((x) => read(sections[x.section].cells[x.index] ?? NEUTRAL));
    const min = Math.min(...vs);
    const max = Math.max(...vs);
    const span = max - min;
    return (v: number) => (span > 0.08 ? (v - min) / span : v);
  };

  /**
   * The two axes, turned off warmth and brightness.
   *
   * Warm and dark are the same observation: a passage with its weight low in
   * the spectrum measures warm AND measures dark. Spending one axis on each
   * puts every cell on a diagonal and leaves two corners of the frame doing
   * all the work — which is exactly what it did. So the across axis carries
   * the pair where they agree, cold-and-bright to warm-and-dark, and the up
   * axis carries what is left: how bright this passage is for how warm it
   * is. Both are readings of the music; they just are not the same reading
   * twice.
   */
  const together = (c: CellFeatures) => ((c.warmth + 1) / 2 + (1 - c.brightness)) / 2;
  const apart = (c: CellFeatures) => ((c.warmth + 1) / 2 + c.brightness) / 2;
  const xAxis = axisOf(together);
  const yAxis = axisOf(apart);

  /**
   * The R2 low-discrepancy sequence, mixed in under the timbre reading.
   *
   * Timbre alone cannot be trusted to use the frame: two cells of the same
   * section measure identically, and identical readings land on the same
   * point, where the one underneath may as well not exist. Eight cells of a
   * three-section track came out as two piles in opposite corners. R2 fills
   * a rectangle evenly without falling into rows, so a third of each
   * position comes from it — enough that duplicates separate and the frame
   * gets used, little enough that the ordering is still the music's.
   */
  const r2 = (i: number, axis: number) =>
    (0.5 + (axis === 0 ? 0.7548776662466927 : 0.5698402909980532) * (i + 1)) % 1;
  const SPREAD = 0.38;
  const startShare: number[] = [];
  let running = 0;
  for (const sec of sections) {
    startShare.push(running);
    running += sec.share;
  }
  const totalShare = running || 1;

  /**
   * Where each bar goes, how long, how thick, which way it leans — all read
   * off the music it holds.
   *
   *   across the page   warmth — cold to the left, warm to the right
   *   up the page       brightness — airy rides high, bass sits low
   *   length            how much music the cell holds, and how loud
   *   thickness         how loud: a quiet moment is a thin stroke
   *   lean              how noisy — a held tone stands up, a wash lies over
   *
   * So the page is timbre space, and the piece draws its own scatter in it.
   * Position deliberately does not follow time: evenly divided music would
   * then sit at evenly spaced x, which is a lattice by another route, and
   * the layout that gives up reading order should get something for it.
   *
   * An earlier version scattered them by hash with a nod to duration, and it
   * came out the same for every track. Reading the music for all of it means
   * a sparse dark passage and a loud bright one cannot look alike.
   */
  const slots: Slot[] = [];
  for (let n = 0; n < flat.length; n++) {
    const item = flat[n];
    const k = item.section * 997 + item.index;
    const sec = sections[item.section];
    const cell = sec.cells[item.index] ?? NEUTRAL;

    const t0 = (startShare[item.section] + (sec.share * item.unit) / item.of) / totalShare;
    const t1 = (startShare[item.section] + (sec.share * (item.unit + item.units)) / item.of) / totalShare;

    // A little jitter so two cells that sound alike do not land exactly on
    // top of one another, small enough that the music still decides.
    const h = (salt: number) => hash(k, seed + salt * 5717) - 0.5;

    const place = (read: number, axis: number, jitter: number) =>
      Math.min(1, Math.max(0, read * (1 - SPREAD) + r2(n, axis) * SPREAD + jitter * 0.1));
    const want = {
      x: uLo + uSpan * place(xAxis(together(cell)), 0, h(1)),
      y: vLo + vSpan * place(1 - yAxis(apart(cell)), 1, h(2)),
    };

    // A strip, not a panel. The hardest-hitting cell is the longest one; the
    // lightest is a short one. Length by rank, so there is always a real
    // range of them even on a record that hits evenly throughout.
    const len = frame * (0.98 - 0.52 * rank[n]);

    // Thickness is how loud it is, held well under the length: these read as
    // strokes laid down, and the gradient runs the long way along each one.
    const thick = len * (0.085 + 0.13 * cell.level);

    const x = want.x;
    const y = want.y;

    slots.push({
      k,
      // Tall and narrow in its own frame, so the ramp — which runs down the
      // box — runs along the strip. The lean then points it.
      x0: x - thick / 2,
      x1: x + thick / 2,
      y0: y - len / 2,
      y1: y + len / 2,
      t0,
      t1,
      // A held tone stands upright; the noisier it is, the further it lies over.
      rot: -0.5 + lean[n] * 2.3 + h(3) * 0.3,
      features: sec.cells[item.index],
      sweep: true,
      stops: sec.stops,
      live: item.section === liveIndex,
    });
  }

  /**
   * Largest first, so the layers stack rather than swallow each other.
   *
   * The shader has no alpha: the last band covering a pixel wins outright, so
   * the array order IS the stacking order. Painted in any other order a big
   * quiet field lands on top of a small loud one and takes it off the page
   * entirely. Biggest at the back, the sharpest and smallest in front, which
   * is also the order the eye wants them in.
   */
  slots.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0));

  return paint(slots, f, p, phase);
}

/**
 * The ground the scatter layout sits on.
 *
 * Whichever end of the scale the bars are not using: dark fields get a near
 * white page, light fields get a near black one. Maximum contrast, decided by
 * the music rather than by a switch nobody would know how to set.
 */
export function groundFor(dark: boolean): Oklch {
  return dark ? { l: 0.07, c: 0.004, h: 260 } : { l: 0.96, c: 0.003, h: 90 };
}
