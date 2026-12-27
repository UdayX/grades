/**
 * Realtime audio in. Owns the AudioContext, the source (file or mic), and
 * produces one `Frame` of musical features per animation frame.
 */

import { chroma } from "./key.ts";
import type { Moment } from "./offline.ts";
import {
  bands,
  spectralCentroid,
  spectralFlatness,
  warmth,
  spectralFlux,
  isOnset,
  tempoFromEnvelope,
  normHzLog,
  smooth,
  rms,
  type Bands,
} from "./features.ts";

export type Frame = {
  t: number; // seconds since start
  level: number; // smoothed RMS, 0..1
  peak: number; // fast RMS, for transient-sensitive bits
  warmth: number; // -1 cold .. +1 warm
  brightness: number; // 0..1, log centroid
  flatness: number; // 0 tonal .. 1 noisy
  bands: Bands;
  kick: number; // 0..1 flash envelope, low transients
  clap: number; // 0..1 flash envelope, high transients
  bpm: number;
  bpmConfidence: number;
  beatPhase: number; // 0..1 within the current beat
  barPhase: number; // 0..1 within a 4-beat bar
  silent: boolean;
};

export const emptyFrame = (): Frame => ({
  t: 0,
  level: 0,
  peak: 0,
  warmth: 0,
  brightness: 0.4,
  flatness: 0.3,
  bands: { sub: 0, low: 0, mid: 0, high: 0, air: 0 },
  kick: 0,
  clap: 0,
  bpm: 120,
  bpmConfidence: 0,
  beatPhase: 0,
  barPhase: 0,
  silent: true,
});

/**
 * What the visual runs on when nothing is playing.
 *
 * Not zeros. An instrument with no signal should still idle — you need to see
 * what the knobs do before you commit a track to it, and a black rectangle
 * reads as broken rather than as empty. This is a slow, quiet drift with a
 * pulse at 72 BPM: obviously not music, obviously alive.
 */
export function idleFrame(seconds: number): Frame {
  const f = emptyFrame();
  const beat = (seconds * 72) / 60;
  f.t = seconds;
  f.level = 0.34 + 0.06 * Math.sin(seconds * 0.4);
  f.peak = f.level;
  f.warmth = 0.5 * Math.sin(seconds * 0.11);
  f.brightness = 0.45 + 0.12 * Math.sin(seconds * 0.17 + 1);
  f.flatness = 0.2;
  f.bands = { sub: 0.03, low: 0.03, mid: 0.02, high: 0.012, air: 0.008 };
  // A soft pulse on the beat, well under what a real kick does.
  f.kick = 0.3 * Math.pow(1 - (beat % 1), 3);
  f.clap = 0.12 * Math.pow(1 - ((beat + 0.5) % 1), 4);
  f.bpm = 72;
  f.bpmConfidence = 0;
  f.beatPhase = beat % 1;
  f.barPhase = (beat / 4) % 1;
  f.silent = false;
  return f;
}

const FFT = 2048;
const ENV_SECONDS = 10;

export type Source =
  | { kind: "file"; name: string; el: HTMLAudioElement }
  /**
   * Anything arriving through an input device: the built-in microphone, a
   * line input, or a virtual loopback device carrying another application's
   * output. They are the same thing to Web Audio, and to this — the only
   * difference is what the device is called, which is worth showing.
   */
  | { kind: "live"; label: string; deviceId: string }
  | null;

/** One input the browser will open. */
export type Input = { deviceId: string; label: string };

/**
 * How often a live moment is emitted, in Hz.
 *
 * The same rate the offline pass works at (1024-sample hop at 44.1k), so the
 * onset envelope a live window produces is directly comparable to a file's
 * and `tempoFromEnvelope` needs no second calibration. The analyser gives a
 * fresh spectrum about 60 times a second, so this throws a little away rather
 * than inventing anything.
 */
export const MOMENT_HZ = 43;

export class AudioEngine {
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  source: Source = null;

  private node: AudioNode | null = null;
  private stream: MediaStream | null = null;
  private dbBuf = new Float32Array(FFT / 2);
  private mag = new Float32Array(FFT / 2);
  private prevMag = new Float32Array(FFT / 2);
  private timeBuf = new Float32Array(FFT);

  private fluxHistory: number[] = [];
  private subHistory: number[] = [];
  private highHistory: number[] = [];
  private env: number[] = [];
  private envRate = 60;

  private lastT = 0;
  private frame: Frame = emptyFrame();

  /** Beat phase in beats (fractional, monotonically increasing). */
  private beats = 0;
  /** User override. 0 = follow detection. */
  bpmOverride = 0;
  /**
   * Called with one Moment at `MOMENT_HZ`, for whoever is keeping a window of
   * the recent past. Same shape the offline pass produces, so everything
   * downstream — sections, cells, key, the poster — reads live input through
   * exactly the code a file goes through.
   */
  onMoment: ((m: Moment) => void) | null = null;
  private momentAt = 0;

  /**
   * A beat grid from outside, asked for once a frame — MIDI clock from DJ
   * software. Returns null when there is none, and then detection carries on
   * as before.
   *
   * It wins outright where it exists. The detector is an inference from the
   * signal and this is the grid the music is actually being played to, so
   * averaging the two would only let a guess pull an exact answer off.
   */
  externalClock: ((now: number) => { bpm: number; beats: number } | null) | null = null;
  /** Detected tempo is sticky: we do not want it flickering between 120 and 60. */
  private heldBpm = 120;
  private heldConfidence = 0;

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT;
      // We do our own smoothing with real time constants; the built-in one is
      // frame-rate dependent and smears transients we need for flashes.
      this.analyser.smoothingTimeConstant = 0;
      this.analyser.minDecibels = -96;
      this.analyser.maxDecibels = -6;
    }
    return this.ctx;
  }

  private connect(node: AudioNode, toDestination: boolean) {
    const ctx = this.ensureCtx();
    this.node?.disconnect();
    this.node = node;
    node.connect(this.analyser!);
    if (toDestination) this.analyser!.connect(ctx.destination);
    else try { this.analyser!.disconnect(ctx.destination); } catch { /* not connected */ }
    this.reset();
  }

  private reset() {
    this.fluxHistory = [];
    this.subHistory = [];
    this.highHistory = [];
    this.env = [];
    this.beats = 0;
    this.momentAt = 0;
    this.prevMag.fill(0);
    this.frame = emptyFrame();
  }

  async loadFile(file: File): Promise<HTMLAudioElement> {
    const ctx = this.ensureCtx();
    await ctx.resume();
    const el = new Audio(URL.createObjectURL(file));
    el.crossOrigin = "anonymous";
    el.loop = true;
    await new Promise<void>((res, rej) => {
      el.onloadedmetadata = () => res();
      el.onerror = () => rej(new Error(`Could not decode ${file.name}`));
    });
    this.connect(ctx.createMediaElementSource(el), true);
    this.source = { kind: "file", name: file.name, el };
    return el;
  }

  /**
   * Open an input device.
   *
   * With no id, the browser's default — which is the room microphone, and
   * fine for listening to a band. A DJ rig is the other case: the software
   * plays to the speakers and a virtual loopback device (BlackHole, Loopback,
   * an interface's own loopback) carries the same signal back in as an input.
   * Picking that device is the whole of "works with DJ software" on the audio
   * side, so the device has to be choosable rather than assumed.
   *
   * Every piece of signal processing the browser would helpfully apply is
   * turned off. Echo cancellation on a loopback device hears the music twice
   * and subtracts it; auto gain flattens exactly the dynamics being drawn.
   */
  async useInput(deviceId?: string): Promise<void> {
    const ctx = this.ensureCtx();
    await ctx.resume();
    const audio: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    const stream = await navigator.mediaDevices.getUserMedia({ audio });

    // Stop the previous stream's tracks, or the old device stays open and
    // held: macOS keeps showing the app as listening on an input nobody reads.
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = stream;

    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings() ?? {};
    // An input must NOT reach the speakers. A microphone would feed back, and
    // a loopback device would feed its own output back into itself.
    this.connect(ctx.createMediaStreamSource(stream), false);
    this.source = {
      kind: "live",
      label: track?.label || "Input",
      deviceId: settings.deviceId ?? deviceId ?? "",
    };
  }

  /**
   * The input devices this browser will open.
   *
   * Device labels are empty until the page holds a microphone permission —
   * that is the privacy rule, not a bug — so this is only worth calling once
   * an input is already open.
   */
  async inputs(): Promise<Input[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const all = await navigator.mediaDevices.enumerateDevices();
    return all
      .filter((d) => d.kind === "audioinput")
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Input ${i + 1}` }));
  }

  stop() {
    if (this.source?.kind === "file") this.source.el.pause();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.node?.disconnect();
    this.node = null;
    this.source = null;
    this.reset();
  }

  /** Seed the beat clock from offline analysis, which is far more accurate. */
  setDetectedTempo(bpm: number, confidence: number) {
    if (bpm > 0) {
      this.heldBpm = bpm;
      this.heldConfidence = confidence;
    }
  }

  /** Pull one frame of features. Call once per rAF. */
  tick(now: number): Frame {
    const f = this.frame;
    if (!this.analyser) return f;

    const dt = this.lastT ? Math.min(0.1, (now - this.lastT) / 1000) : 1 / 60;
    this.lastT = now;
    f.t += dt;

    const a = this.analyser;
    a.getFloatFrequencyData(this.dbBuf);
    a.getFloatTimeDomainData(this.timeBuf);

    const sr = this.ctx!.sampleRate;
    const binHz = sr / 2 / this.mag.length;
    for (let i = 0; i < this.mag.length; i++) {
      // dB -> linear amplitude. -96 dB floor maps to ~0.
      this.mag[i] = Math.pow(10, this.dbBuf[i] / 20);
    }

    const b = bands(this.mag, sr);
    const level = rms(this.timeBuf);
    const silent = level < 0.0015;

    f.silent = silent;
    f.peak = level;
    f.level = smooth(f.level, Math.min(1, level * 3.2), 0.09, dt);
    f.bands = {
      sub: smooth(f.bands.sub, b.sub, 0.05, dt),
      low: smooth(f.bands.low, b.low, 0.06, dt),
      mid: smooth(f.bands.mid, b.mid, 0.08, dt),
      high: smooth(f.bands.high, b.high, 0.06, dt),
      air: smooth(f.bands.air, b.air, 0.08, dt),
    };

    if (!silent) {
      f.warmth = smooth(f.warmth, warmth(b), 0.35, dt);
      f.brightness = smooth(f.brightness, normHzLog(spectralCentroid(this.mag, sr)), 0.3, dt);
      f.flatness = smooth(f.flatness, spectralFlatness(this.mag), 0.4, dt);
    }

    // --- onsets, per band, so a kick and a clap are told apart ---
    const binOf = (hz: number) => Math.min(this.mag.length - 1, Math.max(1, Math.round(hz / binHz)));
    const subFlux = spectralFlux(
      this.mag.subarray(binOf(20), binOf(140)),
      this.prevMag.subarray(binOf(20), binOf(140)),
    );
    const highFlux = spectralFlux(
      this.mag.subarray(binOf(2200), binOf(9000)),
      this.prevMag.subarray(binOf(2200), binOf(9000)),
    );
    const allFlux = spectralFlux(this.mag, this.prevMag);
    this.prevMag.set(this.mag);

    push(this.subHistory, subFlux, 24);
    push(this.highHistory, highFlux, 24);
    push(this.fluxHistory, allFlux, 24);

    // Flash envelopes: snap to 1 on an onset, then decay. Attack is instant
    // because a transient that fades in is not a transient.
    const kickHit = !silent && isOnset(this.subHistory, 1.6);
    const clapHit = !silent && isOnset(this.highHistory, 1.75);
    f.kick = kickHit ? 1 : f.kick * Math.exp(-dt / 0.13);
    f.clap = clapHit ? 1 : f.clap * Math.exp(-dt / 0.085);

    // --- one moment for the window of the recent past ---
    // Unsmoothed, because the smoothing above exists to keep the picture
    // steady between frames and a moment is a measurement, not a picture. The
    // offline pass records the block as it was; so does this.
    //
    // Timed by the audio clock, not by `f.t`. The frame clock is a sum of
    // capped deltas, so it runs slow whenever frames are dropped — in a
    // background tab it crawls at a tenth of real time. Nothing visual minds
    // that, but a window of the recent past is measured in seconds and a
    // tempo is read off the spacing of what is in it, so a slow clock would
    // report a slow tempo. The audio clock keeps real time whatever the
    // animation does.
    const clock = this.ctx!.currentTime;
    if (this.onMoment && clock - this.momentAt >= 1 / MOMENT_HZ) {
      this.momentAt = clock;
      this.onMoment({
        t: clock,
        chroma: chroma(this.mag, sr, new Float32Array(12)),
        level,
        warmth: warmth(b),
        brightness: normHzLog(spectralCentroid(this.mag, sr)),
        flatness: spectralFlatness(this.mag),
        onset: allFlux,
        bands: b,
      });
    }

    // --- tempo ---
    push(this.env, allFlux, Math.round(this.envRate * ENV_SECONDS));
    if (this.env.length > this.envRate * 4 && Math.random() < 0.03) {
      // Re-estimating every frame is wasted work; a couple of times a second is plenty.
      const got = tempoFromEnvelope(this.env, this.envRate);
      if (got.confidence > this.heldConfidence * 0.8 && got.confidence > 0.25) {
        this.heldBpm = got.bpm;
        this.heldConfidence = got.confidence;
      }
    }
    const ext = this.externalClock?.(now) ?? null;
    if (ext) {
      // The grid is given, so there is nothing to infer and nothing to lock:
      // both the tempo and the position come straight across. A manual BPM
      // still wins, because that is someone saying the clock is wrong.
      f.bpm = this.bpmOverride > 0 ? this.bpmOverride : ext.bpm;
      f.bpmConfidence = 1;
      this.beats = ext.beats;
    } else {
      f.bpm = this.bpmOverride > 0 ? this.bpmOverride : this.heldBpm;
      f.bpmConfidence = this.bpmOverride > 0 ? 1 : this.heldConfidence;

      this.beats += (dt * f.bpm) / 60;
      // Gentle phase lock: a strong low transient nudges us toward the downbeat
      // instead of hard-resetting, which would stutter the gradient on every kick.
      if (kickHit) {
        const frac = this.beats % 1;
        const err = frac > 0.5 ? frac - 1 : frac;
        this.beats -= err * 0.18;
      }
    }
    f.beatPhase = ((this.beats % 1) + 1) % 1;
    f.barPhase = ((this.beats / 4) % 1 + 1) % 1;

    return f;
  }
}

function push(arr: number[], v: number, max: number) {
  arr.push(v);
  if (arr.length > max) arr.shift();
}
