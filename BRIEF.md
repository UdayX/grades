# grades

Procedural music → hard-edged colour fields. A visual synth: you drop a track,
and the frame recuts itself to the music. Outputs live motion for screens and
projection, and one still frame that is the whole piece at a glance.

## Truth

1. **The composition is the instrument.** Everything else is chrome and must recede.
2. **The frame is the whole piece, laid out at once.** Every cell holds a
   rectangle whose AREA is its share of the running time. The frame is cut
   **recursively** — divide it, divide each part, alternating direction, at
   uneven points — not into rows of columns: rows line their edges up all the
   way across and the result reads as a table. Cut this way, a rectangle
   lines up with its own neighbours and nothing else, which is what the
   reference posters do, and area stays exactly proportional because every
   split divides the weight and the space in the same ratio. Order survives
   the recursion, so the piece still reads left to right and top to bottom.
   `Detail` governs how often a cut goes against the grain, as well as how
   many cuts there are. Nothing slides. The section playing now is the one
   that moves: its fields follow the audio while the rest of the frame stays
   settled, so the picture updates in place and the live cell travels through
   the composition without anything translating.

   `Scatter` is the same musical units as separate turned bars on a page,
   with ground showing between them — an abstract piece rather than a score,
   and textless by definition. Bars there sweep across their own length,
   because they do not touch and the range that matters is the one inside
   each. Their placement is deliberately uneven: crowded in places, open in
   others, free to cross. It is the one layout that gives up reading order —
   a bar still carries its own moment and its section's colour, but where it
   sits says nothing about when it happens. `Scroll` is the earliest idea, an endless partition sliding past. It has
   deliberately not been brought in line with the other two — no recursive
   cut, no blue noise — because it is a different instrument, not an
   out-of-date version of these. Left alone on purpose; not a to-do.
   Three instruments, not one with fallbacks.
3. **Hard edges, flowing fields.** Flat fields with an event between them, not
   one ramp across the frame. The column edges stay hard and dead straight —
   that is the language. What flows is the boundary *inside* a column: it
   wanders on a noise field that advects with the beat clock, so even a
   hard-cut column has a liquid edge. Bending the column edges too would just
   make soup.
4. **Every seam must read.** Neighbouring columns are chosen for perceptual
   distance in Oklab (ΔE > 0.16), not just for being a different index. Where
   the palette cannot supply a far enough field, lightness separates them.
5. **A cell is a ramp, not a blend.** Several stops, in spectral order, with
   wildly uneven spacing. Evenly spaced stops are what make a generated
   gradient look generated. Black and white are members of the ramp: where
   two distant hues meet, the sweep passes through a dark or a light zone
   rather than through some intermediate hue, which is where the black
   middles in the references come from.
6. **Smooth by default, hard on request.** A sweep has no step in it anywhere
   — sampled at 1/400 of a cell, no two neighbours jump. Stops are held apart
   by a floor that scales with `Blend`, because sorted random positions land
   two of them on top of each other often enough to put an accidental cut in
   a gradient that was meant to pour. Collapsing transitions into hard
   chromatic edges is still a register, at the bottom of that control.
7. **Colour flows across the cells, and cuts at the music.** The cells of one
   section are slices of a single long ramp, so a section is one continuous
   field that happens to be divided into rectangles. `Seam` is the dial from
   that to every cell its own colour. A section change is always a cut —
   that is where the music changes.
8. **No grey middles. Ever.** All colour in Oklab/OKLCH, never an sRGB lerp.
   The ramps are built and rasterised on the CPU into a lookup texture, so the
   shader carries no colour maths at all: the perceptual work happens once per
   changed cell, in code that can be tested.
9. **Hues go where they can be colours.** Yellow only exists bright, blue only
   deep. Each hue is assigned the lightness slot it can actually hold chroma
   in; forcing an even light/dark alternation across arbitrary hues is what
   makes a palette chalky.
10. **Timbre → hue, not loudness → hue.** Warm sound (low-mid weighted) takes a
   warm hue; bright and airy takes a cool one. Loudness drives lightness and
   presence, not colour identity.
11. **Type is a band, not a caption, and it says something true.** A block
   is its whole cell, not a strip at one edge. What it says is a score
   annotation: which bars, which key, how loud, how bright, how noisy — all
   of it measured. Naming instruments is a guess the signal cannot support,
   so the one place that reads like one is where it can be: a sharp transient
   weighted into the lowest octave is a kick, into the highest a hat, and
   pitched material gets its **key** named rather than its instrument
   invented.

12. **Type is a band, not a caption.** A flat block flush to a cell's edge,
   naming what is actually in that cell's moment — and a cell keeps the words
   it entered with, because it is a moment of the track, not a readout. Size
   comes from the cell; Roboto Flex's width axis then condenses or extends the
   letterforms to fill the measure exactly, the way a poster is set, rather
   than shrinking the type until the longest word happens to fit.
12. **A cell is a moment.** It keeps the word it entered with and the palette
   it entered with. That is what lets a section change roll across the frame
   one column at a time instead of repainting everything at once — the hard
   edges do the transition for free, and no crossfade is needed.
13. **Every session ends in an artifact.** A frame you can print, set as a
    wallpaper, or hang.

## Visual references

Posters built from rectangles of unequal size, meeting at hard edges, at full
chroma, with greys and blacks used as members of the palette and a visible
screen texture (grain, line screen, halftone). Inside a rectangle: a sequence
of narrow chromatic bands in spectral order, unevenly spaced, with luminance
cores. The cut, the seam rule, the ramps and the text blocks all come from
reading those directly.

## Users (desk research — 3 jobs, no participants interviewed)

| Who | Job to be done | What they need |
|---|---|---|
| **The tinkerer** (primary) | "Make something I didn't predict, from a track I love" | Immediate response to a dropped file; knobs that change the *character*; happy accidents are a feature |
| **The display** (venue, projection, screensaver) | "Run unattended, never look broken, never strobe" | `?track=`, size presets, safe luminance, loops forever |
| **The collector** | "Give me one image that *is* this song" | The take poster, high-res PNG, a seed so a look is reproducible |

Not building for: DJs needing frame-accurate sync, musicians needing analysis
readouts, a preset marketplace.

## Signals → visual

| Audio feature | Drives | Why |
|---|---|---|
| Spectral centroid + warm/bright octave balance | Hue family | Timbre is the thing that actually feels warm or cold |
| RMS envelope | Lightness and presence | Loud = present, not neon |
| Spectral flatness | Chroma, and how much of the frame goes greyscale | Tonal = saturated; noise has no pitch to be faithful to |
| Onset flux, sub band | One column flashes | A kick is a panel lighting up, not a gain change |
| Onset flux, high band | Chroma punch, hue jitter on the airier fields | A clap is bright and scattered |
| BPM (comb-scored autocorrelation + 120 BPM prior) | How fast columns enter | Motion locked to music, not to a timer |
| Dominant octave band, per column | The word in the text block | VOCALS / DRUMS / SUB / AIR / NOISE |
| Section boundaries (Foote novelty over a self-similarity matrix, snapped to the bar grid) | Where the cells are, how big they are, and a turn of the palette | A piece that holds one palette for four minutes reads as one long event |
| Bars | The size of every cell | A rectangle should hold a musical unit, not an arbitrary fraction |
| Change between one bar and the next | **How many cells there are, and where they divide** | A passage that keeps turning over earns more cells than a sustained one |
| A cell's level and transient weight, **ranked against the other cells** | How long its strip is in the scatter | The hardest-hitting passage is the longest stroke. Ranked, because a record whose passages all hit alike would otherwise give one length repeated |
| A cell's level | How thick that strip is | A quiet moment is a thin stroke |
| A cell's flatness and onset | How many colours its strip passes through | A noisy, eventful stretch runs through more of the spectrum than a held tone |
| A cell's warmth and brightness, turned 45° | Where it sits in the scatter | Warm and dark are one observation, so an axis each puts every cell on a diagonal. Across is where they agree (cold-and-bright to warm-and-dark), up is what is left over |
| A cell's flatness, **ranked against the other cells** | How far its strip leans, and how many bands its sweep runs through | A held tone stands upright and stays simple; a wash lies over and runs through more colour. Ranked, because an absolute angle puts a whole section at one lean — thirty-two parallel strips are a texture, not a composition |
| Brightness either side of a cut | Which way that cut runs | Split across a difference, brighter half on top |
| Beats a bar (set, not detected) | Where the bar grid falls | Nothing here can tell 6/8 from 3/4 — that is feel, not signal |
| Chroma, folded onto twelve pitch classes | The key a cell names | Key is genuinely in the signal, unlike "is there a voice on this" |
| Transient weight by octave, **against the track's own average** | KICK, HATS, PERCUSSION | The two ends of the drum kit are reliable; the rest is not. A dense mix never reaches an absolute threshold and a bass-heavy one always does |
| Each section's mean character | That section's own fields | So the structure of the music is the structure of the image |
| Full-track feature timeline (offline) | The take: each column is a span of the track | One image, whole arc |

## Build state

- **Done** — audio in (file, any input device, `?track=`), live input as a
  sliding window, MIDI clock in, offline whole-track analysis,
  tempo detection, section detection, the score, scatter and scroll layouts, the grid
  (area ∝ duration, packed into rows), multi-stop ramps through a lookup
  texture, seam separation, flowing boundaries, the palette turn at section
  boundaries, text bands set on the width axis, transport (play/pause, restart,
  loop, full screen, keys), the take poster, PNG export at six sizes, the
  synth rail.
- **Not done** — Ableton Link (UDP multicast, which a browser cannot do),
  MIDI clock *out*, presets/save, a reduced-motion review, phone layout beyond
  the fold, a Worker for the offline analysis, and anything that marks which
  cell is currently playing beyond its motion.

## The rail

Six controls in **Cut** now: `Window` sits with `Detail`, because both decide
how much music a frame is of — one how much of it there is, the other how
finely it is cut. It goes out of play with "Live input only" against a file,
where the track is the whole track.

Five groups in the order you actually work: **Cut** (how the frame divides),
**Colour**, **Gradient** (how that colour moves inside and between cells),
**Time** (the clock it moves on), **Finish**.

A control that does nothing in the current layout stays visible but goes out
of play, dimmed, with the reason where its value would be — "Scatter only",
"Scroll uses cells", "Grain has none". Dimmed beats hidden: hiding a control
means you never learn the capability is there, and a live control that has no
effect is worse than either, because you turn it, nothing happens, and you
stop trusting the panel. The whole rail re-reads itself after every change,
since one control can take another out of play.

## The chrome

The top bar carries identity and the one primary action only: the mark, the
track, its tempo, then four icon-only utilities and Export. Everything else
went where it belongs — the transport sits centred over the take strip, which
is the thing it drives, the way every editor arranges it. The line on the
right of that strip reads what the instrument is seeing, not what the
interface can do; the frame rate is for me and is not on screen.

A paused track shows a play button on the canvas. The transport's own glyph
flips too, but that is sixteen pixels at the bottom of the screen and the
picture has just stopped — the thing you reach for should be where you are
looking.

## What the music decides, and what it does not

Everything about the geometry is read off the track: how many cells there
are, where they divide, how large each is, what shape, where it sits, which
way it leans, and how many colours its sweep passes through. None of it is a
number written here, and none of it is a cell count set by a slider. The one
control that remains — `Detail` — moves a threshold and allows a deviation;
it decides nothing on its own.

It was two. `Weave` set how far a cut could go against the grain, but
brightness decides the direction wherever the two halves sound different, so
it only got a say when they sounded alike — far less than its own slider
implied. One dial for how freely the music cuts the frame is the honest
shape.

What is still hashed, deliberately: which field of the palette a cell takes
(constrained to contrast with its neighbours), where a ramp's stops fall
between its ends, and a small jitter on scatter positions so two cells that
sound alike do not land exactly on top of each other. These are the variation
within a decision the music has already made, and they are seeded, so the
same track always comes out the same way. `New cut` changes the seed, not the
music.

There is a test for exactly this: the same music must give the same
composition, and music that differs must move more than seven cells in ten.

## Live input, and DJ software

A file is analysed once and the whole arc is known. An input has no end, so
every layout but `scroll` collapsed to one flat band and plugging a mixer in
turned the instrument into a lamp.

The fix is not a second set of live-only layouts. A whole track is only ever
a window with an end — so the last two minutes *are* the track, handed over
in the same shape `analyseFile` returns. Sections, cells, key detection,
the text bands and the poster then all work live, through the same code,
with no new signal processing: the realtime path already computes every
number a moment holds, so it emits one at the offline hop rate and the
window collects them.

Two minutes to start with, because the section finder's shortest section is
eight seconds and it wants several, and because it is roughly how long a DJ
holds one idea. But how much of the past counts as now is the one real
decision about live input — it sets what the frame is *about*. Short, and the
picture is this phrase, turning over fast and carrying no memory of the mix;
long, and it is the arc of the set, slow to notice anything has changed.
That is a judgement, so it is a control (`Window`, 0:20 to 5:00) rather than
a constant of mine. The structure is worked out again every two seconds, and
immediately when the window changes: a control that answers two seconds late
reads as broken.

Lengthening the window does not reach back for audio already dropped — it
grows forward from the moment it is turned, which is the only possible
behaviour and so the honest one to show.

Three decisions that follow from the window sliding:

- **Level is normalised against the window**, as a file's is against the
  track. A quiet two minutes is a quiet *passage*, and the frame should not
  dim as though the whole set were quiet.
- **Times and bar numbers count from when listening began**, not from the
  window's own zero — which moves forward every couple of seconds. Without
  that a cell would say 0:21 twelve minutes into a set and its bar number
  would run backwards.
- **Moments are timed by the audio clock, not the frame clock.** The frame
  clock is a sum of capped deltas, so it runs slow whenever frames drop — in
  a background tab, at a tenth of real time. Nothing visual minds that, but a
  window is measured in seconds and a tempo is read off the spacing of what
  is in it, so a slow clock reports a slow tempo.

**Getting DJ software in is a device list, not a feature.** The software
plays out as normal and a loopback device — BlackHole, Loopback, an
interface's own loopback — carries the same signal back in as an input.
Everything the browser would helpfully do to that signal is turned off: echo
cancellation on a loopback device hears the music twice and subtracts it, and
auto gain flattens exactly the dynamics being drawn. The list only appears
after an input is open, because device labels are empty until the page holds
a microphone permission — a privacy rule, not a bug.

**The beat grid is taken, not guessed, where it is offered.** DJ software
already knows the tempo and the downbeat and will send both as MIDI clock;
Traktor, rekordbox and Ableton all do. It is exact, and it holds through a
breakdown with no drums in it, which is precisely where a detector drifts.
It wins outright over detection where it exists — averaging a guess with an
exact answer only pulls the exact one off. Clock alone is enough: with no
file and no input at all, a clock brings the cut controls to life.

MIDI clock is twenty-four ticks to the quarter note and nothing else — no
tempo number, no bar count, no meter. So the tempo is measured from the
spacing of the ticks, and the bar comes from counting beats since Start,
which is the DJ software's downbeat if it started on one and nothing at all
if it did not. That limit is the protocol's.

## Four things that were measured, not guessed

**That the scatter should not hold its bars apart.** It used to: placement
was best-candidate sampling, each bar taking the position furthest from the
bars already down. Measured over forty seeds, more candidates bought almost
no coverage (38% → 44%, near the ceiling for twenty points) and cost all the
clustering, so it threw two. The whole exercise answered the wrong question.
Twenty rectangles held apart read as a diagram of a track; the same twenty
laid over each other read as one image. It is a stack now — overlap by
design, biggest at the back.

Then the reference caught up with it: Gerstner-style spectral strips laid
over a bare page. The scatter is strokes again, not panels — but strokes
that cross, at every length the music gives, each running the long way
through the spectrum. Coverage, measured over five seeds at six, eight,
twelve, sixteen and twenty-four cells, is 18–53%, rising with the number of
cells the track earns: the strips use the whole frame and the page is still
most of what you see.

**That a strip has to be lit differently from a panel.** The palette hands
each field the lightness of its slot, and the deep slot bottoms out near
0.18. Against another panel that is a dark field; lying as a stroke on a
bare page it is a dirty smear with the colour drained out of one end — four
of eight strips came out ending in mud. For the scatter each field is lifted
three-quarters of the way to the lightness its own hue can actually hold, so
yellow sits bright and blue sits deep and every stretch of the strip is a
colour. The ends are chosen for hue travel too, not for perceptual distance:
the two most different fields are usually the lightest and the darkest,
which gives a long fade and no journey.

**Where the ramp's stops may sit.** Sorted random positions put two stops
almost on top of each other often enough to matter, which is a hard cut in a
gradient meant to pour. There is a floor on the gap, scaled by `Blend`.

**How text is measured.** `ctx.fontStretch` exists on a canvas, sets without
error, and does not change what `measureText` returns — the same string came
back 665px at 50% and at 100%. Every width solve built on it was guessing,
and Roboto Flex's `wdth` axis does not move the advance in step with its own
number either, so the error was not even constant. Measurement happens in a
hidden element styled exactly like the real block, and the axis is found by
binary search. The canvas still cannot stretch, so **an exported PNG sets its
type at normal width and reduces the size to fit instead**: the layout is
identical, the letterforms are a little wider and smaller than on screen.

"Exactly like the real block" includes its size. Roboto Flex is an
optical-size font and the layer sets `opsz` to the size each block is set at;
small optical sizes are drawn wider. Measuring once at 100px and scaling the
answer read every line as narrower than it paints — "SOFT · DEEP" measured
98px into a 98px measure and rendered 137, a third of the line lying over the
next cell. Each line is now measured at its own size with its own `opsz`, and
because shrinking the size moves `opsz` again, size and width axis settle
together rather than being divided once.

## Known limits

- The words a cell can say about percussion are thresholds on how far it
  stands out from its own track, not on absolute numbers. That is the right
  shape, but the thresholds themselves — half again the track's average — are
  still a judgement, verified only on a synthesised file whose drums are
  unambiguous. A dense real mix may name fewer kicks than it should.
- The Detail dial used to stop at the mean: a bar had to change more than
  average to be cut, so a three-section track topped out at eleven cells
  however far the control was pushed. At the top of the range the threshold
  is now zero — every bar that differs at all becomes its own cell, and the
  budget decides which cuts survive. The ceiling is the slot count (32),
  which is a shader-uniform limit, not a musical one. The dial now opens at
  the top rather than at 0.55 — the frame starts at the track's own
  resolution and the control is there to simplify it, since 0.55 was a
  default set when that was most of what the dial could reach.
- Live tempo is read from the window's own onset envelope, which is two
  minutes of 43 Hz samples — better than the realtime detector's ten-second
  view, but still subject to the octave errors every tempo detector has. The
  meter control resolves them, and MIDI clock removes the question.
- The percussion thresholds, the key detection and the section finder have
  only been checked live against synthesised windows, not against a real set
  through a real loopback device. The signal path is the same one a file
  takes, but a mixer's output is not a decoded file.
- Live input, the device list and MIDI clock are desktop chrome: under 860px
  they go with the rest of the secondary controls, as the microphone button
  always has. A phone is not a DJ rig, and the phone layout is unfinished
  anyway.
- Serato sends no MIDI clock. Traktor, rekordbox and Ableton do. Ableton Link
  would be the better answer for all of them and needs UDP multicast, which a
  browser does not have.
- A clock gives a tempo and, at Start, a downbeat; it does not give a meter.
  Whether the bars are fours or threes is still a setting.
- The text layer fails silently by design: a block with nothing measured
  falls back to the timecode and the title, which looks entirely plausible.
  It did exactly that for as long as the grid layout has existed, because the
  painter rebuilt each band without the cell's reading — so the key detection
  worked in its tests and never once reached the screen. Fixed, and there is
  now a test that every band carries its cell's reading, but the failure mode
  stays: anything that silently empties `features` looks like a design
  choice, not a bug.
- Bar snapping is only as good as the tempo estimate. At 123.2 BPM detected
  against a true 124, the grid drifts about a third of a second by bar 24 —
  visible if you are looking for it, invisible otherwise. Set the tempo by
  hand to fix it exactly.
- Sections are snapped only when the detector is confident (>0.3). Below that
  the boundaries stay where the novelty curve put them and cells fall back to
  even slices, which is the most that can be said honestly.
- Key is named only when the reading is confident, and the confidence is
  weighted by how uneven the chroma is — noise produces plenty of spectral
  peaks and some key always correlates with the mess. Measured at 0.67 for
  white noise before that weighting; near zero after.
- Metre is a setting, not a detection. 4/4 is right for most records and
  wrong for a waltz; the control is there because nothing in the signal
  distinguishes 6/8 from 3/4.

## Deliberately not doing

Accounts, cloud, sharing, video export (screen-record it), stem separation,
MIDI. Local only, no GitHub yet.

## Cut along the way

An agent-based bacterial colony layer, grown on a deposit-and-sense field with
the music as nutrient. It worked, and it read as dust over the gradient rather
than as an organism — cheap and unresolved. Deleted rather than tuned.

## Note on process

`design:user-research` applied as desk research above (no participants, so no
interview round). `pm-skills:scrum-master` is sprint-velocity analytics needing
6+ sprints of history; nothing to analyse on a solo greenfield build, so the
build state above stands in place of its output. `emil-design-eng` set the
motion and control rules; `taste-skill:design-taste-frontend` dealt the app
style (true-black-flat, seed 967261432) and its house rules.

**One departure from the dealt sheet, recorded as the skill asks:** the sheet
dealt Inter; the typeface is Roboto Flex, chosen by the client. The inspector
is run with `--allow font-not-dealt` for that rule only. It is not a cosmetic
swap — the variable width axis is load-bearing for how the text bands are set. Mobbin refs: Krea
AI, Leonardo AI, FLORA, SoundCloud mastering, Epidemic Sound.
