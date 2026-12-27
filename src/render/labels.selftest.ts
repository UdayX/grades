import assert from "node:assert/strict";
import {
  barRange,
  voice,
  dynamics,
  layoutLabels,
  register,
  temper,
  texture,
  timecode,
  titleLines,
  type Meta,
} from "./labels.ts";
import { composeScroll } from "./composition.ts";
import { palette } from "./palette.ts";
import { emptyFrame, type Frame } from "../audio/engine.ts";
import { defaultParams } from "../state.ts";
import type { CellFeatures } from "../audio/sections.ts";

const frame = (o: Partial<Frame> = {}): Frame => ({ ...emptyFrame(), level: 0.6, silent: false, ...o });
const meta: Meta = {
  title: "Night Drive",
  bpm: 124,
  duration: 180,
  barSeconds: 1.935,
  beatsPerBar: 4,
  section: 1,
  sections: 3,
};

// --- every word is a measurement, not a guess. The old vocabulary named
//     instruments from whichever octave band was loudest, which called a
//     mid-heavy bar VOCALS whether or not anyone was singing. ---
{
  assert.equal(dynamics(0.02), "HUSHED");
  assert.equal(dynamics(0.5), "STEADY");
  assert.equal(dynamics(0.95), "PEAK");

  assert.equal(register(0.05), "DEEP");
  assert.equal(register(0.5), "MID");
  assert.equal(register(0.95), "AIR");

  assert.equal(texture(0.05), "TONAL");
  assert.equal(texture(0.9), "NOISE");

  assert.equal(temper(0.8), "WARM");
  assert.equal(temper(0), "EVEN");
  assert.equal(temper(-0.8), "COOL");

  // Monotonic: louder never reads quieter.
  const order = ["HUSHED", "SOFT", "STEADY", "FULL", "PEAK"];
  let last = -1;
  for (let v = 0; v <= 1; v += 0.02) {
    const i = order.indexOf(dynamics(v));
    assert.ok(i >= last, `dynamics went backwards at ${v.toFixed(2)}`);
    last = i;
  }
}

// --- bar numbers are the bars the cell actually covers, counting from one ---
{
  const m = { ...meta, duration: 100, barSeconds: 2 };
  assert.equal(barRange(0, 0.08, m), "BARS 1–4");
  assert.equal(barRange(0.08, 0.16, m), "BARS 5–8");
  // A cell inside one bar says so in the singular.
  assert.equal(barRange(0, 0.015, m), "BAR 1");
  // No tempo, no bar numbers — rather than inventing them.
  assert.equal(barRange(0, 0.5, { ...m, barSeconds: 0 }), null);
  assert.equal(barRange(0, 0.5, { ...m, duration: 0 }), null);
}

// --- timecode, and the edges ---
{
  assert.equal(timecode(0), "0:00");
  assert.equal(timecode(62), "1:02");
  assert.equal(timecode(599), "9:59");
  assert.equal(timecode(-5), "0:00");
  assert.equal(timecode(NaN), "0:00");
}

// --- titles become short upper-case lines ---
{
  assert.deepEqual(titleLines("Night Drive"), ["NIGHT", "DRIVE"]);
  assert.deepEqual(titleLines("a-b_c d e", 3), ["A", "B", "C"]);
  assert.deepEqual(titleLines("   "), []);
}

// --- a block says something true about ITS OWN cell ---
{
  const P = defaultParams();
  const f = frame();
  const bands = composeScroll(palette(f, P.palette, 0), f, P, 3, 0, 1, 0, 1);

  // Give every band a known character so the words can be checked.
  const loud: CellFeatures = { level: 0.95, brightness: 0.9, warmth: -0.8, flatness: 0.05, onset: 0.5, sub: 0.05, air: 0.4, key: "", root: "" };
  for (const b of bands) b.features = loud;

  const blocks = layoutLabels(bands, meta, 1, P.seed);
  assert.ok(blocks.length > 0, "expected some blocks");

  for (const b of blocks) {
    assert.ok(b.lines.length > 0 && b.lines.every((l) => l.length > 0), "an empty line");
    for (const l of b.lines) assert.equal(l, l.toUpperCase(), `"${l}" is not set in capitals`);

    // Anything describing the sound must match the sound we handed it.
    for (const l of b.lines) {
      if (["HUSHED", "SOFT", "STEADY", "FULL", "PEAK"].includes(l.split(" · ")[0])) {
        assert.ok(l.startsWith("PEAK"), `a peak-level cell said "${l}"`);
      }
      if (["DEEP", "LOW", "MID", "BRIGHT", "AIR"].includes(l)) assert.equal(l, "AIR");
      if (["TONAL", "VOICED", "GRAINY", "NOISE"].includes(l)) assert.equal(l, "TONAL");
      if (["WARM", "EVEN", "COOL"].includes(l)) assert.equal(l, "COOL");
    }
  }
}

// --- density controls how much of the frame is type, and 0 means none ---
{
  const P = defaultParams();
  const f = frame();
  const bands = composeScroll(palette(f, P.palette, 0), f, P, 4, 0, 1, 0, 1);

  assert.equal(layoutLabels(bands, meta, 0, P.seed).length, 0);
  const few = layoutLabels(bands, meta, 0.2, P.seed).length;
  const many = layoutLabels(bands, meta, 1, P.seed).length;
  assert.ok(many > few, `density should add blocks: ${few} then ${many}`);
  assert.ok(many <= bands.length, "never more blocks than cells");
}

// --- two cells never say the same thing at once ---
{
  const P = defaultParams();
  const f = frame();
  const bands = composeScroll(palette(f, P.palette, 0), f, P, 7, 0, 1, 0, 1);
  const even: CellFeatures = { level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.3, onset: 0.3, sub: 0.2, air: 0.2, key: "", root: "" };
  for (const b of bands) b.features = even;

  const blocks = layoutLabels(bands, meta, 1, P.seed, new Map());
  const said = blocks.map((b) => b.lines.join(" "));
  assert.equal(new Set(said).size, said.length, `two cells said the same thing: ${said.join(" | ")}`);
}

// --- a cell keeps what it said while it is on screen, and lets go after ---
{
  const P = defaultParams();
  const f = frame();
  const memo = new Map<number, string[]>();
  const at = (phase: number) =>
    layoutLabels(composeScroll(palette(f, P.palette, 0), f, P, phase, 0, 1, 0, 1), meta, 0.6, P.seed, memo);

  const first = at(8);
  const later = at(8.2);
  for (const b of later) {
    const was = first.find((x) => x.k === b.k);
    if (was) assert.deepEqual(b.lines, was.lines, `cell ${b.k} rewrote itself`);
  }

  for (let phase = 9; phase < 60; phase += 1) at(phase);
  assert.ok(memo.size <= 24, `word memory leaked: ${memo.size} entries`);
}

// --- no tempo: it says what it can and drops the bar numbers ---
{
  const P = defaultParams();
  const f = frame();
  const bands = composeScroll(palette(f, P.palette, 0), f, P, 2, 0, 1, 0, 1);
  const blocks = layoutLabels(bands, { ...meta, barSeconds: 0 }, 1, P.seed);
  for (const b of blocks) {
    for (const l of b.lines) assert.ok(!l.startsWith("BAR"), `invented bar numbers with no tempo: "${l}"`);
  }
}

// --- naming what is sounding: only where the signal supports it ---
{
  const base = { warmth: 0, key: "", root: "" };

  // A transient well above the track's own average, with its weight in the
  // lowest octave, is a kick. 0.5 would be an average cell and name nothing.
  assert.equal(
    voice({ ...base, level: 0.9, brightness: 0.2, flatness: 0.3, onset: 0.8, sub: 0.75, air: 0.05 }),
    "KICK",
  );

  // In the highest, with the noise to match, it is a hat.
  assert.equal(
    voice({ ...base, level: 0.6, brightness: 0.9, flatness: 0.8, onset: 0.7, sub: 0.02, air: 0.75 }),
    "HATS",
  );

  // Pitched material gets its key named rather than its instrument guessed.
  assert.equal(
    voice({ ...base, key: "F# MINOR", level: 0.5, brightness: 0.5, flatness: 0.1, onset: 0.1, sub: 0.2, air: 0.1 }),
    "F# MINOR",
  );

  // A root where a whole key will not resolve.
  assert.equal(
    voice({ ...base, root: "A", level: 0.5, brightness: 0.5, flatness: 0.2, onset: 0.1, sub: 0.2, air: 0.1 }),
    "ROOT A",
  );

  // And nothing at all when nothing is supported — the caller then falls
  // back to the measured words rather than inventing a label.
  assert.equal(
    voice({ ...base, level: 0.4, brightness: 0.5, flatness: 0.5, onset: 0.1, sub: 0.15, air: 0.15 }),
    "",
  );

  // A noisy wash is never called an instrument by name.
  const wash = voice({ ...base, level: 0.5, brightness: 0.6, flatness: 0.95, onset: 0.2, sub: 0.1, air: 0.3 });
  assert.ok(wash === "" || wash === "PERCUSSION", `a wash was named "${wash}"`);
}

// --- a key only reaches a block when the detector was confident. The cell
//     carries an empty string otherwise, and nothing invents one. ---
{
  const P = defaultParams();
  const f = frame();
  const bands = composeScroll(palette(f, P.palette, 0), f, P, 5, 0, 1, 0, 1);
  const unsure: CellFeatures = {
    level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.5, onset: 0.2,
    sub: 0.2, air: 0.2, key: "", root: "",
  };
  for (const b of bands) b.features = unsure;

  for (const block of layoutLabels(bands, meta, 1, P.seed)) {
    for (const l of block.lines) {
      assert.ok(!/ (MAJOR|MINOR)$/.test(l), `invented a key: "${l}"`);
      assert.ok(!l.startsWith("ROOT "), `invented a root: "${l}"`);
    }
  }
}

// --- a sliding window says when it really was ---
//     A live input is shown as the last couple of minutes, so its zero moves
//     forward as the window slides. Without the offset a cell would say 0:21
//     twelve minutes into a set, and its bar number would count backwards.
{
  const m = { ...meta, duration: 120, barSeconds: 2, timeOffset: 700 };
  // Bar one of the window is bar 351 of the set: 700s at 2s a bar is 350.
  assert.equal(barRange(0, 0.015, m), "BAR 351");
  assert.equal(barRange(0.5, 0.52, m), "BARS 381\u2013382");

  const P = defaultParams();
  const bands = composeScroll(palette(frame(), P.palette, 0), frame(), P, 3, 0, 1, 0, 1);
  const even: CellFeatures = { level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.3,
    onset: 0.3, sub: 0.2, air: 0.2, key: "", root: "" };
  for (const b of bands) b.features = even;

  // Nothing may claim a time inside the window's own first two minutes.
  for (const block of layoutLabels(bands, m, 1, P.seed)) {
    for (const l of block.lines) {
      const clock = l.match(/^(\d+):(\d\d)/);
      if (!clock) continue;
      const seconds = Number(clock[1]) * 60 + Number(clock[2]);
      assert.ok(seconds >= 700, `a cell 700s into a set said "${l}"`);
    }
  }
}

// --- a file starts at its own beginning, and says so ---
{
  const m = { ...meta, duration: 100, barSeconds: 2 };
  assert.equal(barRange(0, 0.015, m), "BAR 1");
  assert.equal(barRange(0, 0.015, { ...m, timeOffset: 0 }), "BAR 1");
}

console.log("labels.selftest: ok");
