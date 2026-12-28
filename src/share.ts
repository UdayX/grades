/**
 * A look, as a link.
 *
 * Everything the visual is lives in one `Params` object, so a look is already
 * a preset — it only needs a way to travel. This writes the parameters that
 * differ from the defaults into the URL's hash, and reads them back.
 *
 * Only the difference is written, so a link stays short for a small change and
 * grows only with how far the look has been pushed. It also means a later
 * change to a default reaches links that never mentioned it, which is the
 * behaviour you want: a link carries decisions, not a frozen copy of the app.
 *
 * The hash is untrusted. Anyone can hand someone a grades link, and these
 * numbers reach shader uniforms and loop counts, so every value is checked
 * against the range its own control allows before it is let in. A key that is
 * not listed here cannot be set at all.
 */

import { defaultParams, type Params } from "./state.ts";
import { defaultPalette } from "./render/palette.ts";

/**
 * The range each numeric parameter is allowed, matching the rail's controls.
 *
 * Written out rather than read off the rail because the rail builds its
 * controls from closures, with no name to look a parameter up by — and because
 * a bound on untrusted input should be legible in the file that enforces it.
 */
const LIMITS: Record<string, [number, number]> = {
  angle: [0, 360],
  beatsPerBar: [2, 9],
  detail: [0, 1],
  window: [20, 300],
  repeat: [1, 14],
  sectionTurn: [0, 180],
  soft: [0, 1],
  seam: [0, 1],
  bump: [0, 0.08],
  flow: [0, 1],
  flowScale: [0.4, 8],
  speed: [0.1, 3],
  bpm: [0, 200],
  flash: [0, 1],
  textureAmt: [0, 6],
  textureScale: [1.5, 16],
  labels: [0, 1],
  vignette: [0, 0.6],
  seed: [0, 1e9],
};

const PALETTE_LIMITS: Record<string, [number, number]> = {
  hueWarm: [0, 360],
  hueCool: [0, 360],
  spread: [0, 360],
  chroma: [0.02, 0.33],
  contrast: [0, 0.95],
  bias: [-1, 1],
  drift: [0, 60],
  stops: [2, 8],
};

const LAYOUTS = ["score", "scatter", "scroll"];
const CLOCKS = ["beat", "bar", "2bar", "free"];

/** Four decimals is finer than any control's step, and keeps a link short. */
const round = (n: number) => Math.round(n * 1e4) / 1e4;

const differs = (a: number, b: number) => Math.abs(a - b) > 1e-6;

/** The parameters that differ from the defaults, as a plain object. */
function diff(p: Params): Record<string, unknown> {
  const d = defaultParams();
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(LIMITS)) {
    const now = (p as unknown as Record<string, number>)[key];
    const was = (d as unknown as Record<string, number>)[key];
    if (typeof now === "number" && differs(now, was)) out[key] = round(now);
  }
  if (p.layout !== d.layout) out.layout = p.layout;
  if (p.clock !== d.clock) out.clock = p.clock;
  if (p.texture !== d.texture) out.texture = p.texture;
  if (p.darkPage !== d.darkPage) out.darkPage = p.darkPage;
  if (p.reduceMotion !== d.reduceMotion) out.reduceMotion = p.reduceMotion;

  const pal: Record<string, number> = {};
  const dp = defaultPalette() as unknown as Record<string, number>;
  const np = p.palette as unknown as Record<string, number>;
  for (const key of Object.keys(PALETTE_LIMITS)) {
    if (typeof np[key] === "number" && differs(np[key], dp[key])) pal[key] = round(np[key]);
  }
  if (Object.keys(pal).length) out.palette = pal;

  return out;
}

/** base64url, so the hash survives being pasted anywhere a link goes. */
function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/**
 * The hash fragment for a look — `#p=…` — or an empty string when nothing has
 * been changed, so an untouched app does not hand out a link full of nothing.
 */
export function encode(p: Params): string {
  const d = diff(p);
  return Object.keys(d).length ? `#p=${toBase64Url(JSON.stringify(d))}` : "";
}

/** A whole link to this look, from wherever the app is being served. */
export function link(p: Params, href = location.href): string {
  const url = new URL(href);
  url.hash = "";
  return url.toString().replace(/#$/, "") + encode(p);
}

function clampInto(
  src: Record<string, unknown>,
  dst: Record<string, number>,
  limits: Record<string, [number, number]>,
  integers: string[] = [],
) {
  for (const [key, [lo, hi]] of Object.entries(limits)) {
    const v = src[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const c = Math.min(hi, Math.max(lo, v));
    dst[key] = integers.includes(key) ? Math.round(c) : c;
  }
}

/**
 * Read a look out of a hash and into `p`. Returns whether anything applied.
 *
 * Nothing here throws: a mangled link should open the app on its defaults, not
 * on an error page. A value outside its control's range is clamped rather than
 * rejected, so a link from an older build still opens on something sane.
 */
export function decode(hash: string, p: Params): boolean {
  const raw = /[#&]p=([A-Za-z0-9\-_]+)/.exec(hash)?.[1];
  if (!raw) return false;

  let obj: unknown;
  try {
    obj = JSON.parse(fromBase64Url(raw));
  } catch {
    return false;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const src = obj as Record<string, unknown>;

  clampInto(src, p as unknown as Record<string, number>, LIMITS,
    ["beatsPerBar", "repeat", "seed"]);

  if (typeof src.layout === "string" && LAYOUTS.includes(src.layout)) {
    p.layout = src.layout as Params["layout"];
  }
  if (typeof src.clock === "string" && CLOCKS.includes(src.clock)) {
    p.clock = src.clock as Params["clock"];
  }
  if (src.texture === 0 || src.texture === 1 || src.texture === 2) {
    p.texture = src.texture;
  }
  if (typeof src.darkPage === "boolean") p.darkPage = src.darkPage;
  if (typeof src.reduceMotion === "boolean") p.reduceMotion = src.reduceMotion;

  if (src.palette && typeof src.palette === "object" && !Array.isArray(src.palette)) {
    clampInto(src.palette as Record<string, unknown>,
      p.palette as unknown as Record<string, number>, PALETTE_LIMITS, ["stops"]);
  }

  return true;
}
