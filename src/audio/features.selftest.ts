import assert from "node:assert/strict";
import {
  bands,
  spectralCentroid,
  spectralFlatness,
  warmth,
  spectralFlux,
  isOnset,
  tempoFromEnvelope,
  normHzLog,
} from "./features.ts";

const SR = 44100;
const N = 1024; // bins -> 21.5 Hz per bin

function spectrumAt(hz: number, n = N): Float32Array {
  const m = new Float32Array(n);
  m[Math.round(hz / (SR / 2 / n))] = 1;
  return m;
}

// --- centroid lands on the tone it was given ---
{
  const c = spectralCentroid(spectrumAt(1000), SR);
  assert.ok(Math.abs(c - 1000) < 30, `centroid ${c} should be ~1000`);
}

// --- flatness separates a tone from noise ---
{
  const tone = spectrumAt(1000);
  const noise = new Float32Array(N).fill(0.5);
  assert.ok(spectralFlatness(tone) < 0.05, "a single tone is not flat");
  assert.ok(spectralFlatness(noise) > 0.95, "white spectrum is flat");
}

// --- warmth: bass is warm, cymbals are cold, and the sign actually flips ---
{
  const bassy = warmth(bands(spectrumAt(80), SR));
  const airy = warmth(bands(spectrumAt(11000), SR));
  assert.ok(bassy > 0.5, `80Hz should read warm, got ${bassy}`);
  assert.ok(airy < -0.5, `11kHz should read cold, got ${airy}`);
}

// --- flux is half-wave rectified: decay must not read as an attack ---
{
  const quiet = new Float32Array(N).fill(0.1);
  const loud = new Float32Array(N).fill(0.4);
  assert.ok(spectralFlux(loud, quiet) > 0.2, "rise produces flux");
  assert.equal(spectralFlux(quiet, loud), 0, "fall produces no flux");
}

// --- onset gate adapts: the same absolute value fires in a quiet passage
//     and is ignored in a busy one ---
{
  const calm = [...Array(15).fill(0.01), 0.1];
  const busy = [...Array(15).fill(0.09), 0.1];
  assert.equal(isOnset(calm, 1.4), true, "spike above a quiet floor is an onset");
  assert.equal(isOnset(busy, 1.4), false, "same value inside a busy passage is not");
}

// --- tempo: synthesise a 128 BPM click track envelope at 86 Hz ---
{
  const rate = 86;
  const bpm = 128;
  const period = (60 / bpm) * rate;
  const env = new Float32Array(Math.round(rate * 8));
  for (let i = 0; i < env.length; i++) {
    const phase = i % period;
    env[i] = phase < 1 ? 1 : Math.exp(-phase / 3) * 0.6;
  }
  const got = tempoFromEnvelope(env, rate);
  assert.ok(Math.abs(got.bpm - bpm) < 2, `tempo ${got.bpm.toFixed(1)} should be ~${bpm}`);
  assert.ok(got.confidence > 0.3, `confidence ${got.confidence} too low on a click track`);
}

// --- tempo refuses to guess on noise ---
{
  const env = new Float32Array(860);
  for (let i = 0; i < env.length; i++) env[i] = Math.random();
  const got = tempoFromEnvelope(env, 86);
  assert.ok(got.confidence < 0.3, `noise should be low confidence, got ${got.confidence}`);
}

// --- log hz mapping is monotonic and clamped ---
{
  assert.equal(normHzLog(50), 0);
  assert.equal(normHzLog(20000), 1);
  assert.ok(normHzLog(400) < normHzLog(2000));
}

console.log("features.selftest: ok");
