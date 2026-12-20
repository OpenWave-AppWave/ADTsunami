"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { useEffect, useRef } from "react";

/**
 * TideField: the door screens' field (sign-in, password reset, invite, not found). The suite's world drawn the way the
 * Almanach prints everything else: a sea engraved in ink lines on the page's own paper (white lines on graphite at
 * night). Line weight is the light: lines thin out where the low sun glints on the water and thicken in the troughs.
 * One wave is drawn in the live colour: the wave of the app mark, rolling in from the horizon. While the form waits
 * for the server it gathers height, and it settles again when the answer comes.
 *
 * Rules (DECISIONS #39): door screens only, never under a form or a table; a slow loop on sines in offset phases;
 * paused off screen and in a hidden tab; one still frame under reduced motion; 30 frames per second at most. No
 * library: one WebGL2 fragment shader. Without WebGL2 the canvas stays empty and the page is plain paper.
 * Budget (DECISIONS #41): imported lazily after the first render (DoorField), set up when the browser is idle, drawn at
 * DPR 1.5 at most; weak devices (≤ 4 cores, ≤ 4 GB, Save-Data) get the still frame and no loop.
 */

const VERT = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;     // CSS px
uniform float uDpr;
uniform float uTime;   // seconds
uniform float uFront;  // 0 = at the horizon, 1 = at the near edge
uniform float uSwell;  // 1 at rest, higher while the form waits
uniform float uNight;  // 0 paper (ink lines), 1 graphite (light lines)
uniform vec3 uInk;
uniform vec3 uLive;
out vec4 o;

const float TAU = 6.2831853;
const float V0 = 0.07;   // keeps the horizon a little above the band's top edge

// One swell: direction, wavelength (world units), amplitude, period (s), phase.
void wave(vec2 p, vec2 dir, float len, float amp, float period, float ph, inout float h, inout vec2 g) {
  vec2 d = normalize(dir);
  float k = TAU / len;
  float a = k * dot(d, p) + TAU * uTime / period + ph;
  h += amp * sin(a);
  g += amp * k * cos(a) * d;
}

void field(vec2 p, float zFront, out float h, out vec2 g) {
  h = 0.0; g = vec2(0.0);
  float s = uSwell;
  // Long swells with crests almost parallel to the shore, so the rows stay rows; one short chop for texture.
  wave(p, vec2(0.10, 1.0), 0.52, 0.030 * s, 9.0, 0.0, h, g);
  wave(p, vec2(-0.22, 1.0), 0.34, 0.016 * s, 7.1, 1.7, h, g);
  wave(p, vec2(0.30, 1.0), 0.21, 0.007, 5.3, 4.1, h, g);
  // The incoming wave: a raised crest across the whole width at zFront.
  float dz = (p.y - zFront) / 0.16;
  float bump = 0.035 * s * exp(-dz * dz);
  h += bump;
  g.y += bump * (-2.0 * dz / 0.16);
}

void main() {
  vec2 q = gl_FragCoord.xy / uDpr;
  float yPx = uRes.y - q.y;
  float v = yPx / uRes.y;                      // 0 at the horizon, 1 at the near edge
  float x = (q.x - 0.5 * uRes.x) / uRes.y;     // band heights from the centre
  float zFront = 1.0 / (mix(0.04, 1.04, uFront) + V0);

  float z0 = 1.0 / (v + V0);
  float h; vec2 g;
  field(vec2(x * z0, z0), zFront, h, g);

  // Rows 7 CSS px apart at the near edge, closing up toward the horizon. The swell lifts a row by at most ~0.6 of the
  // spacing, scaled by perspective, so rows bend but never fold over each other (no marbling).
  float persp = (v + V0) / (1.0 + V0);
  float lift = h / 0.06 * 8.0 * persp;          // CSS px
  float vs = (yPx + lift) / uRes.y;
  float z = 1.0 / (max(vs, 0.0) + V0);
  float k = uRes.y * (1.0 + V0) * (1.0 + V0) / 7.0;
  float line = z * k;
  float fw = fwidth(line);

  // Tone from the slope (faces turned toward the viewer catch the bright sky and print thin) and a glitter path under
  // a low sun straight ahead, where the rows thin to almost nothing.
  float slope = clamp(g.y * 2.8, -1.0, 1.0);
  float px = x / (0.10 + 0.5 * persp);
  float path = exp(-px * px);
  float glint = path * smoothstep(0.15, 0.9, -slope) * 0.9;
  float lit = clamp(0.55 - 0.35 * slope + glint, 0.0, 1.0);
  // By night the lit water is the exception, so light lines stay sparse and the graphite reads as depth.
  float cover = mix(1.0 - lit, 0.08 + 0.85 * smoothstep(0.45, 1.0, lit), uNight);
  float w = mix(0.07, 0.34, cover);

  float d = abs(fract(line) - 0.5);
  float ink = 1.0 - smoothstep(w - fw * 0.75, w + fw * 0.75, d);
  // Rows closer than ~2 px become a light average tone, then the far sea pales into the paper (air, not fog).
  ink = mix(ink, 2.0 * w * 0.16, smoothstep(0.22, 0.5, fw));
  ink *= smoothstep(0.04, 0.55, v);

  // The incoming wave: one row in the live colour, from the horizon to the near edge.
  float lineFront = zFront * k;
  float live = 1.0 - smoothstep(0.35, 0.85, abs(line - lineFront));
  live *= smoothstep(0.0, 0.15, uFront) * (1.0 - smoothstep(0.85, 1.0, uFront));
  float liveInk = 1.0 - smoothstep(0.3 - fw * 0.75, 0.3 + fw * 0.75, d);
  ink = mix(ink, max(ink, liveInk), live);

  vec3 col = mix(uInk, uLive, live);
  float alpha = clamp(ink * mix(0.78, 1.0, live), 0.0, 1.0);
  o = vec4(col * alpha, alpha);
}`;

/** Resolves any CSS colour (oklch included) to linear-ish sRGB 0..1 through a 1 px 2D canvas. */
function rgb(css: string): [number, number, number] {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const x = c.getContext("2d", { willReadFrequently: true });
  if (!x) return [0, 0, 0];
  x.fillStyle = css;
  x.fillRect(0, 0, 1, 1);
  const [r, g, b] = x.getImageData(0, 0, 1, 1).data;
  return [r / 255, g / 255, b / 255];
}

const FRONT_PERIOD = 17; // seconds for the wave to travel from the horizon to the near edge
const STILL_TIME = 6.4; // the best frame, used under reduced motion
const STILL_FRONT = 0.62;

export function TideField({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, alpha: true });
    if (!gl) return;

    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error("TideField:", gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error("TideField:", gl.getProgramInfoLog(prog));
      return;
    }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (name: string) => gl.getUniformLocation(prog, name);
    const U = {
      res: u("uRes"), dpr: u("uDpr"), time: u("uTime"), front: u("uFront"), swell: u("uSwell"),
      night: u("uNight"), ink: u("uInk"), live: u("uLive"),
    };

    const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
    const weak =
      (nav.hardwareConcurrency ?? 8) <= 4 || (nav.deviceMemory ?? 8) <= 4 || nav.connection?.saveData === true;
    // Still when the person asks for less motion or the device is weak; `matches` is read live for the first case.
    const reduce = { get matches() { return weak || reduceQuery.matches; } };
    let w = 0, h = 0, dpr = 1;
    let time = STILL_TIME, front = 0.35, swell = 1, target = 1;
    let visible = true, raf = 0, last = 0;

    const colours = () => {
      const s = getComputedStyle(document.documentElement);
      gl.uniform3fv(U.ink, rgb(s.getPropertyValue("--foreground").trim()));
      gl.uniform3fv(U.live, rgb(s.getPropertyValue("--brand-ink").trim()));
      gl.uniform1f(U.night, document.documentElement.classList.contains("dark") ? 1 : 0);
    };
    const size = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = r.width; h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    const draw = () => {
      if (!w || !h) return;
      gl.uniform2f(U.res, w, h);
      gl.uniform1f(U.dpr, dpr);
      gl.uniform1f(U.time, reduce.matches ? STILL_TIME : time);
      gl.uniform1f(U.front, reduce.matches ? STILL_FRONT : front);
      gl.uniform1f(U.swell, reduce.matches ? 1 : swell);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const tick = (now: number) => {
      raf = 0;
      if (!visible || document.hidden || reduce.matches) return;
      raf = requestAnimationFrame(tick);
      if (now - last < 1000 / 30) return;
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      // Waiting for the server: the swell gathers over ~0.5 s and the wave comes in faster; it eases back after.
      swell += (target - swell) * Math.min(1, dt * 3);
      time += dt;
      front = (front + (dt * (swell > 1.2 ? 2.2 : 1)) / FRONT_PERIOD) % 1;
      draw();
    };
    const start = () => {
      if (!raf && visible && !document.hidden && !reduce.matches) {
        last = 0;
        raf = requestAnimationFrame(tick);
      }
    };

    size();
    colours();
    draw();
    start();

    const ro = new ResizeObserver(() => { size(); draw(); });
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); });
    io.observe(canvas);
    // Theme switch: next-themes changes the class on <html>; redraw in the same frame so nothing flashes.
    const mo = new MutationObserver(() => { colours(); draw(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    // The form's pending state (PendingButton sets aria-busy) makes the swell gather.
    const main = canvas.closest("[data-door]") ?? document.body;
    const busy = () => { target = main.querySelector('[aria-busy="true"]') ? 1.9 : 1; start(); };
    const fo = new MutationObserver(busy);
    fo.observe(main, { subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
    const onVis = () => start();
    document.addEventListener("visibilitychange", onVis);
    const onReduce = () => { draw(); start(); };
    reduceQuery.addEventListener("change", onReduce);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect(); io.disconnect(); mo.disconnect(); fo.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      reduceQuery.removeEventListener("change", onReduce);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className={className ?? "absolute inset-0 size-full"} />;
}
