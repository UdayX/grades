/**
 * Pure spectral feature maths. No Web Audio, no DOM — so it is testable in node
 * and reusable by both the realtime path (AnalyserNode) and the offline path
 * (whole-file decode).
 *
 * Everything here takes a LINEAR magnitude spectrum (not dB) of length N,
 * covering 0..nyquist Hz.
 */

export type Bands = {
  sub: number; // 20–120   kick body
  low: number; // 120–400  warmth, bass notes
  mid: number; // 400–2k   voice, body of most instruments
  high: number; // 2k–8k   presence, snare/clap crack
  air: number; // 8k–16k   cymbals, breath
};

export const BAND_EDGES: [keyof Bands, number, number][] = [
  ["sub", 20, 120],
  ["low", 120, 400],
  ["mid", 400, 2000],
  ["high", 2000, 8000],
  ["air", 8000, 16000],
];

const hzPerBin = (sampleRate: number, n: number) => sampleRate / 2 / n;

/**
 * Energy in a frequency range, per octave.
 *
 * Per octave, not per bin, and this matters more than it looks. The bands are
 * wildly different widths in Hz — 8k–16k holds eighty times as many FFT bins
 * as 20–120 — so a mean-per-bin reading makes white noise look flat across
 * the spectrum, and it reads as neutral instead of as the hiss it plainly is.
 * Dividing total energy by the band's width in octaves is the measure that
 * matches hearing: equal energy per octave (pink noise) comes back level.
 */
export function bandEnergy(
  mag: Float32Array,
  sampleRate: number,
  loHz: number,
  hiHz: number,
): number {
  const w = hzPerBin(sampleRate, mag.length);
  const lo = Math.max(0, Math.floor(loHz / w));
  const hi = Math.min(mag.length - 1, Math.ceil(hiHz / w));
  if (hi <= lo) return 0;
  let sum = 0;
  for (let i = lo; i <= hi; i++) sum += mag[i];
  return sum / Math.log2(hiHz / loHz);
}

export function bands(mag: Float32Array, sampleRate: number): Bands {
  const out = {} as Bands;
  for (const [name, lo, hi] of BAND_EDGES) out[name] = bandEnergy(mag, sampleRate, lo, hi);
  return out;
}

/**
 * Spectral centroid in Hz — the "centre of mass" of the spectrum.
 * Low centroid reads as dark/warm, high as bright/airy.
 */
export function spectralCentroid(mag: Float32Array, sampleRate: number): number {
  const w = hzPerBin(sampleRate, mag.length);
  let num = 0;
  let den = 0;
  for (let i = 0; i < mag.length; i++) {
    num += i * w * mag[i];
    den += mag[i];
  }
  return den > 1e-9 ? num / den : 0;
}

/**
 * Spectral flatness, 0..1. Geometric mean / arithmetic mean.
 * ~0 = tonal (a held note), ~1 = noise (a hi-hat, white noise).
 * Drives chroma: tonal sounds get saturated colour, noise goes ashen.
 */
export function spectralFlatness(mag: Float32Array): number {
  let logSum = 0;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < mag.length; i++) {
    const v = mag[i] + 1e-10;
    logSum += Math.log(v);
    sum += v;
    n++;
  }
  if (n === 0 || sum <= 0) return 0;
  const geo = Math.exp(logSum / n);
  const arith = sum / n;
  return Math.min(1, geo / arith);
}

/**
 * Warmth, -1 (cold/airy) .. +1 (warm/bodied).
 *
 * Deliberately NOT just the inverse of centroid: a track can be bright AND
 * warm (bass and cymbals at once). This weighs the energy sitting in the warm
 * octaves against the energy in the bright ones. The mids count half toward
 * each, because they belong to both.
 *
 * It is a ratio of shares, so it does not care how loud the track is — only
 * where the energy sits. Pink noise comes back at zero, which is the right
 * answer for a spectrum with no bias either way.
 */
export function warmth(b: Bands): number {
  const L = b.sub + b.low + b.mid * 0.5;
  const H = b.mid * 0.5 + b.high + b.air;
  const t = L + H;
  return t < 1e-9 ? 0 : (L - H) / t;
}

/** Root mean square of a time-domain block, 0..1-ish. */
export function rms(time: Float32Array): number {
  let s = 0;
  for (let i = 0; i < time.length; i++) s += time[i] * time[i];
  return Math.sqrt(s / time.length);
}

/**
 * Spectral flux — summed positive change since the previous frame. The raw
 * material for onset detection. Half-wave rectified: only growth counts,
 * because a note ending is not an attack.
 */
export function spectralFlux(mag: Float32Array, prev: Float32Array): number {
  let f = 0;
  for (let i = 0; i < mag.length; i++) {
    const d = mag[i] - prev[i];
    if (d > 0) f += d;
  }
  return f / mag.length;
}

/**
 * Adaptive onset gate. Compares the newest flux value against the median of a
 * recent window — a fixed threshold fails the moment the track gets louder or
 * quieter, which is most tracks.
 *
 * `sensitivity` ~1.4 is a reasonable floor; lower fires more.
 */
export function isOnset(history: number[], sensitivity: number): boolean {
  if (history.length < 8) return false;
  const latest = history[history.length - 1];
  const sorted = history.slice(0, -1).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return latest > median * sensitivity && latest > 1e-5;
}

/**
 * Tempo from an onset-strength envelope, by autocorrelation.
 *
 * `env` is onset strength sampled at `rate` Hz. Searches 60–190 BPM, then
 * parabolic-interpolates around the winning lag so the answer is not quantised
 * to whole frames (at 60 Hz, whole frames alone give ±4 BPM at 120).
 *
 * Returns { bpm, confidence 0..1 }. Confidence below ~0.25 means "do not trust
 * this" — the caller should fall back to the user's tap/override.
 */
export function tempoFromEnvelope(
  env: Float32Array | number[],
  rate: number,
  minBpm = 60,
  maxBpm = 190,
): { bpm: number; confidence: number } {
  const n = env.length;
  if (n < rate * 2) return { bpm: 0, confidence: 0 };

  // Remove the DC / slow drift so autocorrelation sees pulses, not loudness.
  let mean = 0;
  for (let i = 0; i < n; i++) mean += env[i];
  mean /= n;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.max(0, env[i] - mean);

  let energy = 0;
  for (let i = 0; i < n; i++) energy += x[i] * x[i];
  if (energy < 1e-9) return { bpm: 0, confidence: 0 };

  const minLag = Math.floor((60 / maxBpm) * rate);
  const maxLag = Math.ceil((60 / minBpm) * rate);
  if (maxLag >= n) return { bpm: 0, confidence: 0 };

  // Autocorrelate out to four times the slowest tempo, because the scoring
  // below looks at each candidate's multiples.
  const acMax = Math.min(n - 1, maxLag * 4);
  const ac = new Float32Array(acMax + 1);
  for (let lag = minLag; lag <= acMax; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    // Divide by n, not by (n - lag). The unbiased-looking version scales up
    // the long lags, where fewest terms are averaged and the estimate is
    // noisiest, and a 150 BPM track then reports 60 because a noisy
    // one-second lag beat the real peak.
    ac[lag] = s / n;
  }

  // Score each candidate by a comb: the correlation at its own lag plus its
  // multiples. A real period lines up at 1x, 2x, 3x and 4x; an accidental
  // relation such as one-and-a-half beats does not, and plain peak-picking
  // falls for those constantly.
  //
  // Then weight by a log-normal prior around 120 BPM. Autocorrelation cannot
  // tell a tempo from double or half of it — both are genuinely there in the
  // signal — so something has to break the tie, and where people actually
  // hear the beat is the honest tiebreaker.
  const PRIOR_BPM = 120;
  const PRIOR_WIDTH = 0.9; // octaves
  const score = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    let weight = 0;
    for (let m = 1; m <= 4; m++) {
      const l = Math.round(lag * m);
      if (l > acMax) break;
      s += ac[l] / m;
      weight += 1 / m;
    }
    if (weight === 0) continue;
    const octaves = Math.log2((60 * rate) / lag / PRIOR_BPM);
    score[lag] = (s / weight) * Math.exp(-(octaves * octaves) / (2 * PRIOR_WIDTH * PRIOR_WIDTH));
  }

  let best = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) if (score[lag] > score[best]) best = lag;

  // Parabolic interpolation around the peak for sub-frame lag precision.
  let lag = best;
  if (best > minLag && best < maxLag) {
    const a = score[best - 1];
    const b = score[best];
    const c = score[best + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) lag = best + (0.5 * (a - c)) / denom;
  }

  const bpm = (60 * rate) / lag;

  // Confidence: how far the winning score stands above the rest of the band.
  let m = 0;
  let count = 0;
  for (let l = minLag; l <= maxLag; l++) {
    m += score[l];
    count++;
  }
  m /= count;
  const confidence = m > 1e-12 ? Math.min(1, Math.max(0, (score[best] / m - 1) / 2)) : 0;

  return { bpm, confidence };
}

/** Map a value from one range to 0..1, clamped. */
export const norm = (v: number, lo: number, hi: number) =>
  Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

/** Log-scaled 0..1 position of a frequency between lo and hi Hz. */
export const normHzLog = (hz: number, lo = 100, hi = 8000) =>
  norm(Math.log2(Math.max(hz, 1) / lo), 0, Math.log2(hi / lo));

/** One-pole smoothing. `t` is seconds-to-63%. Frame-rate independent. */
export function smooth(current: number, target: number, t: number, dt: number): number {
  if (t <= 0) return target;
  const a = 1 - Math.exp(-dt / t);
  return current + (target - current) * a;
}
