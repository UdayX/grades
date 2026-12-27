/**
 * The beat grid, taken from the DJ software instead of guessed at.
 *
 * Everything else here reads tempo out of the signal, which is the only
 * option for a record or a room. But DJ software already knows: it has the
 * track's grid, it knows where the downbeat is, and it will send that out as
 * MIDI clock. Traktor, rekordbox and Ableton all do; a controller passing its
 * own clock through does too. Taking it is both exact and free, and it holds
 * through the passages where detection is weakest — a breakdown with no drums
 * in it is precisely where a detector drifts and a clock does not.
 *
 * MIDI clock is twenty-four ticks to the quarter note and nothing else: no
 * tempo number, no bar count, no time signature. So the tempo here is
 * measured from the spacing of the ticks, and the bar comes from counting
 * beats since Start — which is the DJ software's own downbeat if it started
 * on one, and nothing at all if it did not. That limit is the protocol's.
 *
 * The maths is kept apart from Web MIDI so it can be driven with a list of
 * timestamps and checked.
 */

/** Ticks per quarter note. Fixed by the MIDI spec. */
export const PPQ = 24;

/** How long a silence means the clock has gone away, in ms. */
const LOST_MS = 500;

/** How many tick intervals the tempo is averaged over: one beat's worth. */
const WINDOW = PPQ;

export class MidiClock {
  /** The tempo the clock is running at, 0 before it is known. */
  bpm = 0;
  /** Beats counted since Start. Fractional between ticks. */
  private ticks = 0;
  private lastTick = 0;
  private intervals: number[] = [];
  /** True between Start/Continue and Stop. */
  running = false;
  /** Which port the ticks are arriving on. */
  portName = "";

  /** Has a tick arrived recently enough to believe? */
  locked(now: number): boolean {
    return this.bpm > 0 && this.lastTick > 0 && now - this.lastTick < LOST_MS;
  }

  /** One 0xF8. `now` in milliseconds. */
  tick(now: number) {
    if (this.lastTick > 0) {
      const dt = now - this.lastTick;
      // A gap means the transport was away, not that the tempo collapsed to
      // 3 BPM. Drop the history rather than averaging a pause into it.
      if (dt > LOST_MS) this.intervals = [];
      else {
        this.intervals.push(dt);
        if (this.intervals.length > WINDOW) this.intervals.shift();
      }
    }
    this.lastTick = now;
    this.ticks++;

    if (this.intervals.length >= 4) {
      const mean = this.intervals.reduce((a, b) => a + b, 0) / this.intervals.length;
      // A quarter note is PPQ ticks, so a tick is 60000/(bpm*PPQ) ms.
      if (mean > 0.5) this.bpm = 60000 / (mean * PPQ);
    }
  }

  /** 0xFA — back to the top. The one chance there is at a downbeat. */
  start() {
    this.ticks = 0;
    this.running = true;
  }

  /** 0xFB — carry on from where it stopped. The count is not reset. */
  resume() {
    this.running = true;
  }

  /** 0xFC. */
  stop() {
    this.running = false;
  }

  /**
   * Beats since Start, interpolated between ticks.
   *
   * A tick every twenty milliseconds is coarse enough to see as a stutter on
   * anything that moves with the beat, so the phase runs on between them —
   * capped at one tick's worth, because past that the clock has stopped
   * arriving and guessing further would be inventing a tempo rather than
   * following one.
   */
  beatsAt(now: number): number {
    const beats = this.ticks / PPQ;
    if (!this.locked(now) || this.bpm <= 0) return beats;
    const tickMs = 60000 / (this.bpm * PPQ);
    const ahead = Math.min(tickMs, Math.max(0, now - this.lastTick));
    return beats + ahead / tickMs / PPQ;
  }

  reset() {
    this.bpm = 0;
    this.ticks = 0;
    this.lastTick = 0;
    this.intervals = [];
    this.running = false;
    this.portName = "";
  }

  /**
   * One raw MIDI message. Returns true if it was a clock message.
   *
   * Only the four System Realtime bytes matter, and they can appear anywhere,
   * including inside another message — so this looks at the status byte and
   * ignores everything else on the port. Notes and CC from a controller pass
   * straight through without being mistaken for transport.
   */
  message(status: number, now: number): boolean {
    switch (status) {
      case 0xf8: this.tick(now); return true;
      case 0xfa: this.start(); return true;
      case 0xfb: this.resume(); return true;
      case 0xfc: this.stop(); return true;
      default: return false;
    }
  }
}

export type MidiHandle = { close: () => void };

/**
 * Listen for clock on every MIDI input.
 *
 * Every input rather than a chosen one: the port a DJ application sends clock
 * on is an implementation detail of that application's setup (an IAC bus, a
 * controller's own port, a virtual port the app makes), and asking someone to
 * identify it before anything works is asking them to debug. The port that
 * actually sends clock names itself by sending, and that name is reported.
 *
 * Rejects where the browser has no Web MIDI, which the caller should say
 * plainly rather than silently doing nothing.
 */
export async function listenForClock(
  clock: MidiClock,
  onChange?: () => void,
): Promise<MidiHandle> {
  const nav = navigator as Navigator & {
    requestMIDIAccess?: (o?: { sysex: boolean }) => Promise<MIDIAccess>;
  };
  if (!nav.requestMIDIAccess) throw new Error("This browser has no MIDI support");

  const access = await nav.requestMIDIAccess({ sysex: false });
  const bound = new Set<MIDIInput>();

  const onMessage = (e: MIDIMessageEvent) => {
    const data = e.data;
    if (!data || data.length === 0) return;
    const port = e.target as MIDIInput | null;
    // performance.now(), not the event's own timeStamp: the rest of the app
    // runs on the animation clock and the two have different origins in some
    // browsers, which would put the beat phase an arbitrary distance out.
    if (clock.message(data[0], performance.now())) {
      if (port?.name && clock.portName !== port.name) clock.portName = port.name;
      onChange?.();
    }
  };

  const bind = () => {
    for (const input of access.inputs.values()) {
      if (bound.has(input)) continue;
      bound.add(input);
      input.addEventListener("midimessage", onMessage as EventListener);
    }
  };
  bind();
  // A port appearing later is the normal case: the DJ application is usually
  // opened after the browser.
  access.addEventListener("statechange", bind);

  return {
    close: () => {
      for (const input of bound) input.removeEventListener("midimessage", onMessage as EventListener);
      bound.clear();
      access.removeEventListener("statechange", bind);
      clock.reset();
    },
  };
}
