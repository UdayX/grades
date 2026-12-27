import assert from "node:assert/strict";
import {
  axisRange,
  composeScatter,
  composeScore,
  composeScroll,
  groundFor,
  packBands,
  splitRects,
  MAX_BANDS,
  type Band,
  type ScoreSection,
} from "./composition.ts";
import { palette } from "./palette.ts";
import { deltaE, oklchToRgb, type Oklch } from "./color.ts";
import { sampleRamp } from "./ramp.ts";
import { emptyFrame, type Frame } from "../audio/engine.ts";
import { defaultParams, type Params } from "../state.ts";

const frame = (o: Partial<Frame> = {}): Frame => ({ ...emptyFrame(), level: 0.6, ...o });
const stopsOf = (f: Frame, P: Params) => palette(f, P.palette, 0);

const run = (f: Frame, P: Params, phase = 0, uMin = 0, uMax = 1) =>
  composeScroll(stopsOf(f, P), f, P, phase, uMin, uMax, 0, 1);

// --- the frame is fully covered, with no gaps and no overlaps.
//     Covered across the REAL visible range, which on a wide frame runs well
//     outside 0..1 — assuming 0..1 left black bars down both sides. ---
{
  for (const [w, h, angle] of [[1920, 1080, 0], [1080, 1920, 0], [1440, 900, 37], [900, 900, 90], [3440, 1440, 12]]) {
    const { min, max } = axisRange(w, h, angle);
    for (const density of [1, 2, 4, 7, 10]) {
      for (const phase of [0, 0.37, 3.9, 128.25]) {
        const P = { ...defaultParams(), repeat: density, angle };
        const b = run(frame(), P, phase, min, max);
        assert.ok(b.length > 0, `no bands at density ${density}`);
        assert.ok(b.length <= MAX_BANDS, `too many bands: ${b.length}`);
        assert.ok(b[0].x0 <= min, `left edge uncovered at ${w}x${h}/${angle}: ${b[0].x0} > ${min}`);
        assert.ok(
          b[b.length - 1].x1 >= max,
          `right edge uncovered at ${w}x${h}/${angle}: ${b[b.length - 1].x1} < ${max}`,
        );
        for (let i = 1; i < b.length; i++) {
          assert.ok(
            Math.abs(b[i].x0 - b[i - 1].x1) < 1e-6,
            `gap or overlap between column ${i - 1} and ${i}`,
          );
        }
      }
    }
  }
}

// --- the axis range is symmetric about the centre and grows with the frame ---
{
  const square = axisRange(1000, 1000, 0);
  assert.ok(Math.abs(square.min - 0) < 1e-9 && Math.abs(square.max - 1) < 1e-9, "a square at 0 deg is 0..1");
  const wide = axisRange(1920, 1080, 0);
  assert.ok(wide.min < -0.2 && wide.max > 1.2, `a 16:9 frame needs about -0.39..1.39, got ${wide.min}..${wide.max}`);
  // At 90 degrees the columns run down the short way, so the range is 0..1 again.
  const turned = axisRange(1920, 1080, 90);
  assert.ok(Math.abs(turned.min - 0) < 1e-9, "turned on its side, a 16:9 frame is 0..1");
}

// --- columns always run left to right ---
{
  const b = run(frame(), { ...defaultParams(), repeat: 6 }, 2.4);
  for (const n of b) assert.ok(n.x1 > n.x0, "a column with zero or negative width");
}

// --- THE SEAM RULE: every edge between two columns has to be a visible
//     change of colour, or the hard cut does nothing and the frame reads as
//     one wash. Measured in Oklab, across many phases and palette sizes. ---
{
  for (const stops of [3, 5, 8]) {
    const P = { ...defaultParams(), palette: { ...defaultParams().palette, stops } };
    let worst = Infinity;
    let worstAt = "";
    for (let phase = 0; phase < 40; phase += 0.25) {
      const b = run(frame({ flatness: 0.25 }), P, phase);
      for (let i = 1; i < b.length; i++) {
        // The seam is a vertical edge, so the new column must differ from
        // BOTH fields of the one before it, not just from the nearer one.
        const d = Math.min(
          deltaE(b[i - 1].a, b[i].a),
          deltaE(b[i - 1].b, b[i].a),
          deltaE(b[i - 1].a, b[i].b),
          deltaE(b[i - 1].b, b[i].b),
        );
        if (d < worst) {
          worst = d;
          worstAt = `${stops} fields, phase ${phase.toFixed(2)}, columns ${i - 1}/${i}`;
        }
      }
    }
    assert.ok(worst > 0.1, `weakest edge was ΔE ${worst.toFixed(3)} at ${worstAt}`);
  }
}

// --- one clock cycle scrolls the composition by exactly one average column.
//     Match columns by their index k, not by their place in the list: a new
//     column has entered at the left, so position i is a different column. ---
{
  // A wide frame and a few columns, so there are interior cells to compare
  // once the deliberately bled outer ones are set aside.
  const P = { ...defaultParams(), repeat: 6 };
  const a = run(frame(), P, 10, -0.4, 1.4);
  const b = run(frame(), P, 11, -0.4, 1.4);
  const step = 1 / P.repeat;

  let matched = 0;
  for (const n of b) {
    const was = a.find((m: Band) => m.k === n.k);
    if (!was) continue;
    // The outermost cells are deliberately bled a hair past the frame so no
    // pixel falls between two rectangles, so their edges are not comparable.
    const edgeCell = (list: Band[], x: Band) => x === list[0] || x === list[list.length - 1];
    if (edgeCell(a, was) || edgeCell(b, n)) continue;
    matched++;
    assert.ok(
      Math.abs(was.x0 - step - n.x0) < 1e-6,
      `column ${n.k} moved ${(was.x0 - n.x0).toFixed(4)}, expected ${step.toFixed(4)}`,
    );
  }
  assert.ok(matched >= 3, `only ${matched} columns survived one cycle`);
}

// --- noisy material spends more of the frame on greys ---
{
  const P = defaultParams();
  const greyShare = (flatness: number) => {
    let grey = 0;
    let total = 0;
    for (let phase = 0; phase < 60; phase += 0.5) {
      for (const n of run(frame({ flatness }), P, phase)) {
        total++;
        if (n.a.c < 0.01) grey++;
      }
    }
    return grey / total;
  };
  const tonal = greyShare(0);
  const noisy = greyShare(1);
  assert.ok(noisy > tonal * 1.8, `noise should bring greys: ${tonal.toFixed(2)} vs ${noisy.toFixed(2)}`);
  assert.ok(tonal < 0.3, "a clean tone should not be mostly grey");
}

// --- every field is displayable, and nothing is pure black or white ---
{
  const P = defaultParams();
  for (let phase = 0; phase < 40; phase += 0.37) {
    for (const n of run(frame({ flatness: 0.6 }), P, phase)) {
      for (const c of [n.a, n.b]) {
        assert.ok(c.l >= 0 && c.l <= 1, `lightness out of range: ${c.l}`);
        const { r, g, b } = oklchToRgb(c);
        for (const v of [r, g, b]) assert.ok(v >= 0 && v <= 1, "field is not displayable");
      }
      // The inside of a cell is a ramp now; its stops are checked in
      // ramp.selftest.ts. Here we only need the ends to be real colours.
      assert.ok(n.ramp.length >= 2, "a cell with no ramp");
      assert.ok(n.ramp[0].at === 0 && n.ramp[n.ramp.length - 1].at === 1, "ramp must span the cell");
    }
  }
}

// --- the same seed and phase give the same cut; a new seed gives a new one ---
{
  const P = defaultParams();
  const a = run(frame(), P, 3.25);
  const b = run(frame(), P, 3.25);
  assert.deepEqual(a, b);

  const c = run(frame(), { ...P, seed: 99 }, 3.25);
  assert.notDeepEqual(
    a.map((n) => n.x0),
    c.map((n) => n.x0),
    "a different seed should cut the frame differently",
  );
}

// --- packing matches, and unused slots are zero ---
{
  const b = run(frame(), { ...defaultParams(), repeat: 2 }, 0);
  const p = packBands(b);
  assert.equal(p.count, b.length);
  assert.equal(p.rect.length, MAX_BANDS * 4);
  assert.equal(p.time.length, MAX_BANDS * 4);
  assert.ok(Math.abs(p.rect[0] - b[0].x0) < 1e-6);
  assert.ok(Math.abs(p.rect[(b.length - 1) * 4 + 1] - b[b.length - 1].x1) < 1e-6);
  assert.equal(p.rect[MAX_BANDS * 4 - 1], 0, "unused slots stay zero");
}

// --- a column keeps the palette it entered with, so a palette change (which
//     is what a section boundary is) rolls in one column at a time instead of
//     repainting the whole frame at once ---
{
  const P = defaultParams();
  const f = frame();
  const memo = new Map<number, Oklch[]>();

  const before: Band[] = composeScroll(stopsOf(f, P), f, P, 6, 0, 1, 0, 1, memo);

  // A hard palette change: every field shifted 140 degrees round the circle.
  const turned = stopsOf(f, P).map((c) => ({ ...c, h: (c.h + 140) % 360 }));
  const after: Band[] = composeScroll(turned, f, P, 6, 0, 1, 0, 1, memo);

  for (const b of after) {
    const was = before.find((x: Band) => x.k === b.k);
    if (!was) continue;
    assert.ok(
      Math.abs(((was.a.h - b.a.h + 540) % 360) - 180) < 1e-6,
      `column ${b.k} repainted itself on a palette change`,
    );
  }

  // A column that enters later takes the new palette.
  const later = composeScroll(turned, f, P, 40, 0, 1, 0, 1, memo);
  assert.ok(
    later.some((b: Band) => !before.find((x: Band) => x.k === b.k)),
    "expected new columns by then",
  );

  // And the memory does not grow for the length of the session.
  for (let phase = 40; phase < 200; phase += 1) composeScroll(turned, f, P, phase, 0, 1, 0, 1, memo);
  assert.ok(memo.size <= MAX_BANDS, `palette memory leaked: ${memo.size} entries`);
}

// ---------------------------------------------------------------- score

/** Cells that sound different from one another, for the geometry to read. */
const varied = (n: number, seed = 1) =>
  Array.from({ length: n }, (_, i) => {
    const t = (i * 0.618 + seed * 0.31) % 1;
    return {
      level: 0.15 + 0.8 * t,
      brightness: (i * 0.37 + seed * 0.11) % 1,
      warmth: Math.sin(i * 1.7 + seed) * 0.9,
      flatness: ((i * 0.23 + seed) % 1) * 0.8,
      onset: ((i * 0.41 + seed) % 1) * 0.9,
      sub: 0.2, air: 0.2, key: "", root: "",
    };
  });

const clampArea = (n: Band, uMin: number, uMax: number, vMin: number, vMax: number) =>
  Math.max(0, Math.min(n.x1, uMax) - Math.max(n.x0, uMin)) *
  Math.max(0, Math.min(n.y1, vMax) - Math.max(n.y0, vMin));

// --- a section's AREA is its share of the running time. That is the whole
//     claim of the layout, and it has to hold however the rows fall out. ---
{
  const P = { ...defaultParams(), repeat: 9 };
  const f = frame();
  const stops = stopsOf(f, P);
  const shares = [0.5, 0.2, 0.3];
  const sections: ScoreSection[] = shares.map((share) => ({ share, groups: [], cells: [], stops }));

  for (const rows of [1, 2, 3]) {
    for (const [uMin, uMax, vMin, vMax] of [[0, 1, 0, 1], [-0.39, 1.39, 0, 1]]) {
      const b = composeScore(sections, f, P, 0, uMin, uMax, vMin, vMax, 0, rows);
      const frameArea = (uMax - uMin) * (vMax - vMin);

      const areas = [0, 0, 0];
      for (const n of b) areas[Math.floor(n.k / 997)] += clampArea(n, uMin, uMax, vMin, vMax);

      for (let i = 0; i < shares.length; i++) {
        assert.ok(
          Math.abs(areas[i] / frameArea - shares[i]) < 0.02,
          `rows=${rows}: section ${i} took ${(areas[i] / frameArea).toFixed(3)} of the frame, expected ${shares[i]}`,
        );
      }
    }
  }
}

// --- the cells tile the frame: every pixel belongs to exactly one of them ---
{
  const P = { ...defaultParams(), repeat: 11 };
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [0.15, 0.35, 0.2, 0.3].map((share) => ({ share, groups: [], cells: [], stops }));

  for (const rows of [1, 2, 3, 4]) {
    const b = composeScore(sections, f, P, 0, -0.39, 1.39, 0, 1, 1, rows);
    const total = b.reduce((a, n) => a + clampArea(n, -0.39, 1.39, 0, 1), 0);
    const frameArea = 1.78 * 1;
    assert.ok(
      Math.abs(total - frameArea) / frameArea < 0.01,
      `rows=${rows}: cells cover ${(total / frameArea).toFixed(3)} of the frame`,
    );

    // Sample the frame and check every point lands in exactly one cell.
    for (let gx = 0; gx < 13; gx++) {
      for (let gy = 0; gy < 7; gy++) {
        const x = -0.39 + (1.78 * (gx + 0.5)) / 13;
        const y = (gy + 0.5) / 7;
        const hits = b.filter((n) => x >= n.x0 && x < n.x1 && y >= n.y0 && y < n.y1).length;
        assert.equal(hits, 1, `rows=${rows}: point (${x.toFixed(2)}, ${y.toFixed(2)}) hit ${hits} cells`);
      }
    }
  }
}

// --- nothing slides: the same structure gives the same rectangles whatever
//     the clock is doing. That is the point of the layout. ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [0.25, 0.45, 0.3].map((share) => ({ share, groups: [], cells: [], stops }));

  const at = (phase: number) => composeScore(sections, f, P, phase, -0.3, 1.3, 0, 1, 1, 2);
  const a = at(0);
  const b = at(17.5);

  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].x0, b[i].x0, `cell ${i} moved between phases`);
    assert.equal(a[i].y0, b[i].y0, `cell ${i} moved between phases`);
    assert.equal(a[i].x1, b[i].x1, `cell ${i} changed width between phases`);
    assert.equal(a[i].y1, b[i].y1, `cell ${i} changed height between phases`);
  }
}

// --- the page reads in time order: a later section is either further right
//     in the same row, or further down. Where a rectangle sits tells you when
//     it happens. (Within one section the cells may stack, so this is a claim
//     about sections, not about individual cells.) ---
{
  const P = { ...defaultParams(), repeat: 8 };
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [0.2, 0.3, 0.25, 0.25].map((share) => ({ share, groups: [], cells: [], stops }));
  const b = composeScore(sections, f, P, 0, 0, 1, 0, 1, 0, 2);

  // Bounding box per section.
  const box = new Map<number, { x0: number; x1: number; y0: number; y1: number; t0: number }>();
  for (const n of b) {
    const i = Math.floor(n.k / 997);
    const cur = box.get(i);
    box.set(i, {
      x0: Math.min(cur?.x0 ?? Infinity, n.x0),
      x1: Math.max(cur?.x1 ?? -Infinity, n.x1),
      y0: Math.min(cur?.y0 ?? Infinity, n.y0),
      y1: Math.max(cur?.y1 ?? -Infinity, n.y1),
      t0: Math.min(cur?.t0 ?? Infinity, n.t0),
    });
  }

  for (let i = 1; i < sections.length; i++) {
    const prev = box.get(i - 1)!;
    const cur = box.get(i)!;
    const sameRow = Math.abs(prev.y0 - cur.y0) < 1e-6 && Math.abs(prev.y1 - cur.y1) < 1e-6;
    assert.ok(
      sameRow ? cur.x0 >= prev.x1 - 1e-6 : cur.y0 >= prev.y1 - 1e-6,
      `section ${i} does not follow section ${i - 1} in reading order`,
    );
    assert.ok(cur.t0 > prev.t0, "and its time span starts later");
  }

  const first = box.get(0)!;
  assert.ok(first.t0 < 1e-9, "the first section starts at the beginning");
  assert.ok(Math.max(...b.map((n) => n.t1)) > 0.99, "and the last ends at the end");
}

// --- the recursive cut: areas stay exactly proportional to weight, and the
//     rectangles tile the frame with nothing left over ---
{
  const rect = { x0: -0.39, x1: 1.39, y0: 0, y1: 1 };
  const area = (r: { x0: number; x1: number; y0: number; y1: number }) =>
    (r.x1 - r.x0) * (r.y1 - r.y0);
  const frameArea = area(rect);

  for (const weave of [0, 0.4, 1]) {
    for (const weights of [[1], [3, 1], [5, 3, 2], [4, 4, 4, 2, 1], [1, 1, 1, 1, 1, 1, 1]]) {
      const rects = splitRects(weights, rect, weave, 17);
      assert.equal(rects.length, weights.length, "one rectangle per weight");

      const total = weights.reduce((a, b) => a + b, 0);
      let summed = 0;
      for (let i = 0; i < weights.length; i++) {
        const want = (weights[i] / total) * frameArea;
        assert.ok(
          Math.abs(area(rects[i]) - want) / frameArea < 1e-9,
          `weave ${weave}: rect ${i} has ${area(rects[i]).toFixed(4)}, wanted ${want.toFixed(4)}`,
        );
        summed += area(rects[i]);
        assert.ok(rects[i].x1 > rects[i].x0 && rects[i].y1 > rects[i].y0, "a rectangle with no extent");
      }
      assert.ok(Math.abs(summed - frameArea) < 1e-9, "the cut leaves nothing over");
    }
  }
}

// --- and they really tile: every sampled point lands in exactly one ---
{
  const rect = { x0: 0, x1: 1, y0: 0, y1: 1 };
  const rects = splitRects([5, 3, 2, 4, 1, 6], rect, 0.6, 3);
  for (let gx = 0; gx < 17; gx++) {
    for (let gy = 0; gy < 13; gy++) {
      const x = (gx + 0.5) / 17;
      const y = (gy + 0.5) / 13;
      const hits = rects.filter((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1).length;
      assert.equal(hits, 1, `point (${x.toFixed(2)}, ${y.toFixed(2)}) hit ${hits} rectangles`);
    }
  }
}

// --- time order survives the recursion: earlier music is left or above ---
{
  const rects = splitRects([3, 2, 4, 1, 5], { x0: 0, x1: 1, y0: 0, y1: 1 }, 0.5, 11);
  for (let i = 1; i < rects.length; i++) {
    const a = rects[i - 1];
    const b = rects[i];
    assert.ok(
      b.x0 >= a.x1 - 1e-9 || b.y0 >= a.y1 - 1e-9 || (b.x0 >= a.x0 - 1e-9 && b.y0 >= a.y0 - 1e-9),
      `rect ${i} is not after rect ${i - 1} in reading order`,
    );
  }
}

// --- ASYMMETRY. Rows of columns line their edges up all the way across; the
//     recursive cut should not. Count how many distinct x-edges there are
//     against how many rectangles: a regular grid has very few. ---
{
  const weights = [4, 4, 4, 4, 2, 4, 4, 3];
  const edges = (weave: number) => {
    const rects = splitRects(weights, { x0: 0, x1: 1.78, y0: 0, y1: 1 }, weave, 23);
    return new Set(rects.flatMap((r) => [r.x0.toFixed(4), r.x1.toFixed(4)])).size;
  };
  assert.ok(edges(1) >= edges(0), "weaving should not make it tidier");
  assert.ok(edges(0.6) > 4, `expected an irregular cut, found ${edges(0.6)} distinct edges`);

  // Not every rectangle the same shape, either.
  const rects = splitRects(weights, { x0: 0, x1: 1.78, y0: 0, y1: 1 }, 0.6, 23);
  const ratios = rects.map((r) => (r.x1 - r.x0) / (r.y1 - r.y0));
  assert.ok(Math.max(...ratios) > Math.min(...ratios) * 1.8, "the rectangles are all one shape");
}

// --- deterministic, and the seed changes the cut ---
{
  const w = [3, 1, 4, 1, 5];
  assert.deepEqual(splitRects(w, { x0: 0, x1: 1, y0: 0, y1: 1 }, 0.5, 9),
                   splitRects(w, { x0: 0, x1: 1, y0: 0, y1: 1 }, 0.5, 9));
  assert.notDeepEqual(splitRects(w, { x0: 0, x1: 1, y0: 0, y1: 1 }, 0.5, 9),
                      splitRects(w, { x0: 0, x1: 1, y0: 0, y1: 1 }, 0.5, 10));
}

// --- only the section playing now is live ---
{
  const P = { ...defaultParams(), repeat: 9 };
  const f = frame({ kick: 1 });
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [0.34, 0.33, 0.33].map((share) => ({ share, groups: [], cells: [], stops }));

  const b = composeScore(sections, f, P, 0, 0, 1, 0, 1, 1, 1);
  const liveSections = new Set(b.filter((n: Band) => n.live).map((n: Band) => Math.floor(n.k / 997)));
  assert.deepEqual([...liveSections], [1], "exactly the playing section is live");

  // A transient lights one panel at a time rather than the whole band, so
  // scan a few beats to find one and check it never lands outside the live
  // section.
  let landed = false;
  for (let phase = 0; phase < 12; phase += 0.25) {
    const beatBands = composeScore(sections, f, P, phase, 0, 1, 0, 1, 1, 1);
    if (beatBands.some((n: Band) => n.live && n.flash > 0)) landed = true;
    assert.ok(
      beatBands.every((n: Band) => n.live || n.flash === 0),
      `a kick lit a settled section at phase ${phase}`,
    );
  }
  assert.ok(landed, "a kick should light the live section at some point");
}

// --- the shader has a fixed number of slots, and a track with many sections
//     must not overrun it ---
{
  const P = { ...defaultParams(), repeat: 14 };
  const f = frame();
  const stops = stopsOf(f, P);
  for (const count of [1, 3, 12, 20, 40]) {
    for (const rows of [1, 3]) {
      const sections: ScoreSection[] = Array.from({ length: count }, () => ({ share: 1 / count, groups: [], cells: [], stops }));
      const b = composeScore(sections, f, P, 0, 0, 1, 0, 1, 0, rows);
      assert.ok(b.length <= MAX_BANDS, `${count} sections produced ${b.length} cells`);
      assert.ok(b.length > 0, "always something to draw");
    }
  }
}

// --- no sections at all is handled rather than throwing ---
{
  assert.deepEqual(composeScore([], frame(), defaultParams(), 0, 0, 1, 0, 1, 0, 2), []);
}

// --- liveness and the time span survive packing ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const b = composeScore([{ share: 0.5, groups: [], cells: [], stops }, { share: 0.5, groups: [], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 1, 1);
  const packed = packBands(b);
  assert.equal(packed.rect.length, MAX_BANDS * 4);
  assert.equal(packed.time.length, MAX_BANDS * 4);
  for (let i = 0; i < b.length; i++) {
    assert.equal(packed.time[i * 4 + 2], b[i].live ? 1 : 0, `liveness lost for cell ${i}`);
    assert.ok(Math.abs(packed.rect[i * 4 + 2] - b[i].y0) < 1e-6, `y lost for cell ${i}`);
    assert.ok(Math.abs(packed.time[i * 4] - b[i].t0) < 1e-6, `time lost for cell ${i}`);
    assert.ok(Math.abs(packed.time[i * 4 + 3] - b[i].rot) < 1e-6, `rotation lost for cell ${i}`);
  }
}

// ---------------------------------------------------------------- bars

// --- with a tempo, a cell is as BIG as the music it holds: the two-bar tail
//     of a fourteen-bar section has half the area of its four-bar cells.
//     Area, not width — the frame is cut recursively, so a cell's share can
//     arrive as height just as well. ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [{ share: 1, groups: [4, 4, 4, 2], cells: [], stops }];
  const b = composeScore(sections, f, P, 0, 0, 1, 0, 1, 0, 0.5);

  assert.equal(b.length, 4, "14 bars at 4 to a cell is four cells");
  const areas = b.map((n) => clampArea(n, 0, 1, 0, 1));
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(areas[i] - 4 / 14) < 0.01, `cell ${i} should hold 4 of 14 bars`);
  }
  assert.ok(Math.abs(areas[3] - 2 / 14) < 0.02, "the tail holds the 2 bars that are left");
}

// --- and each cell's time span matches the bars it covers ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const b = composeScore([{ share: 1, groups: [2, 2, 2, 2], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 0, 1);
  assert.equal(b.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(b[i].t0 - i / 4) < 1e-6, `cell ${i} starts at the wrong moment`);
    assert.ok(Math.abs(b[i].t1 - (i + 1) / 4) < 1e-6, `cell ${i} ends at the wrong moment`);
  }
}

// --- without a tempo it falls back to even slices rather than inventing a
//     grid, and the frame is still covered ---
{
  const P = { ...defaultParams(), repeat: 6 };
  const f = frame();
  const stops = stopsOf(f, P);
  const b = composeScore([{ share: 0.5, groups: [], cells: [], stops }, { share: 0.5, groups: [], cells: [], stops }],
    f, P, 0, 0, 1, 0, 1, 0, 1);
  assert.ok(b.length >= 2, "still divides");
  assert.ok(b[b.length - 1].x1 >= 1, "and still closes the frame");
}

// --- bars still obey the area rule: a section twice as long is twice the area ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [
    { share: 2 / 3, groups: [4, 4, 4, 4], cells: [], stops },
    { share: 1 / 3, groups: [4, 4], cells: [], stops },
  ];
  for (const rows of [1, 2]) {
    const b = composeScore(sections, f, P, 0, 0, 1, 0, 1, 0, rows);
    const areas = [0, 0];
    for (const n of b) areas[Math.floor(n.k / 997)] += clampArea(n, 0, 1, 0, 1);
    assert.ok(Math.abs(areas[0] - 2 / 3) < 0.02, `rows=${rows}: long section took ${areas[0].toFixed(3)}`);
    assert.ok(Math.abs(areas[1] - 1 / 3) < 0.02, `rows=${rows}: short section took ${areas[1].toFixed(3)}`);
  }
}

// ---------------------------------------------------------------- scatter

// --- bars are separate objects, turned, with ground showing between them ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [
    { share: 0.5, groups: [4, 4, 4, 4], cells: [], stops },
    { share: 0.5, groups: [4, 4, 4, 4], cells: [], stops },
  ];
  const b = composeScatter(sections, f, P, 0, -0.39, 1.39, 0, 1, 0);

  assert.ok(b.length >= 4, `expected several bars, got ${b.length}`);
  assert.ok(b.length <= MAX_BANDS);

  // They are turned, and not all the same way.
  const angles = new Set(b.map((n) => n.rot.toFixed(3)));
  assert.ok(angles.size > 1, "every bar came out at the same angle");
  assert.ok(b.some((n) => Math.abs(n.rot) > 0.05), "nothing is actually turned");

  // Each is a strip: clearly longer than it is thick, with the long side
  // along y so the ramp runs down its length rather than across it.
  for (const n of b) {
    const w = n.x1 - n.x0;
    const h = n.y1 - n.y0;
    assert.ok(w > 0 && h > 0, "a bar with no extent");
    assert.ok(h > w * 3.5, `band ${n.k} is a panel, not a strip (${h.toFixed(3)} by ${w.toFixed(3)})`);
  }

  // They stack. Overlap is the layout, so at least one pair has to meet —
  // without this the sizing could drift back to little separate objects and
  // nothing would complain.
  const meets = (a: typeof b[0], c: typeof b[0]) =>
    Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) > 0 && Math.min(a.y1, c.y1) - Math.max(a.y0, c.y0) > 0;
  let overlaps = 0;
  for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) if (meets(b[i], b[j])) overlaps++;
  assert.ok(overlaps > 0, "nothing overlaps: these are meant to be layers");

  // Largest first, because the last band covering a pixel wins in the shader
  // and a long strip painted late buries the short one it crosses.
  for (let i = 1; i < b.length; i++) {
    const area = (n: typeof b[0]) => (n.x1 - n.x0) * (n.y1 - n.y0);
    assert.ok(area(b[i]) <= area(b[i - 1]) + 1e-9, `band ${b[i].k} is stacked under a smaller one`);
  }

  // And the page still shows through. Measured as the union rather than the
  // sum of the areas: with the layers overlapping, summing counts the same
  // pixel several times and would pass a frame that is solid colour.
  const inside = (n: typeof b[0], x: number, y: number) => {
    const cx = (n.x0 + n.x1) / 2;
    const cy = (n.y0 + n.y1) / 2;
    const cs = Math.cos(-n.rot);
    const sn = Math.sin(-n.rot);
    const qx = (x - cx) * cs - (y - cy) * sn;
    const qy = (x - cx) * sn + (y - cy) * cs;
    return Math.abs(qx) <= (n.x1 - n.x0) / 2 && Math.abs(qy) <= (n.y1 - n.y0) / 2;
  };
  let hit = 0;
  const N = 120;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x = -0.39 + (1.78 * (i + 0.5)) / N;
      const y = (j + 0.5) / N;
      if (b.some((n) => inside(n, x, y))) hit++;
    }
  }
  const cover = hit / (N * N);
  // Strips on a page: they use the whole frame, and most of it stays ground.
  assert.ok(cover > 0.12, `the strips cover only ${(cover * 100).toFixed(0)}% — that is a few marks, not a composition`);
  assert.ok(cover < 0.7, `the strips cover ${(cover * 100).toFixed(0)}% — no ground left to show`);

  // And they are a stack of plainly different sizes, not one size repeated:
  // the field at the back is several times the plate on top.
  const lens = b.map((n) => n.y1 - n.y0).sort((x, y) => y - x);
  assert.ok(lens[0] > lens[lens.length - 1] * 1.6, `the strips are all one length (${lens[0].toFixed(2)} to ${lens[lens.length - 1].toFixed(2)})`);
}

// --- NOT A GRID, and not a hash either. The page is timbre space: warmth
//     across, brightness up. So the spread is exactly as varied as the music
//     is, and no more. ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const groups = Array.from({ length: 16 }, () => 2);
  const b = composeScatter(
    [{ share: 1, groups, cells: varied(16), stops }],
    f, P, 0, 0, 1.78, 0, 1, 0,
  );
  assert.ok(b.length >= 12, `need a crowd to judge spread, got ${b.length}`);

  const centres = b.map((n) => ({ x: (n.x0 + n.x1) / 2, y: (n.y0 + n.y1) / 2 }));

  // Nearest-neighbour distances: on a lattice they are nearly all identical.
  const nearest = centres.map((c, i) => {
    let d = Infinity;
    centres.forEach((q, j) => {
      if (i !== j) d = Math.min(d, Math.hypot(c.x - q.x, c.y - q.y));
    });
    return d;
  });
  const mean = nearest.reduce((a, x) => a + x, 0) / nearest.length;
  const spread = Math.sqrt(nearest.reduce((a, x) => a + (x - mean) ** 2, 0) / nearest.length) / mean;
  assert.ok(spread > 0.3, `neighbour spacing is too even to be a scatter (cv ${spread.toFixed(2)})`);

  const xs = centres.map((c) => c.x);
  const ys = centres.map((c) => c.y);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 1.0, "the bars do not reach across");
  assert.ok(Math.max(...ys) - Math.min(...ys) > 0.5, "the bars do not reach down");
}

// --- THE WHOLE POINT: geometry is read off the music. Two tracks that sound
//     different must not come out as the same picture, and one track must
//     come out the same way twice. ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const groups = Array.from({ length: 12 }, () => 2);

  const layout = (cells: ReturnType<typeof varied>) =>
    composeScatter([{ share: 1, groups, cells, stops }], f, P, 0, 0, 1.78, 0, 1, 0);

  const a = layout(varied(12, 1));
  const again = layout(varied(12, 1));
  const other = layout(varied(12, 7));

  // Same music, same composition.
  assert.deepEqual(a.map((n) => [n.x0, n.y0, n.x1, n.y1, n.rot]),
                   again.map((n) => [n.x0, n.y0, n.x1, n.y1, n.rot]));

  // Different music, genuinely different composition — not a nudge.
  let moved = 0;
  for (let i = 0; i < a.length; i++) {
    const dx = Math.abs((a[i].x0 + a[i].x1) / 2 - (other[i].x0 + other[i].x1) / 2);
    const dy = Math.abs((a[i].y0 + a[i].y1) / 2 - (other[i].y0 + other[i].y1) / 2);
    const dl = Math.abs((a[i].y1 - a[i].y0) - (other[i].y1 - other[i].y0));
    if (dx + dy + dl > 0.08) moved++;
  }
  assert.ok(moved > a.length * 0.7, `only ${moved} of ${a.length} bars changed with the music`);
}

// --- loud is thick, quiet is thin; bright rides high, dark sits low ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const cells = [
    { level: 0.05, brightness: 0.05, warmth: 0.9, flatness: 0.1, onset: 0.1, sub: 0.2, air: 0.2, key: '', root: '' },
    { level: 0.95, brightness: 0.95, warmth: -0.9, flatness: 0.1, onset: 0.1, sub: 0.2, air: 0.2, key: '', root: '' },
  ];
  const b = composeScatter(
    [{ share: 1, groups: [4, 4], cells, stops }],
    f, P, 0, 0, 1, 0, 1, 0,
  );
  // Found by k, not by position: the bands come back stacked largest first.
  const quiet = b.find((n) => n.k === 0)!;
  const loud = b.find((n) => n.k === 1)!;
  assert.ok(loud.x1 - loud.x0 > (quiet.x1 - quiet.x0) * 1.5, "the loud cell should be the broader field");
  assert.ok(loud.y1 - loud.y0 > quiet.y1 - quiet.y0, "and the taller one");

  // These two are warm-and-dark against cold-and-bright, which is the one
  // direction the across axis carries, so they go to opposite ends of it.
  // Nothing is asserted about height: the up axis carries what is LEFT after
  // warmth and brightness agree, and for a pair this perfectly opposed there
  // is nothing left — saying one rides higher would be reading noise.
  const centreX = (n: typeof quiet) => (n.x0 + n.x1) / 2;
  assert.ok(centreX(quiet) > centreX(loud), "the warm, dark cell should sit right of the cold, bright one");
}

// --- a held tone stands upright; a wash lies over ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const base = { level: 0.5, brightness: 0.5, warmth: 0, onset: 0.3, sub: 0.2, air: 0.2, key: '', root: '' };
  const b = composeScatter(
    [{ share: 1, groups: [4, 4], cells: [
      { ...base, flatness: 0.02 },
      { ...base, flatness: 0.95 },
    ], stops }],
    f, P, 0, 0, 1, 0, 1, 0,
  );
  const held = b.find((n) => n.k === 0)!;
  const wash = b.find((n) => n.k === 1)!;
  assert.ok(
    Math.abs(wash.rot) > Math.abs(held.rot) + 0.5,
    `the noisy cell should lie further over: ${held.rot.toFixed(2)} vs ${wash.rot.toFixed(2)}`,
  );
}

// --- a longer passage makes a longer bar ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const even = { level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.3, onset: 0.3, sub: 0.2, air: 0.2, key: '', root: '' };
  const b = composeScatter(
    [{ share: 0.89, groups: [32], cells: [even], stops },
     { share: 0.11, groups: [4], cells: [even], stops }],
    f, P, 0, 0, 1, 0, 1, 0,
  );
  const long = b.find((n) => Math.floor(n.k / 997) === 0)!;
  const short = b.find((n) => Math.floor(n.k / 997) === 1)!;
  const area = (n: typeof long) => (n.x1 - n.x0) * (n.y1 - n.y0);
  assert.ok(area(long) > area(short), "the longer passage should be the bigger field");
  assert.ok(long.x1 - long.x0 > short.x1 - short.x0, "and the broader one: duration spreads it sideways");
}

// --- each bar still knows its own span of the track, in order ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const b = composeScatter([{ share: 1, groups: [4, 4, 4, 4], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 0);
  const byIndex = [...b].sort((x, y) => x.k - y.k);
  assert.ok(byIndex[0].t0 < 1e-6, "the first bar starts at the beginning");
  for (let i = 1; i < byIndex.length; i++) {
    assert.ok(byIndex[i].t0 >= byIndex[i - 1].t0 - 1e-9, "spans run forwards");
  }
  assert.ok(byIndex[byIndex.length - 1].t1 > 0.99, "the last ends at the end");
}

// --- nothing moves with the clock here either ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const sections: ScoreSection[] = [{ share: 1, groups: [4, 4, 4, 4], cells: [], stops }];
  const a = composeScatter(sections, f, P, 0, 0, 1, 0, 1, 0);
  const c = composeScatter(sections, f, P, 31.5, 0, 1, 0, 1, 0);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].x0, c[i].x0, `bar ${i} drifted`);
    assert.equal(a[i].rot, c[i].rot, `bar ${i} span round`);
  }
}

// --- the page is a choice, and the reference is a light one ---
{
  assert.ok(groundFor(false).l > 0.9, "a light page is near white");
  assert.ok(groundFor(true).l < 0.15, "a dark page is near black");
  assert.ok(groundFor(false).c < 0.02 && groundFor(true).c < 0.02, "the page is neutral");
}

// --- a scattered bar sweeps across its own length, rather than being picked
//     to differ from its neighbour. Bars do not touch, so the range that
//     matters is the one inside each one. ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const bars = composeScatter([{ share: 1, groups: [4, 4, 4, 4, 4, 4], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 0);

  let swept = 0;
  for (const n of bars) {
    const range = deltaE(n.a, n.b);
    if (range > 0.25) swept++;
    assert.ok(n.ramp.length >= 2, "a bar with no ramp");
  }
  assert.ok(
    swept > bars.length * 0.8,
    `only ${swept} of ${bars.length} bars actually sweep`,
  );
}

// --- the tiling layouts are not turned, so their rectangle test stays exact ---
{
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  for (const n of composeScore([{ share: 1, groups: [4, 4], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 0, 2)) {
    assert.equal(n.rot, 0, "a score cell must not be turned");
  }
  for (const n of run(frame(), P, 3)) assert.equal(n.rot, 0, "a scroll column must not be turned");
}

// --- MERGE: cells inside one section are slices of a single ramp, so the
//     colour carries across the rectangles instead of restarting in each.
//     With seam at 0 the whole section is one continuous field. ---
{
  const P = { ...defaultParams(), seam: 0, rows: 1 };
  const f = frame();
  const stops = stopsOf(f, P);
  const b = composeScore([{ share: 1, groups: [4, 4, 4, 4], cells: [], stops }], f, P, 0, 0, 1, 0, 1, 0, 1);

  assert.ok(b.length >= 4, "need several cells to test continuity");
  const inOrder = [...b].sort((x, y) => x.k - y.k);
  for (let i = 1; i < inOrder.length; i++) {
    const endOfLast = sampleRamp(inOrder[i - 1].ramp, 1);
    const startOfThis = sampleRamp(inOrder[i].ramp, 0);
    assert.ok(
      deltaE(endOfLast, startOfThis) < 0.02,
      `cells ${i - 1} and ${i} do not join: ΔE ${deltaE(endOfLast, startOfThis).toFixed(3)}`,
    );
  }
}

// --- and the seam dial actually separates them again ---
{
  const f = frame();
  const gap = (seam: number) => {
    const P = { ...defaultParams(), seam, rows: 1 };
    const b = composeScore([{ share: 1, groups: [4, 4, 4, 4], cells: [], stops: stopsOf(f, P) }], f, P, 0, 0, 1, 0, 1, 0, 1);
    const inOrder = [...b].sort((x, y) => x.k - y.k);
    let worst = 0;
    for (let i = 1; i < inOrder.length; i++) {
      worst = Math.max(worst, deltaE(sampleRamp(inOrder[i - 1].ramp, 1), sampleRamp(inOrder[i].ramp, 0)));
    }
    return worst;
  };
  assert.ok(gap(0) < 0.02, "at zero the field is continuous");
  assert.ok(gap(1) > 0.15, `at one the cells should read apart, got ${gap(1).toFixed(3)}`);
  assert.ok(gap(1) > gap(0.3) && gap(0.3) > gap(0), "and it is a dial, not a switch");
}

// --- a section change is still a cut, whatever the seam is set to ---
{
  const f = frame();
  const P = { ...defaultParams(), seam: 0, rows: 1 };
  const stops = stopsOf(f, P);
  // Two sections with deliberately different palettes.
  const other = stops.map((c) => ({ ...c, h: (c.h + 150) % 360 }));
  const b = composeScore(
    [{ share: 0.5, groups: [4, 4, 4, 4], cells: [], stops }, { share: 0.5, groups: [4, 4, 4, 4], cells: [], stops: other }],
    f, P, 0, 0, 1, 0, 1, 0, 1,
  );
  const first = b.filter((n) => Math.floor(n.k / 997) === 0);
  const second = b.filter((n) => Math.floor(n.k / 997) === 1);
  assert.ok(first.length > 0 && second.length > 0);
  const across = deltaE(
    sampleRamp(first[first.length - 1].ramp, 1),
    sampleRamp(second[0].ramp, 0),
  );
  assert.ok(across > 0.1, `the section change should still read as a cut, got ${across.toFixed(3)}`);
}

// --- a cell's reading survives into the band it paints ---
//
// It did not, for as long as the grid layout has existed. Both layouts set
// `features` on their slots, but the painter rebuilt the band without it, so
// every text block fell back to the timecode and looked entirely plausible
// while saying nothing about the music. Nothing failed; the words were just
// never the ones the analysis had earned.
for (const layout of ["score", "scatter"] as const) {
  const P = defaultParams();
  const f = frame();
  const stops = stopsOf(f, P);
  const base = { level: 0.5, brightness: 0.5, warmth: 0, flatness: 0.3, onset: 0.3, sub: 0.2, air: 0.2, root: "" };
  const sections = [
    { share: 0.5, groups: [4, 4], cells: [{ ...base, key: "E MAJOR" }, { ...base, key: "B MINOR" }], stops },
    { share: 0.5, groups: [8], cells: [{ ...base, key: "C MAJOR" }], stops },
  ];
  const bands = layout === "score"
    ? composeScore(sections, f, P, 0, 0, 1, 0, 1, 0, P.detail)
    : composeScatter(sections, f, P, 0, 0, 1, 0, 1, 0);

  assert.ok(bands.length >= 3, `${layout}: expected a band per cell, got ${bands.length}`);
  for (const b of bands) {
    assert.ok(b.features, `${layout}: band ${b.k} lost its cell's reading`);
    const expected = sections[Math.floor(b.k / 997)].cells[b.k % 997].key;
    assert.equal(b.features!.key, expected, `${layout}: band ${b.k} carries the wrong cell`);
  }
}

console.log("composition.selftest: ok");
