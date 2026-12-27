import assert from "node:assert/strict";
import { makeFFT } from "./fft.ts";

const N = 1024;
const fft = makeFFT(N);
const out = new Float32Array(N / 2);
const input = new Float32Array(N);

// A sine sitting exactly on bin k must light up bin k and nothing else.
for (const k of [1, 7, 64, 300]) {
  for (let i = 0; i < N; i++) input[i] = Math.sin((2 * Math.PI * k * i) / N);
  fft.magnitudes(input, out);

  let best = 0;
  for (let i = 0; i < out.length; i++) if (out[i] > out[best]) best = i;
  assert.equal(best, k, `peak should be at bin ${k}, got ${best}`);

  // Hann window spreads energy over ~3 bins; everything outside must be tiny.
  let leak = 0;
  for (let i = 0; i < out.length; i++) if (Math.abs(i - k) > 2) leak = Math.max(leak, out[i]);
  assert.ok(leak < out[k] * 0.02, `leakage ${leak} too high next to peak ${out[k]}`);
}

// Two tones -> two peaks.
{
  for (let i = 0; i < N; i++) {
    input[i] = Math.sin((2 * Math.PI * 40 * i) / N) + 0.5 * Math.sin((2 * Math.PI * 200 * i) / N);
  }
  fft.magnitudes(input, out);
  assert.ok(out[40] > out[200] * 1.6, "louder tone wins");
  assert.ok(out[200] > out[120] * 20, "quieter tone is still clearly there");
}

// Silence in, silence out.
{
  input.fill(0);
  fft.magnitudes(input, out);
  assert.ok(Math.max(...out) < 1e-12, "silence produces no spectrum");
}

// Non power of two is rejected rather than quietly wrong.
assert.throws(() => makeFFT(1000), /power of two/);

console.log("fft.selftest: ok");
