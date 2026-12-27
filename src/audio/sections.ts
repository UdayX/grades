/**
 * Where the track changes.
 *
 * A section boundary is a moment where the music stops being what it was: the
 * drums drop out, the chorus lands, the pad gives way to a bass line. The
 * visual needs these because a piece that holds one palette for four minutes
 * reads as one long event, however much the columns move.
 *
 * Method is Foote's: build a self-similarity matrix over the track's feature
 * vectors, slide a checkerboard kernel down its diagonal, and the places where
 * that kernel scores highest are the places where "everything before" stops
 * resembling "everything after". It is the standard treatment and it needs no
 * training, no labels and no assumptions about song form.
 *
 * The whole thing runs on half-second buckets, not on analysis frames. A
 * three-minute track is 7,700 frames and its similarity matrix would be 60
 * million cells; at half a second it is 360 buckets and 130,000 cells, which
 * is instant and loses nothing — section boundaries are not a sub-second idea.
 */

import type { Moment } from "./offline.ts";
import { detectKey, strongestNote } from "./key.ts";

/** The average of a stretch of moments. A section's character, in one value. */
export function meanMoment(moments: Moment[], start: number, end: number): Moment {
  const inRange = moments.filter((m) => m.t >= start && m.t < end);
  const src = inRange.length > 0 ? inRange : moments;
  const empty: Moment = {
    t: start, level: 0, warmth: 0, brightness: 0.4, flatness: 0.3, onset: 0,
    chroma: new Float32Array(12),
    bands: { sub: 0, low: 0, mid: 0, high: 0, air: 0 },
  };
  if (src.length === 0) return empty;

  const out: Moment = { ...empty, chroma: new Float32Array(12), bands: { ...empty.bands } };
  for (const m of src) {
    for (let d = 0; d < 12; d++) out.chroma[d] += m.chroma[d];
    out.level += m.level;
    out.warmth += m.warmth;
    out.brightness += m.brightness;
    out.flatness += m.flatness;
    out.onset = Math.max(out.onset, m.onset);
    out.bands.sub += m.bands.sub;
    out.bands.low += m.bands.low;
    out.bands.mid += m.bands.mid;
    out.bands.high += m.bands.high;
    out.bands.air += m.bands.air;
  }
  const n = src.length;
  out.level /= n; out.warmth /= n; out.brightness /= n; out.flatness /= n;
  out.bands.sub /= n; out.bands.low /= n; out.bands.mid /= n;
  out.bands.high /= n; out.bands.air /= n;
  for (let d = 0; d < 12; d++) out.chroma[d] /= n;
  return out;
}

export type Section = {
  index: number;
  start: number;
  end: number;
  /** How strong the change into this section was, 0..1. */
  novelty: number;
  /** This section's average character — what colour it is, in one Moment. */
  mean: Moment;
  /** Its share of the track's running time, 0..1. */
  share: number;
};

const BUCKET_SECONDS = 0.5;
/** Half-width of the checkerboard, in buckets. 16 = an 8-second view each way. */
const KERNEL = 16;
/** Nothing shorter than this counts as a section. */
const MIN_SECTION_SECONDS = 8;

/**
 * Pull boundaries onto the nearest bar line.
 *
 * Novelty is measured on half-second buckets, so a boundary lands within
 * half a second of the truth but almost never exactly on a bar. Music does
 * change on bar lines, and everything downstream — cells that are four bars
 * long, a grid whose areas are whole bars — is only honest if the sections
 * they divide start on one. Snapping is the difference between a layout that
 * is about the music and one that is merely near it.
 *
 * Boundaries that collide on the same bar collapse into one, and the snap is
 * refused where it would make a section shorter than the minimum.
 */
export function snapToBars(bounds: number[], barSeconds: number, duration: number): number[] {
  if (!(barSeconds > 0.05) || bounds.length < 3) return bounds;

  const out = [bounds[0]];
  for (let i = 1; i < bounds.length - 1; i++) {
    const snapped = Math.round(bounds[i] / barSeconds) * barSeconds;
    const prev = out[out.length - 1];
    // Too close to its neighbour once snapped, or pushed past the end: leave
    // this boundary where the novelty curve actually put it.
    if (snapped - prev < MIN_SECTION_SECONDS || duration - snapped < MIN_SECTION_SECONDS) {
      if (bounds[i] - prev >= MIN_SECTION_SECONDS) out.push(bounds[i]);
      continue;
    }
    out.push(snapped);
  }
  out.push(bounds[bounds.length - 1]);
  return out;
}

/** The features a section is defined by. Timbre and density, not loudness alone. */
function vectorOf(m: Moment): number[] {
  const b = m.bands;
  const total = b.sub + b.low + b.mid + b.high + b.air || 1;
  return [
    m.warmth * 0.5 + 0.5,
    m.brightness,
    m.flatness,
    m.level,
    b.sub / total,
    b.low / total,
    b.mid / total,
    b.high / total,
    b.air / total,
  ];
}

function bucketise(moments: Moment[], seconds: number): number[][] {
  if (moments.length === 0) return [];
  const duration = moments[moments.length - 1].t;
  const count = Math.max(1, Math.round(duration / seconds));
  const out: number[][] = [];

  for (let i = 0; i < count; i++) {
    const lo = Math.floor((i / count) * moments.length);
    const hi = Math.max(lo + 1, Math.floor(((i + 1) / count) * moments.length));
    const acc = new Array(9).fill(0);
    for (let j = lo; j < hi; j++) {
      const v = vectorOf(moments[j]);
      for (let d = 0; d < acc.length; d++) acc[d] += v[d];
    }
    out.push(acc.map((x) => x / (hi - lo)));
  }
  return out;
}

/** Cosine-style similarity on the feature vectors, 0..1. */
function similarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const d = Math.sqrt(na * nb);
  return d < 1e-9 ? 0 : dot / d;
}

/**
 * The novelty curve: how much of a corner the track turns at each bucket.
 * Exported because it is the thing worth looking at when a detection is wrong.
 */
export function noveltyCurve(buckets: number[][]): Float32Array {
  const n = buckets.length;
  const out = new Float32Array(n);
  if (n < KERNEL * 2) return out;

  // Gaussian-tapered checkerboard. The sign pattern is what makes it measure
  // "these two halves are unlike each other" rather than "this is busy here".
  const L = KERNEL;
  const kernel: number[][] = [];
  for (let a = -L; a < L; a++) {
    const row: number[] = [];
    for (let b = -L; b < L; b++) {
      const sign = (a < 0 ? -1 : 1) * (b < 0 ? -1 : 1);
      row.push(sign * Math.exp(-2 * ((a / L) ** 2 + (b / L) ** 2)));
    }
    kernel.push(row);
  }

  const clamp = (i: number) => Math.min(n - 1, Math.max(0, i));
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let a = -L; a < L; a++) {
      for (let b = -L; b < L; b++) {
        sum += kernel[a + L][b + L] * similarity(buckets[clamp(i + a)], buckets[clamp(i + b)]);
      }
    }
    out[i] = sum;
  }
  return out;
}

/** Where the track changes, before anything is snapped to a grid. */
export type Boundaries = { bounds: number[]; novelties: number[] };

/**
 * Turn boundaries into sections, snapping them to the bar grid on the way.
 *
 * Split out from the search so the meter can be changed without redoing it:
 * the self-similarity matrix is the expensive part and it does not depend on
 * how many beats anyone counts to a bar.
 */
export function buildSections(
  moments: Moment[],
  duration: number,
  raw: Boundaries,
  barSeconds = 0,
): Section[] {
  const bounds = snapToBars(raw.bounds, barSeconds, duration);
  return bounds.slice(0, -1).map((start, i) => ({
    index: i,
    start,
    end: bounds[i + 1],
    novelty: raw.novelties[i] ?? 0,
    mean: meanMoment(moments, start, bounds[i + 1]),
    share: duration > 0 ? (bounds[i + 1] - start) / duration : 1,
  }));
}

/**
 * Find where the track changes.
 *
 * Returns at least one span covering the whole track: a piece that never
 * changes has one section, which is the honest answer, and the caller never
 * has to handle an empty list.
 */
export function findBoundaries(moments: Moment[], duration: number): Boundaries {
  const whole: Boundaries = { bounds: [0, duration], novelties: [0] };
  if (moments.length === 0 || duration < MIN_SECTION_SECONDS * 2) return whole;

  const buckets = bucketise(moments, BUCKET_SECONDS);
  if (buckets.length < KERNEL * 2) return whole;

  const novelty = noveltyCurve(buckets);

  // Threshold against the curve's own spread: tracks differ enormously in how
  // much they move, and a fixed cut would find twenty sections in one piece
  // and none in the next.
  let mean = 0;
  for (const v of novelty) mean += v;
  mean /= novelty.length;
  let variance = 0;
  for (const v of novelty) variance += (v - mean) ** 2;
  const sd = Math.sqrt(variance / novelty.length);
  const threshold = mean + sd * 1.1;

  const perBucket = duration / buckets.length;
  const minGap = Math.ceil(MIN_SECTION_SECONDS / perBucket);

  // Local maxima above the threshold, far enough apart, strongest first so a
  // weak peak never displaces a strong one that sits near it.
  const peaks: { i: number; v: number }[] = [];
  for (let i = 1; i < novelty.length - 1; i++) {
    if (novelty[i] > threshold && novelty[i] >= novelty[i - 1] && novelty[i] > novelty[i + 1]) {
      peaks.push({ i, v: novelty[i] });
    }
  }
  peaks.sort((a, b) => b.v - a.v);

  const chosen: { i: number; v: number }[] = [];
  for (const p of peaks) {
    if (p.i < minGap || p.i > novelty.length - minGap) continue;
    if (chosen.every((c) => Math.abs(c.i - p.i) >= minGap)) chosen.push(p);
  }
  if (chosen.length === 0) return whole;

  chosen.sort((a, b) => a.i - b.i);
  const peak = Math.max(...chosen.map((c) => c.v), 1e-9);

  const bounds = [0, ...chosen.map((c) => c.i * perBucket), duration];
  const novelties = bounds.slice(0, -1).map((_, i) =>
    i === 0 ? 0 : Math.min(1, Math.max(0, (chosen[i - 1]?.v ?? 0) / peak)),
  );
  return { bounds, novelties };
}

/** Find the sections and build them in one go. */
export function detectSections(moments: Moment[], duration: number, barSeconds = 0): Section[] {
  return buildSections(moments, duration, findBoundaries(moments, duration), barSeconds);
}

/**
 * What one cell's stretch of music is like, in the few numbers the geometry
 * needs. All 0..1 except warmth, which runs -1 to 1.
 *
 * The layouts read these instead of a hash: a cell's size, its proportions
 * and where it sits should come from the music it holds, or the composition
 * is the same picture every time with the colours swapped.
 */
export type CellFeatures = {
  level: number;
  brightness: number;
  warmth: number;
  flatness: number;
  /**
   * How this cell compares with the rest of the track, 0..1, where 0.5 is
   * the track's own typical amount and above that is more than typical.
   *
   * Transient weight, then the share of the energy in the lowest and in the
   * highest octave.
   */
  onset: number;
  sub: number;
  air: number;
  /** "F# MINOR", or empty when no key reads clearly enough to name. */
  key: string;
  /** The strongest pitch class, when a whole key will not resolve. */
  root: string;
};

/**
 * How much more of something this cell has than the track usually does.
 *
 * 0.5 is the track's own average, 0.6 is about one and a half times it, 1 is
 * unbounded excess. Absolute shares cannot carry a threshold: in a sparse mix
 * the kick owns a third of the spectrum and in a dense one a twentieth, and
 * it is the kick either way. What a label can honestly claim is that this
 * stretch has more low end, or more transients, than the rest of THIS track.
 */
const prominence = (x: number, ref: number) => {
  const r = Math.max(0, x) / Math.max(1e-9, ref);
  return r / (r + 1);
};

export function cellFeatures(moments: Moment[], start: number, end: number): CellFeatures {
  const m = meanMoment(moments, start, end);
  const inRange = moments.filter((x) => x.t >= start && x.t < end);
  const onset = inRange.length
    ? inRange.reduce((a, x) => a + x.onset, 0) / inRange.length
    : 0;
  const b = m.bands;
  const spread = b.sub + b.low + b.mid + b.high + b.air || 1;

  // The whole track, to measure this cell against.
  const all = meanMoment(moments, -Infinity, Infinity);
  const a = all.bands;
  const allSpread = a.sub + a.low + a.mid + a.high + a.air || 1;
  const allOnset = moments.length
    ? moments.reduce((acc, x) => acc + x.onset, 0) / moments.length
    : 0;

  // Only name a key the signal actually supports. Below this the reading is
  // a coin toss dressed as a fact, and the cell says something else instead.
  const k = detectKey(m.chroma);
  const note = strongestNote(m.chroma);

  return {
    level: Math.min(1, Math.max(0, m.level)),
    brightness: Math.min(1, Math.max(0, m.brightness)),
    warmth: Math.min(1, Math.max(-1, m.warmth)),
    flatness: Math.min(1, Math.max(0, m.flatness)),
    onset: prominence(onset, allOnset),
    sub: prominence(b.sub / spread, a.sub / allSpread),
    air: prominence(b.air / spread, a.air / allSpread),
    key: k.confidence > 0.3 ? k.name : "",
    root: note.strength > 0.25 ? note.note : "",
  };
}

/** The average feature vector over a stretch of the track. */
function vectorOver(moments: Moment[], start: number, end: number): number[] {
  const inRange = moments.filter((m) => m.t >= start && m.t < end);
  if (inRange.length === 0) return new Array(9).fill(0);
  const acc = new Array(9).fill(0);
  for (const m of inRange) {
    const v = vectorOf(m);
    for (let i = 0; i < acc.length; i++) acc[i] += v[i];
  }
  return acc.map((x) => x / inRange.length);
}

const distance = (a: number[], b: number[]) =>
  Math.sqrt(a.reduce((acc, x, i) => acc + (x - b[i]) ** 2, 0));

/**
 * Where to divide a section into cells, and therefore how many it gets.
 *
 * The count is not a setting. A section is cut where the music inside it
 * changes, so a passage that keeps turning over gets many cells and a
 * sustained one stays whole — which is how you would mark up a score, and
 * the reason two different tracks should not come out looking like the same
 * composition with different colours.
 *
 * Bar by bar, measure how far the sound moves from the previous bar. Cut at
 * the changes that stand out against this section's own typical change, so a
 * busy track and a still one are each judged by their own standard rather
 * than against a number written here. `detail` moves that bar: at 1 roughly
 * any above-average change is a cut, at 0 only the stark ones.
 *
 * Returns the cell sizes in bars — [4, 2, 6] for a twelve-bar section cut
 * twice — along with how strong each cut was, so a global budget can drop
 * the weakest first.
 */
export function cellGroups(
  moments: Moment[],
  start: number,
  end: number,
  barSeconds: number,
  detail: number,
  maxCells = 8,
): { groups: number[]; strengths: number[] } {
  const bars = Math.max(1, Math.round((end - start) / Math.max(1e-6, barSeconds)));
  if (bars <= 1 || barSeconds <= 0 || maxCells <= 1) return { groups: [bars], strengths: [] };

  const vectors: number[][] = [];
  for (let i = 0; i < bars; i++) {
    vectors.push(vectorOver(moments, start + i * barSeconds, start + (i + 1) * barSeconds));
  }

  const change: { at: number; d: number }[] = [];
  for (let i = 1; i < bars; i++) change.push({ at: i, d: distance(vectors[i - 1], vectors[i]) });
  if (change.length === 0) return { groups: [bars], strengths: [] };

  const mean = change.reduce((a, c) => a + c.d, 0) / change.length;
  const sd = Math.sqrt(change.reduce((a, c) => a + (c.d - mean) ** 2, 0) / change.length);
  // detail 0 → two deviations above the mean, so only a real change cuts;
  // detail 1 → zero, so every bar that differs at all becomes its own cell
  // and the budget below decides which cuts survive. It used to stop at the
  // mean, which capped a three-section track at eleven cells however far the
  // control was pushed — the dial ran out before the music did.
  const threshold = (mean + sd * 2) * (1 - Math.min(1, Math.max(0, detail)));

  const chosen = change
    .filter((c) => c.d > threshold && c.d > 1e-9)
    .sort((a, b) => b.d - a.d)
    .slice(0, maxCells - 1)
    .sort((a, b) => a.at - b.at);

  const groups: number[] = [];
  let prev = 0;
  for (const c of chosen) {
    groups.push(c.at - prev);
    prev = c.at;
  }
  groups.push(bars - prev);

  return { groups, strengths: chosen.map((c) => c.d) };
}

/**
 * The cells for the whole track, within one budget of slots.
 *
 * Sections ask for as many cells as their music justifies; if together they
 * want more than there is room for, the weakest cuts across the whole track
 * give way first — so the budget is spent where the music moves most rather
 * than shared out evenly.
 *
 * The floor is one cell per section: a track with more sections than slots
 * cannot be squeezed below that here, and the layout trims the remainder.
 */
export function cellGroupsForTrack(
  moments: Moment[],
  sections: Section[],
  barSeconds: number,
  detail: number,
  maxTotal: number,
): number[][] {
  const per = sections.map((sec) =>
    cellGroups(moments, sec.start, sec.end, barSeconds, detail, maxTotal),
  );

  let total = per.reduce((a, g) => a + g.groups.length, 0);
  while (total > maxTotal) {
    // Find the weakest surviving cut anywhere and undo it.
    let weakest = Infinity;
    let where = -1;
    for (let i = 0; i < per.length; i++) {
      if (per[i].groups.length <= 1) continue;
      for (const d of per[i].strengths) {
        if (d < weakest) {
          weakest = d;
          where = i;
        }
      }
    }
    if (where < 0) break;

    const g = per[where];
    const idx = g.strengths.indexOf(weakest);
    const cut = idx < 0 ? g.groups.length - 1 : idx;
    // Fold the cell after the cut into the one before it.
    g.groups[cut] += g.groups[cut + 1] ?? 0;
    g.groups.splice(cut + 1, 1);
    g.strengths.splice(idx < 0 ? g.strengths.length - 1 : idx, 1);
    total--;
  }

  return per.map((g) => g.groups);
}

/** Which section a moment in the track belongs to. */
export function sectionAt(sections: Section[], t: number): number {
  for (let i = sections.length - 1; i >= 0; i--) if (t >= sections[i].start) return i;
  return 0;
}
