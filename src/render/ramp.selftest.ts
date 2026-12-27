import assert from "node:assert/strict";
import { buildRamp, deviate, sampleRamp, sliceRamp, rasterise, rampKey, type Stop } from "./ramp.ts";
import { deltaE, oklchToRgb } from "./color.ts";
import { palette, defaultPalette } from "./palette.ts";
import { emptyFrame } from "../audio/engine.ts";

const fields = palette({ ...emptyFrame(), level: 0.6, silent: false }, defaultPalette());
const opts = (over: Partial<Parameters<typeof buildRamp>[4]> = {}) => ({
  fields, soft: 0.55, cores: 0.3, flash: 0, ...over,
});

// --- the ends are exactly the fields the composition chose, because the
//     seam rule between cells depends on them ---
{
  for (let k = 0; k < 60; k++) {
    const a = fields[k % fields.length];
    const b = fields[(k + 2) % fields.length];
    const r = buildRamp(a, b, k, 7, opts({ cores: 0 }));
    assert.ok(deltaE(r[0].c, a) < 1e-6, `ramp ${k} does not start on its field`);
    assert.ok(deltaE(r[r.length - 1].c, b) < 1e-6, `ramp ${k} does not end on its field`);
  }
}

// --- positions run 0..1 in order, always ---
{
  for (let k = 0; k < 200; k++) {
    const r = buildRamp(fields[0], fields[3], k, 3, opts());
    assert.equal(r[0].at, 0);
    assert.equal(r[r.length - 1].at, 1);
    for (let i = 1; i < r.length; i++) {
      assert.ok(r[i].at >= r[i - 1].at - 1e-9, `ramp ${k} stop ${i} is out of order`);
    }
  }
}

// --- several stops, not two: the whole point of the thing ---
{
  let total = 0;
  for (let k = 0; k < 100; k++) total += buildRamp(fields[0], fields[2], k, 11, opts()).length;
  const mean = total / 100;
  assert.ok(mean > 3.6 && mean < 6.4, `expected 3-7 stops, averaged ${mean.toFixed(2)}`);
}

// --- a flat cell stays flat. The composition decides a cell is one colour;
//     the ramp must not invent a sweep inside it. ---
{
  const r = buildRamp(fields[1], { ...fields[1] }, 5, 2, opts());
  assert.equal(r.length, 2);
  assert.ok(deltaE(r[0].c, r[1].c) < 1e-6, "a flat cell gained a gradient");
}

// --- THE SPACING. Evenly spaced stops are what makes a generated gradient
//     look generated; the reference compresses some transitions to an edge
//     and stretches others right out. Measure the spread of gap sizes. ---
{
  const ratios: number[] = [];
  for (let k = 0; k < 400; k++) {
    const r = buildRamp(fields[0], fields[3], k, 23, opts());
    if (r.length < 4) continue;
    const gaps = r.slice(1).map((s, i) => s.at - r[i].at);
    const biggest = Math.max(...gaps);
    const smallest = Math.min(...gaps);
    if (smallest > 1e-6) ratios.push(biggest / smallest);
  }
  const median = ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)];
  assert.ok(median > 4, `transitions are too even: median widest/narrowest ${median.toFixed(1)}`);
}

// --- soft at 0 collapses every transition into an edge; soft at 1 leaves
//     them stretched ---
{
  const tightness = (soft: number) => {
    let hard = 0;
    let n = 0;
    for (let k = 0; k < 200; k++) {
      const r = buildRamp(fields[0], fields[3], k, 31, opts({ soft }));
      for (let i = 1; i < r.length; i++) {
        n++;
        if (r[i].at - r[i - 1].at < 0.02) hard++;
      }
    }
    return hard / n;
  };
  const atZero = tightness(0);
  const atOne = tightness(1);
  assert.ok(atZero > 0.3, `soft 0 should produce hard edges, got ${(atZero * 100).toFixed(0)}%`);
  assert.ok(atZero > atOne * 2, `soft should control tightness: ${atZero.toFixed(2)} vs ${atOne.toFixed(2)}`);
}

// --- luminance cores: black and white appear INSIDE the sweep, never at the
//     ends, because the ends belong to the seam rule ---
{
  let cores = 0;
  for (let k = 0; k < 300; k++) {
    const r = buildRamp(fields[0], fields[3], k, 47, opts({ cores: 1 }));
    for (let i = 1; i < r.length - 1; i++) {
      if (r[i].c.l < 0.12 || r[i].c.l > 0.94) cores++;
    }
    // Ends are untouched whatever the core setting.
    assert.ok(r[0].c.l > 0.12 && r[0].c.l < 0.94, "a core landed on the start");
    assert.ok(r[r.length - 1].c.l > 0.12 && r[r.length - 1].c.l < 0.94, "a core landed on the end");
  }
  assert.ok(cores > 40, `expected plenty of cores at cores=1, got ${cores}`);

  let none = 0;
  for (let k = 0; k < 300; k++) {
    const r = buildRamp(fields[0], fields[3], k, 47, opts({ cores: 0 }));
    for (let i = 1; i < r.length - 1; i++) if (r[i].c.l < 0.12 || r[i].c.l > 0.94) none++;
  }
  assert.equal(none, 0, "cores at 0 should produce none");
}

// --- sampling stays inside the ramp and hits its ends exactly ---
{
  const r = buildRamp(fields[0], fields[3], 9, 5, opts({ cores: 0 }));
  assert.ok(deltaE(sampleRamp(r, 0), r[0].c) < 1e-6);
  assert.ok(deltaE(sampleRamp(r, 1), r[r.length - 1].c) < 1e-6);
  for (let i = 0; i <= 64; i++) {
    const c = sampleRamp(r, i / 64, 0.03);
    assert.ok(c.l >= 0 && c.l <= 1.001, `lightness out of range: ${c.l}`);
    assert.ok(c.c >= 0, "negative chroma");
    const { r: rr, g, b } = oklchToRgb(c);
    for (const v of [rr, g, b]) assert.ok(v >= 0 && v <= 1, "sample is not displayable");
  }
}

// --- out-of-range t is clamped rather than wrapping ---
{
  const r = buildRamp(fields[0], fields[3], 2, 1, opts());
  assert.ok(deltaE(sampleRamp(r, -5), r[0].c) < 1e-6);
  assert.ok(deltaE(sampleRamp(r, 9), r[r.length - 1].c) < 1e-6);
}

// --- no muddy middles: a sweep between two colourful fields must not sag to
//     grey anywhere along it ---
{
  const colourful = fields.filter((c) => c.c > 0.08);
  for (let k = 0; k < 40; k++) {
    const a = colourful[k % colourful.length];
    const b = colourful[(k + 1) % colourful.length];
    const r = buildRamp(a, b, k, 13, opts({ cores: 0 }));
    for (let i = 0; i <= 32; i++) {
      const c = sampleRamp(r, i / 32, 0.03);
      // A deliberately low-chroma field is allowed; a sag below both ends is not.
      assert.ok(
        c.c > Math.min(a.c, b.c) * 0.42,
        `sweep sagged to C=${c.c.toFixed(3)} between ${a.c.toFixed(3)} and ${b.c.toFixed(3)}`,
      );
    }
  }
}

// --- a transient lifts the whole ramp, ends included ---
{
  const calm = buildRamp(fields[0], fields[3], 4, 8, opts({ flash: 0 }));
  const hit = buildRamp(fields[0], fields[3], 4, 8, opts({ flash: 0.12 }));
  for (let i = 0; i < calm.length; i++) {
    assert.ok(hit[i].c.l >= calm[i].c.l, `stop ${i} did not lift`);
  }
  assert.ok(hit[0].c.l > calm[0].c.l + 0.05, "the lift should be visible");
}

// --- rasterising writes a full row of opaque sRGB ---
{
  const width = 64;
  const out = new Uint8ClampedArray(width * 4 * 2);
  const r = buildRamp(fields[0], fields[3], 1, 1, opts());
  rasterise(r, out, width * 4, width, 0.03);

  for (let i = 0; i < width; i++) assert.equal(out[width * 4 + i * 4 + 3], 255, "alpha must be opaque");
  // The row before it is untouched.
  for (let i = 0; i < width * 4; i++) assert.equal(out[i], 0, "rasterise wrote outside its row");
  // And it is not a flat fill.
  const first = out.slice(width * 4, width * 4 + 3).join();
  const last = out.slice(width * 8 - 4, width * 8 - 1).join();
  assert.notEqual(first, last, "the row should actually be a gradient");
}

// --- deterministic, and the key tracks real change ---
{
  const a = buildRamp(fields[0], fields[3], 77, 5, opts());
  const b = buildRamp(fields[0], fields[3], 77, 5, opts());
  assert.deepEqual(a, b);
  assert.equal(rampKey(a), rampKey(b));
  assert.notEqual(rampKey(a), rampKey(buildRamp(fields[0], fields[3], 78, 5, opts())));

  const lifted: Stop[] = buildRamp(fields[0], fields[3], 77, 5, opts({ flash: 0.1 }));
  assert.notEqual(rampKey(a), rampKey(lifted), "a flash must invalidate the cached row");
}

// --- slicing: neighbouring cells flow into one another because each takes
//     its own part of one long ramp. The end of one slice must be exactly
//     the start of the next, or the "continuous" field has a seam in it. ---
{
  const whole = buildRamp(fields[0], fields[3], 5, 9, opts({ cores: 0 }));
  const cuts = [0, 0.23, 0.5, 0.77, 1];

  for (let i = 1; i < cuts.length; i++) {
    const slice = sliceRamp(whole, cuts[i - 1], cuts[i]);
    assert.equal(slice[0].at, 0, "a slice starts at 0");
    assert.equal(slice[slice.length - 1].at, 1, "and ends at 1");
    for (let j = 1; j < slice.length; j++) {
      assert.ok(slice[j].at >= slice[j - 1].at - 1e-9, "slice stops stay in order");
    }
    // The slice matches the original over its range.
    for (let t = 0; t <= 1; t += 0.1) {
      const mine = sampleRamp(slice, t);
      const theirs = sampleRamp(whole, cuts[i - 1] + (cuts[i] - cuts[i - 1]) * t);
      assert.ok(deltaE(mine, theirs) < 0.02, `slice ${i} drifted from the ramp it came from`);
    }
  }

  // And consecutive slices meet exactly.
  for (let i = 2; i < cuts.length; i++) {
    const before = sliceRamp(whole, cuts[i - 2], cuts[i - 1]);
    const after = sliceRamp(whole, cuts[i - 1], cuts[i]);
    assert.ok(
      deltaE(before[before.length - 1].c, after[0].c) < 1e-6,
      `slices ${i - 1} and ${i} do not meet`,
    );
  }
}

// --- a degenerate slice is a flat colour rather than a crash ---
{
  const whole = buildRamp(fields[0], fields[3], 2, 2, opts());
  const none = sliceRamp(whole, 0.4, 0.4);
  assert.equal(none.length, 2);
  assert.ok(deltaE(none[0].c, none[1].c) < 1e-9, "a zero-width slice is one colour");
  assert.deepEqual(sliceRamp([{ at: 0, c: fields[0] }], 0, 1).length, 1, "one stop survives");
}

// --- deviation is the dial between a continuous field and separate tiles ---
{
  const whole = buildRamp(fields[0], fields[3], 7, 4, opts({ cores: 0 }));
  const slice = sliceRamp(whole, 0.25, 0.5);

  assert.deepEqual(deviate(slice, 0, 3, 1), slice, "at zero it is untouched");

  const far = deviate(slice, 1, 3, 1);
  assert.equal(far.length, slice.length, "deviation keeps the shape");
  let moved = 0;
  for (let i = 0; i < slice.length; i++) if (deltaE(slice[i].c, far[i].c) > 0.05) moved++;
  assert.ok(moved === slice.length, "at one, every stop has moved");

  // Still displayable, and still in order.
  for (const st of far) {
    assert.ok(st.c.l > 0.05 && st.c.l < 0.98, `deviated out of range: ${st.c.l}`);
    const { r, g, b } = oklchToRgb(st.c);
    for (const v of [r, g, b]) assert.ok(v >= 0 && v <= 1, "deviated colour is not displayable");
  }

  // Deterministic, and different cells deviate differently.
  assert.deepEqual(deviate(slice, 0.6, 3, 1), deviate(slice, 0.6, 3, 1));
  assert.notDeepEqual(deviate(slice, 0.6, 3, 1), deviate(slice, 0.6, 4, 1));
}

// --- SMOOTHNESS. With blend high, a sweep must have no step in it anywhere:
//     sampled finely, no two neighbouring samples jump. A step is what makes
//     a gradient look cut rather than poured. ---
{
  for (let k = 0; k < 120; k++) {
    const r = buildRamp(fields[k % fields.length], fields[(k + 2) % fields.length], k, 5,
      opts({ soft: 1, cores: 0.5 }));
    let worst = 0;
    const N = 400;
    for (let i = 1; i <= N; i++) {
      const a = sampleRamp(r, (i - 1) / N, 0.03);
      const b = sampleRamp(r, i / N, 0.03);
      worst = Math.max(worst, deltaE(a, b));
    }
    // 1/400 of a cell should never be a visible jump.
    assert.ok(worst < 0.035, `ramp ${k} has a step in it: ΔE ${worst.toFixed(3)} over 1/400`);
  }
}

// --- and the hard register is still reachable, because it is a register ---
{
  let steps = 0;
  for (let k = 0; k < 120; k++) {
    const r = buildRamp(fields[0], fields[3], k, 5, opts({ soft: 0, cores: 0 }));
    const N = 400;
    for (let i = 1; i <= N; i++) {
      if (deltaE(sampleRamp(r, (i - 1) / N), sampleRamp(r, i / N)) > 0.05) steps++;
    }
  }
  assert.ok(steps > 50, `blend 0 should still cut hard, found ${steps} steps`);
}

// --- how many bands a sweep runs through is the music's call too ---
{
  const quiet = buildRamp(fields[0], fields[3], 4, 2, opts({ bands: 3 }));
  const busy = buildRamp(fields[0], fields[3], 4, 2, opts({ bands: 7 }));
  assert.equal(quiet.length, 3, "a held tone passes through few colours");
  assert.equal(busy.length, 7, "a noisy one through many");

  // Out of range is clamped rather than producing a degenerate ramp.
  assert.equal(buildRamp(fields[0], fields[3], 1, 1, opts({ bands: 0 })).length, 3);
  assert.equal(buildRamp(fields[0], fields[3], 1, 1, opts({ bands: 99 })).length, 7);

  // Without a measurement it still works, from the hash.
  const unmeasured = buildRamp(fields[0], fields[3], 6, 2, opts());
  assert.ok(unmeasured.length >= 3 && unmeasured.length <= 7);

  // A flat cell stays two stops whatever is asked for.
  assert.equal(buildRamp(fields[1], { ...fields[1] }, 3, 3, opts({ bands: 7 })).length, 2);
}

console.log("ramp.selftest: ok");
