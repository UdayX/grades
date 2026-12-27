/**
 * The shader.
 *
 * The frame is cut into columns of unequal width (composition.ts decides the
 * cut); each column holds two fields meeting at a hard or soft edge. Flat
 * fields with an event between them, not one ramp across the frame.
 *
 * GLSL ES 1.00 on purpose: p5 2.x upgrades it to ES 3.00 on a WebGL2 context
 * and it still runs as-is on WebGL1. Attribute and matrix names are p5's.
 *
 * There is no colour maths in here at all, and that is deliberate. Each cell's
 * ramp is built and rasterised on the CPU in Oklch (see ramp.ts) into one row
 * of a lookup texture, so the perceptual work happens once per changed cell in
 * code that can be tested, rather than per pixel in code that cannot. The
 * shader reads a colour out of that texture and spends its budget on the
 * things that genuinely belong on the GPU: the flow field, the screens and the
 * dither.
 */

import { MAX_BANDS } from "./composition.ts";

export const VERT = /* glsl */ `
precision highp float;

attribute vec3 aPosition;
attribute vec2 aTexCoord;

uniform mat4 uModelViewMatrix;
uniform mat4 uProjectionMatrix;

varying vec2 vUv;

void main() {
  vUv = aTexCoord;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
`;

/**
 * `MAX_BANDS` is interpolated from composition.ts rather than written twice.
 *
 * It was written twice, once, and raising the TypeScript one left the shader
 * sampling the wrong rows of the ramp texture — bars came out solid black
 * with no gradient at all. One definition, no drift.
 */
export const FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;

#define MAX_BANDS ${MAX_BANDS}

uniform vec2  uRes;
uniform float uTime;

uniform float uAngle;      // radians: the direction the cells are laid along

// the cut: one rectangle per cell, in axis space
uniform vec4  uBandRect[MAX_BANDS];  // x0, x1, y0, y1
uniform vec4  uBandTime[MAX_BANDS];  // t0, t1, 1 if live, rotation in radians
uniform int   uBandCount;

// one row per cell, holding its ramp as finished sRGB (rows are doubled)
uniform sampler2D uRamps;

// flow
uniform float uFlow;       // how far the ramp wanders across the cell, 0..1
uniform float uFlowScale;  // size of the undulations
uniform float uFlowTime;   // advances with the beat clock, not the wall clock

// the page the cells sit on. Only visible where they do not cover it, which
// is the whole point of the scatter layout.
uniform vec3  uGround;

// finish
uniform int   uTexture;    // 0 grain · 1 line screen · 2 halftone
uniform float uTextureAmt;
uniform float uTexScale;
uniform float uVignette;

// journey poster: the whole track as a 1-D timeline, read per cell
uniform sampler2D uTimeline;
uniform int   uJourney;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

// ---------------------------------------------------------------- flow

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  return vnoise(p) * 0.62 + vnoise(p * 2.1 + 17.0) * 0.28 + vnoise(p * 4.3 + 41.0) * 0.10;
}

vec2 rot(vec2 p, float a) {
  float c = cos(a), s = sin(a);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(uRes.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  // Along the cells, and across them.
  float u = dot(p, vec2(cos(uAngle), sin(uAngle))) + 0.5;
  float v = dot(p, vec2(-sin(uAngle), cos(uAngle))) + 0.5;

  vec3 col = uGround;

  // Find this pixel's cell. A constant-bound loop with the counter as the
  // index: GLSL ES 1.00 only guarantees uniform-array indexing that way.
  for (int i = 0; i < MAX_BANDS; i++) {
    if (i >= uBandCount) break;
    vec4 r = uBandRect[i];

    // Test in the cell's own frame. For the layouts that tile the frame the
    // rotation is zero and this is the plain rectangle test; the scatter
    // layout turns every bar, and this is what lets it.
    float rot = uBandTime[i].w;
    vec2 c = vec2((r.x + r.y) * 0.5, (r.z + r.w) * 0.5);
    vec2 q = vec2(u, v) - c;
    if (rot != 0.0) {
      float cs = cos(-rot), sn = sin(-rot);
      q = vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs);
    }
    vec2 half_ = vec2((r.y - r.x) * 0.5, (r.w - r.z) * 0.5);
    if (abs(q.x) > half_.x || abs(q.y) > half_.y) continue;

    float localU = (q.x + half_.x) / max(1e-4, half_.x * 2.0);
    float localV = (q.y + half_.y) / max(1e-4, half_.y * 2.0);

    // Flow.
    //
    // The cell edges stay hard and dead straight — that is the language of the
    // thing, and bending them would just make soup. What flows is the ramp
    // inside the cell: where you are along it wanders, and the noise field
    // drifts with the clock, so even a hard stop has a moving, liquid edge.
    //
    // Sampled in cell-local space, so each cell carries its own current
    // rather than all of them undulating in lockstep. The cell playing right
    // now moves most; the settled ones keep a slow current rather than
    // freezing solid.
    vec2 np = vec2(localU * uFlowScale, localV * uFlowScale * 0.55 - uFlowTime);
    float wobble = (fbm(np + float(i) * 7.3) - 0.5) * uFlow * mix(0.3, 1.0, uBandTime[i].z);
    float t = clamp(localV + wobble * 0.5, 0.0, 1.0);

    if (uJourney == 1) {
      // Each cell knows its own span of the track, so the poster works the
      // same whether the cells are a row or a grid.
      float tt = clamp(mix(uBandTime[i].x, uBandTime[i].y, t), 0.0, 1.0);
      col = texture2D(uTimeline, vec2(tt, 0.25)).rgb;
      col += texture2D(uTimeline, vec2(tt, 0.75)).r * 0.1;
    } else {
      // The ramp. Rows are stored twice, so this lands between two identical
      // texels and comes back without a trace of the neighbouring cell.
      float row = (float(i) * 2.0 + 1.0) / float(MAX_BANDS * 2);
      col = texture2D(uRamps, vec2(t, row)).rgb;
    }
  }

  // ------------------------------------------------------------- texture
  if (uTexture == 1) {
    // Line screen: the colour alternating with its own shadow, as a print
    // halftone does. Screen space, so it stays the same gauge at any size.
    float line = step(0.5, fract(gl_FragCoord.x / max(1.5, uTexScale)));
    col *= 1.0 - uTextureAmt * 0.55 * line;
  } else if (uTexture == 2) {
    // Dot screen, rotated off-axis the way a real one is. Dot size follows
    // lightness, so it thins out toward white and closes up toward black.
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    vec2 q = rot(gl_FragCoord.xy, 0.4) / max(2.0, uTexScale);
    float rr = length(fract(q) - 0.5) * 2.0;
    float dot_ = smoothstep(lum + 0.06, lum - 0.06, rr);
    col = mix(col, col * 0.35, dot_ * uTextureAmt);
  }

  col *= 1.0 - uVignette * smoothstep(0.35, 1.25, length(p) * 1.4);

  // Grain last, in display space. Always on, even under the other screens:
  // without it a large flat field bands on an 8-bit display, which is the
  // single most common way a gradient looks cheap.
  float g = uTexture == 0 ? uTextureAmt : 1.2;
  float n = hash(gl_FragCoord.xy + fract(uTime) * 100.0);
  col += (n - 0.5) * (g / 255.0);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
