import assert from "node:assert/strict";
import { chroma, detectKey, strongestNote, NOTE_NAMES } from "./key.ts";
import { makeFFT } from "./fft.ts";

const SR = 44100;
const WIN = 4096;
const fft = makeFFT(WIN);

const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** A chord played as sine partials, through the real FFT. */
function spectrumOf(midis: number[], harmonics = 4): Float32Array {
  const block = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) {
    let v = 0;
    for (const m of midis) {
      for (let h = 1; h <= harmonics; h++) {
        v += Math.sin((2 * Math.PI * midiHz(m) * h * i) / SR) / h;
      }
    }
    block[i] = v / midis.length;
  }
  const mag = new Float32Array(WIN / 2);
  fft.magnitudes(block, mag);
  return mag;
}

/** Chroma accumulated over a passage, the way a cell's worth of music is. */
function over(chords: number[][], harmonics = 4): Float32Array {
  const acc = new Float32Array(12);
  for (const c of chords) {
    const one = chroma(spectrumOf(c, harmonics), SR);
    for (let i = 0; i < 12; i++) acc[i] += one[i];
  }
  return acc;
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

/**
 * A passage in a key: its scale, then twice its tonic chord.
 *
 * The scale alone will not do it, and that is not a flaw in the detector: C
 * major and A natural minor contain exactly the same twelve pitch classes.
 * What separates them in real music is which note it keeps landing on, so
 * the fixture has to land somewhere too.
 */
const passage = (root: number, minor: boolean) => [
  ...(minor ? MINOR_SCALE : MAJOR_SCALE).map((d) => [root + d]),
  [root, root + (minor ? 3 : 4), root + 7],
  [root, root + (minor ? 3 : 4), root + 7],
];

// --- a passage in a key names that key ---
{
  const k = detectKey(over(passage(60, false)));
  assert.equal(k.name, "C MAJOR", `a C major passage read as ${k.name}`);
  assert.ok(k.confidence > 0.2, `confidence too low on a clear passage: ${k.confidence.toFixed(2)}`);
}

// --- and a minor one ---
{
  const k = detectKey(over(passage(57, true)));
  assert.equal(k.minor, true, `an A minor passage read as ${k.name}`);
  assert.equal(NOTE_NAMES[k.root], "A", `root read as ${NOTE_NAMES[k.root]}`);
}

// --- transposing the music transposes the answer, all twelve ways ---
{
  for (let t = 0; t < 12; t++) {
    const k = detectKey(over(passage(60 + t, false)));
    assert.equal(
      NOTE_NAMES[k.root],
      NOTE_NAMES[t],
      `a passage in ${NOTE_NAMES[t]} major read as ${k.name}`,
    );
    assert.equal(k.minor, false, `major read as minor in ${NOTE_NAMES[t]}`);
  }
}

// --- a cadence, which is how a key is actually established ---
{
  // I – IV – V – I in C.
  const k = detectKey(over([[60, 64, 67], [65, 69, 72], [67, 71, 74], [60, 64, 67]]));
  assert.equal(k.name, "C MAJOR", `a I-IV-V-I in C read as ${k.name}`);
}

// --- a bare triad is genuinely ambiguous, and says so.
//     C-E-G with its harmonics fits E minor as well as C major: the B is
//     there and the A is not. The algorithm is not wrong about that, so the
//     confidence has to carry it rather than the name pretending. ---
{
  const k = detectKey(chroma(spectrumOf([60, 64, 67]), SR));
  assert.ok(
    k.confidence < 0.35,
    `a bare triad should not be confident, got ${k.name} at ${k.confidence.toFixed(2)}`,
  );
}

// --- noise has a chroma vector too, and it means nothing. The confidence is
//     there to be used, and this is the case it exists for. ---
{
  // Seeded, and twenty of them. With Math.random() this passed most runs and
  // failed some — one block in a handful reads 0.28 — which is not a test,
  // it is a coin toss. What matters is that no block ever clears the gate
  // the pipeline names a key at, and that the typical one is nowhere near.
  let state = 0x2f6e2b1;
  const rnd = () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 374761393) | 0;
    return ((state >>> 8) & 0xffffff) / 0x1000000;
  };
  const mag = new Float32Array(WIN / 2);
  let worst = 0;
  let total = 0;
  for (let n = 0; n < 20; n++) {
    const block = Float32Array.from({ length: WIN }, () => rnd() * 2 - 1);
    fft.magnitudes(block, mag);
    const k = detectKey(chroma(mag, SR));
    assert.ok(k.confidence < 0.3, `noise claimed ${k.name} at ${k.confidence.toFixed(2)}`);
    worst = Math.max(worst, k.confidence);
    total += k.confidence;
  }
  assert.ok(total / 20 < 0.2, `noise averages ${(total / 20).toFixed(2)} confidence (worst ${worst.toFixed(2)})`);
}

// --- silence reports nothing rather than C major ---
{
  const k = detectKey(new Float32Array(12));
  assert.equal(k.name, "");
  assert.equal(k.confidence, 0);
  assert.equal(strongestNote(new Float32Array(12)).note, "");
}

// --- a single held note gives a root even where a key will not resolve ---
{
  const c = chroma(spectrumOf([69], 1), SR); // A4, pure
  const n = strongestNote(c);
  assert.equal(n.note, "A", `a held A read as ${n.note}`);
  assert.ok(n.strength > 0.4, `a pure tone should stand well clear: ${n.strength.toFixed(2)}`);

  // Noise does not.
  const flat = new Float32Array(12).fill(1);
  assert.ok(strongestNote(flat).strength < 0.05, "an even spread has no root");
}

// --- chroma folds octaves together: the same note an octave apart is one class ---
{
  const low = chroma(spectrumOf([48], 1), SR);
  const high = chroma(spectrumOf([72], 1), SR);
  let lowAt = 0;
  let highAt = 0;
  for (let i = 0; i < 12; i++) {
    if (low[i] > low[lowAt]) lowAt = i;
    if (high[i] > high[highAt]) highAt = i;
  }
  assert.equal(lowAt, highAt, "C two octaves apart landed in different classes");
}

console.log("key.selftest: ok");
