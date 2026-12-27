/**
 * The track, when there is no track.
 *
 * Everything the composition knows how to draw — sections, cells, the key, the
 * poster — is built from a whole-track analysis, which a file has and a live
 * input never will. The layouts degrade to a single flat band without one, so
 * plugging a mixer in used to turn the instrument into a lamp.
 *
 * The fix is not a second set of live-only layouts. It is to notice that a
 * whole track is only ever a window with an end: so this keeps a window of the
 * recent past and hands it over in exactly the shape `analyseFile` returns.
 * Score, scatter, labels, key detection and the journey then all work live,
 * unchanged, reading the last couple of minutes instead of the whole piece.
 *
 * No new signal processing. The engine already computes, per frame, every
 * number a Moment holds; this collects them and runs the same `findBoundaries`
 * and `buildSections` a file goes through.
 */

import { tempoFromEnvelope } from "./features.ts";
import type { Moment, TrackAnalysis } from "./offline.ts";
import { BEATS_PER_BAR } from "./offline.ts";
import { buildSections, findBoundaries } from "./sections.ts";
import { MOMENT_HZ } from "./engine.ts";

/**
 * How much of the past is "now", in seconds, until someone says otherwise.
 *
 * Two minutes. Long enough that the section finder has something to find —
 * its shortest section is eight seconds and it wants several — and short
 * enough that the frame is about what is playing rather than about what was
 * playing when the set started. It is also roughly how long a DJ holds one
 * idea, which is the thing the sections are trying to catch.
 *
 * A starting point rather than a fact: it is on the rail, because what the
 * frame should be about is a judgement and it is not mine to make.
 */
export const WINDOW_SECONDS = 120;

/** The range the control offers, in seconds. */
export const WINDOW_MIN = 20;
export const WINDOW_MAX = 300;

/**
 * How often the structure is worked out again.
 *
 * The self-similarity pass is the expensive part, and nothing it finds moves
 * fast. Every two seconds is far quicker than a section change and cheap
 * enough to sit inside the animation frame without showing.
 */
const REBUILD_SECONDS = 2;

/**
 * How little is too little to describe.
 *
 * Under this there is no envelope to read a tempo off and no arc to cut into
 * sections, so it reports nothing and the caller keeps the single live band
 * it would have shown anyway. Saying "one section, 120 BPM" from two seconds
 * of audio would be a guess wearing the clothes of a measurement.
 */
const ENOUGH_SECONDS = 10;

export class LiveTrack {
  private ring: Moment[] = [];
  private built: TrackAnalysis | null = null;
  private builtAt = -Infinity;
  private builtBar = -1;

  /**
   * Where the window starts on the input's own clock, in seconds.
   *
   * The analysis it hands out is rebased to start at zero, because everything
   * downstream assumes a track starts when it starts. This is what was
   * subtracted, so bar numbers can still count from when listening began
   * rather than restarting every time the window slides.
   */
  offset = 0;

  /** The loudest transient in the window, for scaling a section's mean onset. */
  peakOnset = 1;

  /**
   * Bumped on every rebuild, so a caller can tell a new structure from the
   * same one handed back. The poster and the rail are rebuilt from this, and
   * redoing them every frame would cost more than the analysis does.
   */
  version = 0;

  private windowSeconds: number;

  constructor(windowSeconds = WINDOW_SECONDS) {
    this.windowSeconds = windowSeconds;
  }

  push(m: Moment) {
    this.ring.push(m);
    this.trim();
  }

  /**
   * Change how much of the past counts as now.
   *
   * Takes effect on the spot rather than at the next scheduled rebuild: it
   * is a control, and one that answers two seconds late reads as broken.
   * Lengthening it does not conjure the audio that was already dropped — the
   * window grows forward from here, which is the honest behaviour and the
   * only possible one.
   */
  setWindow(seconds: number) {
    const want = Math.max(WINDOW_MIN, Math.min(WINDOW_MAX, seconds));
    if (want === this.windowSeconds) return;
    this.windowSeconds = want;
    this.trim();
    this.builtAt = -Infinity;
  }

  /** Drop whatever has fallen out of the back of the window. */
  private trim() {
    const n = this.ring.length;
    if (n === 0) return;
    const cut = this.ring[n - 1].t - this.windowSeconds;
    if (this.ring[0].t >= cut) return;
    let i = 0;
    while (i < n && this.ring[i].t < cut) i++;
    this.ring.splice(0, i);
  }

  clear() {
    this.ring = [];
    this.built = null;
    this.builtAt = -Infinity;
    this.builtBar = -1;
    this.offset = 0;
    this.peakOnset = 1;
    this.version = 0;
  }

  /** Seconds of audio held. */
  get span(): number {
    const n = this.ring.length;
    return n > 1 ? this.ring[n - 1].t - this.ring[0].t : 0;
  }

  /**
   * The window as a track, or null while there is too little of it.
   *
   * `barSeconds` only snaps the boundaries the novelty pass already found, so
   * changing the meter is cheap and forces a rebuild rather than waiting for
   * the next one — the frame should answer the control immediately.
   */
  analysis(barSeconds = 0): TrackAnalysis | null {
    const n = this.ring.length;
    if (n < 2) return null;
    const now = this.ring[n - 1].t;
    if (this.span < ENOUGH_SECONDS) return null;

    const stale = now - this.builtAt >= REBUILD_SECONDS || barSeconds !== this.builtBar;
    if (!stale && this.built) return this.built;
    this.builtAt = now;
    this.builtBar = barSeconds;
    this.built = this.rebuild(barSeconds);
    return this.built;
  }

  private rebuild(barSeconds: number): TrackAnalysis {
    this.version++;
    const start = this.ring[0].t;
    this.offset = start;

    // Normalised against the window's own peak, as a file is normalised
    // against the track's. Without it a quiet passage would read as a quiet
    // *track* and the whole frame would dim, when what has actually happened
    // is that the last two minutes were quiet — which is a relative fact.
    let peakLevel = 0;
    let peakOnset = 1e-9;
    for (const m of this.ring) {
      if (m.level > peakLevel) peakLevel = m.level;
      if (m.onset > peakOnset) peakOnset = m.onset;
    }
    this.peakOnset = peakOnset;

    const scale = peakLevel > 1e-5 ? 1 / peakLevel : 1;
    const moments: Moment[] = this.ring.map((m) => ({
      ...m,
      t: m.t - start,
      level: Math.min(1, m.level * scale),
    }));

    const duration = moments[moments.length - 1].t;
    const env = moments.map((m) => m.onset);
    const tempo = tempoFromEnvelope(env, MOMENT_HZ);

    // The caller's meter when it gave one; the detector's own otherwise, and
    // only where it is worth trusting. Same rule the file path uses.
    const bar =
      barSeconds > 0
        ? barSeconds
        : tempo.confidence > 0.3 && tempo.bpm > 0
          ? (60 / tempo.bpm) * BEATS_PER_BAR
          : 0;

    const boundaries = findBoundaries(moments, duration);
    return {
      duration,
      bpm: tempo.bpm,
      bpmConfidence: tempo.confidence,
      moments,
      peakLevel,
      sections: buildSections(moments, duration, boundaries, bar),
      boundaries,
    };
  }
}
