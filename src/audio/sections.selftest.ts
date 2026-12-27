import assert from "node:assert/strict";
import {
  buildSections,
  cellFeatures,
  cellGroups,
  cellGroupsForTrack,
  detectSections,
  findBoundaries,
  meanMoment,
  sectionAt,
  noveltyCurve,
  snapToBars,
  type Section,
} from "./sections.ts";
import type { Moment } from "./offline.ts";

const HOP_T = 1024 / 44100; // the analysis hop, about 43 per second

type Kind = { warmth: number; brightness: number; flatness: number; level: number;
              bands: Moment["bands"]; chroma?: Float32Array };

const QUIET_WARM: Kind = {
  warmth: 0.8, brightness: 0.2, flatness: 0.1, level: 0.25,
  bands: { sub: 0.5, low: 0.4, mid: 0.15, high: 0.03, air: 0.01 },
};
const LOUD_BRIGHT: Kind = {
  warmth: -0.7, brightness: 0.85, flatness: 0.5, level: 0.95,
  bands: { sub: 0.05, low: 0.1, mid: 0.3, high: 0.6, air: 0.7 },
};
const MID_TONAL: Kind = {
  warmth: 0.1, brightness: 0.5, flatness: 0.05, level: 0.6,
  bands: { sub: 0.1, low: 0.3, mid: 0.7, high: 0.2, air: 0.05 },
};

/** Build a timeline from a list of [kind, seconds] stretches. */
function track(parts: [Kind, number][]): { moments: Moment[]; duration: number } {
  const moments: Moment[] = [];
  let t = 0;
  for (const [kind, seconds] of parts) {
    for (let i = 0; i < seconds / HOP_T; i++) {
      moments.push({
        t,
        chroma: kind.chroma ?? new Float32Array(12),
        level: kind.level,
        warmth: kind.warmth,
        brightness: kind.brightness,
        flatness: kind.flatness,
        onset: 0,
        bands: kind.bands,
      });
      t += HOP_T;
    }
  }
  return { moments, duration: t };
}

// --- a track that plainly changes twice is found to change twice, near the
//     right places ---
{
  const { moments, duration } = track([[QUIET_WARM, 40], [LOUD_BRIGHT, 40], [MID_TONAL, 40]]);
  const s = detectSections(moments, duration);

  assert.equal(s.length, 3, `expected 3 sections, got ${s.length}`);
  assert.ok(Math.abs(s[1].start - 40) < 5, `first change at ${s[1].start.toFixed(1)}s, expected ~40`);
  assert.ok(Math.abs(s[2].start - 80) < 5, `second change at ${s[2].start.toFixed(1)}s, expected ~80`);
}

// --- sections tile the track: no gaps, no overlaps, in order ---
{
  const { moments, duration } = track([[QUIET_WARM, 30], [LOUD_BRIGHT, 30], [MID_TONAL, 30]]);
  const s = detectSections(moments, duration);
  assert.equal(s[0].start, 0);
  assert.equal(s[s.length - 1].end, duration);
  for (let i = 1; i < s.length; i++) {
    assert.equal(s[i].start, s[i - 1].end, "sections must tile the track");
    assert.equal(s[i].index, i, "indices run in order");
    assert.ok(s[i].end > s[i].start, "a section with no length");
  }
}

// --- a track that never changes has exactly one section. Inventing boundaries
//     in a steady piece would make the visual lie about the music. ---
{
  const { moments, duration } = track([[MID_TONAL, 120]]);
  const s = detectSections(moments, duration);
  assert.equal(s.length, 1, `a steady track should be one section, got ${s.length}`);
  assert.equal(s[0].start, 0);
  assert.equal(s[0].end, duration);
}

// --- no section is shorter than the minimum: a flurry of small changes must
//     not shred the track into strobing fragments ---
{
  const parts: [Kind, number][] = [];
  for (let i = 0; i < 24; i++) parts.push([i % 2 ? LOUD_BRIGHT : QUIET_WARM, 3]);
  const { moments, duration } = track(parts);
  for (const s of detectSections(moments, duration)) {
    assert.ok(s.end - s.start >= 7.5, `a ${(s.end - s.start).toFixed(1)}s section slipped through`);
  }
}

// --- a short track is one section rather than an error ---
{
  for (const seconds of [0.5, 4, 12]) {
    const { moments, duration } = track([[MID_TONAL, seconds]]);
    const s = detectSections(moments, duration);
    assert.ok(s.length >= 1, "always at least one section");
    assert.equal(s[0].end, duration);
  }
  assert.deepEqual(detectSections([], 0).length, 1, "an empty track still has one section");
}

// --- novelty actually peaks at the change, not somewhere else ---
{
  const duration = 120;
  const buckets = Math.round(duration / 0.5);
  const n = noveltyCurve(
    Array.from({ length: buckets }, (_, i) => {
      const k = i / buckets < 0.5 ? QUIET_WARM : LOUD_BRIGHT;
      const b = k.bands;
      const tot = b.sub + b.low + b.mid + b.high + b.air;
      return [k.warmth * 0.5 + 0.5, k.brightness, k.flatness, k.level,
              b.sub / tot, b.low / tot, b.mid / tot, b.high / tot, b.air / tot];
    }),
  );
  let best = 0;
  for (let i = 0; i < n.length; i++) if (n[i] > n[best]) best = i;
  const at = (best / n.length) * duration;
  assert.ok(Math.abs(at - 60) < 6, `novelty peaked at ${at.toFixed(1)}s, expected ~60`);
}

// --- sectionAt maps a time to its section, including the edges ---
{
  const stub = (index: number, start: number, end: number): Section => ({
    index, start, end, novelty: 0, share: (end - start) / 40,
    mean: meanMoment([], start, end),
  });
  const s = [stub(0, 0, 10), stub(1, 10, 25), stub(2, 25, 40)];
  assert.equal(sectionAt(s, 0), 0);
  assert.equal(sectionAt(s, 9.99), 0);
  assert.equal(sectionAt(s, 10), 1);
  assert.equal(sectionAt(s, 24), 1);
  assert.equal(sectionAt(s, 39), 2);
  assert.equal(sectionAt(s, 1000), 2, "past the end stays in the last section");
  assert.equal(sectionAt(s, -5), 0, "before the start stays in the first");
}

// --- each section carries its own character and its share of the running
//     time, which is what the score layout sizes its bands by ---
{
  const { moments, duration } = track([[QUIET_WARM, 40], [LOUD_BRIGHT, 40], [MID_TONAL, 40]]);
  const s = detectSections(moments, duration);

  const total = s.reduce((a, x) => a + x.share, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `shares must sum to 1, got ${total}`);
  for (const sec of s) {
    assert.ok(Math.abs(sec.share - (sec.end - sec.start) / duration) < 1e-9, "share matches length");
  }

  // The means have to actually tell the sections apart, or every band in the
  // score would come out the same colour.
  assert.ok(s[0].mean.warmth > 0.4, `first section should read warm, got ${s[0].mean.warmth.toFixed(2)}`);
  assert.ok(s[1].mean.warmth < -0.2, `second should read cold, got ${s[1].mean.warmth.toFixed(2)}`);
  assert.ok(s[1].mean.brightness > s[0].mean.brightness + 0.3, "and far brighter");
  assert.ok(s[1].mean.level > s[0].mean.level + 0.3, "and louder");
}

// --- a mean over nothing is a usable value, not NaN ---
{
  const m = meanMoment([], 0, 10);
  for (const v of [m.level, m.warmth, m.brightness, m.flatness]) assert.ok(Number.isFinite(v));
}

// --- boundaries land on bar lines, because everything downstream — a cell
//     four bars long, a grid whose areas are whole bars — is only honest if
//     the sections they divide start on one ---
{
  const bar = 2; // seconds
  const snapped = snapToBars([0, 24.4, 50.9, 80], bar, 80);
  assert.deepEqual(snapped, [0, 24, 50, 80]);

  // The ends are never moved.
  assert.equal(snapped[0], 0);
  assert.equal(snapped[snapped.length - 1], 80);

  // No tempo, no snapping.
  const raw = [0, 24.4, 50.9, 80];
  assert.deepEqual(snapToBars(raw, 0, 80), raw);
  assert.deepEqual(snapToBars([0, 80], bar, 80), [0, 80], "nothing to snap");

  // A snap that would make a section too short is refused, and a boundary
  // that collides with its neighbour is dropped rather than reordered.
  const tight = snapToBars([0, 30, 31.5, 60], 2, 60);
  for (let i = 1; i < tight.length; i++) {
    assert.ok(tight[i] > tight[i - 1], "boundaries must stay in order");
  }
  assert.ok(tight.length <= 4);
}

// --- end to end: with a tempo the detected boundaries sit on bars ---
{
  const bpm = 120;
  const barSeconds = (60 / bpm) * 4; // 2s
  const { moments, duration } = track([[QUIET_WARM, 40], [LOUD_BRIGHT, 40], [MID_TONAL, 40]]);
  const s = detectSections(moments, duration, barSeconds);

  for (const sec of s.slice(1)) {
    const bars = sec.start / barSeconds;
    assert.ok(
      Math.abs(bars - Math.round(bars)) < 1e-6,
      `section starts at ${sec.start.toFixed(2)}s, which is ${bars.toFixed(2)} bars`,
    );
  }
  // And it is still the same structure, not a different one.
  assert.equal(s.length, 3);
  assert.ok(Math.abs(s[1].start - 40) < 5 && Math.abs(s[2].start - 80) < 5);
}

// --- the meter can change without redoing the search. Nothing here can tell
//     6/8 from 3/4, so how many beats make a bar is a setting, not a
//     detection — and changing it must only move the snapping. ---
{
  const { moments, duration } = track([[QUIET_WARM, 40], [LOUD_BRIGHT, 40], [MID_TONAL, 40]]);
  const found = findBoundaries(moments, duration);

  const beat = 0.5; // 120 BPM
  for (const beatsPerBar of [3, 4, 5, 7]) {
    const bar = beat * beatsPerBar;
    const s = buildSections(moments, duration, found, bar);

    // Same structure, whatever the meter.
    assert.equal(s.length, found.bounds.length - 1, `${beatsPerBar}/4 changed the structure`);

    for (const sec of s.slice(1)) {
      const bars = sec.start / bar;
      assert.ok(
        Math.abs(bars - Math.round(bars)) < 1e-6,
        `at ${beatsPerBar}/4, a section starts at ${bars.toFixed(2)} bars`,
      );
    }

    // And the sections still tile the track.
    assert.equal(s[0].start, 0);
    assert.equal(s[s.length - 1].end, duration);
    for (let i = 1; i < s.length; i++) assert.equal(s[i].start, s[i - 1].end);
  }

  // A waltz and a common-time reading of the same track put the boundaries in
  // genuinely different places, which is the whole point of the control.
  const three = buildSections(moments, duration, found, beat * 3);
  const four = buildSections(moments, duration, found, beat * 4);
  assert.notDeepEqual(
    three.map((x) => x.start),
    four.map((x) => x.start),
    "3/4 and 4/4 should not snap to the same grid",
  );
}

// --- building from boundaries matches finding and building in one go ---
{
  const { moments, duration } = track([[QUIET_WARM, 40], [LOUD_BRIGHT, 40], [MID_TONAL, 40]]);
  const split = buildSections(moments, duration, findBoundaries(moments, duration), 2);
  const once = detectSections(moments, duration, 2);
  assert.deepEqual(split.map((x) => [x.start, x.end]), once.map((x) => [x.start, x.end]));
}

// --- HOW MANY CELLS IS THE MUSIC'S CALL. A section that keeps turning over
//     gets cut often; a sustained one stays whole. Neither number is
//     written down anywhere. ---
{
  const barSeconds = 2;
  const still = track([[MID_TONAL, 64]]);
  const busy = track([
    [QUIET_WARM, 8], [LOUD_BRIGHT, 8], [MID_TONAL, 8], [LOUD_BRIGHT, 8],
    [QUIET_WARM, 8], [MID_TONAL, 8], [LOUD_BRIGHT, 8], [QUIET_WARM, 8],
  ]);

  const a = cellGroups(still.moments, 0, still.duration, barSeconds, 0.55);
  const b = cellGroups(busy.moments, 0, busy.duration, barSeconds, 0.55);

  assert.equal(a.groups.length, 1, `a sustained passage should stay whole, got ${a.groups.length}`);
  assert.ok(b.groups.length >= 4, `a passage that keeps turning over should be cut, got ${b.groups.length}`);

  // The cuts land WHERE IT CHANGES. Build a stretch that changes at uneven
  // times and check the boundaries follow it, rather than asserting the cuts
  // are uneven — music that changes evenly should be cut evenly.
  const uneven = track([[QUIET_WARM, 6], [LOUD_BRIGHT, 14], [QUIET_WARM, 4], [MID_TONAL, 16]]);
  const cut = cellGroups(uneven.moments, 0, uneven.duration, 2, 0.8);
  const edges: number[] = [];
  let at = 0;
  for (const g of cut.groups.slice(0, -1)) {
    at += g;
    edges.push(at * 2); // bars back to seconds
  }
  for (const want of [6, 20, 24]) {
    assert.ok(
      edges.some((e) => Math.abs(e - want) <= 2),
      `nothing cut near ${want}s, cuts at ${edges.map((e) => e.toFixed(0)).join(", ")}`,
    );
  }

  // Whatever happens, the cells still account for every bar.
  for (const g of [a, b]) {
    const bars = g.groups.reduce((x, y) => x + y, 0);
    assert.ok(g.groups.every((x) => x >= 1), "a cell with no bars in it");
    assert.ok(bars > 0, "the cells lost the section");
  }
}

// --- detail moves the bar a change has to clear, and nothing else.
//     Tested on music that drifts rather than switches: with three stark
//     changes the dial should NOT be able to invent or remove them, and it
//     is the marginal ones it is for. ---
{
  const barSeconds = 2;
  const steps: [Kind, number][] = [];
  for (let i = 0; i < 16; i++) {
    const u = i / 15;
    steps.push([{
      warmth: 0.8 - 1.5 * u,
      brightness: 0.2 + 0.6 * u,
      flatness: 0.1 + 0.3 * u,
      level: 0.3 + 0.5 * u,
      bands: { sub: 0.5 - 0.4 * u, low: 0.4, mid: 0.2 + 0.2 * u, high: 0.05 + 0.5 * u, air: 0.02 + 0.6 * u },
    }, 4]);
  }
  const t = track(steps);
  const at = (detail: number) => cellGroups(t.moments, 0, t.duration, barSeconds, detail, 24).groups.length;

  assert.ok(at(1) >= at(0.5), "more detail cannot mean fewer cells");
  assert.ok(at(0.5) >= at(0), "and less cannot mean more");
  assert.ok(at(1) > at(0), `the dial should do something on drifting music: ${at(0)} to ${at(1)}`);
}

// --- but it cannot argue with music that plainly changes ---
//
// The dial decides how much else gets cut, never whether a real change does.
// It used to assert that the count was identical at both ends, which only
// held while the dial stopped at the mean; now the top of the range cuts
// every bar that differs at all, so what has to hold is that the three stark
// boundaries are cut at every setting.
{
  const t = track([[QUIET_WARM, 16], [LOUD_BRIGHT, 16], [MID_TONAL, 16], [LOUD_BRIGHT, 16]]);
  const cutsAt = (detail: number) => {
    const g = cellGroups(t.moments, 0, t.duration, 2, detail).groups;
    const at: number[] = [];
    let run = 0;
    for (const n of g.slice(0, -1)) { run += n; at.push(run); }
    return at;
  };
  for (const detail of [0, 0.5, 1]) {
    const at = cutsAt(detail);
    for (const bar of [8, 16, 24]) {
      assert.ok(at.includes(bar), `detail ${detail} missed the change at bar ${bar}: cuts at ${at.join(",")}`);
    }
  }
  assert.ok(cutsAt(1).length >= cutsAt(0).length, "more detail cannot mean fewer cells");
}

// --- the whole track fits the budget, and the weakest cuts give way first ---
{
  const barSeconds = 1;
  const parts: [typeof MID_TONAL, number][] = [];
  for (let i = 0; i < 10; i++) parts.push([i % 2 ? LOUD_BRIGHT : QUIET_WARM, 12]);
  const t = track(parts);
  const secs = detectSections(t.moments, t.duration, barSeconds);

  for (const budget of [4, 8, 16, 24]) {
    const groups = cellGroupsForTrack(t.moments, secs, barSeconds, 1, budget);
    const total = groups.reduce((a, g) => a + g.length, 0);
    // One cell per section is the floor: a track with more sections than
    // slots cannot be squeezed below that here, and the layout trims the rest.
    const floor = secs.length;
    assert.ok(
      total <= Math.max(budget, floor),
      `budget ${budget} overrun by ${total} (floor ${floor})`,
    );
    assert.equal(groups.length, secs.length, "every section still gets its cells");
    assert.ok(groups.every((g) => g.length >= 1), "a section lost all its cells");
    // No bars vanish in the folding.
    groups.forEach((g, i) => {
      const bars = Math.max(1, Math.round((secs[i].end - secs[i].start) / barSeconds));
      assert.equal(g.reduce((a, b) => a + b, 0), bars, `section ${i} lost bars at budget ${budget}`);
    });
  }
}

// --- a cell knows what it sounds like, and silence does not read as noise ---
{
  const t = track([[QUIET_WARM, 20], [LOUD_BRIGHT, 20]]);
  const warm = cellFeatures(t.moments, 2, 18);
  const bright = cellFeatures(t.moments, 22, 38);

  assert.ok(warm.warmth > 0.4, `the warm stretch should read warm, got ${warm.warmth.toFixed(2)}`);
  assert.ok(bright.warmth < -0.2, `the bright stretch should read cold, got ${bright.warmth.toFixed(2)}`);
  assert.ok(bright.brightness > warm.brightness + 0.3, "and far brighter");
  assert.ok(bright.level > warm.level + 0.3, "and louder");

  for (const v of [warm, bright]) {
    assert.ok(v.level >= 0 && v.level <= 1, "level out of range");
    assert.ok(v.brightness >= 0 && v.brightness <= 1, "brightness out of range");
    assert.ok(v.warmth >= -1 && v.warmth <= 1, "warmth out of range");
    assert.ok(Number.isFinite(v.onset), "onset is not a number");
  }

  // Nothing at all is handled rather than returning NaN.
  const empty = cellFeatures([], 0, 10);
  for (const k of ["level", "brightness", "warmth", "flatness", "onset", "sub", "air"] as const) {
    assert.ok(Number.isFinite(empty[k]), `empty cell gave a NaN for ${k}`);
  }
  // And it names no key rather than guessing one from nothing.
  assert.equal(empty.key, "");
  assert.equal(empty.root, "");
}

// --- a cell is measured against its own track, not against a fixed number ---
//
// The thresholds that name a KICK or a HATS used to be absolute shares, tuned
// against a sparse synthesised file. A dense mix would never reach them and a
// bass-heavy one would always reach them, so the words were about the mix and
// not about the cell. These two tracks are the pair that catches that.
{
  const beat = (sub: number, air: number, onset: number): Moment => ({
    t: 0, level: 0.7, warmth: 0.3, brightness: 0.35, flatness: 0.4, onset,
    chroma: new Float32Array(12),
    bands: { sub, low: 0.3, mid: 0.3, high: 0.1, air },
  });
  const timeline = (parts: [Moment, number][]) => {
    const out: Moment[] = [];
    let t = 0;
    for (const [m, seconds] of parts) {
      for (let i = 0; i < seconds / HOP_T; i++) { out.push({ ...m, t }); t += HOP_T; }
    }
    return out;
  };

  // Bass all the way through, hitting hard all the way through. Nothing here
  // stands out, so no cell should read as a low-end event.
  const even = timeline([[beat(0.9, 0.02, 0.6), 40]]);
  for (const [a, b] of [[2, 18], [22, 38]] as const) {
    const c = cellFeatures(even, a, b);
    assert.ok(Math.abs(c.sub - 0.5) < 0.05, `an average cell of a bass track read ${c.sub.toFixed(2)} low end`);
    assert.ok(Math.abs(c.onset - 0.5) < 0.05, `an average cell read ${c.onset.toFixed(2)} transient weight`);
    assert.ok(!(c.onset > 0.58 && c.sub > 0.6), "a uniform track named a kick somewhere in it");
  }

  // Mid-heavy and quiet, with one stretch that is genuinely the low end
  // arriving. That stretch, and only that stretch, should stand out.
  const uneven = timeline([[beat(0.05, 0.02, 0.05), 30], [beat(1.4, 0.02, 0.9), 10]]);
  const plain = cellFeatures(uneven, 2, 28);
  const hit = cellFeatures(uneven, 31, 39);
  assert.ok(hit.sub > 0.6, `the low stretch read only ${hit.sub.toFixed(2)} low end`);
  assert.ok(hit.onset > 0.58, `the low stretch read only ${hit.onset.toFixed(2)} transient weight`);
  assert.ok(plain.sub < 0.4, `the quiet stretch read ${plain.sub.toFixed(2)} low end`);

  // And the same geometry in the air band, for the other half of the kit.
  const hats = timeline([[beat(0.3, 0.02, 0.05), 30], [beat(0.3, 0.9, 0.9), 10]]);
  assert.ok(cellFeatures(hats, 31, 39).air > 0.6, "a cymbal stretch did not stand out in the air band");
  assert.ok(cellFeatures(hats, 2, 28).air < 0.4, "the stretch without cymbals stood out anyway");
}

console.log("sections.selftest: ok");
