import assert from "node:assert/strict";
import { oklchToRgb, rgbToOklch, gamutClip, mixOklch, sampleRamp, lerpHue } from "./color.ts";

// --- round trip ---
{
  for (const t of [
    { l: 0.6, c: 0.12, h: 30 },
    { l: 0.3, c: 0.05, h: 250 },
    { l: 0.85, c: 0.09, h: 150 },
  ]) {
    const back = rgbToOklch(oklchToRgb(t));
    assert.ok(Math.abs(back.l - t.l) < 0.01, `L round trip ${back.l} vs ${t.l}`);
    assert.ok(Math.abs(back.c - t.c) < 0.01, `C round trip ${back.c} vs ${t.c}`);
    assert.ok(Math.abs(((back.h - t.h + 540) % 360) - 180) < 1.5, `h round trip`);
  }
}

// --- gamut clip keeps hue, only drops chroma ---
{
  const wild = { l: 0.5, c: 0.6, h: 140 }; // far outside sRGB
  const fixed = gamutClip(wild);
  assert.ok(fixed.c < wild.c, "chroma reduced");
  assert.equal(fixed.h, wild.h, "hue untouched");
  assert.equal(fixed.l, wild.l, "lightness untouched");
  const { r, g, b } = oklchToRgb(fixed);
  for (const v of [r, g, b]) assert.ok(v >= 0 && v <= 1, "result is displayable");
}

// --- hue takes the short way round ---
{
  assert.ok(Math.abs(lerpHue(350, 10, 0.5) - 0) < 1e-6, "350->10 passes through 0, not 180");
  assert.ok(Math.abs(lerpHue(10, 350, 0.5) - 0) < 1e-6, "and the same in reverse");
}

// --- THE ONE THAT MATTERS: the middle of a ramp must not go grey ---
{
  const blue = { l: 0.5, c: 0.16, h: 260 };
  const yellow = { l: 0.5, c: 0.16, h: 95 };

  // what a naive sRGB lerp does
  const a = oklchToRgb(blue);
  const b = oklchToRgb(yellow);
  const srgbMid = rgbToOklch({ r: (a.r + b.r) / 2, g: (a.g + b.g) / 2, b: (a.b + b.b) / 2 });

  // what we do
  const oursMid = mixOklch(blue, yellow, 0.5, 0.03);

  assert.ok(srgbMid.c < 0.06, `sRGB midpoint should be muddy, got C=${srgbMid.c.toFixed(3)}`);
  assert.ok(
    oursMid.c >= Math.min(blue.c, yellow.c),
    `our midpoint must not sag: ${oursMid.c.toFixed(3)} < ${blue.c}`,
  );
  assert.ok(oursMid.c > srgbMid.c * 2.5, "and must be dramatically more colourful than sRGB");
}

// --- chroma never goes negative even with a nasty bump ---
{
  const m = mixOklch({ l: 0.5, c: 0, h: 0 }, { l: 0.5, c: 0, h: 180 }, 0.5, -1);
  assert.ok(m.c >= 0, "chroma clamped at zero");
}

// --- multi-stop ramp hits its stops at the ends ---
{
  const stops = [
    { l: 0.2, c: 0.05, h: 20 },
    { l: 0.6, c: 0.15, h: 180 },
    { l: 0.9, c: 0.08, h: 300 },
  ];
  assert.equal(sampleRamp(stops, 0).h, 20);
  assert.equal(sampleRamp(stops, 1).h, 300);
  assert.ok(Math.abs(sampleRamp(stops, 0.5).h - 180) < 1e-6, "middle stop is reached exactly");
}

console.log("color.selftest: ok");
