# grades

### [udayx.github.io/grades](https://udayx.github.io/grades/)

**Music as a gradient.** Drop in a track and the whole piece lays
itself out as hard-edged fields of colour — cut where the music changes, sized
by how long each stretch lasts, coloured by how it actually sounds. Then play
with it like a synth.

![A frame of the score layout: blocks of deep violet, cyan, green and ochre, with type reading A MAJOR / BARS 20–22 set into the composition](docs/images/score.png)

Everything in that image was read off the audio. The cuts are where the track
changes. The colours come from its brightness, warmth and noisiness. The words
are the key the detector actually found and the bars those blocks cover. No
part of it is a random seed dressed up as a design.

---

## Contents

- [What it is](#what-it-is)
- [The four things it draws](#the-four-things-it-draws)
- [Run it](#run-it)
- [Walkthrough](#walkthrough)
- [How it works](#how-it-works)
- [Live input and DJ software](#live-input-and-dj-software)
- [Development](#development)
- [Known limits](#known-limits)
- [Licence](#licence)

---

## What it is

A local web app. Nothing is uploaded — your file is decoded in the browser and
never leaves it.

The premise is that a gradient is a reasonable notation for music. Both are
one thing becoming another over time. So: the frame is divided into cells, one
per musical unit, and each cell holds a gradient that sweeps through colours
chosen from what that stretch of the track sounds like.

Two rules shaped most of the work:

**It must not go grey in the middle.** Interpolating colour in sRGB sends a
blue-to-orange sweep through mud. Every colour decision happens in
[Oklch](https://bottosson.github.io/posts/oklab/) instead — perceptual
lightness, real chroma, shortest-path hue — then gets clipped back into the
display's gamut at the end.

**The music decides, not a hash.** How many cells there are, where they divide,
how big each one is, what shape it takes, where it sits, which way it leans,
how many colours its sweep passes through — all of it is read off the track.
One slider (`Detail`) moves the threshold a change has to clear to become a
cut. It decides nothing on its own.

---

## The four things it draws

### Score — the whole piece at once

![The score layout](docs/images/score.png)

Every section gets a band as wide as its share of the running time, subdivided
into cells on the bar grid. The section playing now draws from the live audio
and moves; the rest sit still at their own average. You are looking at the
entire track, with your position in it alive.

### Scatter — the same music, as a composition

![The scatter layout: slender gradient strips fanned across a white ground](docs/images/scatter.png)

The same musical units, but as separate turned strips on open ground. Length
comes from the cell's rank by loudness and transients; thickness from its
level; lean from how noisy it is relative to the rest. Largest strips are laid
down first, so the small bright ones land on top.

### Scroll — an endless partition

![The scroll layout: columns of colour sliding past, with timecodes set in white blocks](docs/images/scroll.png)

One column per clock cycle, sliding past. Good for long listening and for
projection, because it never resolves into a picture you have already seen.

### The take — one frame for the whole track

![The take poster: the whole track as vertical bands, orange through purple to green, with a fine horizontal striation from the onsets](docs/images/take.png)

Press `P`. Position along the axis *is* time: left edge is the first bar, right
edge the last. Each column carries that moment's colour, by exactly the same
rules the live visual uses, and the fine striation running through it is the
track's own rhythm. It is the summary of the piece as a single image.

---

## Run it

It is live at **[udayx.github.io/grades](https://udayx.github.io/grades/)** —
press *Play the demo* and it runs in the browser, with nothing to install.

To run it yourself you need [Node](https://nodejs.org) 22.6 or newer (the test
runner uses native TypeScript stripping).

```bash
git clone https://github.com/UdayX/grades.git
```

```bash
cd grades && npm install
```

```bash
npm run dev
```

Open the URL it prints, then drag an MP3, WAV, FLAC or M4A onto the window.

To jump straight to a file in `public/`, append `?track=`:

```bash
open "http://localhost:5181/?track=/test-124bpm.wav"
```

---

## Walkthrough

### 1. Load a track

Drop a file on the window, or click **Choose a file**. A progress line reads
the track: it decodes the whole file and runs a full analysis pass before it
draws anything, which takes about a second and a half for five minutes of
audio.

While that is happening the canvas idles on a slow drift at 72 BPM — not a
black rectangle, because you should be able to set up a look before you commit
a track to it.

### 2. What you are looking at

![The full interface: canvas on the left, the take strip beneath it, the control rail on the right](docs/images/interface.jpg)

- **The canvas.** The composition. Click **Full screen** or press `F`.
- **The tempo pill**, top left, next to the track name. It says `123 BPM`, or
  `123 BPM · unsure` when the detector is not confident, and names the MIDI
  port instead when a clock is driving it.
- **The take**, along the bottom: the whole track as one strip, with a hairline
  at each section boundary and a playhead. Click or drag it to scrub.
- **The rail**, on the right: five groups of controls, in the order you
  actually work.

A control that does nothing in the current layout stays visible but goes out of
play, dimmed, with the reason where its value would be — `Scatter only`,
`Scroll uses cells`, `Live input only`. Hiding it would mean you never learn
the capability is there.

### 3. The rail

**Cut** — how the frame divides.

| Control | What it does |
| --- | --- |
| `Layout` | Score, Scatter or Scroll. |
| `Beats a bar` | How to count the beats the detector found. Nothing can tell 6/8 from 3/4 — that is feel, not signal — so this is yours. |
| `Detail` | How freely the music is allowed to cut the frame. At the top, every change above nothing becomes its own cell; at the bottom, only stark ones do. The readout tells you how many cells that came to. |
| `Window` | Live input only: how much of the past counts as "now". |
| `Cells` | Only when there is no tempo to grid to, or in Scroll. |
| `Angle` | The direction the columns run. |
| `Page` | Scatter only: light or dark ground. |

**Colour** — `Tune` turns the whole palette, `Spread` sets how far apart its
hues sit, `Chroma` and `Contrast` do what they say, `Fields` is how many
colours a cell can draw from, `Section turn` rotates the palette at each
section boundary, and `Drift` turns it slowly over time.

**Gradient** — how colour moves inside and between cells. `Blend` runs from
hard chromatic edges to one continuous sweep. `Seam` is how far a cell's colour
drifts from its neighbour. `Mid lift` is the anti-mud knob. `Flow` and
`Current` make the boundary between fields wander instead of ruling straight.

**Time** — `A cell is` locks motion to a beat, a bar, two bars, or nothing.
`Speed` multiplies it, `Tempo` overrides the detector, `Transients` sets how
much kicks and claps are allowed to flash.

**Finish** — `Screen` (grain, lines or dots) with `Amount` and `Gauge`, `Type`
for how much of the frame may be text, and `Vignette`.

`New cut` (or `N`) reseeds the variation *within* the decisions the music has
already made. Same track, same cuts, different arrangement.

### 4. Export

Pick a size — screen, 4K wallpaper, phone, square, A3 at 300dpi, ultrawide —
and press **Export PNG**. It re-renders the composition at that resolution
rather than scaling the canvas up. Every image in this README was made that
way.

In poster mode (`P`) it exports the whole-track take instead of the live frame.

### Keys

| Key | |
| --- | --- |
| `Space` | play / pause |
| `←` `→` | scrub (hold `Shift` for bigger steps) |
| `Home` | back to the start |
| `F` | full screen |
| `P` | the whole piece as one frame |
| `N` | new cut |

---

## How it works

```
file ──▶ decode ──▶ offline analysis ──▶ sections ──▶ cells
                          │                              │
                          ▼                              ▼
                   tempo · key · novelty          palette (Oklch)
                                                         │
 realtime audio ──▶ AnalyserNode ──▶ frame features      ▼
                                           │      ramp lookup texture
                                           └────────────▶│
                                                         ▼
                                                    GLSL shader
```

**Two analyses, for different reasons.** A 60 Hz animation frame gives coarse
tempo resolution and knows nothing about the future, so the file is also
decoded in full and run through an offline pass at a 43 Hz hop: that is what
reads the whole arc. The realtime path handles what has to be immediate —
levels, transients, the flash on a kick.

**Tempo** comes from autocorrelation of the onset envelope, scored with a comb
filter and weighted by a log-normal prior around 120 BPM, so the usual
half-time and double-time errors mostly resolve themselves. Mostly.

**Sections** come from a self-similarity matrix over nine-dimensional feature
vectors, with [Foote](https://en.wikipedia.org/wiki/Jonathan_Foote) novelty — a
checkerboard kernel dragged down the diagonal, which peaks where the music
stops resembling itself. Boundaries then snap to the bar grid.

**Key** is Krumhansl–Schmuckler profile matching on a twelve-bin chroma, with
parabolic interpolation around the peak. It is only ever shown above a
confidence threshold; below it, a cell says something it can actually support.

**Colour** is Oklch throughout. Each cell gets a multi-stop ramp, and the ramps
are rasterised on the CPU into the rows of a lookup texture. The shader does no
colour maths at all — it reads a finished sRGB value. That is what keeps the
perceptual work honest and the fragment shader cheap.

**Drawing** is p5.js in WEBGL mode with a hand-written GLSL ES 1.00 fragment
shader. Bands are packed into uniform arrays; the last band covering a pixel
wins, so array order *is* stacking order, and there is no alpha anywhere. The
ceiling of 32 cells is a uniform-array limit, not a musical one.

**Type** is Roboto Flex, and the width axis is solved per block by binary
search against a hidden DOM probe so each line fills its measure exactly.
`measureText` on a canvas ignores `font-stretch` entirely — it returns the same
number at 50% and 100% — so every width solved that way was a guess.

---

## Live input and DJ software

It also takes live audio, which turns out not to be a small change.

Everything above is built on a whole-track analysis, and an input has no end.
The fix is not a second set of live-only layouts: **the last couple of minutes
*are* the track**, handed over in exactly the shape the file analysis produces.
Sections, cells, key, the type and the poster then all work live, through the
same code.

- **Pick the input.** Click the mic button, then choose a device. For DJ
  software, send its master out through a loopback device — [BlackHole](https://existential.audio/blackhole/),
  Loopback, or your interface's own — and pick that. Echo cancellation, noise
  suppression and auto gain are all turned off: echo cancellation on a loopback
  hears the music twice and subtracts it, and auto gain flattens exactly the
  dynamics being drawn.
- **`Window`** sets how much of the past counts as now, from 20 seconds to five
  minutes. Short, and the picture is this phrase. Long, and it is the arc of
  the set.
- **MIDI clock.** Traktor, rekordbox and Ableton will all send one. Turn on the
  MIDI button and the beat grid comes from the software instead of being
  inferred — exact, and steady through a breakdown with no drums in it, which
  is precisely where a detector drifts. A clock on its own is enough: with no
  file loaded at all, it brings the cut controls to life.

Serato sends no MIDI clock. Ableton Link would be the better answer for all of
them, and needs UDP multicast, which a browser does not have.

---

## Development

```bash
npm run check
```

Typechecks, then runs every `*.selftest.ts` — thirteen suites, one per module,
plain `node:assert`, no framework. The DSP modules take no Web Audio and no DOM,
so tempo, key, sections and colour are all checked against signals whose answer
is known.

```bash
npm run build
```

```
src/
  audio/    features · fft · key · sections · offline · live · midi-clock · engine
  render/   color · palette · ramp · composition · labels · label-layout · journey · glsl · sketch
  ui/       controls · label-layer
  state.ts  every parameter, in one serialisable object
```

**[BRIEF.md](BRIEF.md)** is the design record: what the music decides and what
it does not, the things that were measured rather than guessed, what was cut
and why. Worth reading before changing anything about the composition.

---

## Known limits

- Tempo detection has the octave errors every tempo detector has. The meter
  control resolves them; MIDI clock removes the question.
- Metre is a setting, not a detection. Nothing here can hear 6/8 against 3/4.
- The percussion vocabulary was verified against a synthesised file, not a
  broad corpus of real mixes.
- Exported type is set at normal width, because a canvas cannot apply a
  variable font's width axis. The layout matches the screen; the letterforms
  are a little wider and smaller.
- The text layer fails quietly by design — a block with nothing measured falls
  back to the timecode, which looks entirely plausible.
- Live input and MIDI are desktop chrome; under 860px they go with the rest of
  the secondary controls.

---

## Licence

Copyright (C) 2026 Uday. Licensed under the [GPL-3.0-or-later](LICENSE):
you may use, study, share and modify it, and anything you distribute built on
it must carry the same freedoms.

Built with [p5.js](https://p5js.org) (LGPL-2.1), [Vite](https://vite.dev) and
[Roboto Flex](https://fonts.google.com/specimen/Roboto+Flex). The colour work
leans on Björn Ottosson's [Oklab](https://bottosson.github.io/posts/oklab/).

`public/test-124bpm.wav` is a synthesised test signal, not a recording.
