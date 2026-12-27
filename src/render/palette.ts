/**
 * Where a sound becomes a colour.
 *
 * This is the opinionated bit, and it is deliberately on the CPU in plain TS
 * rather than buried in GLSL: it is the part you will want to argue with.
 *
 * The rule that holds the whole thing together: **timbre picks the hue,
 * loudness does not**. If loudness drove hue, every track would just pulse
 * through the rainbow and mean nothing. Warmth (where the energy actually sits
 * in the spectrum) picks the hue family; loudness only decides how present and
 * how light that colour is.
 */

import { gamutClip, lerpHue, peakLightness, type Oklch } from "./color.ts";
import type { Frame } from "../audio/engine.ts";

export type PaletteParams = {
  /** Hue anchors, degrees in OKLCH. Warm end and cold end of the instrument. */
  hueWarm: number;
  hueCool: number;
  /** Degrees of hue spread across the ramp. 0 = monochrome ramp. */
  spread: number;
  /** Base chroma. ~0.13 is rich but safe; above ~0.22 most hues clip. */
  chroma: number;
  /** Lightness range across the ramp, 0..1. */
  contrast: number;
  /** Constant hue offset — the "tune" knob. */
  bias: number;
  /** Degrees per minute the whole palette drifts, so long tracks keep moving. */
  drift: number;
  /** Number of gradient stops. */
  stops: number;
};

export const defaultPalette = (): PaletteParams => ({
  hueWarm: 42,
  hueCool: 254,
  // A wide arc on purpose. At 72 degrees every field is a neighbour of the
  // next and the frame reads as one hue; the references run crimson against
  // green against yellow.
  spread: 210,
  chroma: 0.19,
  contrast: 0.78,
  bias: 0,
  drift: 14,
  stops: 5,
});

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * The hue family for this moment, before any per-stop spread.
 *
 * Two inputs, not one. Warmth says where the energy mass is; brightness says
 * how high the centroid sits. They usually agree, and when they disagree
 * (a bass-heavy track with bright hats) we want the in-between, not a coin flip.
 */
export function moodHue(f: Frame, p: PaletteParams, timeSec = 0): number {
  const tilt = clamp(f.warmth * 0.72 - (f.brightness - 0.45) * 0.86, -1, 1);
  let h = lerpHue(p.hueCool, p.hueWarm, (tilt + 1) / 2);
  h = (h + p.bias + (p.drift * timeSec) / 60) % 360;
  // A kick is felt as warmth, so transients pull the whole palette toward the
  // warm anchor rather than brightening it indiscriminately.
  return lerpHue(h, p.hueWarm, f.kick * 0.16);
}

/**
 * Radical inverse in base 2 (van der Corput): 0, .5, .25, .75, .125 …
 *
 * This is what makes neighbouring fields contrast. Spacing the stops evenly
 * (0, .25, .5, .75, 1) puts index 1 right next to index 2, so two adjacent
 * columns land 18 degrees apart and the hard edge between them disappears.
 * The radical inverse spreads consecutive indices as far apart as possible
 * while still covering the whole arc.
 */
export function vdc(i: number): number {
  let bits = i >>> 0;
  bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
  bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
  bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
  return bits / 4294967296;
}

/**
 * Build this moment's fields.
 *
 * These are not a gradient ramp — they are a set of distinct fields that the
 * composition draws columns from. Two things keep them apart: hue positions
 * from the radical inverse, and lightness that alternates high and low with
 * every index rather than sloping. A light field beside a dark one is the
 * separation the references actually run on.
 */
export function palette(f: Frame, p: PaletteParams, timeSec = 0): Oklch[] {
  const n = Math.max(2, Math.round(p.stops));
  const base = moodHue(f, p, timeSec);

  // Noisy sound desaturates; a held tone saturates. A hi-hat should not be
  // the most colourful thing on screen.
  const tonal = 1 - clamp(f.flatness, 0, 1) * 0.45;
  const present = 0.72 + 0.28 * clamp(f.level, 0, 1);
  const chroma = p.chroma * tonal * present * (1 + f.clap * 0.3);

  // The fields have to reach both ends: a near-black panel against a near-white
  // one is half of what makes the references read. Short of the ends, though —
  // pure black and pure white kill the field and bloom on a projector.
  const mid = 0.3 + 0.34 * clamp(f.level, 0, 1);
  const span = p.contrast * (0.7 + 0.3 * clamp(f.level, 0, 1));
  // The dark fields stop at 0.18, not at black: sRGB has almost no chroma to
  // give below that, so a "deep blue" field comes back as near-grey. Real
  // blacks are the business of the greyscale columns (composition.ts), which
  // are meant to be colourless.
  const loL = clamp(mid - span * 0.42, 0.18, 0.45);
  const hiL = clamp(mid + span * 0.62, 0.5, 0.95);

  // Flat/noisy material spreads hue wider — noise has no single pitch to be
  // faithful to, so it gets to be more colourful across the set.
  const spread = p.spread * (1 + f.flatness * 0.3);

  // Work out the hues first, then decide which gets the light slot and which
  // the dark one. Each hue goes where it can actually be a colour: yellows and
  // greens take the light fields, blues and violets the deep ones. Forcing the
  // other way round is what makes a palette look chalky.
  const hues: { h: number; peak: number; q: number }[] = [];
  for (let i = 0; i < n; i++) {
    const q = vdc(i); // 0 .. 1, consecutive indices far apart
    let h = base + (q - 0.5) * spread;
    // A clap is bright and scattered: it jitters the airier fields only.
    h += f.clap * 9 * q;
    h = ((h % 360) + 360) % 360;
    hues.push({ h, peak: peakLightness(h), q });
  }

  const byPeak = [...hues].sort((a, b) => a.peak - b.peak);
  const dark = byPeak.slice(0, Math.ceil(n / 2)); // the hues that want to be deep
  const light = byPeak.slice(Math.ceil(n / 2)).reverse();

  const out: Oklch[] = [];
  for (let i = 0; i < n; i++) {
    // Even slots dark, odd slots light, so neighbouring fields are always a
    // pair however the hues fall.
    const isHigh = i % 2 === 1;
    const pick = isHigh ? light[Math.floor(i / 2) % Math.max(1, light.length)]
                        : dark[Math.floor(i / 2) % Math.max(1, dark.length)];
    if (!pick) continue;

    // Start from the slot's lightness, then move toward where this hue is
    // actually colourful — but never across the middle, or the alternation
    // that the whole composition leans on would collapse.
    const slotL = isHigh ? hiL - pick.q * 0.1 : loL + pick.q * 0.1;
    const pulled = slotL + (pick.peak - slotL) * 0.45;
    const l = clamp(
      isHigh ? Math.max(pulled, mid + 0.06) : Math.min(pulled, mid - 0.06),
      0.14,
      0.95,
    ) + f.kick * 0.13 * (isHigh ? 0 : 1);

    out.push(gamutClip({ l: clamp(l, 0.14, 0.96), c: chroma, h: pick.h }));
  }
  return out;
}

/**
 * One colour for one moment — the moment's hue, at the lightness and chroma
 * its loudness and texture earn.
 *
 * The live visual needs a *set* of fields to cut columns from, but the journey
 * poster and the interface accent need a single answer to "what colour is this
 * instant". Taking one of the fields would be arbitrary now that hues are
 * permuted across the lightness slots; this is the honest version.
 */
export function momentColour(f: Frame, p: PaletteParams, timeSec = 0): Oklch {
  const h = moodHue(f, p, timeSec);
  const tonal = 1 - clamp(f.flatness, 0, 1) * 0.45;
  const present = 0.72 + 0.28 * clamp(f.level, 0, 1);

  const wanted = 0.22 + 0.54 * clamp(f.level, 0, 1);
  // Pull toward where this hue can hold colour, as the fields do.
  const l = clamp(wanted + (peakLightness(h) - wanted) * 0.35, 0.14, 0.95);

  return gamutClip({ l, c: p.chroma * tonal * present, h });
}

/** Flatten stops to the Float32Array the shader wants: [l,c,h, l,c,h, ...]. */
export function packStops(stops: Oklch[], max = 8): Float32Array {
  const out = new Float32Array(max * 3);
  for (let i = 0; i < Math.min(stops.length, max); i++) {
    out[i * 3] = stops[i].l;
    out[i * 3 + 1] = stops[i].c;
    out[i * 3 + 2] = stops[i].h;
  }
  return out;
}
