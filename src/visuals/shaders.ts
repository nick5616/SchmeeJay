// Fragment shaders for the built-in generators. Each defines `vec3 render(vec2 p)`
// with p centered and scaled so the short side spans -0.5..0.5. Parameters
// arrive in u_p in the order GENERATOR_PARAMS lists them; brightness and
// opacity are applied by the shared footer.
import type { GeneratorKind } from './scene';

export const VERTEX = `#version 300 es
const vec2 v[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() { gl_Position = vec4(v[gl_VertexID], 0.0, 1.0); }
`;

const HEADER = `#version 300 es
precision highp float;
uniform vec2 u_res;
uniform float u_time;
uniform float u_phase;
uniform float u_p[6];
uniform vec3 u_c1, u_c2, u_c3;
uniform float u_alpha;
uniform float u_bright;
uniform sampler2D u_wave;
uniform sampler2D u_spec;
uniform sampler2D u_tex;
out vec4 o;
const float TAU = 6.2831853;
vec3 pal(float t) {
  t = fract(t) * 3.0;
  if (t < 1.0) return mix(u_c1, u_c2, smoothstep(0.0, 1.0, t));
  if (t < 2.0) return mix(u_c2, u_c3, smoothstep(0.0, 1.0, t - 1.0));
  return mix(u_c3, u_c1, smoothstep(0.0, 1.0, t - 2.0));
}
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
`;

const FOOTER = `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  vec3 col = max(render(p), 0.0) * u_bright;
  o = vec4(col * u_alpha, u_alpha);
}
`;

const BODIES: Record<Exclude<GeneratorKind, 'milkdrop'>, string> = {
  // speed twist zoom glow hue
  tunnel: `
vec3 render(vec2 p) {
  float r = max(length(p), 0.001);
  float a = atan(p.y, p.x) / TAU;
  float z = (0.25 + u_p[2] * 0.5) / r;
  float tw = a + u_p[1] * 0.15 * z;
  float rings = 1.0 - smoothstep(0.0, 0.32, abs(fract(z * 0.5 - u_phase) - 0.5));
  float seg = 0.55 + 0.45 * smoothstep(0.1, 0.35, abs(fract(tw * 8.0) - 0.5));
  vec3 col = pal(z * 0.04 + u_p[4] - u_phase * 0.06) * (0.18 + 0.82 * rings) * seg;
  col *= smoothstep(0.0, 0.12, r);
  col += pal(u_p[4] + 0.5) * (0.004 + u_p[3] * 0.012) / (r + 0.02);
  return col;
}`,
  // speed size density glow hue
  particles: `
vec3 render(vec2 p) {
  vec3 col = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float sc = 5.0 + fi * 3.0;
    vec2 q = p * sc + vec2(u_phase * (0.4 + fi * 0.25), sin(u_phase * 0.3 + fi) * 0.5);
    vec2 id = floor(q);
    vec2 f = fract(q) - 0.5;
    float h = h21(id + fi * 17.0);
    if (h > 0.25 + u_p[2] * 0.7) continue;
    vec2 off = vec2(h21(id + 3.1), h21(id + 7.7)) - 0.5;
    float d = length(f - off * 0.7);
    float size = 0.015 + u_p[1] * 0.05;
    float core = smoothstep(size, size * 0.3, d);
    float halo = u_p[3] * 0.004 / (d * d + 0.002);
    float tw = 0.6 + 0.4 * sin(u_time * 2.5 + h * 40.0);
    col += pal(h + u_p[4] + fi * 0.08) * (core + halo * 0.15) * tw / (1.0 + fi * 0.4);
  }
  return col;
}`,
  // speed segments zoom warp hue
  kaleidoscope: `
vec3 render(vec2 p) {
  float n = floor(4.0 + u_p[1] * 10.0);
  float r = length(p);
  float seg = TAU / n;
  float a = mod(atan(p.y, p.x) + u_phase * 0.15, seg);
  a = abs(a - seg * 0.5);
  vec2 q = vec2(cos(a), sin(a)) * r * (0.8 + u_p[2] * 2.0);
  q += vec2(sin(u_phase * 0.3), cos(u_phase * 0.23)) * 0.6;
  float acc = 0.0;
  for (int i = 0; i < 5; i++) {
    q = abs(q) / max(dot(q, q), 0.08) - (0.85 + u_p[3] * 0.25);
    acc += exp(-abs(length(q) - 0.6) * 4.0);
  }
  float v = acc / 5.0;
  vec3 col = pal(v * 0.8 + u_p[4] + r * 0.3) * (0.15 + 0.85 * v);
  return col * smoothstep(1.1, 0.3, r);
}`,
  // radius thickness spin glow hue
  ring: `
vec3 render(vec2 p) {
  float r = length(p);
  float u = fract(atan(p.y, p.x) / TAU + 0.5 + u_phase * 0.05);
  float m = u < 0.5 ? u * 2.0 : (1.0 - u) * 2.0;
  float w = texture(u_wave, vec2(m, 0.5)).r * 2.0 - 1.0;
  float R = 0.12 + u_p[0] * 0.3 + w * 0.08;
  float th = 0.003 + u_p[1] * 0.012;
  float d = abs(r - R);
  float line = smoothstep(th, th * 0.3, d);
  float glow = (0.002 + u_p[3] * 0.006) / (d + 0.01);
  vec3 col = pal(u + u_p[4]) * (line + glow);
  // Inner ring: the spectrum, smoothed so it bends instead of spiking.
  float s = 0.0;
  for (int k = -3; k <= 3; k++) s += texture(u_spec, vec2(0.03 + m * 0.3 + float(k) * 0.008, 0.5)).r;
  s /= 7.0;
  float inner = smoothstep(0.005, 0.0, abs(r - R * (0.4 + 0.35 * s)));
  col += pal(u_p[4] + 0.33) * inner * 0.7;
  return col;
}`,
  // speed scale warp contrast hue
  plasma: `
vec3 render(vec2 p) {
  p *= 1.5 + u_p[1] * 3.0;
  float t = u_phase;
  vec2 q = p + u_p[2] * vec2(sin(p.y * 1.7 + t), cos(p.x * 1.3 - t * 0.8));
  float v = sin(q.x * 2.0 + t) + sin(q.y * 2.3 - t * 1.1) + sin((q.x + q.y) * 1.5 + t * 0.7) + sin(length(q) * 3.0 - t * 1.3);
  v = v * 0.125 + 0.5;
  v = clamp((v - 0.5) * (0.6 + u_p[3] * 1.6) + 0.5, 0.0, 1.0);
  return pal(v * 0.9 + u_p[4]) * (0.3 + 0.7 * v);
}`,
};

const TEXTURE_BODY = `
vec3 render(vec2 p) {
  return texture(u_tex, gl_FragCoord.xy / u_res).rgb;
}`;

export function fragmentFor(kind: GeneratorKind): string {
  return HEADER + (kind === 'milkdrop' ? TEXTURE_BODY : BODIES[kind]) + FOOTER;
}

const SRGB = `
vec3 lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 enc(vec3 l) { return mix(l * 12.92, 1.055 * pow(max(l, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l)); }
`;

/** Relative luminance of the scene, averaged over cells of a small grid (5x5 taps a cell). */
export const LUMINANCE = `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform vec2 u_cells;
out vec4 o;
${SRGB}
void main() {
  vec2 cell = floor(gl_FragCoord.xy);
  float sum = 0.0;
  for (int i = 0; i < 5; i++) {
    for (int j = 0; j < 5; j++) {
      vec2 uv = (cell + (vec2(float(i), float(j)) + 0.5) / 5.0) / u_cells;
      sum += dot(lin(texture(u_scene, uv).rgb), vec3(0.2126, 0.7152, 0.0722));
    }
  }
  o = vec4(vec3(sum / 25.0), 1.0);
}
`;

/**
 * Final pass, in linear light so luminance adds up exactly: the scene scaled
 * by the limiter's gain, mixed with the previous output to hold a flash back.
 */
export const COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform sampler2D u_prev;
uniform vec2 u_res;
uniform float u_gain;
uniform float u_hold;
out vec4 o;
${SRGB}
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec3 cur = lin(texture(u_scene, uv).rgb) * u_gain;
  vec3 prev = lin(texture(u_prev, uv).rgb);
  o = vec4(enc(mix(cur, prev, u_hold)), 1.0);
}
`;
