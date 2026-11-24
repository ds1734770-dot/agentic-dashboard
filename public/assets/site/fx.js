// Delta site effects: vanilla ports of React Bits components (reactbits.dev).
// Each export keeps the original component's defaults, timing and easing so the pages
// behave like the React versions without needing React. No dependencies.

export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
const EASE_OUT = 'cubic-bezier(.23,1,.32,1)';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ------------------------------------------------------------------ WebGL helpers */
const FULLSCREEN_VERTEX = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn(gl.getShaderInfoLog(shader));
  gl.deleteShader(shader);
  return null;
}

function link(gl, fragmentSource, vertexSource = FULLSCREEN_VERTEX) {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  const uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(program, i);
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

function makeCanvas(container, className) {
  const canvas = document.createElement('canvas');
  canvas.className = className;
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);
  return canvas;
}

const colorProbe = () => document.createElement('canvas').getContext('2d', { willReadFrequently: true });
function parseColor(probe, value) {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = String(value);
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/* ------------------------------------------------------------------ Prism (Backgrounds) */
const PRISM_FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform mat3 uRay;
uniform float uGlow;
uniform vec2 uOffset;
uniform float uColorFreq;
uniform float uCenterShift;
uniform float uInvBaseHalf;
uniform float uInvHeight;
uniform float uMinAxis;
uniform float uPxScale;
uniform sampler2D uPalette;
uniform int uUsePalette;
uniform float uTime;
uniform float uNoise;
uniform float uSaturation;
out vec4 outColor;
const vec4 PHASE_COS = vec4(1.0, 0.5403023058681398, -0.4161468365471424, -0.9899924966004454);
const vec4 PHASE_SIN = vec4(0.0, 0.8414709848078965, 0.9092974268256817, 0.1411200080598672);
float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453123); }
float pyramid(vec3 p) {
  vec3 q = vec3(abs(p.x) * uInvBaseHalf, abs(p.y) * uInvHeight, abs(p.z) * uInvBaseHalf);
  return max((q.x + q.y + q.z - 1.0) * uMinAxis * 0.5773502691896258, -p.y);
}
vec3 grade(vec3 col, vec2 seed) {
  col += (rand(seed) - 0.5) * uNoise;
  col = clamp(col, 0.0, 1.0);
  float L = dot(col, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(L), col, uSaturation), 0.0, 1.0);
}
void main() {
  vec2 f = (gl_FragCoord.xy - 0.5 * uResolution - uOffset) * uPxScale;
  vec3 origin = uRay * vec3(f, 0.0);
  vec3 axis = uRay[2];
  float z = 5.0;
  vec4 o = vec4(0.0);
  for (int i = 0; i < 100; i++) {
    vec3 p = origin + axis * z;
    float d = 0.1 + 0.2 * abs(pyramid(p + vec3(0.0, uCenterShift, 0.0)));
    z -= d;
    float phase = (p.y + z) * uColorFreq;
    vec4 band = sin(phase) * PHASE_COS + cos(phase) * PHASE_SIN + 1.0;
    if (uUsePalette == 1) band.rgb = texture(uPalette, vec2(phase * 0.15915494309189535, 0.5)).rgb * 2.0;
    o += band / d;
  }
  vec4 raw = o * o * uGlow / 1e5;
  vec4 e = exp(2.0 * raw);
  vec4 mapped = (e - 1.0) / (e + 1.0);
  outColor = vec4(grade(mapped.rgb, gl_FragCoord.xy + vec2(uTime)) * mapped.a, mapped.a);
}`;

const rotation = (yaw, pitch, roll) => {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch), cz = Math.cos(roll), sz = Math.sin(roll);
  return [cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz, -cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz, sy * cx, -sx, cy * cx];
};
const multiply = (a, b) => {
  const out = new Array(9);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return out;
};

export function Prism(container, opts = {}) {
  const s = {
    height: 3.5, baseWidth: 5.5, glow: 1, noise: 0, scale: 3.6, colorFrequency: 1, colors: [],
    saturation: 1.5, timeScale: 0.5, hoverStrength: 2, inertia: 0.05, resolution: 0.5, offset: { x: 0, y: 0 }, ...opts,
  };
  const canvas = makeCanvas(container, 'fx-canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  const shader = gl && link(gl, PRISM_FRAGMENT);
  if (!shader) { container.classList.add('fx-fallback'); canvas.remove(); return; }
  const u = shader.uniforms;
  const vao = gl.createVertexArray();
  const PALETTE = 64;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (s.colors.length) {
    const probe = colorProbe();
    const stops = s.colors.map((c) => parseColor(probe, c));
    const data = new Uint8Array(PALETTE * 4);
    for (let i = 0; i < PALETTE; i++) {
      const pos = (i / PALETTE) * stops.length, idx = Math.floor(pos);
      const a = stops[idx % stops.length], b = stops[(idx + 1) % stops.length];
      const t = pos - idx, k = t * t * (3 - 2 * t);
      for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(a[c] + (b[c] - a[c]) * k);
      data[i * 4 + 3] = 255;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, PALETTE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }
  const view = { width: 1, height: 1, scale: 1 };
  const pose = { yaw: 0, pitch: 0, roll: 0 };
  const pointer = { x: 0, y: 0, inside: false };
  let time = 0, intro = reduced ? 1 : 0, raf = 0, last = 0, visible = true;

  const draw = () => {
    const half = s.baseWidth * 0.5;
    const ignite = intro * intro * (3 - 2 * intro);
    const t = time * s.timeScale;
    const spin = [Math.cos(t), 0, Math.cos(t + 11), 0, 1, 0, Math.cos(t + 33), 0, Math.cos(t)];
    gl.bindVertexArray(vao);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(shader.program);
    gl.uniform2f(u.uResolution, canvas.width, canvas.height);
    gl.uniformMatrix3fv(u.uRay, false, multiply(rotation(pose.yaw, pose.pitch, pose.roll), spin));
    gl.uniform1f(u.uGlow, s.glow * ignite * ignite);
    gl.uniform2f(u.uOffset, s.offset.x * view.scale, -s.offset.y * view.scale);
    gl.uniform1f(u.uColorFreq, s.colorFrequency);
    gl.uniform1f(u.uCenterShift, s.height * 0.25);
    gl.uniform1f(u.uInvBaseHalf, 1 / half);
    gl.uniform1f(u.uInvHeight, 1 / s.height);
    gl.uniform1f(u.uMinAxis, Math.min(half, s.height));
    gl.uniform1f(u.uPxScale, 1 / (canvas.height * 0.1 * s.scale));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(u.uPalette, 0);
    gl.uniform1i(u.uUsePalette, s.colors.length ? 1 : 0);
    gl.uniform1f(u.uTime, time);
    gl.uniform1f(u.uNoise, s.noise);
    gl.uniform1f(u.uSaturation, s.saturation);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const resize = () => {
    view.width = Math.max(1, container.clientWidth);
    view.height = Math.max(1, container.clientHeight);
    view.scale = Math.min(window.devicePixelRatio || 1, 2) * s.resolution;
    canvas.width = Math.round(view.width * view.scale);
    canvas.height = Math.round(view.height * view.scale);
    draw();
    wake();
  };
  const frame = (now) => {
    raf = 0;
    if (!visible || document.hidden) return;
    const dt = last ? clamp((now - last) / 1000, 0.001, 0.05) : 1 / 60;
    last = now;
    if (!reduced) time += dt;
    if (intro < 1) intro = Math.min(1, intro + dt / 1.4);
    const aim = pointer.inside && !reduced;
    const reach = 0.09 * s.hoverStrength;
    const follow = 1 - Math.pow(1 - s.inertia, dt * 60);
    pose.yaw += ((aim ? -pointer.x * reach : 0) - pose.yaw) * follow;
    pose.pitch += ((aim ? pointer.y * reach : 0) - pose.pitch) * follow;
    draw();
    if (!reduced || intro < 1) raf = requestAnimationFrame(frame);
    else last = 0;
  };
  function wake() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  window.addEventListener('pointermove', (e) => {
    const r = container.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 2 - 1, y = ((e.clientY - r.top) / r.height) * 2 - 1;
    pointer.inside = Math.abs(x) <= 1 && Math.abs(y) <= 1;
    pointer.x = clamp(x, -1, 1); pointer.y = clamp(y, -1, 1);
  }, { passive: true });
  new ResizeObserver(resize).observe(container);
  new IntersectionObserver((en) => { visible = en.some((e) => e.isIntersecting); if (visible) { last = 0; wake(); } }).observe(container);
  document.addEventListener('visibilitychange', () => { last = 0; wake(); });
  resize();
}

/* ------------------------------------------------------------------ Grainient (Backgrounds) */
const GRAIN_FIELD = `#version 300 es
precision highp float;
precision highp int;
uniform float uAspect; uniform float uTime; uniform vec3 uRamp[8]; uniform int uCount;
uniform vec2 uDir; uniform float uExtent; uniform float uBands; uniform float uSoftness; uniform float uFlow;
uniform float uScale; uniform float uSilk; uniform vec4 uStir[24]; uniform float uStirWeight[24]; uniform vec4 uTwirl[4];
uniform vec2 uSeed; uniform float uContrast; uniform float uSaturation; uniform float uSettle; uniform float uReveal;
in vec2 vUv; out vec4 outColor;
vec2 hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.103, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0; }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash2(i), f); float b = dot(hash2(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(hash2(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)); float d = dot(hash2(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return 0.5 + 0.5 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
vec2 drift(vec2 p, float t) {
  vec2 w1 = vec2(noise(p * 0.85 + vec2(t * 0.11, t * 0.07)), noise(p * 0.85 + vec2(4.1, 1.7) - vec2(t * 0.08, t * 0.12)));
  vec2 w2 = vec2(noise(p * 1.55 + w1 * 1.8 + vec2(1.3, 7.1) + t * 0.05), noise(p * 1.55 + w1 * 1.8 + vec2(6.4, 2.2) - t * 0.06));
  return (w1 - 0.5) * 1.1 + (w2 - 0.5) * 0.55;
}
vec2 warp(vec2 p) { vec2 q = p / uScale; q += vec2(-uDir.y, uDir.x) * uTime * 0.45; return p + drift(q + uSeed, uTime) * uFlow * uScale * uSettle; }
float coord(vec2 p) { vec2 w = warp(p); return dot(w, uDir) / uExtent + 0.5; }
vec3 labToRgb(vec3 lab) {
  float l = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return vec3(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}
vec3 encode(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
  for (int i = 0; i < 24; i++) { float w = uStirWeight[i]; if (w <= 0.0) continue; vec2 d = p - uStir[i].xy; p -= uStir[i].zw * w * exp(-dot(d, d) / 0.045); }
  for (int i = 0; i < 4; i++) {
    float angle = uTwirl[i].z; if (angle == 0.0) continue;
    vec2 d = p - uTwirl[i].xy; float a = angle * exp(-dot(d, d) / (uTwirl[i].w * uTwirl[i].w));
    p = uTwirl[i].xy + mat2(cos(a), -sin(a), sin(a), cos(a)) * d;
  }
  float raw = coord(p); float s = raw;
  if (uBands > 1.0) { s *= uBands; float cycle = floor(s); s = fract(s); if (mod(cycle, 2.0) > 0.5) s = 1.0 - s; }
  s = clamp(s, 0.0, 1.0);
  float scaled = s * float(uCount - 1);
  int index = int(min(floor(scaled), float(uCount - 2)));
  float f = scaled - float(index);
  float edge = max(uSoftness * 0.5, fwidth(scaled) * 0.75);
  float shaped = smoothstep(0.5 - edge, 0.5 + edge, f);
  vec3 from = uRamp[0]; vec3 to = uRamp[1];
  for (int i = 0; i < 7; i++) { if (i == index) { from = uRamp[i]; to = uRamp[i + 1]; } }
  vec3 lab = mix(from, to, shaped);
  if (uSilk > 0.0) {
    vec2 grad = vec2(coord(p + vec2(0.004, 0.0)) - raw, coord(p + vec2(0.0, 0.004)) - raw) / 0.004;
    vec2 slope = grad * sin(3.14159265 * clamp(raw, 0.0, 1.0) * uBands) * uSilk * 4.0;
    vec3 normal = normalize(vec3(-slope, 1.0)); vec3 light = normalize(vec3(-uDir.y, uDir.x, 1.2));
    float diffuse = dot(normal, light) - light.z;
    lab = uRamp[0] + (lab - uRamp[0]) * (1.0 + (diffuse * 0.35 + max(diffuse, 0.0) * diffuse * 0.6) * uSilk);
  }
  lab = mix(uRamp[0], lab, smoothstep(0.0, 1.0, uReveal * 1.5 - length(vUv - 0.5) * 0.6));
  lab.x = (lab.x - 0.55) * uContrast + 0.55; lab.yz *= uSaturation;
  outColor = vec4(encode(labToRgb(lab)), 1.0);
}`;
const GRAIN_COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D uField; uniform float uGrain; uniform float uGrainSize; uniform float uFrame;
in vec2 vUv; out vec4 outColor;
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float clump(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y); }
void main() {
  vec3 color = texture(uField, vUv).rgb;
  vec2 pixel = gl_FragCoord.xy + uFrame * vec2(17.0, 59.0);
  float fine = hash(pixel) + hash(pixel + 7.13) - 1.0;
  float coarse = (clump(pixel / max(uGrainSize, 1.0)) - 0.5) * 2.0;
  float grain = mix(fine, coarse, clamp(uGrainSize - 1.0, 0.0, 1.0) * 0.8);
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color += grain * uGrain * (0.45 + 2.2 * luma * (1.0 - luma));
  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toLab = ([r, g, b]) => {
  const lr = toLinear(r), lg = toLinear(g), lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};

export function Grainient(container, opts = {}) {
  const s = {
    colors: ['#120f17', '#2a0f0a', '#9a3412', '#f97316', '#fed7aa'], angle: 55, bands: 1, speed: 1, flow: 0.8, scale: 1,
    softness: 1, silk: 0.35, grainAmount: 0.08, grainSize: 1.2, contrast: 1, saturation: 1, variation: 0, stir: 1, ...opts,
  };
  const canvas = makeCanvas(container, 'fx-canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
  const field = gl && link(gl, GRAIN_FIELD);
  const composite = gl && link(gl, GRAIN_COMPOSITE);
  if (!field || !composite) { container.classList.add('fx-fallback'); canvas.remove(); return; }
  const fu = field.uniforms, cu = composite.uniforms;
  const vao = gl.createVertexArray();
  const target = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, target);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const fbo = gl.createFramebuffer();
  const fieldSize = { width: 0, height: 0 };
  const probe = colorProbe();
  const ramp = new Float32Array(24);
  s.colors.slice(0, 8).forEach((c, i) => ramp.set(toLab(parseColor(probe, c).map((x) => x / 255)), i * 3));
  const stirs = new Float32Array(96), stirWeights = new Float32Array(24), twirls = new Float32Array(16);
  const trail = [], spins = [];
  const pointer = { x: 0.5, y: 0.5, sx: 0.5, sy: 0.5, vx: 0, inside: false, fresh: true };
  const view = { width: 1, height: 1, ratio: 1 };
  let time = 0, intro = reduced ? 1 : 0, frameSeed = 0, grainClock = 0, raf = 0, last = 0, visible = true;

  const draw = () => {
    const aspect = view.width / view.height;
    const rad = (s.angle * Math.PI) / 180;
    gl.bindVertexArray(vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, fieldSize.width, fieldSize.height);
    gl.useProgram(field.program);
    gl.uniform1f(fu.uAspect, aspect);
    gl.uniform1f(fu.uTime, time);
    gl.uniform3fv(fu.uRamp, ramp);
    gl.uniform1i(fu.uCount, Math.min(8, s.colors.length));
    gl.uniform2f(fu.uDir, Math.sin(rad), Math.cos(rad));
    gl.uniform1f(fu.uExtent, aspect * Math.abs(Math.sin(rad)) + Math.abs(Math.cos(rad)));
    gl.uniform1f(fu.uBands, s.bands);
    gl.uniform1f(fu.uSoftness, s.softness);
    gl.uniform1f(fu.uFlow, s.flow);
    gl.uniform1f(fu.uScale, s.scale);
    gl.uniform1f(fu.uSilk, s.silk);
    gl.uniform4fv(fu.uStir, stirs);
    gl.uniform1fv(fu.uStirWeight, stirWeights);
    gl.uniform4fv(fu.uTwirl, twirls);
    gl.uniform2f(fu.uSeed, s.variation * 3.17, s.variation * 1.91);
    gl.uniform1f(fu.uContrast, s.contrast);
    gl.uniform1f(fu.uSaturation, s.saturation);
    gl.uniform1f(fu.uSettle, intro * intro * (3 - 2 * intro));
    gl.uniform1f(fu.uReveal, intro);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(composite.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.uniform1i(cu.uField, 0);
    gl.uniform1f(cu.uGrain, s.grainAmount);
    gl.uniform1f(cu.uGrainSize, s.grainSize * view.ratio);
    gl.uniform1f(cu.uFrame, frameSeed);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const resize = () => {
    view.width = Math.max(1, container.clientWidth);
    view.height = Math.max(1, container.clientHeight);
    view.ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(view.width * view.ratio);
    canvas.height = Math.round(view.height * view.ratio);
    const w = Math.max(1, Math.round(canvas.width / 2)), h = Math.max(1, Math.round(canvas.height / 2));
    if (w !== fieldSize.width || h !== fieldSize.height) {
      fieldSize.width = w; fieldSize.height = h;
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    draw();
    wake();
  };
  const updateTouches = (dt, aspect) => {
    const follow = 1 - Math.exp(-dt / 0.06);
    const px = pointer.sx, py = pointer.sy;
    pointer.sx += (pointer.x - pointer.sx) * follow;
    pointer.sy += (pointer.y - pointer.sy) * follow;
    const vx = ((pointer.sx - px) / dt) * aspect, vy = (pointer.sy - py) / dt;
    pointer.vx = vx;
    const head = trail[0];
    trail.forEach((t) => { if (t.done) t.age += dt; });
    if (pointer.inside && Math.hypot(vx, vy) > 0.02 && !reduced) {
      if (!head || head.done) { trail.unshift({ x: 0, y: 0, vx: 0, vy: 0, age: 0, grow: 0, done: false }); if (trail.length > 24) trail.pop(); }
      const live = trail[0];
      live.x = (pointer.sx - 0.5) * aspect; live.y = pointer.sy - 0.5; live.vx = vx; live.vy = vy;
      live.grow = Math.min(1, live.grow + dt / 0.06); live.done = live.grow >= 1;
    } else if (head) head.done = true;
    while (trail.length && trail[trail.length - 1].age > 1.3) trail.pop();
    for (let i = 0; i < 24; i++) {
      const t = trail[i];
      if (!t) { stirWeights[i] = 0; continue; }
      const fade = 1 - t.age / 1.3;
      const cap = Math.min(1, 2.2 / Math.max(Math.hypot(t.vx, t.vy), 0.001));
      stirs.set([t.x, t.y, t.vx * cap, t.vy * cap], i * 4);
      stirWeights[i] = fade * fade * t.grow * s.stir * 0.05;
    }
    spins.forEach((sp) => { sp.age += dt; });
    while (spins.length && spins[spins.length - 1].age > 2.6) spins.pop();
    for (let i = 0; i < 4; i++) {
      const sp = spins[i];
      if (!sp) { twirls[i * 4 + 2] = 0; continue; }
      const k = sp.age / 2.6;
      const env = Math.min(1, sp.age / 0.18) * (1 - k) * (1 - k);
      twirls.set([sp.x, sp.y, sp.direction * 2.4 * env, 0.16 + 0.1 * Math.min(1, sp.age / 0.5)], i * 4);
    }
  };
  const frame = (now) => {
    raf = 0;
    if (!visible || document.hidden) return;
    const dt = last ? clamp((now - last) / 1000, 0.001, 0.05) : 1 / 60;
    last = now;
    if (!reduced) time += dt * s.speed * 0.16;
    if (intro < 1) intro = Math.min(1, intro + dt / 1.6);
    grainClock += dt;
    if (!reduced && grainClock > 1 / 24) { grainClock = 0; frameSeed = (frameSeed + 1) % 97; }
    updateTouches(dt, view.width / view.height);
    draw();
    if (!reduced || intro < 1 || trail.length || spins.length) raf = requestAnimationFrame(frame);
    else last = 0;
  };
  function wake() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
  const locate = (e) => {
    const r = container.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
    pointer.inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    pointer.x = x; pointer.y = y;
    if (pointer.fresh || !pointer.inside) { pointer.sx = x; pointer.sy = y; pointer.fresh = false; }
  };
  window.addEventListener('pointermove', (e) => { locate(e); if (pointer.inside || trail.length) wake(); }, { passive: true });
  window.addEventListener('pointerdown', (e) => {
    locate(e);
    if (!pointer.inside || reduced || e.target.closest('input, button, a, label')) return;
    spins.unshift({ x: (pointer.x - 0.5) * (view.width / view.height), y: pointer.y - 0.5, age: 0, direction: pointer.vx < 0 ? 1 : -1 });
    if (spins.length > 4) spins.pop();
    wake();
  }, { passive: true });
  new ResizeObserver(resize).observe(container);
  new IntersectionObserver((en) => { visible = en.some((e) => e.isIntersecting); if (visible) { last = 0; wake(); } }).observe(container);
  document.addEventListener('visibilitychange', () => { last = 0; wake(); });
  resize();
}

/* ------------------------------------------------------------------ Noise (Animations) */
export function Noise({ opacity = 0.07, refresh = 3 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fx-noise';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.opacity = opacity;
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const size = 256;
  canvas.width = canvas.height = size;
  const img = ctx.createImageData(size, size);
  let frame = 0;
  const paint = () => {
    for (let i = 0; i < img.data.length; i += 4) {
      const v = (Math.random() * 255) | 0;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  };
  paint();
  if (reduced) return;
  const loop = () => { if (++frame % refresh === 0 && !document.hidden) paint(); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

/* ------------------------------------------------------------------ ClickSpark (Animations) */
export function ClickSpark({ color = '#d4ff3a', sparkSize = 14, sparkRadius = 30, sparkCount = 8, duration = 500 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'fx-sparks';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let sparks = [], raf = 0;
  const fit = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fit();
  addEventListener('resize', fit);
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const draw = (now) => {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    sparks = sparks.filter((sp) => {
      const t = (now - sp.start) / (duration * sp.life);
      if (t >= 1) return false;
      const e = ease(t);
      const dist = e * sparkRadius * sp.reach;
      const len = sparkSize * (1 - e);
      const x1 = sp.x + dist * Math.cos(sp.angle), y1 = sp.y + dist * Math.sin(sp.angle);
      const x2 = sp.x + (dist + len) * Math.cos(sp.angle), y2 = sp.y + (dist + len) * Math.sin(sp.angle);
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      return true;
    });
    raf = sparks.length ? requestAnimationFrame(draw) : 0;
  };
  addEventListener('pointerdown', (e) => {
    if (reduced) return;
    const big = !!e.target.closest('button, a, .hold-button');
    const now = performance.now();
    const n = big ? sparkCount + 4 : sparkCount;
    for (let i = 0; i < n; i++) {
      sparks.push({
        x: e.clientX, y: e.clientY, start: now, angle: (2 * Math.PI * i) / n + (Math.random() - 0.5) * 0.3,
        reach: big ? 1.5 : 1, life: 0.85 + Math.random() * 0.3, color: i % 3 === 0 ? '#ff5bd8' : color,
      });
    }
    if (!raf) raf = requestAnimationFrame(draw);
  }, { passive: true });
}

/* ------------------------------------------------------------------ StarBorder (Animations) */
// A star that travels the exact rounded outline of an element, trailing light.
function perimeterPoint(w, h, r, d) {
  const straightW = w - 2 * r, straightH = h - 2 * r, arc = (Math.PI * r) / 2;
  const segs = [straightW, arc, straightH, arc, straightW, arc, straightH, arc];
  const total = segs.reduce((a, b) => a + b, 0);
  d = ((d % total) + total) % total;
  let i = 0;
  while (d > segs[i]) { d -= segs[i]; i++; }
  const a = r ? d / r : 0;
  switch (i) {
    case 0: return [r + d, 0];
    case 1: return [w - r + Math.sin(a) * r, r - Math.cos(a) * r];
    case 2: return [w, r + d];
    case 3: return [w - r + Math.cos(a) * r, h - r + Math.sin(a) * r];
    case 4: return [w - r - d, h];
    case 5: return [r - Math.sin(a) * r, h - r + Math.cos(a) * r];
    case 6: return [0, h - r - d];
    default: return [r - Math.cos(a) * r, r - Math.sin(a) * r];
  }
}

export function StarBorder(el, { color = '#d4ff3a', speed = 140, trail = 70 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'star-border__light';
  canvas.setAttribute('aria-hidden', 'true');
  el.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const PAD = 48;
  let w = 0, h = 0, r = 0, dist = Math.random() * 400, last = 0, visible = true;
  const fit = () => {
    const rect = el.getBoundingClientRect();
    w = rect.width; h = rect.height;
    r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = (w + PAD * 2) * dpr; canvas.height = (h + PAD * 2) * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, PAD, PAD);
  };
  const draw = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    dist += dt * speed * (el.matches(':hover') ? 2.2 : 1);
    ctx.clearRect(-PAD, -PAD, w + PAD * 2, h + PAD * 2);
    ctx.lineCap = 'round';
    const steps = 28;
    for (let i = steps; i > 0; i--) {
      const [x1, y1] = perimeterPoint(w, h, r, dist - (trail * i) / steps);
      const [x2, y2] = perimeterPoint(w, h, r, dist - (trail * (i - 1)) / steps);
      ctx.strokeStyle = color;
      ctx.globalAlpha = (1 - i / steps) * 0.9;
      ctx.lineWidth = 2.2 * (1 - i / steps) + 0.4;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    const [x, y] = perimeterPoint(w, h, r, dist);
    const g = ctx.createRadialGradient(x, y, 0, x, y, 22);
    g.addColorStop(0, color); g.addColorStop(0.25, color + '88'); g.addColorStop(1, 'transparent');
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, 22, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
    if (visible && !reduced) requestAnimationFrame(draw);
  };
  new ResizeObserver(fit).observe(el);
  fit();
  new IntersectionObserver((en) => {
    const was = visible;
    visible = en.some((e) => e.isIntersecting);
    if (visible && !was) { last = 0; requestAnimationFrame(draw); }
  }).observe(el);
  requestAnimationFrame(draw);
}

/* ------------------------------------------------------------------ SpecularButton (Components) */
// Glass edge whose highlight glides toward the cursor.
export function SpecularButton(el) {
  let tx = 50, ty = 0, x = 50, y = 0, raf = 0;
  const step = () => {
    x += (tx - x) * 0.14; y += (ty - y) * 0.14;
    el.style.setProperty('--mx', x.toFixed(2) + '%');
    el.style.setProperty('--my', y.toFixed(2) + '%');
    raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.1 ? requestAnimationFrame(step) : 0;
  };
  addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    tx = clamp(((e.clientX - r.left) / r.width) * 100, -10, 110);
    ty = clamp(((e.clientY - r.top) / r.height) * 100, -30, 130);
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: true });
}

/* ------------------------------------------------------------------ BorderGlow (Components) */
export function BorderGlow(el, { colors = ['#c084fc', '#f472b6', '#38bdf8'], glowColor = '40 80 80', sweep = true } = {}) {
  el.classList.add('border-glow-card');
  if (!el.querySelector(':scope > .edge-light')) {
    const edge = document.createElement('span');
    edge.className = 'edge-light';
    el.prepend(edge);
  }
  const [h, sat, l] = glowColor.split(' ');
  [['', 100], ['-60', 60], ['-50', 50], ['-40', 40], ['-30', 30], ['-20', 20], ['-10', 10]].forEach(([k, o]) =>
    el.style.setProperty(`--glow-color${k}`, `hsl(${h}deg ${sat}% ${l}% / ${o}%)`));
  const pos = ['80% 55%', '69% 34%', '8% 6%', '41% 38%', '86% 85%', '82% 18%', '51% 4%'];
  const keys = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
  const map = [0, 1, 2, 0, 1, 2, 1];
  keys.forEach((k, i) => el.style.setProperty(`--gradient-${k}`, `radial-gradient(at ${pos[i]}, ${colors[Math.min(map[i], colors.length - 1)]} 0px, transparent 50%)`));
  el.style.setProperty('--gradient-base', `linear-gradient(${colors[0]} 0 100%)`);
  const update = (e) => {
    const r = el.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top, cx = r.width / 2, cy = r.height / 2;
    const dx = px - cx, dy = py - cy;
    const kx = dx ? cx / Math.abs(dx) : Infinity, ky = dy ? cy / Math.abs(dy) : Infinity;
    const edge = clamp(1 / Math.min(kx, ky), 0, 1);
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    el.style.setProperty('--edge-proximity', (edge * 100).toFixed(2));
    el.style.setProperty('--cursor-angle', deg.toFixed(2) + 'deg');
  };
  el.addEventListener('pointermove', update);
  if (sweep && !reduced) {
    // intro sweep, like the React version's `animated` prop
    el.classList.add('sweep-active');
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / 2200);
      const prox = t < 0.25 ? (t / 0.25) * 100 : t > 0.8 ? (1 - (t - 0.8) / 0.2) * 100 : 100;
      el.style.setProperty('--edge-proximity', prox.toFixed(2));
      el.style.setProperty('--cursor-angle', (110 + 355 * (1 - Math.pow(1 - t, 3))).toFixed(2) + 'deg');
      if (t < 1) requestAnimationFrame(tick); else el.classList.remove('sweep-active');
    };
    setTimeout(() => requestAnimationFrame(tick), 500);
  }
}

/* ------------------------------------------------------------------ SplitText (Text) */
export function SplitText(el, { delay = 28, duration = 900, from = { y: 46, rotate: 8 }, start = 0 } = {}) {
  const text = el.textContent;
  el.setAttribute('aria-label', text.trim());
  el.textContent = '';
  const chars = [];
  text.split(/(\s+)/).forEach((word) => {
    if (/^\s+$/.test(word)) { el.append(' '); return; }
    const w = document.createElement('span');
    w.className = 'split-word';
    w.setAttribute('aria-hidden', 'true');
    for (const ch of word) {
      const c = document.createElement('span');
      c.className = 'split-char';
      c.textContent = ch;
      w.append(c);
      chars.push(c);
    }
    el.append(w);
  });
  if (reduced) return;
  chars.forEach((c) => { c.style.opacity = 0; });
  const play = () => chars.forEach((c, i) => c.animate(
    [{ opacity: 0, transform: `translateY(${from.y}px) rotate(${from.rotate}deg)`, filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }],
    { duration, delay: start + i * delay, easing: EASE_OUT, fill: 'both' },
  ));
  onView(el, play);
}

/* ------------------------------------------------------------------ RotatingText (Text) */
export function RotatingText(el, words, { interval = 2200, stagger = 24 } = {}) {
  let index = 0;
  el.classList.add('rotating-text');
  el.setAttribute('aria-live', 'polite');
  const render = (word, animateIn) => {
    const inner = document.createElement('span');
    inner.className = 'rotating-inner';
    [...word].forEach((ch, i) => {
      const c = document.createElement('span');
      c.className = 'rotating-char';
      c.textContent = ch === ' ' ? ' ' : ch;
      if (animateIn && !reduced) c.animate([{ transform: 'translateY(110%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: 520, delay: i * stagger, easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'both' });
      inner.append(c);
    });
    return inner;
  };
  el.textContent = '';
  el.append(render(words[0], false));
  if (reduced) return;
  setInterval(() => {
    if (document.hidden) return;
    const old = el.querySelector('.rotating-inner');
    const from = el.getBoundingClientRect().width;
    index = (index + 1) % words.length;
    [...old.children].forEach((c, i) => c.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-120%)', opacity: 0 }],
      { duration: 380, delay: i * (stagger / 2), easing: EASE_OUT, fill: 'both' }));
    setTimeout(() => {
      old.remove();
      const next = render(words[index], true);
      el.append(next);
      const to = el.getBoundingClientRect().width;
      el.animate([{ width: from + 'px' }, { width: to + 'px' }], { duration: 420, easing: EASE_OUT });
    }, 260);
  }, interval);
}

/* ------------------------------------------------------------------ DecryptedText (Text) */
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+Δ<>/';
export function DecryptedText(el, { speed = 40, revealDirection = 'start', hover = true } = {}) {
  const text = el.textContent;
  el.setAttribute('aria-label', text);
  let running = false;
  const run = () => {
    if (running || reduced) return;
    running = true;
    let revealed = 0;
    const tick = () => {
      const out = [...text].map((ch, i) => {
        const pos = revealDirection === 'start' ? i : text.length - 1 - i;
        if (ch === ' ' || pos < revealed) return ch;
        return GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }).join('');
      el.textContent = out;
      if (revealed <= text.length) { revealed += 1; setTimeout(tick, speed); }
      else { el.textContent = text; running = false; }
    };
    tick();
  };
  onView(el, run);
  if (hover) el.addEventListener('pointerenter', run);
}

/* ------------------------------------------------------------------ ScrollVelocity (Text) */
export function ScrollVelocity(el, { velocity = 60 } = {}) {
  const rows = [...el.querySelectorAll('.velocity-row')];
  const tracks = rows.map((row) => {
    const inner = row.querySelector('.velocity-track');
    const unit = inner.innerHTML;
    inner.innerHTML = unit.repeat(6);
    return { inner, dir: Number(row.dataset.dir || 1), x: 0, unitWidth: 0 };
  });
  const measure = () => tracks.forEach((t) => { t.unitWidth = t.inner.scrollWidth / 6; });
  measure();
  addEventListener('resize', measure);
  let lastY = scrollY, smooth = 0, last = 0, factor = 1;
  const frame = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    const vy = (scrollY - lastY) / dt;
    lastY = scrollY;
    smooth += (vy - smooth) * 0.08;
    const boost = clamp(smooth / 1000, -5, 5);
    if (boost < -0.05) factor = -1; else if (boost > 0.05) factor = 1;
    tracks.forEach((t) => {
      t.x += t.dir * factor * velocity * dt * (1 + Math.abs(boost));
      if (t.unitWidth) t.x = ((t.x % t.unitWidth) + t.unitWidth) % t.unitWidth;
      t.inner.style.transform = `translate3d(${-t.x}px,0,0) skewX(${clamp(-boost * 4, -12, 12).toFixed(2)}deg)`;
    });
    requestAnimationFrame(frame);
  };
  if (!reduced) requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ LogoLoop (Animations) */
export function LogoLoop(el, { speed = 70, hoverSpeed = 18 } = {}) {
  const track = el.querySelector('.logoloop-track');
  const list = track.querySelector('.logoloop-list');
  for (let i = 0; i < 2; i++) {
    const clone = list.cloneNode(true);
    clone.setAttribute('aria-hidden', 'true');
    track.append(clone);
  }
  let x = 0, v = speed, last = 0, hovered = false;
  el.addEventListener('pointerenter', () => { hovered = true; });
  el.addEventListener('pointerleave', () => { hovered = false; });
  const frame = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
    last = now;
    const target = hovered ? hoverSpeed : speed;
    v += (target - v) * (1 - Math.exp(-dt / 0.25));
    const w = list.getBoundingClientRect().width;
    x = (x + v * dt) % (w || 1);
    track.style.transform = `translate3d(${-x}px,0,0)`;
    requestAnimationFrame(frame);
  };
  if (!reduced) requestAnimationFrame(frame);
}

/* ------------------------------------------------------------------ CountUp (Text) */
export function CountUp(el) {
  const to = Number(el.dataset.to), from = Number(el.dataset.from || 0), dur = Number(el.dataset.duration || 2000);
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  el.textContent = fmt(reduced ? to : from);
  if (reduced) return;
  onView(el, () => {
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / dur);
      // spring-like overshoot-free ease, matching the React Bits spring settle
      const e = 1 - Math.pow(1 - t, 4);
      el.textContent = fmt(from + (to - from) * e);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/* ------------------------------------------------------------------ CardSwap (Components) */
export function CardSwap(el, { cardDistance = 54, verticalDistance = 60, depth = 90, skew = 6, delay = 4000, onChange } = {}) {
  const cards = [...el.querySelectorAll('.swap-card')];
  let order = cards.map((_, i) => i);
  const n = cards.length;
  const place = (card, pos, { instant = false } = {}) => {
    card.style.transition = instant ? 'none' : `transform .9s cubic-bezier(.34,1.36,.64,1), filter .6s ${EASE_OUT}`;
    card.style.transform = `translate(-50%,-50%) translate3d(${pos * cardDistance}px, ${-pos * verticalDistance}px, ${-pos * depth}px) skewY(${skew}deg)`;
    card.style.zIndex = String(n - pos);
    card.style.filter = `brightness(${1 - pos * 0.14})`;
    card.toggleAttribute('data-front', pos === 0);
  };
  order.forEach((ci, pos) => place(cards[ci], pos, { instant: true }));
  let busy = false, timer = 0, paused = false;
  const swap = () => {
    if (busy) return;
    busy = true;
    const front = cards[order[0]];
    front.style.transition = `transform .55s cubic-bezier(.55,0,.75,.35)`;
    front.style.transform = `translate(-50%,-50%) translate3d(0, ${el.clientHeight * 0.9}px, 0) rotate(-4deg) skewY(${skew}deg)`;
    order = [...order.slice(1), order[0]];
    order.slice(0, -1).forEach((ci, pos) => setTimeout(() => place(cards[ci], pos), 120 + pos * 70));
    setTimeout(() => {
      front.style.zIndex = '0';
      place(front, n - 1);
      onChange?.(order[0]);
      setTimeout(() => { busy = false; }, 500);
    }, 560);
  };
  const schedule = () => { clearInterval(timer); if (!reduced) timer = setInterval(() => { if (!paused && !document.hidden) swap(); }, delay); };
  el.addEventListener('pointerenter', () => { paused = true; });
  el.addEventListener('pointerleave', () => { paused = false; });
  el.addEventListener('click', () => { swap(); schedule(); });
  schedule();
  onChange?.(order[0]);
}

/* ------------------------------------------------------------------ ScrollStack (Components) */
export function ScrollStack(el) {
  const cards = [...el.querySelectorAll('.stack-card')];
  if (reduced) return;
  const update = () => {
    cards.forEach((card, i) => {
      const next = cards[i + 1];
      if (!next) return;
      const a = card.getBoundingClientRect(), b = next.getBoundingClientRect();
      // how far the next card has slid over this one: 0 (not yet) → 1 (fully covered)
      const over = clamp((a.bottom - b.top) / a.height, 0, 1);
      card.style.transform = `scale(${1 - over * 0.06}) rotate(${(i % 2 ? 1 : -1) * over * 1.2}deg)`;
      card.style.filter = `brightness(${1 - over * 0.45}) blur(${over * 1.5}px)`;
    });
  };
  addEventListener('scroll', () => requestAnimationFrame(update), { passive: true });
  update();
}

/* ------------------------------------------------------------------ HoldButton (Micro-interactions) */
export function HoldButton(el, { holdTime = 1600, releaseTime = 200, onDone } = {}) {
  el.style.setProperty('--hb-hold', holdTime + 'ms');
  el.style.setProperty('--hb-cycles', holdTime / 1100);
  el.style.setProperty('--hb-release', releaseTime + 'ms');
  const fit = () => { el.style.setProperty('--hb-w', el.offsetWidth + 'px'); el.style.setProperty('--hb-h', el.offsetHeight + 'px'); };
  new ResizeObserver(fit).observe(el);
  let p = 0, raf = 0, phase = 'idle';
  const setP = (v) => { p = v; el.style.setProperty('--hb-p', v.toFixed(4)); };
  const drive = (to, duration, ease, done) => {
    cancelAnimationFrame(raf);
    const from = p, start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / Math.max(1, duration * Math.abs(to - from)));
      setP(from + (to - from) * ease(t));
      if (t < 1) raf = requestAnimationFrame(tick); else done?.();
    };
    raf = requestAnimationFrame(tick);
  };
  const press = (input) => {
    if (phase === 'done') return;
    phase = 'holding';
    el.dataset.phase = 'holding';
    el.dataset.input = input;
    drive(1, holdTime, (t) => t, () => {
      phase = 'done';
      el.dataset.phase = 'done';
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(18);
      onDone?.();
    });
  };
  const release = () => {
    if (phase !== 'holding') return;
    phase = 'idle';
    el.dataset.phase = 'idle';
    drive(0, releaseTime, (t) => 1 - Math.pow(1 - t, 3));
  };
  el.addEventListener('pointerdown', (e) => { if (e.button === 0) { el.setPointerCapture(e.pointerId); press('pointer'); } });
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('lostpointercapture', release);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press('key'); } });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') release(); });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* ------------------------------------------------------------------ TextPressure (Text) */
export function TextPressure(el, { minWeight = 200, maxWeight = 800, minWidth = 75, maxWidth = 100, radius = 260 } = {}) {
  const text = el.textContent;
  el.setAttribute('aria-label', text);
  el.textContent = '';
  const chars = [...text].map((ch) => {
    const s = document.createElement('span');
    s.textContent = ch;
    s.setAttribute('aria-hidden', 'true');
    el.append(s);
    return s;
  });
  const mouse = { x: -9999, y: -9999 }, cursor = { x: -9999, y: -9999 };
  addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
  if (reduced || !finePointer) { chars.forEach((c) => { c.style.fontVariationSettings = `'wght' 700, 'wdth' 100`; }); return; }
  const frame = () => {
    cursor.x += (mouse.x - cursor.x) / 12;
    cursor.y += (mouse.y - cursor.y) / 12;
    chars.forEach((c) => {
      const r = c.getBoundingClientRect();
      const d = Math.hypot(cursor.x - (r.left + r.width / 2), cursor.y - (r.top + r.height / 2));
      const k = clamp(1 - d / radius, 0, 1);
      const wght = Math.round(minWeight + (maxWeight - minWeight) * k);
      const wdth = Math.round(minWidth + (maxWidth - minWidth) * k);
      c.style.fontVariationSettings = `'wght' ${wght}, 'wdth' ${wdth}`;
    });
    requestAnimationFrame(frame);
  };
  onView(el, () => requestAnimationFrame(frame));
}

/* ------------------------------------------------------------------ MagicBento (Components) */
export function MagicBento(grid, { spotlightRadius = 320, glowColor = '212, 255, 58', particleCount = 10 } = {}) {
  const cards = [...grid.querySelectorAll('.bento-card')];
  const spot = document.createElement('div');
  spot.className = 'bento-spotlight';
  spot.style.setProperty('--glow', glowColor);
  document.body.append(spot);
  const proximity = spotlightRadius * 0.5, fade = spotlightRadius * 0.75;
  addEventListener('pointermove', (e) => {
    const g = grid.getBoundingClientRect();
    const inside = e.clientX >= g.left && e.clientX <= g.right && e.clientY >= g.top && e.clientY <= g.bottom;
    spot.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%,-50%)`;
    let min = Infinity;
    cards.forEach((card) => {
      const r = card.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const d = Math.max(0, Math.hypot(e.clientX - cx, e.clientY - cy) - Math.max(r.width, r.height) / 2);
      min = Math.min(min, d);
      const intensity = d <= proximity ? 1 : d <= fade ? (fade - d) / (fade - proximity) : 0;
      card.style.setProperty('--glow-x', ((e.clientX - r.left) / r.width) * 100 + '%');
      card.style.setProperty('--glow-y', ((e.clientY - r.top) / r.height) * 100 + '%');
      card.style.setProperty('--glow-intensity', intensity.toFixed(3));
      card.style.setProperty('--glow-radius', spotlightRadius + 'px');
    });
    spot.style.opacity = inside ? (min <= proximity ? 0.8 : min <= fade ? ((fade - min) / (fade - proximity)) * 0.8 : 0) : 0;
  }, { passive: true });
  if (reduced) return;
  cards.forEach((card) => {
    let timers = [];
    card.addEventListener('pointerenter', () => {
      for (let i = 0; i < particleCount; i++) {
        timers.push(setTimeout(() => {
          const p = document.createElement('span');
          p.className = 'bento-particle';
          p.style.left = Math.random() * 100 + '%';
          p.style.top = Math.random() * 100 + '%';
          card.append(p);
          p.animate([{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: 0.2 },
            { transform: `translate(${(Math.random() - 0.5) * 100}px, ${(Math.random() - 0.5) * 100}px) scale(.6)`, opacity: 0 }],
          { duration: 2200 + Math.random() * 1200, easing: 'ease-out' }).finished.then(() => p.remove());
        }, i * 90));
      }
    });
    card.addEventListener('pointerleave', () => { timers.forEach(clearTimeout); timers = []; });
    card.addEventListener('click', (e) => {
      const r = card.getBoundingClientRect();
      const ripple = document.createElement('span');
      ripple.className = 'bento-ripple';
      ripple.style.left = e.clientX - r.left + 'px';
      ripple.style.top = e.clientY - r.top + 'px';
      card.append(ripple);
      ripple.animate([{ transform: 'translate(-50%,-50%) scale(0)', opacity: 1 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 0 }],
        { duration: 800, easing: EASE_OUT }).finished.then(() => ripple.remove());
    });
  });
}

/* ------------------------------------------------------------------ PillNav (Components) */
export function PillNav(nav) {
  nav.querySelectorAll('.pill').forEach((pill) => {
    const label = pill.textContent.trim();
    pill.innerHTML = `<span class="pill-circle" aria-hidden="true"></span><span class="pill-stack"><span class="pill-label">${label}</span><span class="pill-label-hover" aria-hidden="true">${label}</span></span>`;
    const fit = () => {
      const { width: w, height: h } = pill.getBoundingClientRect();
      // circle that rises from below and just covers the pill (React Bits geometry)
      const R = ((w * w) / 4 + h * h) / (2 * h);
      const D = Math.ceil(2 * R) + 2;
      const delta = Math.ceil(R - Math.sqrt(Math.max(0, R * R - (w * w) / 4))) + 1;
      const c = pill.querySelector('.pill-circle');
      c.style.width = c.style.height = D + 'px';
      c.style.bottom = -delta + 'px';
    };
    new ResizeObserver(fit).observe(pill);
  });
}

/* ------------------------------------------------------------------ FadeContent / AnimatedContent */
export function onView(el, fn, { once = true, threshold = 0.15 } = {}) {
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      fn();
      if (once) io.disconnect();
    });
  }, { threshold });
  io.observe(el);
}

export function revealAll(root = document) {
  root.querySelectorAll('[data-reveal]').forEach((el) => {
    if (reduced) { el.classList.add('in'); return; }
    const d = Number(el.dataset.delay || 0);
    el.style.transitionDelay = d + 'ms';
    onView(el, () => el.classList.add('in'), { threshold: 0.12 });
  });
}

/* ------------------------------------------------------------------ TextType (Text) */
export function TextType(el, lines, { typingSpeed = 34, pause = 650, loop = true } = {}) {
  const run = async () => {
    for (;;) {
      el.innerHTML = '';
      for (const line of lines) {
        const row = document.createElement('div');
        row.className = 'tt-line ' + (line.cls || '');
        el.append(row);
        if (line.prompt) {
          const pr = document.createElement('span');
          pr.className = 'tt-prompt';
          pr.textContent = line.prompt;
          row.append(pr);
        }
        const span = document.createElement('span');
        row.append(span);
        const caret = document.createElement('span');
        caret.className = 'tt-caret';
        row.append(caret);
        if (line.instant || reduced) span.textContent = line.text;
        else for (const ch of line.text) { span.textContent += ch; await sleep(typingSpeed + Math.random() * 30); }
        await sleep(line.wait ?? pause);
        if (line !== lines[lines.length - 1]) caret.remove();
      }
      if (!loop || reduced) return;
      await sleep(3200);
    }
  };
  onView(el, run);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
