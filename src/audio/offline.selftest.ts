import assert from "node:assert/strict";
import { analysePCM, resampleMoments } from "./offline.ts";

/**
 * A drum pattern at a known tempo: kick on every beat, snare on 2 and 4,
 * quiet hats on the off-eighths.
 *
 * The weighting matters. An earlier version gave the kick and the hat similar
 * attack energy, which made the onset envelope pulse every HALF beat — and
 * then 300, 150, 100, 75 and 60 BPM all fit it equally well. That signal has
 * no single right answer, so it could not test anything. Real music puts most
 * of the transient energy on the beat; this does too.
 */
function drums(bpm: number, seconds: number, sr = 44100): Float32Array {
  const n = Math.round(sr * seconds);
  const beat = (60 / bpm) * sr;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const b = i / beat;
    const inBeat = (i % beat) / sr;

    // kick: the loudest transient, on every beat
    out[i] += Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-inBeat * 45)) * inBeat) * Math.exp(-inBeat * 20);

    // snare on 2 and 4, which is what makes the bar read
    if (Math.floor(b) % 2 === 1) out[i] += (Math.random() * 2 - 1) * Math.exp(-inBeat * 40) * 0.35;

    // hats, quiet, on the off-eighths
    const off = (i % (beat / 2)) / sr;
    if (Math.floor(b * 2) % 2 === 1) out[i] += (Math.random() * 2 - 1) * Math.exp(-off * 220) * 0.05;
  }
  return out;
}

// --- the tempo of a known track comes back, through the real FFT path ---
{
  for (const bpm of [96, 124, 150]) {
    const a = await analysePCM(drums(bpm, 12), 44100);
    assert.ok(
      Math.abs(a.bpm - bpm) < 2.5,
      `expected about ${bpm} BPM, measured ${a.bpm.toFixed(1)}`,
    );
    assert.ok(a.bpmConfidence > 0.3, `confidence ${a.bpmConfidence.toFixed(2)} too low on a click track`);
  }
}

// --- silence does not produce a confident tempo or NaNs ---
{
  const a = await analysePCM(new Float32Array(44100 * 4), 44100);
  assert.ok(a.bpmConfidence < 0.3, "silence should not be confident about tempo");
  for (const m of a.moments) {
    assert.ok(Number.isFinite(m.level) && Number.isFinite(m.warmth), "NaN in a silent moment");
  }
}

// --- level is normalised against the track's own peak, so a quietly
//     mastered recording still reaches full lightness ---
{
  const loud = drums(120, 6);
  const quiet = Float32Array.from(loud, (v) => v * 0.05);
  const a = await analysePCM(loud, 44100);
  const b = await analysePCM(quiet, 44100);
  const peak = (x: typeof a) => Math.max(...x.moments.map((m) => m.level));
  assert.ok(peak(a) > 0.95 && peak(b) > 0.95, "both should reach the top of the range");
  assert.ok(b.peakLevel < a.peakLevel * 0.2, "but the true peak is still recorded as quiet");
}

// --- a bass-only track reads warm, a hiss reads cold ---
{
  const sr = 44100;
  const bass = new Float32Array(sr * 4);
  for (let i = 0; i < bass.length; i++) bass[i] = Math.sin((2 * Math.PI * 70 * i) / sr) * 0.7;
  const hiss = Float32Array.from({ length: sr * 4 }, () => (Math.random() * 2 - 1) * 0.3);

  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const warm = mean((await analysePCM(bass, sr)).moments.map((m) => m.warmth));
  const cold = mean((await analysePCM(hiss, sr)).moments.map((m) => m.warmth));
  assert.ok(warm > 0.4, `70Hz should read warm, got ${warm.toFixed(2)}`);
  assert.ok(cold < -0.2, `hiss should read cold, got ${cold.toFixed(2)}`);
}

// --- resampling keeps the shape and the length ---
{
  const a = await analysePCM(drums(120, 8), 44100);
  const r = resampleMoments(a.moments, 128);
  assert.equal(r.length, 128);
  assert.ok(r[0].t < r[127].t, "time still runs forwards");
  assert.ok(Math.max(...r.map((m) => m.onset)) > 0, "transients survive bucketing");
}

console.log("offline.selftest: ok");
