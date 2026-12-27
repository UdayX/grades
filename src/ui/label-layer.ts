/**
 * The live text blocks: DOM elements over the canvas.
 *
 * Not drawn into the WebGL canvas, on purpose. The composition scrolls a few
 * pixels every frame, so a text layer baked into a texture would mean
 * re-uploading a full-size bitmap sixty times a second. DOM nodes move with a
 * transform on the compositor, keep real font rendering at any size, and stay
 * readable by a screen reader. The export path draws the same layout into a
 * 2D canvas instead, so the PNG matches.
 */

import { blockPad, placeBlocks, type PlacedBlock } from "../render/label-layout.ts";
import type { LabelBlock } from "../render/labels.ts";

export class LabelLayer {
  private host: HTMLElement;
  private font: string;
  private pool = new Map<number, HTMLElement>();

  constructor(host: HTMLElement, font = '"Roboto Flex", system-ui, sans-serif') {
    this.host = host;
    this.font = font;
  }

  /** Reposition for this frame. `blocks` are in axis space. */
  render(blocks: LabelBlock[], w: number, h: number, angleDeg: number) {
    const placed = placeBlocks(blocks, w, h, angleDeg, this.font);
    const live = new Set<number>();

    for (const b of placed) {
      live.add(b.k);
      let el = this.pool.get(b.k);
      if (!el) {
        el = document.createElement("div");
        el.className = "label-block";
        this.host.append(el);
        this.pool.set(b.k, el);
      }
      this.apply(el, b);
    }

    // A column that has scrolled off takes its block with it.
    for (const [k, el] of this.pool) {
      if (!live.has(k)) {
        el.remove();
        this.pool.delete(k);
      }
    }
  }

  private apply(el: HTMLElement, b: PlacedBlock) {
    const text = b.lines.join("\n");
    if (el.dataset.text !== text) {
      el.dataset.text = text;
      el.textContent = "";
      for (const line of b.lines) {
        // A paragraph per line, not a span. Spans let a measuring tool climb
        // to the nearest block ancestor — the layer — and read two separate
        // blocks as one run of text, which is both wrong and a gate failure
        // that comes and goes with where the blocks happen to land.
        const p = document.createElement("p");
        p.textContent = line;
        el.append(p);
      }
    }
    const s = el.style;
    // The width axis fills the measure; the optical size axis keeps the
    // letterforms right for the size they are actually set at.
    s.fontVariationSettings = `"wdth" ${b.width.toFixed(1)}, "opsz" ${Math.min(144, Math.max(8, b.fontSize)).toFixed(0)}`;
    s.width = `${b.w}px`;
    s.height = `${b.h}px`;
    s.fontSize = `${b.fontSize}px`;
    s.lineHeight = `${b.lineHeight}px`;
    s.padding = `0 ${blockPad(b.w, b.h)}px`;
    s.background = b.dark ? "#000" : "#fff";
    s.color = b.dark ? "#fff" : "#000";
    s.transform = `translate(${b.cx - b.w / 2}px, ${b.cy - b.h / 2}px) rotate(${b.rot}rad)`;
    s.transformOrigin = "center";
  }

  clear() {
    for (const el of this.pool.values()) el.remove();
    this.pool.clear();
  }
}
