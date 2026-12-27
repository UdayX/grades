/**
 * Perceptual colour. OKLCH in, sRGB out.
 *
 * The whole point: a gradient interpolated in sRGB walks through the middle of
 * the RGB cube and turns to mud — blue→yellow goes grey at the midpoint. In
 * OKLCH you interpolate lightness, chroma and hue separately, so the midpoint
 * stays as colourful as its neighbours. The shader does the same maths in GLSL;
 * this module is the CPU twin, used for UI swatches and for testing the model.
 */

export type Oklch = { l: number; c: number; h: number }; // l 0..1, c 0..~0.37, h degrees
export type RGB = { r: number; g: number; b: number }; // 0..1 sRGB

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function oklchToOklab(x: Oklch): [number, number, number] {
  const hr = (x.h * Math.PI) / 180;
  return [x.l, x.c * Math.cos(hr), x.c * Math.sin(hr)];
}

/** Oklab -> linear sRGB (Björn Ottosson's matrices). */
export function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const gamma = (v: number) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055;

const ungamma = (v: number) =>
  v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);

export function linearSrgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const inGamut = ([r, g, b]: [number, number, number], eps = 1e-4) =>
  r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;

/**
 * Reduce chroma until the colour fits sRGB, keeping lightness and hue.
 *
 * Naive per-channel clamping shifts hue — a clipped red drifts orange. Binary
 * search on chroma is a couple of lines and keeps the colour *the colour it was*,
 * just less saturated.
 */
export function gamutClip(x: Oklch): Oklch {
  const direct = oklabToLinearSrgb(...oklchToOklab(x));
  if (inGamut(direct)) return x;
  let lo = 0;
  let hi = x.c;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklabToLinearSrgb(...oklchToOklab({ ...x, c: mid })))) lo = mid;
    else hi = mid;
  }
  return { ...x, c: lo };
}

export function oklchToRgb(x: Oklch, clip = true): RGB {
  const safe = clip ? gamutClip(x) : x;
  const [r, g, b] = oklabToLinearSrgb(...oklchToOklab(safe));
  return { r: clamp01(gamma(r)), g: clamp01(gamma(g)), b: clamp01(gamma(b)) };
}

export function rgbToOklch({ r, g, b }: RGB): Oklch {
  const [L, a, bb] = linearSrgbToOklab(ungamma(r), ungamma(g), ungamma(b));
  const h = (Math.atan2(bb, a) * 180) / Math.PI;
  return { l: L, c: Math.hypot(a, bb), h: h < 0 ? h + 360 : h };
}

/** Shortest way round the hue circle, so red→magenta never detours through green. */
export function lerpHue(a: number, b: number, t: number): number {
  let d = ((b - a + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
}

/**
 * Interpolate two OKLCH stops.
 *
 * `bump` lifts chroma in the middle of the blend. Even in OKLCH, a ramp between
 * two hues far apart reads slightly flatter in the middle than at the ends —
 * a small positive bump (0.02–0.06) keeps the whole ramp feeling lit.
 */
export function mixOklch(a: Oklch, b: Oklch, t: number, bump = 0): Oklch {
  const arch = Math.sin(Math.PI * t); // 0 at both ends, 1 in the middle
  return {
    l: a.l + (b.l - a.l) * t,
    c: Math.max(0, a.c + (b.c - a.c) * t + bump * arch),
    h: lerpHue(a.h, b.h, t),
  };
}

/** Sample a multi-stop OKLCH ramp at t (0..1). Stops are evenly spaced. */
export function sampleRamp(stops: Oklch[], t: number, bump = 0): Oklch {
  if (stops.length === 0) return { l: 0, c: 0, h: 0 };
  if (stops.length === 1) return stops[0];
  const x = clamp01(t) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mixOklch(stops[i], stops[i + 1], x - i, bump);
}

/** The most chroma this hue can hold at this lightness inside sRGB. */
export function maxChroma(l: number, h: number): number {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklabToLinearSrgb(...oklchToOklab({ l, c: mid, h })))) lo = mid;
    else hi = mid;
  }
  return lo;
}

const peakCache = new Map<number, number>();

/**
 * The lightness at which a hue is at its most colourful in sRGB.
 *
 * Hues do not live at the same lightness. Yellow only exists bright — ask for
 * a dark yellow and sRGB gives you olive-grey. Blue and violet only exist
 * deep. This is why forcing an even light/dark alternation across arbitrary
 * hues produces washed-out fields, and why the palette assigns each hue to the
 * slot it can actually be a colour in.
 *
 * Cached in 5-degree buckets: the answer is smooth in hue and this runs every
 * frame.
 */
export function peakLightness(h: number): number {
  const bucket = Math.round((((h % 360) + 360) % 360) / 5) % 72;
  const hit = peakCache.get(bucket);
  if (hit !== undefined) return hit;

  const hue = bucket * 5;
  let bestL = 0.5;
  let bestC = -1;
  for (let i = 1; i < 20; i++) {
    const l = i / 20;
    const c = maxChroma(l, hue);
    if (c > bestC) {
      bestC = c;
      bestL = l;
    }
  }
  peakCache.set(bucket, bestL);
  return bestL;
}

/**
 * Perceptual distance between two colours, in Oklab.
 *
 * This is the number the composition uses to decide whether two columns are
 * different enough for the edge between them to read. Hue distance alone is
 * not enough: two colours 90 degrees apart in hue but both dark and dull are
 * nearly the same colour on screen.
 *
 * Rough scale: 0.05 is a nudge, 0.15 is clearly another colour, 0.4 is a
 * different part of the palette entirely.
 */
export function deltaE(x: Oklch, y: Oklch): number {
  const [l1, a1, b1] = oklchToOklab(x);
  const [l2, a2, b2] = oklchToOklab(y);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}
