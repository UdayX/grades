import assert from "node:assert/strict";
import { buildJourney, journeyWidth, readJourney, momentToFrame } from "./journey.ts";
import { defaultPalette } from "./palette.ts";
import type { TrackAnalysis, Moment } from "../audio/offline.ts";
import { meanMoment } from "../audio/sections.ts";

const P = defaultPalette();
const moment = (o: Partial<Moment>): Moment => ({
  t: 0, level: 0.5, warmth: 0, brightness: 0.5, flatness: 0.3, onset: 0,
  chroma: new Float32Array(12),
  bands: { sub: 0.1, low: 0.1, mid: 0.1, high: 0.1, air: 0.1 }, ...o,
});

/** A track that starts warm and quiet and ends cold and loud. */
const track = (n = 400): TrackAnalysis => ({
  duration: 180, bpm: 120, bpmConfidence: 0.8, peakLevel: 1,
  sections: [{ index: 0, start: 0, end: 180, novelty: 0, share: 1, mean: meanMoment([], 0, 180) }],
  boundaries: { bounds: [0, 180], novelties: [0] },
  moments: Array.from({ length: n }, (_, i) => {
    const u = i / (n - 1);
    return moment({ t: u * 180, level: 0.2 + 0.7 * u, warmth: 1 - 2 * u, brightness: 0.2 + 0.6 * u });
  }),
});

// --- shape: two rows of RGBA, colour then onset ---
{
  const d = buildJourney(track(), P, 512);
  assert.equal(d.length, 512 * 2 * 4);
  assert.equal(journeyWidth(d), 512);
}

// --- alpha is pinned opaque everywhere. Data must never live in the alpha
//     channel: a texture uploaded through p5 is premultiplied by it, which
//     turned every column without a transient black. ---
{
  const d = buildJourney(track(), P, 256);
  for (let i = 3; i < d.length; i += 4) {
    assert.equal(d[i], 255, `alpha at byte ${i} is ${d[i]}, not opaque`);
  }
}

// --- the arc of the track is visible across the poster ---
{
  const d = buildJourney(track(), { ...P, drift: 0 }, 512);
  const start = readJourney(d, 4);
  const end = readJourney(d, 507);

  const dist = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
  assert.ok(dist(start.h, P.hueWarm) < 50, `opens warm, got ${start.h.toFixed(0)}°`);
  assert.ok(dist(end.h, P.hueCool) < 50, `closes cold, got ${end.h.toFixed(0)}°`);
  assert.ok(end.l > start.l + 0.2, "and gets lighter as it gets louder");
}

// --- every column is a real colour: no black holes, no grey ---
{
  const d = buildJourney(track(), P, 512);
  for (let i = 0; i < 512; i++) {
    const c = readJourney(d, i);
    assert.ok(c.l > 0.05 && c.l < 0.98, `column ${i} lightness ${c.l}`);
    assert.ok(c.c > 0.005, `column ${i} went grey`);
  }
}

// --- onsets survive into the poster, and silence does not invent them ---
{
  const n = 200;
  const beats = Array.from({ length: n }, (_, i) =>
    moment({ t: i * 0.1, onset: i % 20 === 0 ? 1 : 0.01, bands: { sub: 0.5, low: 0.2, mid: 0.1, high: 0.3, air: 0.1 } }),
  );
  const d = buildJourney({ ...track(), moments: beats }, P, 200);
  let hits = 0;
  for (let i = 0; i < 200; i++) if (readJourney(d, i).onset > 0.5) hits++;
  assert.ok(hits >= 8 && hits <= 14, `expected ~10 onset columns, got ${hits}`);

  const flat = buildJourney(
    { ...track(), moments: Array.from({ length: 50 }, () => moment({ onset: 0 })) }, P, 50,
  );
  for (let i = 0; i < 50; i++) assert.equal(readJourney(flat, i).onset, 0);
}

// --- bucketing keeps transients: a single hit in a 400-moment track must not
//     be averaged out of existence when squeezed into 64 columns ---
{
  const ms = Array.from({ length: 400 }, (_, i) => moment({ t: i * 0.1, onset: i === 200 ? 1 : 0 }));
  const d = buildJourney({ ...track(), moments: ms }, P, 64);
  let max = 0;
  for (let i = 0; i < 64; i++) max = Math.max(max, readJourney(d, i).onset);
  assert.equal(max, 255 / 255, "the one hit survived downsampling");
}

// --- empty track does not throw ---
{
  const d = buildJourney(
    { duration: 0, bpm: 0, bpmConfidence: 0, peakLevel: 0, moments: [],
      sections: [{ index: 0, start: 0, end: 0, novelty: 0, share: 1, mean: meanMoment([], 0, 0) }],
      boundaries: { bounds: [0, 0], novelties: [0] } }, P, 32,
  );
  assert.equal(d.length, 32 * 2 * 4);
}

// --- a moment carrying a loud low hit reads as a kick, not a clap ---
{
  const f = momentToFrame(
    moment({ onset: 1, bands: { sub: 0.9, low: 0.3, mid: 0.1, high: 0.01, air: 0.01 } }), 1,
  );
  assert.ok(f.kick > f.clap * 3, `low transient should be a kick (${f.kick} vs ${f.clap})`);
}

console.log("journey.selftest: ok");
