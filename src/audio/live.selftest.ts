import assert from "node:assert/strict";
import { LiveTrack, WINDOW_MAX, WINDOW_MIN, WINDOW_SECONDS } from "./live.ts";
import { MOMENT_HZ } from "./engine.ts";
import type { Moment } from "./offline.ts";

const STEP = 1 / MOMENT_HZ;

type Kind = { warmth: number; brightness: number; flatness: number; level: number;
              bands: Moment["bands"] };

const QUIET_WARM: Kind = {
  warmth: 0.8, brightness: 0.2, flatness: 0.1, level: 0.25,
  bands: { sub: 0.5, low: 0.4, mid: 0.15, high: 0.03, air: 0.01 },
};
const LOUD_BRIGHT: Kind = {
  warmth: -0.7, brightness: 0.85, flatness: 0.5, level: 0.95,
  bands: { sub: 0.05, low: 0.1, mid: 0.3, high: 0.6, air: 0.7 },
};

/**
 * Feed a LiveTrack as the engine would: one moment at a time, on a clock that
 * keeps running. `bpm` puts a transient on every beat so the tempo reader has
 * an envelope to work with.
 */
function feed(
  live: LiveTrack,
  parts: [Kind, number][],
  bpm = 0,
  from = 0,
): number {
  let t = from;
  for (const [kind, seconds] of parts) {
    const end = t + seconds;
    while (t < end) {
      const beats = bpm > 0 ? (t * bpm) / 60 : 0;
      live.push({
        t,
        chroma: new Float32Array(12),
        level: kind.level,
        warmth: kind.warmth,
        brightness: kind.brightness,
        flatness: kind.flatness,
        // A spike at the top of each beat, nothing between.
        onset: bpm > 0 && beats % 1 < STEP * bpm / 60 + 1e-9 ? 1 : 0.02,
        bands: kind.bands,
      });
      t += STEP;
    }
  }
  return t;
}

// --- too little to describe says nothing, rather than describing it anyway ---
{
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 4]]);
  assert.equal(live.analysis(), null, "4 seconds should not produce a track");
  assert.ok(live.span > 3 && live.span < 5, `span read ${live.span.toFixed(1)}s`);
}

// --- a window that plainly changes is cut where it changed ---
{
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 40], [LOUD_BRIGHT, 40]]);
  const a = live.analysis();
  assert.ok(a, "80 seconds should produce a track");
  assert.ok(a.sections.length >= 2, `expected a cut, got ${a.sections.length} section(s)`);
  const cut = a.sections[1].start;
  assert.ok(Math.abs(cut - 40) < 6, `cut at ${cut.toFixed(1)}s, expected ~40`);
}

// --- the window it hands over starts at zero, whatever the clock says ---
//     Everything downstream — shares, bar numbers, the poster — assumes a
//     track begins when it begins. The offset is kept so bar numbers can
//     still count from when listening started.
{
  const live = new LiveTrack(30);
  // Run well past the window, so the oldest moment held is far from t=0.
  feed(live, [[QUIET_WARM, 100], [LOUD_BRIGHT, 100]]);
  const a = live.analysis();
  assert.ok(a, "expected a track");
  assert.equal(a.moments[0].t, 0, "the window must be rebased to zero");
  assert.ok(a.duration <= 31, `window ran to ${a.duration.toFixed(1)}s, cap is 30`);
  assert.ok(live.offset > 160, `offset read ${live.offset.toFixed(1)}s, expected ~170`);
  for (const s of a.sections) {
    assert.ok(s.start >= 0 && s.end <= a.duration + 1e-6, "a section left the window");
  }
}

// --- the window forgets: holding a long set must not grow without end ---
{
  const live = new LiveTrack(20);
  feed(live, [[QUIET_WARM, 600]]);
  assert.ok(live.span <= 21, `held ${live.span.toFixed(1)}s of a 20s window`);
  const a = live.analysis();
  assert.ok(a && a.moments.length < 20 * MOMENT_HZ + 4, `held ${a?.moments.length} moments`);
}

// --- a steady pulse is read as a tempo, from the window's own envelope ---
{
  const live = new LiveTrack();
  feed(live, [[LOUD_BRIGHT, 60]], 128);
  const a = live.analysis();
  assert.ok(a, "expected a track");
  // Octave errors are a fact of tempo detection; half or double is a correct
  // reading of the same pulse, and the meter control is what resolves it.
  const ratio = a.bpm / 128;
  assert.ok(
    Math.abs(ratio - 1) < 0.06 || Math.abs(ratio - 0.5) < 0.06 || Math.abs(ratio - 2) < 0.06,
    `read ${a.bpm.toFixed(1)} BPM from a 128 BPM pulse`,
  );
}

// --- level is normalised against the window, not against some absolute ---
//     A quiet two minutes is a quiet *passage*; the frame should not dim as
//     though the whole piece were quiet.
{
  const live = new LiveTrack();
  feed(live, [[{ ...QUIET_WARM, level: 0.04 }, 40]]);
  const a = live.analysis();
  assert.ok(a, "expected a track");
  const top = Math.max(...a.moments.map((m) => m.level));
  assert.ok(top > 0.95, `quiet window peaked at ${top.toFixed(2)}, expected ~1`);
}

// --- it is not rebuilt on every frame, and a meter change is not made to wait ---
{
  const live = new LiveTrack();
  let t = feed(live, [[QUIET_WARM, 40], [LOUD_BRIGHT, 40]]);
  const first = live.analysis();
  t = feed(live, [[LOUD_BRIGHT, 0.5]], 0, t);
  assert.equal(live.analysis(), first, "rebuilt half a second later");

  // A new meter has to show at once: it is a control, and a control that
  // answers two seconds late reads as broken.
  const snapped = live.analysis(2);
  assert.notEqual(snapped, first, "a meter change should force a rebuild");
  assert.ok(snapped, "expected a track");
}

// --- the default window is the one the comment claims ---
{
  assert.equal(WINDOW_SECONDS, 120);
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 200]]);
  assert.ok(live.span <= WINDOW_SECONDS + 1, `held ${live.span.toFixed(1)}s`);
}

// --- the window is a control, and it answers at once ---
{
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 100], [LOUD_BRIGHT, 100]]);
  const wide = live.analysis();
  assert.ok(wide && wide.duration > 110, `expected the default window, got ${wide?.duration}`);

  live.setWindow(40);
  const tight = live.analysis();
  assert.ok(tight, "expected a track");
  assert.notEqual(tight, wide, "a new window must rebuild now, not in two seconds");
  assert.ok(tight.duration <= 41, `window set to 40s held ${tight.duration.toFixed(1)}s`);
  assert.ok(live.span <= 41, `ring still holds ${live.span.toFixed(1)}s`);
}

// --- the times a cell can state stay true across a window change ---
//     The offset moves when the window is trimmed, so what a cell says about
//     when it was must come out of the two together.
{
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 150], [LOUD_BRIGHT, 150]]);
  const before = live.analysis();
  assert.ok(before, "expected a track");
  const endBefore = live.offset + before.duration;

  live.setWindow(30);
  const after = live.analysis();
  assert.ok(after, "expected a track");
  const endAfter = live.offset + after.duration;
  assert.ok(
    Math.abs(endAfter - endBefore) < 0.1,
    `now moved from ${endBefore.toFixed(1)}s to ${endAfter.toFixed(1)}s`,
  );
}

// --- a longer window does not invent the audio it never kept ---
{
  const live = new LiveTrack(30);
  feed(live, [[QUIET_WARM, 200]]);
  live.setWindow(300);
  assert.ok(live.span <= 31, `lengthening conjured ${live.span.toFixed(1)}s`);
  const a = live.analysis();
  assert.ok(a && a.duration <= 31, "the window grows forward, not backward");
}

// --- the control's range is the one it offers, and nothing outside it ---
{
  const live = new LiveTrack();
  feed(live, [[QUIET_WARM, 400]]);
  live.setWindow(1);
  assert.ok(live.span >= WINDOW_MIN - 1, `clamped low to ${live.span.toFixed(1)}s`);
  live.setWindow(99999);
  feed(live, [[QUIET_WARM, 400]], 0, 400);
  assert.ok(live.span <= WINDOW_MAX + 1, `clamped high to ${live.span.toFixed(1)}s`);
  assert.ok(WINDOW_MIN < WINDOW_SECONDS && WINDOW_SECONDS < WINDOW_MAX, "the default sits inside the range");
}

console.log("live.selftest: ok");
