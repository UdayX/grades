import assert from "node:assert/strict";
import { MidiClock, PPQ } from "./midi-clock.ts";

/** Milliseconds between ticks at a tempo. */
const tickMs = (bpm: number) => 60000 / (bpm * PPQ);

/** Run a clock at a tempo for a number of beats, from `from` ms. */
function run(c: MidiClock, bpm: number, beats: number, from = 0): number {
  let t = from;
  for (let i = 0; i < beats * PPQ; i++) {
    t += tickMs(bpm);
    c.tick(t);
  }
  return t;
}

// --- the tempo is read off the spacing of the ticks ---
{
  for (const bpm of [92, 124, 128, 174]) {
    const c = new MidiClock();
    const t = run(c, bpm, 4);
    assert.ok(
      Math.abs(c.bpm - bpm) < 0.01,
      `${bpm} BPM of clock read as ${c.bpm.toFixed(2)}`,
    );
    assert.ok(c.locked(t), "should be locked while ticks are arriving");
  }
}

// --- nothing is claimed before there is enough to claim it from ---
{
  const c = new MidiClock();
  assert.equal(c.bpm, 0);
  assert.equal(c.locked(0), false);
  c.tick(0);
  c.tick(tickMs(128));
  assert.equal(c.bpm, 0, "two ticks is not a tempo");
}

// --- the clock is let go when the ticks stop ---
{
  const c = new MidiClock();
  const t = run(c, 128, 4);
  assert.ok(c.locked(t + 100), "100ms later it is still running");
  assert.equal(c.locked(t + 900), false, "900ms of silence is a stopped clock");
}

// --- a pause is not a tempo change ---
//     Pulling the needle and putting it back must not average the gap into
//     the tempo, which would read a 128 BPM clock as 3 BPM for a beat.
{
  const c = new MidiClock();
  let t = run(c, 128, 4);
  t += 4000; // away
  c.tick(t);
  t = run(c, 128, 4, t);
  assert.ok(Math.abs(c.bpm - 128) < 0.01, `after a pause, read ${c.bpm.toFixed(2)}`);
}

// --- Start is the downbeat, and beats count from it ---
{
  const c = new MidiClock();
  run(c, 120, 8);
  c.start();
  assert.equal(c.beatsAt(0), 0, "Start must put the count back to zero");
  const t = run(c, 120, 3, 0);
  assert.ok(
    Math.abs(c.beatsAt(t) - 3) < 0.02,
    `three beats after Start read as ${c.beatsAt(t).toFixed(3)}`,
  );
}

// --- the phase runs on between ticks, but never past one ---
//     A tick every twenty milliseconds is a visible stutter on anything
//     moving with the beat; running past one tick would be inventing tempo.
{
  const c = new MidiClock();
  c.start();
  const t = run(c, 120, 1, 0);
  const atTick = c.beatsAt(t);
  const half = c.beatsAt(t + tickMs(120) / 2);
  assert.ok(half > atTick, "the phase should move between ticks");
  assert.ok(
    Math.abs(half - atTick - 0.5 / PPQ) < 1e-6,
    `half a tick advanced ${(half - atTick).toFixed(5)} beats`,
  );

  const far = c.beatsAt(t + tickMs(120) * 10);
  assert.ok(
    Math.abs(far - atTick - 1 / PPQ) < 1e-6,
    "the phase must not run on past a single tick",
  );
}

// --- only the four transport bytes are transport ---
//     A controller sends notes and CC down the same port; mistaking one for
//     a clock tick would drag the tempo around every time someone nudged a
//     knob.
{
  const c = new MidiClock();
  assert.equal(c.message(0x90, 0), false, "note on is not transport");
  assert.equal(c.message(0xb0, 0), false, "control change is not transport");
  assert.equal(c.message(0xfe, 0), false, "active sensing is not transport");
  assert.equal(c.message(0xf8, 0), true);
  assert.equal(c.message(0xfa, 0), true);
  assert.equal(c.message(0xfc, 0), true);
  assert.equal(c.running, false, "Stop should leave it not running");
  c.message(0xfb, 0);
  assert.equal(c.running, true, "Continue should set it running again");
}

// --- Continue does not move the count; Start does ---
{
  const c = new MidiClock();
  c.start();
  const t = run(c, 120, 2, 0);
  const before = c.beatsAt(t);
  c.resume();
  assert.equal(c.beatsAt(t), before, "Continue must not reset the count");
}

console.log("midi-clock.selftest: ok");
