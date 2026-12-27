/**
 * Where the text blocks land, in pixels.
 *
 * The shader lays its columns along an arbitrary axis, so the blocks have to
 * follow the same geometry. One layout function, two renderers: DOM elements
 * over the live canvas (crisp, real fonts, selectable, no per-frame texture
 * upload) and canvas drawing at export size.
 *
 * The shader's mapping, which this mirrors exactly:
 *   p  = (uv - 0.5) * vec2(aspect, 1)
 *   u  = dot(p, vec2(cos a, sin a)) + 0.5
 * In pixels that is u = ((px - W/2) * cos + (py - H/2) * sin) / H + 0.5,
 * so one unit of u is H pixels along the axis.
 */

import { axisRange } from "./composition.ts";
import type { LabelBlock } from "./labels.ts";

export type PlacedBlock = {
  k: number;
  /** Centre of the block in canvas pixels. */
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Rotation in radians, about the centre. */
  rot: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  /** Roboto Flex's width axis, 25..151. Set so the line fills the measure. */
  width: number;
  dark: boolean;
};

/** The range of Roboto Flex's `wdth` axis. */
const WDTH_MIN = 25;
const WDTH_MAX = 151;
const WEIGHT = 700;

/**
 * Measure text with the width axis actually applied.
 *
 * Not on a canvas. `ctx.fontStretch` exists and sets without error, but
 * `measureText` returns the same width whatever it is set to — measured in
 * Chrome: "SECTION 1 OF 3" comes back 665px at 50% and 665px at 100%. Every
 * width solve built on that was guessing, and Roboto Flex's `wdth` axis does
 * not scale the advance in step with its own number either, so the error was
 * not a constant one. A hidden element styled exactly like the real block is
 * the only measurement that tells the truth.
 *
 * Exactly like it, including the size. Roboto Flex is an optical-size font
 * and the layer sets `opsz` to the size the block is actually set at: small
 * optical sizes are drawn wider. Measuring once at 100px and scaling the
 * answer therefore read every block as narrower than it renders — "SOFT ·
 * DEEP" measured 98px into a 98px measure and painted 137, straight over the
 * next cell. So each measurement is taken at its own size, with its own
 * `opsz`, and only then scaled back off the integer px the probe was set in.
 */
let probe: HTMLElement | null | undefined;

function probeEl(font: string): HTMLElement | null {
  if (probe === undefined) {
    probe = typeof document === "undefined" ? null : document.createElement("span");
    if (probe) {
      probe.setAttribute("aria-hidden", "true");
      Object.assign(probe.style, {
        position: "absolute",
        left: "-99999px",
        top: "0",
        visibility: "hidden",
        whiteSpace: "nowrap",
        // Everything the real block sets, or the measurement is of something else.
        fontWeight: String(WEIGHT),
        letterSpacing: "-0.01em",
        textTransform: "uppercase",
      });
      probe.style.fontFamily = font;
      document.body.append(probe);
    }
  }
  return probe ?? null;
}

const widths = new Map<string, number>();

/** Width of a line as it will actually be set, in pixels. */
function measure(text: string, font: string, size: number, wdth = 100): number {
  const axis = Math.round(wdth);
  // Cached per integer size, because `opsz` moves with it.
  const px = Math.max(1, Math.round(size));
  const key = `${axis}|${px}|${font}|${text}`;
  const hit = widths.get(key);
  if (hit !== undefined) return (hit * size) / px;

  const el = probeEl(font);
  if (!el) return text.length * 0.72 * size; // headless: a rough estimate, for tests

  el.style.fontFamily = font;
  el.style.fontSize = `${px}px`;
  el.style.fontVariationSettings = `"wdth" ${axis}, "opsz" ${opsz(px)}`;
  el.textContent = text;
  const w = el.getBoundingClientRect().width;

  if (widths.size > 4000) widths.clear();
  widths.set(key, w);
  return (w * size) / px;
}

/** The optical-size axis the layer will set for this size. Mirror it here. */
const opsz = (size: number) => Math.min(144, Math.max(8, Math.round(size)));

/**
 * Forget the cached measurements.
 *
 * The first frames after load are measured in the fallback face, because the
 * webfont has not arrived yet; without this they would be cached and every
 * block would stay mis-set for the session.
 */
export const forgetMeasurements = () => widths.clear();

/**
 * Solve the width axis so a line fills its measure.
 *
 * This is why the typeface is a variable one. The alternative — shrinking the
 * type until the longest word fits — leaves a ragged right edge and a
 * different size in every cell. Setting the size from the cell and then
 * condensing or extending the letterforms to meet the edge is how a poster is
 * actually set.
 *
 * Binary search rather than a ratio: the axis is not linear in the advance,
 * so a single guess lands wide often enough to clip a word at the frame edge.
 */
function solveWidth(text: string, font: string, target: number, size: number): number {
  const at = (w: number) => measure(text, font, size, w);
  if (at(WDTH_MIN) > target) return WDTH_MIN; // cannot fit; the caller shrinks
  if (at(WDTH_MAX) < target) return WDTH_MAX;

  let lo = WDTH_MIN;
  let hi = WDTH_MAX;
  for (let i = 0; i < 7; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) > target) hi = mid;
    else lo = mid;
  }
  return lo;
}

/**
 * The white space between a block's edge and its type.
 *
 * One definition, used by the layout, the DOM layer and the export, because
 * three copies of the same expression is how they drift apart. The floor is
 * 16px rather than 5: a cell that reaches the edge of the frame puts its
 * type that far from the edge of the screen, and under 16px it reads as a
 * crop rather than as a margin.
 */
export const blockPad = (w: number, h: number) => Math.max(16, Math.min(w, h) * 0.07);

export function placeBlocks(
  blocks: LabelBlock[],
  W: number,
  H: number,
  angleDeg: number,
  font = '"Inter", system-ui, sans-serif',
): PlacedBlock[] {
  const a = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);

  const range = axisRange(W, H, angleDeg);

  const out: PlacedBlock[] = [];

  for (const b of blocks) {
    // Clamp the column to what is actually on screen before placing the block.
    // A column half off the frame would otherwise centre its block off the
    // frame too, and the type would sit mostly in the dark.
    const vis0 = Math.max(b.x0, range.min);
    const vis1 = Math.min(b.x1, range.max);
    if (vis1 - vis0 < 0.04) continue;

    // Both axes are measured in units of H pixels, from the centre of the
    // frame. The block belongs to its own cell, not to the frame: with the
    // cells stacked into rows, anchoring to the frame would pile every block
    // along the top edge whatever row it came from.
    const x0 = (vis0 - 0.5) * H;
    const x1 = (vis1 - 0.5) * H;
    const y0 = (b.y0 - 0.5) * H;
    const y1 = (b.y1 - 0.5) * H;
    const colW = x1 - x0;
    const colH = y1 - y0;
    // A sliver cannot hold a block at a readable size; it ends up as 9px type
    // crammed into a 40px box, which reads as a mistake rather than as a
    // decision. Three lines need three lines' worth of room.
    if (colW < 90 || colH < 30 * b.lines.length) continue;

    // The block IS the cell. Type here is one of the fields, not a caption
    // sitting on one — so it takes the whole rectangle and the lines stack to
    // fill its height.
    const pad = blockPad(colW, colH);
    const measureW = colW - pad * 2;
    const lead = 1.02; // lines sit tight, as a poster sets them
    let fontSize = Math.max(9, (colH - pad * 2) / (b.lines.length * lead));

    // Then the width axis stretches or condenses the letterforms to meet the
    // measure. The longest line decides, so the block sets as a solid mass.
    let longest = b.lines[0];
    for (const l of b.lines) {
      if (measure(l, font, fontSize) > measure(longest, font, fontSize)) longest = l;
    }
    // A hair under the measure, and the same hair in both places below.
    // Hinting and subpixel rounding differ between a measurement and a
    // render, and the cost of being one pixel over is a clipped character.
    const fits = measureW * 0.97;
    let width = solveWidth(longest, font, fits, fontSize);

    // If even fully condensed it will not fit, the size has to give too — and
    // shrinking moves `opsz`, which widens the letterforms again, so this
    // settles rather than divides once.
    for (let i = 0; i < 3; i++) {
      const condensed = measure(longest, font, fontSize, width);
      if (condensed <= fits) break;
      fontSize *= fits / condensed;
      width = solveWidth(longest, font, fits, fontSize);
    }

    const lineHeight = fontSize * lead;
    const blockH = colH;

    const yCentre = (y0 + y1) / 2;
    const xCentre = (x0 + x1) / 2;

    // Rotate the block's centre from axis space back into canvas space.
    out.push({
      k: b.k,
      cx: W / 2 + xCentre * cos - yCentre * sin,
      cy: H / 2 + xCentre * sin + yCentre * cos,
      w: colW,
      h: blockH,
      rot: a,
      lines: b.lines,
      fontSize,
      lineHeight,
      width,
      dark: b.dark,
    });
  }

  return out;
}

/**
 * Draw the blocks into a 2D context — used for export.
 *
 * The canvas cannot apply the width axis (see `measure`), so the exported
 * type is set at its normal width and the SIZE is reduced to fit the measure
 * instead. The layout is therefore identical to the screen's; the letterforms
 * in a PNG are a little wider and a little smaller than the live ones. That
 * is a real difference, and the alternative — letting it run past the edge of
 * its block — would be worse.
 */
export function drawBlocks(ctx: CanvasRenderingContext2D, placed: PlacedBlock[], font: string) {
  for (const b of placed) {
    ctx.save();
    ctx.translate(b.cx, b.cy);
    ctx.rotate(b.rot);
    ctx.fillStyle = b.dark ? "#000000" : "#ffffff";
    ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);

    ctx.fillStyle = b.dark ? "#ffffff" : "#000000";

    const pad = blockPad(b.w, b.h);
    const room = b.w - pad * 2;
    ctx.font = `${WEIGHT} ${b.fontSize}px ${font}`;
    const widest = Math.max(...b.lines.map((l) => ctx.measureText(l).width));
    const size = widest > room ? b.fontSize * (room / widest) : b.fontSize;
    ctx.font = `${WEIGHT} ${size}px ${font}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    // The stack is centred in the cell, as the DOM layer centres it.
    const stack = b.lineHeight * b.lines.length;
    let y = -stack / 2 + size * 0.78;
    for (const line of b.lines) {
      ctx.fillText(line, -b.w / 2 + pad, y);
      y += b.lineHeight;
    }
    ctx.restore();
  }
}
