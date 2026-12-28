// Synthesises public/demo.mp3 from scratch (CC0: no samples). Run: node tools/make-demo.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100;
const BEAT = 60 / 112;
const BAR = 4 * BEAT;
const at = (bar, beat = 0) => (bar - 1) * BAR + beat * BEAT; // bars are 1-based
const DUR = at(49);
const N = Math.round(DUR * SR);
const B_START = at(17);
const C_START = at(41);
const FADE_START = at(45);

const bus = () => [new Float32Array(N), new Float32Array(N)];
const pad = bus(), arp = bus(), drums = bus();

// Fm, Db, Ab, Eb (MIDI), 2 bars each
const CHORDS = [[53, 56, 60], [53, 56, 61], [51, 56, 60], [51, 55, 58]];
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

let seed = 1;
const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;

// RBJ biquad; returns a per-sample function, call .set() to move the cutoff
function biquad(type, f, q = Math.SQRT1_2) {
  let b0, b1, b2, a1, a2, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const run = (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
  run.set = (freq) => {
    const w = (2 * Math.PI * freq) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    if (type === 'lp') [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
    else if (type === 'hp') [b0, b1, b2] = [(1 + c) / 2, -1 - c, (1 + c) / 2];
    else [b0, b1, b2] = [al, 0, -al];
    b0 /= a0; b1 /= a0; b2 /= a0;
    a1 = (-2 * c) / a0; a2 = (1 - al) / a0;
  };
  run.set(f);
  return run;
}

// band-limited (polyBLEP) sawtooth
function saw(freq, phase) {
  const dt = freq / SR;
  return () => {
    phase = (phase + dt) % 1;
    let v = 2 * phase - 1;
    if (phase < dt) { const t = phase / dt; v -= t + t - t * t - 1; }
    else if (phase > 1 - dt) { const t = (phase - 1) / dt; v -= t * t + t + t + 1; }
    return v;
  };
}

// writes one voice with linear attack/release (never under 5 ms); pan -1..1
function voice(out, start, len, gain, pan, gen, attack = 0.005, release = 0.005) {
  const i0 = Math.round(start * SR), n = Math.round(len * SR);
  const l = gain * Math.cos(((pan + 1) * Math.PI) / 4), r = gain * Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < n && i0 + i < N; i++) {
    const t = i / SR;
    const v = gen(t) * Math.min(1, t / attack, (n - 1 - i) / SR / release);
    out[0][i0 + i] += v * l;
    out[1][i0 + i] += v * r;
  }
}

// pad: 3 detuned saws per note; chords overlap by the release so changes are smooth
for (let bar = 1, c = 0; bar <= 48; bar += 2, c++) {
  const release = bar === 39 || bar === 47 ? 0.02 : 0.4; // tight at the B->C cut and the end
  const len = 2 * BAR + (release > 0.1 ? release : 0);
  for (const note of CHORDS[c % 4]) {
    [-9, 0, 9].forEach((cents, k) => {
      voice(pad, at(bar), len, 0.07, (k - 1) * 0.6, saw(hz(note) * 2 ** (cents / 1200), Math.abs(noise())),
        bar === 41 ? 0.05 : 0.5, release);
    });
  }
}

// kick: phase is the integral of an exponential 110 -> 45 Hz sweep over 60 ms
function kickGen() {
  let phase = 0;
  return (t) => {
    phase += (t < 0.06 ? 110 * (45 / 110) ** (t / 0.06) : 45) / SR;
    return Math.sin(2 * Math.PI * phase) * Math.exp(-t / 0.08);
  };
}
function noiseHit(filters, tau) {
  return (t) => filters.reduce((x, f) => f(x), noise()) * Math.exp(-t / tau);
}

for (let bar = 17; bar <= 40; bar++) {
  for (let beat = 0; beat < 4; beat++) {
    voice(drums, at(bar, beat), 0.3, 0.8, 0, kickGen());
    voice(drums, at(bar, beat + 0.5), 0.08, 0.18, 0.15, noiseHit([biquad('hp', 7500), biquad('hp', 7500)], 0.012));
    if (beat % 2) voice(drums, at(bar, beat), 0.2, 0.6, 0, noiseHit([biquad('bp', 1500, 0.9)], 0.035));
  }
  const chord = CHORDS[Math.floor((bar - 1) / 2) % 4];
  const tones = [...chord, chord[0] + 12];
  for (let s = 0; s < 16; s++) {
    const osc = saw(hz(tones[s % 4] + 24), 0), lp = biquad('lp', 4500);
    voice(arp, at(bar, s / 4), BEAT / 4, 0.12, s % 2 ? 0.45 : -0.45, (t) => lp(osc()) * Math.exp(-t / 0.09));
  }
}

// bass: chord roots F2, Db2, Ab2, Eb2, mono; bars 1-40 only
const bass = bus();
const ROOTS = [41, 37, 44, 39];
function bassNote(bar, beat, len, gain, midi, ducked, release) {
  const lp = biquad('lp', 600);
  voice(bass, at(bar, beat), len, gain, 0, (t) => {
    const s = Math.sin(2 * Math.PI * hz(midi) * t);
    const v = lp(0.8 * s + 0.2 * (2 / Math.PI) * Math.asin(s));
    // -6 dB for 80 ms under the kick, then 20 ms back up
    return ducked ? v * Math.min(1, 0.5 + 0.5 * Math.max(0, t - 0.08) / 0.02) : v;
  }, 0.005, release);
}
for (let bar = 1; bar <= 15; bar += 2) bassNote(bar, 0, 2 * BAR, 0.14, ROOTS[((bar - 1) / 2) % 4], false, 0.02);
for (let bar = 17; bar <= 40; bar++) {
  const root = ROOTS[Math.floor((bar - 1) / 2) % 4];
  for (let e = 0; e < 8; e++) {
    bassNote(bar, e / 2, BEAT / 2, 0.17, e === 7 && bar % 4 === 0 ? root + 12 : root, e % 2 === 0, 0.01);
  }
}

// drums and arp stop dead on bar 41: nothing is scheduled past it (last tails are cut with the 5 ms release)
const mix = bus();
for (let ch = 0; ch < 2; ch++) {
  const lp1 = biquad('lp', 900), lp2 = biquad('lp', 900);
  let cutoff = 900;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    cutoff += ((t >= B_START && t < C_START ? 3200 : 900) - cutoff) * 0.002; // ~11 ms glide
    if (i % 32 === 0) { lp1.set(cutoff); lp2.set(cutoff); }
    const fade = t < FADE_START ? 1 : ((DUR - t) / (DUR - FADE_START)) ** 2;
    const edge = Math.min(1, t / 0.005, (N - 1 - i) / SR / 0.005);
    const drum = t < C_START ? drums[ch][i] * Math.min(1, (C_START - t) / 0.005) : 0;
    mix[ch][i] = (lp2(lp1(pad[ch][i])) * fade + arp[ch][i] + bass[ch][i] + drum) * edge;
  }
}

let peak = 0;
for (const ch of mix) for (const v of ch) peak = Math.max(peak, Math.abs(v));
const gain = 10 ** (-3 / 20) / peak;
peak = 0;
for (const ch of mix) for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs((ch[i] *= gain)));
assert(peak <= 1.0, `clipping: peak ${peak}`);

const wav = Buffer.alloc(44 + N * 4);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + N * 4, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); // PCM
wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(SR, 24);
wav.writeUInt32LE(SR * 4, 28);
wav.writeUInt16LE(4, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  wav.writeInt16LE(Math.round(mix[0][i] * 32767), 44 + i * 4);
  wav.writeInt16LE(Math.round(mix[1][i] * 32767), 46 + i * 4);
}

const tmp = join(tmpdir(), `grades-demo-${process.pid}.wav`);
const mp3 = fileURLToPath(new URL('../public/demo.mp3', import.meta.url));
try {
  writeFileSync(tmp, wav);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', tmp, '-b:a', '128k', mp3]);
} finally {
  rmSync(tmp, { force: true });
}
console.log(`peak ${peak.toFixed(4)} (${(20 * Math.log10(peak)).toFixed(2)} dBFS)`);
console.log(`duration ${DUR.toFixed(3)} s, ${statSync(mp3).size} bytes: ${mp3}`);
