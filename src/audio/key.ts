/**
 * What key it is in.
 *
 * Unlike "is there a voice on this", key is genuinely in the signal: fold the
 * spectrum onto the twelve pitch classes and the tonic shows up as the
 * strongest fit against a known profile. This is Krumhansl and Schmuckler's
 * method, which is forty years old and still the standard first answer.
 *
 * It returns a confidence with every reading, and the caller is expected to
 * use it: a drum break has a chroma vector too, and it means nothing.
 */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * Krumhansl–Kessler profiles: how much each scale degree belongs to a key,
 * from listening tests rather than from theory.
 */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** The useful range. Below this the bins are too coarse to name a pitch even
 *  with interpolation; above it, harmonics pile up and the answer gets
 *  muddier rather than better. */
const LO_HZ = 100;
const HI_HZ = 2100;

/**
 * Fold a magnitude spectrum onto the twelve pitch classes.
 *
 * Peaks only, with their frequency interpolated.
 *
 * Adding up every bin does not work: at the low end one bin spans more than
 * a semitone, so a bass note smears across two or three pitch classes and
 * the key comes out wrong about a quarter of the time — measured, on pure
 * tones, before this. A partial is a local maximum, and fitting a parabola
 * through it and its two neighbours recovers the true frequency to a small
 * fraction of a bin, which is enough to name the note.
 *
 * Magnitudes rather than power: power lets one loud bass note swamp the
 * chord above it, and the chord is what names the key.
 */
export function chroma(mag: Float32Array, sampleRate: number, out = new Float32Array(12)): Float32Array {
  out.fill(0);
  const binHz = sampleRate / 2 / mag.length;
  const lo = Math.max(1, Math.floor(LO_HZ / binHz));
  const hi = Math.min(mag.length - 2, Math.ceil(HI_HZ / binHz));

  for (let i = lo; i <= hi; i++) {
    const m = mag[i];
    if (m <= mag[i - 1] || m < mag[i + 1]) continue; // not a peak

    // Parabolic interpolation through the three points around the peak.
    const a = mag[i - 1];
    const c = mag[i + 1];
    const denom = a - 2 * m + c;
    const shift = Math.abs(denom) < 1e-12 ? 0 : (0.5 * (a - c)) / denom;
    const hz = (i + Math.max(-0.5, Math.min(0.5, shift))) * binHz;
    if (hz < LO_HZ || hz > HI_HZ) continue;

    const midi = 69 + 12 * Math.log2(hz / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    out[pc] += m;
  }
  return out;
}

/** Pearson correlation of a rotated chroma against a profile. */
function fit(c: number[], profile: number[], rotation: number): number {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < 12; i++) {
    sx += c[(i + rotation) % 12];
    sy += profile[i];
  }
  const mx = sx / 12;
  const my = sy / 12;

  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < 12; i++) {
    const a = c[(i + rotation) % 12] - mx;
    const b = profile[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den < 1e-12 ? 0 : num / den;
}

export type Key = {
  /** 0 = C. */
  root: number;
  minor: boolean;
  /** "F# MINOR". */
  name: string;
  /**
   * How much better this key fits than the next best, 0..1.
   *
   * The margin over the runner-up, not the raw correlation: a drum break
   * correlates respectably with everything, and the thing that tells a real
   * tonal centre from that is whether one key stands out.
   */
  confidence: number;
};

export function detectKey(c: Float32Array | number[]): Key {
  const v = Array.from(c);
  const total = v.reduce((a, b) => a + b, 0);
  if (total < 1e-9) return { root: 0, minor: false, name: "", confidence: 0 };

  let best = { root: 0, minor: false, score: -Infinity };
  let second = -Infinity;

  for (let r = 0; r < 12; r++) {
    for (const minor of [false, true]) {
      const score = fit(v, minor ? MINOR : MAJOR, r);
      if (score > best.score) {
        second = best.score;
        best = { root: r, minor, score };
      } else if (score > second) {
        second = score;
      }
    }
  }

  const margin = Number.isFinite(second) ? best.score - second : best.score;

  /**
   * How tonal the chroma is at all, by its own flatness.
   *
   * The margin over the runner-up is not enough on its own. Noise produces
   * plenty of spectral peaks, they land all over the twelve classes, and
   * some key correlates with the resulting mess well enough to look
   * confident — measured at 0.67 for white noise before this. Real tonal
   * music leans on a few pitch classes and leaves the rest alone, so how
   * uneven the chroma is tells you whether there is a key to find.
   */
  let logSum = 0;
  for (const x of v) logSum += Math.log(x + 1e-9);
  const geometric = Math.exp(logSum / 12);
  const arithmetic = total / 12;
  const tonality = 1 - Math.min(1, geometric / Math.max(arithmetic, 1e-12));

  const confidence =
    Math.max(0, Math.min(1, margin / 0.12)) *
    Math.max(0, Math.min(1, best.score)) *
    Math.max(0, Math.min(1, tonality * 1.4));

  return {
    root: best.root,
    minor: best.minor,
    name: `${NOTE_NAMES[best.root]} ${best.minor ? "MINOR" : "MAJOR"}`,
    confidence,
  };
}

/** The strongest pitch class, when a key will not resolve but a root does. */
export function strongestNote(c: Float32Array | number[]): { note: string; strength: number } {
  let at = 0;
  let total = 0;
  for (let i = 0; i < 12; i++) {
    total += c[i];
    if (c[i] > c[at]) at = i;
  }
  if (total < 1e-9) return { note: "", strength: 0 };
  // How far above an even spread this pitch class stands.
  return { note: NOTE_NAMES[at], strength: Math.max(0, Math.min(1, (c[at] / (total / 12) - 1) / 3)) };
}
