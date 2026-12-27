/**
 * Whole-track analysis. Runs once when a file is loaded.
 *
 * Why offline as well as realtime: a 60 Hz animation frame gives coarse tempo
 * resolution and knows nothing about the future. Decoding the file lets us read
 * the whole arc — which is what the journey poster needs — and estimate tempo
 * from a proper 43 Hz onset envelope instead of guessing from the last 10
 * seconds.
 */

import { makeFFT } from "./fft.ts";
import { chroma } from "./key.ts";
import { buildSections, findBoundaries, type Boundaries, type Section } from "./sections.ts";
import {
  bands,
  spectralCentroid,
  spectralFlatness,
  warmth,
  spectralFlux,
  normHzLog,
  tempoFromEnvelope,
  type Bands,
} from "./features.ts";

export type Moment = {
  t: number;
  /** Energy folded onto the twelve pitch classes, for naming the key. */
  chroma: Float32Array;
  level: number;
  warmth: number;
  brightness: number;
  flatness: number;
  onset: number;
  bands: Bands;
};

export type TrackAnalysis = {
  duration: number;
  bpm: number;
  bpmConfidence: number;
  moments: Moment[]; // evenly spaced, ~resolution per second
  peakLevel: number;
  /** Always at least one, always covering the whole track. */
  sections: Section[];
  /**
   * The boundaries before any snapping, kept so the meter can be changed
   * without redoing the self-similarity matrix — which is the expensive part
   * and has nothing to do with how many beats anyone counts to a bar.
   */
  boundaries: Boundaries;
};

/** Four beats to the bar. Everything here assumes common time. */
export const BEATS_PER_BAR = 4;

const WIN = 2048;
const HOP = 1024; // 43 Hz envelope at 44.1k — plenty for tempo, half the work of 512

/**
 * ponytail: runs on the main thread, yielding when it has held the thread long
 * enough to drop a frame. A 5-minute track is ~1.5 s of work. Move to a Worker
 * if we ever analyse several tracks at once.
 */
export async function analyseFile(
  file: File,
  onProgress?: (p: number) => void,
): Promise<TrackAnalysis> {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());

  // Mono mixdown: the visual does not care about stereo, and it halves the FFTs.
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i];
  }
  const inv = 1 / buf.numberOfChannels;
  for (let i = 0; i < mono.length; i++) mono[i] *= inv;

  return analysePCM(mono, buf.sampleRate, onProgress);
}

/**
 * The analysis itself, on plain samples — no Web Audio, so the whole chain
 * (FFT, features, onset envelope, tempo) can be run and checked outside a
 * browser against a signal whose tempo is known.
 */
export async function analysePCM(
  mono: Float32Array,
  sr: number,
  onProgress?: (p: number) => void,
): Promise<TrackAnalysis> {
  const fft = makeFFT(WIN);
  const mag = new Float32Array(WIN / 2);
  const prev = new Float32Array(WIN / 2);
  const block = new Float32Array(WIN);

  const count = Math.max(1, Math.floor((mono.length - WIN) / HOP));
  const moments: Moment[] = [];
  const env = new Float32Array(count);
  let peakLevel = 0;
  let lastYield = performance.now();

  for (let n = 0; n < count; n++) {
    block.set(mono.subarray(n * HOP, n * HOP + WIN));
    fft.magnitudes(block, mag);

    const b = bands(mag, sr);
    const flux = spectralFlux(mag, prev);
    prev.set(mag);

    let sum = 0;
    for (let i = 0; i < WIN; i++) sum += block[i] * block[i];
    const level = Math.sqrt(sum / WIN);
    if (level > peakLevel) peakLevel = level;

    env[n] = flux;
    moments.push({
      t: (n * HOP) / sr,
      chroma: chroma(mag, sr, new Float32Array(12)),
      level,
      warmth: warmth(b),
      brightness: normHzLog(spectralCentroid(mag, sr)),
      flatness: spectralFlatness(mag),
      onset: flux,
      bands: b,
    });

    // Yield on elapsed time, not on a block count. A fixed "every 64 blocks"
    // means thousands of yields on a long track, and a background tab clamps
    // setTimeout to one second each — which turned reading a 72-second file
    // into a minute of waiting.
    if (performance.now() - lastYield > 12) {
      onProgress?.(n / count);
      await new Promise((r) => setTimeout(r, 0));
      lastYield = performance.now();
    }
  }

  // Normalise level against the track's own peak so a quiet master still
  // reaches full lightness. Tracks are mastered differently; the visual
  // shouldn't punish a dynamic recording.
  if (peakLevel > 1e-5) for (const m of moments) m.level = Math.min(1, m.level / peakLevel);

  const tempo = tempoFromEnvelope(env, sr / HOP);
  const duration = mono.length / sr;
  // Only snap to bars when the tempo is worth trusting; a confident wrong
  // grid is worse than no grid. Common time to begin with; the caller can
  // rebuild with another meter without paying for the search again.
  const barSeconds = tempo.confidence > 0.3 && tempo.bpm > 0 ? (60 / tempo.bpm) * BEATS_PER_BAR : 0;
  const boundaries = findBoundaries(moments, duration);
  const sections = buildSections(moments, duration, boundaries, barSeconds);
  onProgress?.(1);

  return {
    duration,
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    moments,
    peakLevel,
    sections,
    boundaries,
  };
}

/** Resample the timeline to exactly `n` buckets, averaging within each. */
export function resampleMoments(moments: Moment[], n: number): Moment[] {
  if (moments.length === 0) return [];
  const out: Moment[] = [];
  for (let i = 0; i < n; i++) {
    const lo = Math.floor((i / n) * moments.length);
    const hi = Math.max(lo + 1, Math.floor(((i + 1) / n) * moments.length));
    let level = 0, w = 0, br = 0, fl = 0, on = 0;
    const ch = new Float32Array(12);
    const bs: Bands = { sub: 0, low: 0, mid: 0, high: 0, air: 0 };
    for (let j = lo; j < hi; j++) {
      const m = moments[j];
      level += m.level; w += m.warmth; br += m.brightness; fl += m.flatness;
      on = Math.max(on, m.onset); // peak, not mean — a transient must survive bucketing
      for (let d = 0; d < 12; d++) ch[d] += m.chroma[d];
      bs.sub += m.bands.sub; bs.low += m.bands.low; bs.mid += m.bands.mid;
      bs.high += m.bands.high; bs.air += m.bands.air;
    }
    const c = hi - lo;
    for (const k of Object.keys(bs) as (keyof Bands)[]) bs[k] /= c;
    for (let d = 0; d < 12; d++) ch[d] /= c;
    out.push({
      t: moments[lo].t,
      chroma: ch,
      level: level / c, warmth: w / c, brightness: br / c, flatness: fl / c,
      onset: on, bands: bs,
    });
  }
  return out;
}
