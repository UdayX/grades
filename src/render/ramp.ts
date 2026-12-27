/**
 * What happens inside one cell.
 *
 * Not a blend from one field to another. The reference posters put a whole
 * sequence inside a single region — white, cyan, blue, violet, magenta, black
 * — and the sequence is what gives them their quality. Three things make it
 * read, and all three are here:
 *
 *  1. **Several stops, in spectral order.** Consecutive stops sit next to each
 *     other on the hue circle, so the sweep reads as light through a prism
 *     rather than as a list of colours.
 *  2. **Wildly uneven spacing.** Some transitions are compressed into a hard
 *     chromatic edge, others stretch over a third of the cell. Evenly spaced
 *     stops are the thing that makes a generated gradient look generated.
 *  3. **Black and white are members of the ramp.** In the reference the black
 *     sits *inside* a chromatic sweep with orange either side of it. That is a
 *     luminance core, not a grey panel.
 *
 * All of it happens here, on the CPU, in Oklch — the shader only reads the
 * rasterised result out of a lookup texture.
 */

import { gamutClip, mixOklch, oklchToRgb, type Oklch } from "./color.ts";

export type Stop = { at: number; c: Oklch };

/** Integer hash. Same k and salt always give the same number. */
function hash(k: number, salt: number): number {
  let x = Math.imul(k ^ salt, 2246822519);
  x = Math.imul(x ^ (x >>> 13), 3266489917);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/** Signed distance from `a` to `b` round the hue circle, -180..180. */
const hueDelta = (a: number, b: number) => ((b - a + 540) % 360) - 180;

export type RampOptions = {
  /** The cell's palette, to draw intermediate stops from. */
  fields: Oklch[];
  /** 0 packs every transition into a hard edge; 1 lets them all stretch. */
  soft: number;
  /** Chance that one interior stop becomes a black or white core, 0..1. */
  cores: number;
  /** Lift on the whole ramp's lightness — a transient landing on this cell. */
  flash: number;
  /**
   * How many bands the sweep passes through, from the music.
   *
   * A noisy, eventful cell runs through more colours than a held tone does.
   * Left out, it falls back to the hash — which is only right when there is
   * nothing measured to go on.
   */
  bands?: number;
};

/**
 * Build the ramp for one cell. The ends are fixed: `a` and `b` are the fields
 * the composition already chose for their contrast with the neighbouring
 * cells, so the seam rule still holds whatever happens in between.
 */
export function buildRamp(a: Oklch, b: Oklch, k: number, seed: number, o: RampOptions): Stop[] {
  const h = (n: number) => hash(k, seed + n * 31337);

  const flat = Math.abs(a.l - b.l) < 1e-6 && Math.abs(a.h - b.h) < 1e-6 && Math.abs(a.c - b.c) < 1e-6;
  // A flat cell stays flat: two identical stops, no sweep invented.
  const count = flat ? 2 : Math.max(3, Math.min(7, o.bands ?? 3 + Math.floor(h(1) * 5)));

  // --- interior colours, walking the hue arc from a to b ------------------
  const arc = hueDelta(a.h, b.h);
  const interior: Oklch[] = [];

  if (!flat) {
    // Rank the palette by how far along the a→b arc each field sits, and take
    // them in that order. Walking the arc is what makes the sweep spectral
    // instead of a shuffle.
    const along = o.fields
      .map((c) => {
        const d = hueDelta(a.h, c.h);
        // Only fields that lie between the two ends, in the direction of travel.
        const t = Math.abs(arc) < 1e-6 ? 0 : d / arc;
        return { c, t };
      })
      .filter((x) => x.t > 0.08 && x.t < 0.92)
      .sort((x, y) => x.t - y.t);

    for (let i = 0; i < count - 2; i++) {
      if (along.length > 0) {
        interior.push({ ...along[Math.floor((i / Math.max(1, count - 2)) * along.length)].c });
      } else {
        // Nothing of the palette lies between the ends, so walk the arc
        // ourselves rather than repeating a field.
        const t = (i + 1) / (count - 1);
        interior.push(mixOklch(a, b, t, 0));
      }
    }

    // A luminance core: black or white, inside the sweep, taking its
    // neighbour's hue so it reads as the ramp bottoming out rather than as a
    // foreign colour dropped in.
    if (interior.length > 0 && h(2) < o.cores) {
      const at = Math.floor(h(3) * interior.length);
      // Dark more often than light. A white core takes a lot of area at this
      // lightness and the frame goes pale; black reads as mass.
      const dark = h(4) < 0.68;
      interior[at] = {
        l: dark ? 0.04 + h(5) * 0.06 : 0.95 + h(5) * 0.04,
        c: dark ? 0.02 : 0.012,
        h: interior[at].h,
      };
    }
  }

  const colours = flat ? [a, b] : [a, ...interior, b];

  // --- positions ----------------------------------------------------------
  // Hashed, sorted, then selectively pulled together. The pulling is what
  // produces the reference's mix of tight edges and long stretches.
  const inner: number[] = [];
  for (let i = 1; i < colours.length - 1; i++) inner.push(h(10 + i));
  inner.sort((x, y) => x - y);

  const at = [0, ...inner, 1];
  for (let i = 1; i < at.length - 1; i++) {
    // With soft at 0 every transition collapses to an edge; at 1 none do.
    if (h(40 + i) > o.soft) {
      const toward = h(60 + i) < 0.5 ? at[i - 1] : at[i + 1];
      at[i] = at[i] + (toward - at[i]) * 0.94;
    }
  }
  at.sort((x, y) => x - y);

  // Hold the stops apart.
  //
  // Sorted random positions land two stops almost on top of each other often
  // enough to matter, and two coincident stops are a hard edge whether or not
  // one was asked for — a sweep that is meant to be smooth ends up with a cut
  // in it by accident. The floor scales with `soft`, so the hard register can
  // still collapse transitions deliberately.
  const span = at.length - 1;
  const minGap = Math.min(0.9 / span, (o.soft * 0.62) / span);
  if (minGap > 0) {
    for (let i = 1; i < at.length - 1; i++) at[i] = Math.max(at[i], at[i - 1] + minGap);
    for (let i = at.length - 2; i >= 1; i--) at[i] = Math.min(at[i], at[i + 1] - minGap);
    // If squeezing from both ends crossed them over, fall back to even.
    for (let i = 1; i < at.length - 1; i++) {
      if (at[i] <= at[i - 1]) at[i] = i / span;
    }
  }

  const lift = o.flash;
  return colours.map((c, i) => ({
    at: at[i],
    c: gamutClip({ l: Math.min(0.99, c.l + lift), c: c.c, h: c.h }),
  }));
}

/**
 * Take the part of a ramp between t0 and t1, re-parameterised to 0..1.
 *
 * This is what lets neighbouring cells flow into one another. A section
 * builds one long ramp and each of its cells takes the slice that matches the
 * music it holds, so the colour carries across the rectangles instead of
 * restarting in each one. The cut is then reserved for where the music
 * actually changes.
 */
export function sliceRamp(stops: Stop[], t0: number, t1: number): Stop[] {
  if (stops.length < 2) return stops.slice();
  const lo = Math.min(t0, t1);
  const hi = Math.max(t0, t1);
  if (hi - lo < 1e-6) return [{ at: 0, c: sampleRamp(stops, lo) }, { at: 1, c: sampleRamp(stops, lo) }];

  const out: Stop[] = [{ at: 0, c: sampleRamp(stops, lo) }];
  for (const s of stops) {
    if (s.at > lo + 1e-6 && s.at < hi - 1e-6) out.push({ at: (s.at - lo) / (hi - lo), c: s.c });
  }
  out.push({ at: 1, c: sampleRamp(stops, hi) });
  return out;
}

/**
 * Pull a ramp away from the one beside it.
 *
 * Continuity everywhere is a wash; continuity nowhere is a grid of unrelated
 * tiles. This is the dial between them: at 0 a cell is exactly its slice of
 * the section's ramp, and at 1 it has drifted far enough to read as its own
 * colour.
 */
export function deviate(stops: Stop[], amount: number, k: number, seed: number): Stop[] {
  if (amount <= 0.001) return stops;
  const h = (n: number) => hash(k, seed + n * 7717);
  const hueShift = (h(1) - 0.5) * 140 * amount;
  const lightShift = (h(2) - 0.5) * 0.34 * amount;
  return stops.map((s) => ({
    at: s.at,
    c: gamutClip({
      l: Math.min(0.97, Math.max(0.06, s.c.l + lightShift)),
      c: s.c.c,
      h: ((s.c.h + hueShift) % 360 + 360) % 360,
    }),
  }));
}

/** Sample a ramp. `bump` lifts chroma mid-transition so no blend goes muddy. */
export function sampleRamp(stops: Stop[], t: number, bump = 0): Oklch {
  if (stops.length === 0) return { l: 0, c: 0, h: 0 };
  if (stops.length === 1) return stops[0].c;
  const x = Math.min(1, Math.max(0, t));

  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (x > s1.at && i < stops.length - 2) continue;
    const span = s1.at - s0.at;
    if (span <= 1e-6) return x <= s0.at ? s0.c : s1.c;
    const local = Math.min(1, Math.max(0, (x - s0.at) / span));
    return mixOklch(s0.c, s1.c, local, bump);
  }
  return stops[stops.length - 1].c;
}

/**
 * Rasterise a ramp into sRGB bytes.
 *
 * sRGB, not Oklch, on purpose. The shader used to carry the whole Oklab
 * conversion and a gamut-clipping loop per pixel; with the ramp sampled finely
 * here, the GPU only ever interpolates between two neighbouring samples that
 * are already perceptually adjacent, so the perceptual construction survives
 * and the shader does no colour maths at all.
 */
export function rasterise(
  stops: Stop[],
  out: Uint8ClampedArray,
  offset: number,
  width: number,
  bump = 0,
): void {
  for (let i = 0; i < width; i++) {
    const { r, g, b } = oklchToRgb(sampleRamp(stops, i / (width - 1), bump));
    const o = offset + i * 4;
    out[o] = r * 255;
    out[o + 1] = g * 255;
    out[o + 2] = b * 255;
    out[o + 3] = 255;
  }
}

/** A cheap signature: has this ramp changed since the last frame? */
export function rampKey(stops: Stop[]): string {
  let s = "";
  for (const p of stops) {
    s += `${p.at.toFixed(3)},${p.c.l.toFixed(3)},${p.c.c.toFixed(3)},${Math.round(p.c.h)};`;
  }
  return s;
}
