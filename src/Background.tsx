import { useEffect, useRef } from "react";

// Flowing shapes drawn only with fine grain (density = brightness), in one fragment shader.
const frag = `
precision highp float;
uniform vec2 r;
uniform float t;
uniform float k;
uniform vec3 rp[32];

float h(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float n(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1, 0)), u.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * n(p); p = p * 2.02 + vec2(1.7, 9.2); a *= 0.5; }
  return v;
}

void main() {
  // The cursor lays down a dense trail of wave sources. Together they make one continuous
  // wake that bends the grain, rather than separate rings.
  vec2 fc = gl_FragCoord.xy;
  vec2 push = vec2(0.0);
  float glow = 0.0;
  for (int i = 0; i < 32; i++) {
    vec2 d = fc - rp[i].xy;
    float len = length(d) + 0.001;
    float age = t - rp[i].z;
    float reach = 1.0 - smoothstep(age * 320.0 * k - 30.0 * k, age * 320.0 * k + 30.0 * k, len);
    float amp = exp(-age * 1.5) * exp(-len / (280.0 * k)) * reach;
    float wave = sin(len / (14.0 * k) - age * 10.0);
    push += d / len * wave * amp * 2.6 * k;
    glow += amp * (0.5 + 0.5 * wave) * 0.06;
  }
  fc -= push;
  vec2 uv = fc / r.y;
  float s = t * 0.04;
  // Domain-warped noise gives large ribbons that bend and drift.
  vec2 w = vec2(fbm(uv * 0.5 + s), fbm(uv * 0.5 + vec2(5.2, 1.3) - s));
  float f = fbm(uv * 0.55 + w * 1.8 + vec2(0.0, s * 0.6));
  // Soft rise into each ribbon, crisp edge on the far side.
  float shape = smoothstep(0.46, 0.66, f) * (1.0 - smoothstep(0.66, 0.69, f));
  // The speck pattern is fixed and carried along by the same warp, so grains flow, not flicker.
  vec2 cell = floor(fc + (w - 0.5) * 160.0 + vec2(t * 2.0, t));
  float speck = step(h(cell), min(shape * 0.4 + glow * 0.22, 0.95)) * (0.2 + 0.35 * h(cell + 71.3));
  gl_FragColor = vec4(vec3(0.055, 0.055, 0.063) + speck * vec3(0.94, 0.94, 0.97), 1.0);
}`;

const vert = "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }";

export default function Background() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    // Phones show only the centre column, so there is nothing to draw behind it.
    if (!matchMedia("(min-width: 768px)").matches) return;
    const canvas = ref.current!;
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false });
    if (!gl) return;

    const prog = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vert],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uR = gl.getUniformLocation(prog, "r");
    const uT = gl.getUniformLocation(prog, "t");
    const uK = gl.getUniformLocation(prog, "k");
    const uRp = gl.getUniformLocation(prog, "rp");

    // Ring buffer of ripples (x, y in canvas pixels, start time in seconds).
    const ripples = new Float32Array(32 * 3);
    for (let i = 0; i < 32; i++) ripples[i * 3 + 2] = -1e4;
    let next = 0;
    let last = { x: -1e4, y: -1e4, ms: 0 };

    const draw = (ms: number) => {
      gl.uniform1f(uT, ms / 1000);
      gl.uniform3fv(uRp, ripples);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const resize = () => {
      const dpr = Math.min(devicePixelRatio, 2);
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uR, canvas.width, canvas.height);
      gl.uniform1f(uK, dpr);
      draw(performance.now());
    };
    resize();
    addEventListener("resize", resize);

    // Lay wave sources along the cursor's path, a few px apart, so the wake has no gaps.
    const spawn = (e: PointerEvent, click: boolean) => {
      const now = performance.now();
      const dpr = canvas.width / innerWidth;
      const from = last.x < -1e3 || click ? { x: e.clientX, y: e.clientY } : last;
      const dist = Math.hypot(e.clientX - from.x, e.clientY - from.y);
      const steps = Math.min(8, Math.max(1, Math.round(dist / 12)));
      for (let i = 1; i <= steps; i++) {
        const f = i / steps;
        const x = from.x + (e.clientX - from.x) * f;
        const y = from.y + (e.clientY - from.y) * f;
        ripples.set([x * dpr, canvas.height - y * dpr, now / 1000], next * 3);
        next = (next + 1) % 32;
      }
      last = { x: e.clientX, y: e.clientY, ms: now };
    };
    const onMove = (e: PointerEvent) => spawn(e, false);
    const onDown = (e: PointerEvent) => spawn(e, true);

    let raf = 0;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      addEventListener("pointermove", onMove);
      addEventListener("pointerdown", onDown);
      const loop = (ms: number) => {
        draw(ms);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    }
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("resize", resize);
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerdown", onDown);
    };
  }, []);

  return <canvas ref={ref} aria-hidden className="fixed inset-0 -z-10 size-full" />;
}
