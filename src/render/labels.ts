/**
 * Text bands.
 *
 * In the reference posters the type is not a caption on the artwork — it is
 * one of the bands. A flat block, flush to the edge of its column, set in
 * uppercase, with the colour field running out from under it.
 *
 * So the words have to be real. They name what is actually in the column's
 * moment of the track: which part of the spectrum is carrying it, whether it
 * is tone or noise, whether a transient just landed. A column labelled DRUMS
 * is a column where the high transients fired.
 *
 * Pure: picking the words and placing the blocks happens here, measuring and
 * drawing them happens where there is a canvas.
 */

import type { Band } from "./composition.ts";
import type { CellFeatures } from "../audio/sections.ts";

export type LabelBlock = {
  k: number;
  /** The cell's rectangle, in the same space as Band. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Which edge of the cell the block is flush against. */
  anchor: "start" | "end";
  /** Dark block with light type, or light block with dark type. */
  dark: boolean;
  lines: string[];
  /** Kept at 1: blocks fill their cell, so the cell decides the size. */
  scale: number;
};

export type Meta = {
  title: string;
  bpm: number;
  duration: number;
  /** Seconds in a bar, so a cell can name the bars it covers. 0 if unknown. */
  barSeconds: number;
  /**
   * Seconds already gone before this timeline started.
   *
   * Zero for a file, which begins at its own beginning. A live input is a
   * sliding window of the recent past, so its zero moves forward every few
   * seconds: without this a cell would say 0:21 twelve minutes into a set,
   * and its bar number would count backwards as the window slid. Everything
   * a cell says about when it was is measured from here.
   */
  timeOffset?: number;
  beatsPerBar: number;
  /** Which section is playing, and how many there are. */
  section: number;
  sections: number;
};

/** m:ss, for a cell stating the moment it covers. */
export const timecode = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
};

/**
 * How loud this stretch is, in a word.
 *
 * Measured, not guessed. The earlier vocabulary named instruments — SUB,
 * VOCALS, SNARE — from whichever octave band was loudest, which is a guess
 * dressed as a fact: a mid-heavy bar with no singing on it still came out
 * saying VOCALS. These words describe what was actually measured.
 */
export const dynamics = (level: number): string =>
  level < 0.12 ? "HUSHED" : level < 0.32 ? "SOFT" : level < 0.58 ? "STEADY" : level < 0.82 ? "FULL" : "PEAK";

/** Where this stretch sits in the register. */
export const register = (brightness: number): string =>
  brightness < 0.2 ? "DEEP" : brightness < 0.4 ? "LOW" : brightness < 0.62 ? "MID" : brightness < 0.82 ? "BRIGHT" : "AIR";

/** Tone or noise. */
export const texture = (flatness: number): string =>
  flatness < 0.22 ? "TONAL" : flatness < 0.45 ? "VOICED" : flatness < 0.7 ? "GRAINY" : "NOISE";

/**
 * What is making the sound, where the signal supports saying so.
 *
 * This is the honest version of naming instruments. A transient heavier than
 * the track's own average, with its weight in the lowest octave, is a kick,
 * and one with its weight in the highest is a cymbal or a hat — those two are reliable enough to name. What
 * is playing the tune is not in the signal, so pitched material gets its key
 * named instead of being guessed at, and anything that will not resolve gets
 * described rather than labelled.
 *
 * Returns an empty string when nothing is well enough supported, and the
 * caller falls back to the measured words.
 */
export function voice(c: CellFeatures): string {
  // A key that resolved is the better thing to say. Most music has drums
  // under it, and naming the hats over a cell that is plainly in A major
  // tells you less — so percussion only wins where the cell is percussion
  // rather than merely has some.
  const mostlyPercussive = c.flatness > 0.65;

  if (c.key && !mostlyPercussive) return c.key;

  // These read against the track, not against a number I picked off my own
  // test file: onset, sub and air are 0.5 when a cell is average for the
  // piece, so 0.58 and 0.6 ask for roughly half again the track's own share.
  // A thick mix moves every absolute threshold and leaves these alone.
  if (c.onset > 0.58 && c.sub > 0.6 && c.brightness < 0.4) return "KICK";
  if (c.onset > 0.56 && c.air > 0.6 && c.flatness > 0.5) return "HATS";
  if (c.onset > 0.58 && c.flatness > 0.6) return "PERCUSSION";
  if (c.key) return c.key;
  if (c.root && c.flatness < 0.45) return `ROOT ${c.root}`;
  return "";
}

/** Warm or cold, in a word. */
export const temper = (warmth: number): string =>
  warmth > 0.35 ? "WARM" : warmth < -0.35 ? "COOL" : "EVEN";

/** The bars a cell covers, as a score would mark them. */
export function barRange(t0: number, t1: number, meta: Meta): string | null {
  if (!(meta.barSeconds > 0) || !(meta.duration > 0)) return null;
  const off = meta.timeOffset ?? 0;
  const first = Math.floor((t0 * meta.duration + off) / meta.barSeconds) + 1;
  const last = Math.max(first, Math.ceil((t1 * meta.duration + off) / meta.barSeconds));
  return first === last ? `BAR ${first}` : `BARS ${first}\u2013${last}`;
}

/** Break a title into short uppercase lines; a cell is narrow. */
export function titleLines(title: string, max = 3): string[] {
  const words = title.toUpperCase().split(/[\s_-]+/).filter(Boolean);
  if (words.length === 0) return [];
  return words.slice(0, max);
}

function hash(k: number, salt: number): number {
  let x = Math.imul(k ^ salt, 2246822519);
  x = Math.imul(x ^ (x >>> 13), 3266489917);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Decide which columns carry type, and what it says.
 *
 * `density` is how much of the frame is allowed to be type, 0..1.
 */
export function layoutLabels(
  bands: Band[],
  meta: Meta,
  density: number,
  seed: number,
  /**
   * Words already chosen for columns that are still on screen.
   *
   * A column is a moment of the track that has scrolled part way across the
   * frame; it should still say what was playing when it entered, not what is
   * playing now. Without this every labelled column reads the live frame and
   * they all say the same word, which gives the game away immediately.
   */
  memo?: Map<number, string[]>,
): LabelBlock[] {
  if (density <= 0.001) return [];
  const out: LabelBlock[] = [];
  const live = new Set<number>();
  // What is already on screen. Two cells saying the same thing at once reads
  // as a bug, even when both are telling the truth about their own moment.
  const spoken = new Set<string>();

  /**
   * Which cells carry type.
   *
   * Scored and taken from the top, rather than each cell rolling against the
   * density on its own: independent rolls mean the slider says 22% and the
   * frame shows none, which makes the control feel broken. This way the
   * count follows the number asked for.
   */
  const eligible = bands.filter((b) => b.x1 - b.x0 >= 0.055);
  const wanted = Math.round(density * eligible.length);
  const chosen = new Set(
    [...eligible]
      .sort((a, b) => hash(a.k, seed + 104729) - hash(b.k, seed + 104729))
      .slice(0, wanted)
      .map((b) => b.k),
  );

  for (const band of bands) {
    const h = (n: number) => hash(band.k, seed + n * 104729);
    if (!chosen.has(band.k)) continue;

    let lines: string[];
    let scale: number;

    // A held value still has to clear the duplicate check: two cells can
    // have been given the same words on different frames.
    const held = memo?.get(band.k);
    if (held && !spoken.has(held.join(" "))) {
      lines = held;
      scale = 1;
    } else {
      // Four things a cell can say, every one of them true of it. A score
      // annotation rather than a caption: which bars, when, how loud, how
      // bright, how noisy.
      const c = band.features;
      const bars = barRange(band.t0, band.t1, meta);
      const off = meta.timeOffset ?? 0;
      const from = timecode(band.t0 * meta.duration + off);
      const to = timecode(band.t1 * meta.duration + off);

      // Ordered by how much each says about THIS cell. A block is rare
      // enough that it should be carrying the cell's own reading, not a fact
      // about the track that any cell could have stated.
      const options: string[][] = [];
      // What is sounding comes first when the signal supports naming it.
      const what = c ? voice(c) : "";
      if (what && bars) options.push([what, bars]);
      if (what && c) options.push([what, `${dynamics(c.level)} \u00b7 ${register(c.brightness)}`]);
      if (bars && c) options.push([bars, `${dynamics(c.level)} \u00b7 ${register(c.brightness)}`]);
      if (c) options.push([dynamics(c.level), `${register(c.brightness)} \u00b7 ${texture(c.flatness)}`]);
      if (bars && c) options.push([bars, `${temper(c.warmth)} \u00b7 ${texture(c.flatness)}`]);
      options.push([`${from}\u2013${to}`, `${Math.round(meta.bpm)} BPM`]);
      if (meta.sections > 1) options.push([`SECTION ${meta.section + 1} OF ${meta.sections}`]);
      const title = titleLines(meta.title, 2);
      if (title.length) options.push(title);

      // Skewed toward the front of that list rather than picked evenly.
      const start = Math.floor(h(2) ** 2 * options.length);
      let chosen = options[start % options.length];
      for (let n = 0; n < options.length; n++) {
        const o = options[(start + n) % options.length];
        if (!spoken.has(o.join(" "))) {
          chosen = o;
          break;
        }
      }
      // Two lines at most. A block is one of the fields, and a field that
      // needs three lines of reading has stopped being a field.
      lines = chosen.slice(0, 2);
      scale = 1;
    }

    lines = lines.filter(Boolean);
    if (lines.length === 0) continue;

    // Everything a block says now comes from the cell's own measurements
    // rather than from the playhead, so there is nothing to go stale.
    memo?.set(band.k, lines);
    spoken.add(lines.join(" "));
    live.add(band.k);

    out.push({
      k: band.k,
      x0: band.x0,
      x1: band.x1,
      y0: band.y0,
      y1: band.y1,
      anchor: h(5) < 0.62 ? "start" : "end",
      dark: h(6) < 0.3,
      lines,
      scale,
    });
  }

  // Forget columns that have scrolled off, or the map grows for the length of
  // the session.
  if (memo) for (const k of memo.keys()) if (!live.has(k)) memo.delete(k);

  return out;
}
