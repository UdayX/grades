/** A look travels as a link, and a link from a stranger cannot reach past its controls. */

import assert from "node:assert";
import { defaultParams } from "./state.ts";
import { encode, decode, link } from "./share.ts";

// An untouched app hands out no look.
{
  assert.equal(encode(defaultParams()), "", "defaults should encode to nothing");
}

// What was changed comes back, and what was not stays default.
{
  const a = defaultParams();
  a.layout = "scatter";
  a.angle = 37;
  a.seed = 12345;
  a.palette.spread = 300;
  a.darkPage = true;

  const b = defaultParams();
  assert.ok(decode(encode(a), b), "a real look should apply");
  assert.equal(b.layout, "scatter");
  assert.equal(b.angle, 37);
  assert.equal(b.seed, 12345);
  assert.equal(b.palette.spread, 300);
  assert.equal(b.darkPage, true);
  assert.equal(b.detail, defaultParams().detail, "untouched stays default");
  assert.equal(b.clock, defaultParams().clock);
}

// Only the difference travels, so a small change is a short link.
{
  const a = defaultParams();
  a.angle = 37;
  const small = encode(a);
  a.palette.chroma = 0.3;
  a.palette.contrast = 0.1;
  a.flow = 0.9;
  a.speed = 2;
  assert.ok(encode(a).length > small.length, "more changes, longer link");
  assert.ok(small.length < 40, `one change should stay short, got ${small.length}`);
}

// A value past its control's range is clamped, not obeyed.
{
  const p = defaultParams();
  assert.ok(decode(`#p=${btoa(JSON.stringify({ detail: 1e9, repeat: -50, speed: 999 }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`, p));
  assert.equal(p.detail, 1, "detail clamps to its maximum");
  assert.equal(p.repeat, 1, "cells clamp to their minimum");
  assert.equal(p.speed, 3, "speed clamps to its maximum");
}

// Integer controls stay whole.
{
  const p = defaultParams();
  const hash = `#p=${btoa(JSON.stringify({ beatsPerBar: 5.7, seed: 42.9 }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  decode(hash, p);
  assert.equal(p.beatsPerBar, 6);
  assert.equal(p.seed, 43);
}

// A key nobody listed cannot be set, whatever a link says.
{
  const p = defaultParams();
  const before = JSON.stringify(p);
  // A raw string, so "__proto__" really is a key and not a literal's prototype.
  const raw = '{"nonsense":1,"layout":"nope","__proto__":{"polluted":true},' +
    '"constructor":{"prototype":{"polluted":true}}}';
  const hash = `#p=${btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  decode(hash, p);
  assert.equal(JSON.stringify(p), before, "unknown keys and bad enums change nothing");
  assert.equal(({} as Record<string, unknown>).polluted, undefined, "no prototype pollution");
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined,
    "Object.prototype untouched");
}

// Rubbish opens the app, it does not break it.
{
  for (const bad of ["", "#", "#p=", "#p=!!!!", "#p=" + btoa("not json"), "#other=1"]) {
    const p = defaultParams();
    const before = JSON.stringify(p);
    assert.equal(decode(bad, p), false, `${bad || "(empty)"} should not apply`);
    assert.equal(JSON.stringify(p), before, `${bad || "(empty)"} should change nothing`);
  }
}

// A link keeps where the app is served from, and the track it was given.
{
  const p = defaultParams();
  p.angle = 90;
  const url = link(p, "https://udayx.github.io/grades/?track=demo.mp3#p=old");
  assert.ok(url.startsWith("https://udayx.github.io/grades/?track=demo.mp3#p="), url);
  assert.ok(!url.includes("p=old"), "the old look is replaced, not appended");

  const back = defaultParams();
  decode(new URL(url).hash, back);
  assert.equal(back.angle, 90);
}

// Nothing changed, nothing in the hash.
{
  assert.equal(link(defaultParams(), "https://example.com/grades/"), "https://example.com/grades/");
}

console.log("share.selftest: ok");
