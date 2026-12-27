import assert from "node:assert/strict";
import { palette, moodHue, defaultPalette, packStops, vdc } from "./palette.ts";
import { deltaE } from "./color.ts";
import { oklchToRgb } from "./color.ts";
import { emptyFrame, type Frame } from "../audio/engine.ts";

const P = defaultPalette();
const frame = (over: Partial<Frame>): Frame => ({ ...emptyFrame(), level: 0.5, ...over });

const angdist = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

// --- the core claim: warm sound -> warm hue, cold sound -> cold hue ---
{
  const warm = moodHue(frame({ warmth: 0.9, brightness: 0.2 }), P);
  const cold = moodHue(frame({ warmth: -0.9, brightness: 0.85 }), P);
  assert.ok(angdist(warm, P.hueWarm) < 40, `warm sound landed at ${warm.toFixed(0)}°`);
  assert.ok(angdist(cold, P.hueCool) < 40, `cold sound landed at ${cold.toFixed(0)}°`);
}

// --- loudness must NOT move the hue. this is the rule the whole design rests on ---
{
  const f = { warmth: 0.3, brightness: 0.5 };
  const quiet = moodHue(frame({ ...f, level: 0.05 }), P);
  const loud = moodHue(frame({ ...f, level: 0.95 }), P);
  assert.ok(angdist(quiet, loud) < 0.001, `loudness shifted hue by ${angdist(quiet, loud)}°`);
}

// --- ...but loudness does move lightness ---
{
  const quiet = palette(frame({ level: 0.05 }), P);
  const loud = palette(frame({ level: 0.95 }), P);
  const meanL = (s: typeof quiet) => s.reduce((a, x) => a + x.l, 0) / s.length;
  // A smaller margin than it looks: the dark fields are held off the floor so
  // they keep their chroma, so loudness moves the light fields more than the
  // mean.
  assert.ok(meanL(loud) > meanL(quiet) + 0.12, "loud frames are lighter");
}

// --- nothing ever reaches pure black or white, and nothing is grey ---
{
  for (const lvl of [0, 0.25, 0.5, 0.75, 1]) {
    for (const s of palette(frame({ level: lvl, flatness: 0.2 }), P)) {
      assert.ok(s.l > 0.1 && s.l < 0.97, `L ${s.l} out of safe range at level ${lvl}`);
      assert.ok(s.c > 0.01, `stop went grey (C=${s.c}) at level ${lvl}`);
      const { r, g, b } = oklchToRgb(s);
      for (const v of [r, g, b]) assert.ok(v >= 0 && v <= 1, "stop is displayable");
    }
  }
}

// --- THE SEPARATION RULE: neighbouring fields must be clearly different
//     colours, because the hard edge between two columns is the whole device.
//     An evenly spaced hue ramp fails this and was what made the first build
//     read as one muddy wash. ---
{
  for (const stops of [3, 4, 5, 6, 8]) {
    const s = palette(frame({ level: 0.6, flatness: 0.2 }), { ...P, stops });
    for (let i = 1; i < s.length; i++) {
      const d = deltaE(s[i - 1], s[i]);
      assert.ok(d > 0.12, `fields ${i - 1} and ${i} of ${stops} are too close: ΔE ${d.toFixed(3)}`);
    }
  }
}

// --- lightness alternates rather than sloping, so every pair is a light
//     field against a dark one whatever the hues do ---
{
  const s = palette(frame({ level: 0.6 }), { ...P, stops: 6 });
  for (let i = 1; i < s.length; i++) {
    assert.ok(
      Math.abs(s[i].l - s[i - 1].l) > 0.1,
      `fields ${i - 1} and ${i} are the same lightness (${s[i].l.toFixed(2)})`,
    );
  }
}

// --- the radical inverse spreads consecutive indices, which is what makes
//     that separation possible ---
{
  assert.equal(vdc(0), 0);
  assert.equal(vdc(1), 0.5);
  assert.equal(vdc(2), 0.25);
  assert.equal(vdc(3), 0.75);
  for (let i = 0; i < 64; i++) assert.ok(vdc(i) >= 0 && vdc(i) < 1);
}

// --- no field ever sags toward grey ---
{
  for (const level of [0.1, 0.5, 1]) {
    for (const s of palette(frame({ level, flatness: 0.2 }), P)) {
      assert.ok(s.c > 0.035, `field went washy at level ${level}: C=${s.c.toFixed(3)}`);
    }
  }
}

// --- noisy material desaturates relative to tonal material ---
{
  const tonal = palette(frame({ flatness: 0.05 }), P);
  const noisy = palette(frame({ flatness: 0.95 }), P);
  const meanC = (x: typeof tonal) => x.reduce((a, s) => a + s.c, 0) / x.length;
  assert.ok(meanC(tonal) > meanC(noisy) * 1.3, "a hi-hat is not the loudest colour on screen");
}

// --- a kick lands low and heavy: it lifts the dark fields much more than the
//     light ones, rather than raising the gain on the whole frame. (It also
//     rotates the palette slightly warm, so the light fields are not perfectly
//     still — the claim is the difference, not stillness.) ---
{
  const calm = palette(frame({ level: 0.5 }), P);
  const hit = palette(frame({ level: 0.5, kick: 1 }), P);
  const darkLift = (hit[0].l - calm[0].l + (hit[2].l - calm[2].l)) / 2;
  const lightLift = Math.abs(hit[1].l - calm[1].l + (hit[3].l - calm[3].l)) / 2;
  assert.ok(darkLift > 0.05, `dark fields should lift on a kick, got ${darkLift.toFixed(3)}`);
  assert.ok(
    darkLift > lightLift * 2,
    `the lift belongs to the dark fields: ${darkLift.toFixed(3)} vs ${lightLift.toFixed(3)}`,
  );
}

// --- stop count is honoured and packing matches ---
{
  const s = palette(frame({}), { ...P, stops: 3 });
  assert.equal(s.length, 3);
  const packed = packStops(s, 8);
  assert.equal(packed.length, 24);
  // Float32Array, so compare with tolerance rather than exactly.
  assert.ok(Math.abs(packed[0] - s[0].l) < 1e-6);
  assert.ok(Math.abs(packed[5] - s[1].h) < 1e-3);
  assert.equal(packed[23], 0, "unused slots stay zero");
}

// --- deterministic: same frame in, same palette out ---
{
  const f = frame({ warmth: 0.2, level: 0.4, clap: 0.3 });
  assert.deepEqual(palette(f, P), palette(f, P));
}

console.log("palette.selftest: ok");
