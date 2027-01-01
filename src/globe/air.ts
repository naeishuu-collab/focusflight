// Sunlight through air: one scattering model, in GLSL for the sky and in
// TypeScript for the lamps, so the two always agree on the hour.
import { Vector3 } from 'three'

export const EARTH = 6_360_000
const HR = 8000, HM = 1300
const RAY = [5.8e-6, 13.5e-6, 33.1e-6], MIE = 3.2e-6, OZONE = [1.9e-6, 3.6e-6, 0.25e-6]
const SUN = 20

/** Depth of an exponential atmosphere along a ray to space (after Schuler). */
function chapman(X: number, h: number, mu: number) {
  const c = Math.sqrt(X + h)
  if (mu >= 0) return (c / (c * mu + 1)) * Math.exp(-h)
  const x0 = Math.sqrt(1 - mu * mu) * (X + h)
  return 2 * Math.sqrt(x0) * Math.exp(Math.min(40, X - x0)) - (c / (1 - c * mu)) * Math.exp(-h)
}

/** What is left of sunlight at a height, for the sine of the sun's elevation. */
export function sunlight(height: number, mu: number, out = new Vector3()) {
  const r = HR * chapman(EARTH / HR, height / HR, mu), m = HM * chapman(EARTH / HM, height / HM, mu)
  const f = (i: number) => Math.exp(-Math.min(60, RAY[i] * r + MIE * 1.1 * m + OZONE[i] * r * 0.9))
  return out.set(f(0), f(1), f(2)).multiplyScalar(SUN)
}

/** Light scattered towards the eye along a ray that leaves the atmosphere. */
export function skylight(height: number, d: Vector3, sun: Vector3, out = new Vector3()) {
  out.set(0, 0, 0)
  const mu = d.dot(sun), n = 14
  const pr = 0.0597 * (1 + mu * mu), g = 0.76, pm = (0.0796 * (1 - g * g)) / Math.pow(1 + g * g - 2 * g * mu, 1.5)
  let r = 0, m = 0, last = 0
  const s = new Vector3(), up = Math.max(0.02, d.y)
  const far = Math.min(400_000, 70_000 / up)
  for (let i = 0; i < n; i++) {
    const t = far * ((i + 0.5) / n) ** 2.4, end = far * ((i + 1) / n) ** 2.4, dt = end - last
    last = end
    const h = height + d.y * t + (t * t) / (2 * EARTH), dr = Math.exp(-h / HR) * dt, dm = Math.exp(-h / HM) * dt
    r += dr; m += dm
    sunlight(h, sun.y + t * (d.x * sun.x + d.z * sun.z) / EARTH, s)
    for (let k = 0; k < 3; k++) {
      const T = Math.exp(-(RAY[k] * (r - dr / 2) + MIE * 1.1 * (m - dm / 2) + OZONE[k] * r))
      out.setComponent(k, out.getComponent(k) + s.getComponent(k) * T * (RAY[k] * dr * (pr + 0.035) + MIE * dm * (pm + 0.035)))
    }
  }
  return out
}

export const NIGHT = new Vector3(0.0009, 0.0014, 0.0027)

/** The light of the whole sky on a level surface. */
export function ambient(height: number, sun: Vector3, out = new Vector3()) {
  const one = new Vector3(), d = new Vector3()
  out.set(0, 0, 0)
  const side = Math.atan2(sun.z, sun.x)
  for (const [up, turn, w] of [[1, 0, 0.3], [0.5, 0.6, 0.2], [0.5, 2.6, 0.2], [0.5, 4.4, 0.2], [0.15, 1.5, 0.1]]) {
    const c = Math.sqrt(1 - up * up)
    out.addScaledVector(skylight(height, d.set(c * Math.cos(side + turn), up, c * Math.sin(side + turn)), sun, one), w * Math.PI)
  }
  return out.addScaledVector(NIGHT, 3)
}

const v3 = (a: number[]) => `vec3(${a.map((x) => x.toExponential(4)).join(',')})`

/** Shared by every hand-written material: exposure and film curve, the same as three's own materials get. */
export const TONE = /* glsl */ `
vec3 film(vec3 c) { return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0); }
// Half of it by the brightest channel, so a sunset burns out orange and not yellow.
vec3 filmic(vec3 c) { c = max(c, vec3(0.0)) * 0.62; float m = max(max(c.r, c.g), max(c.b, 1e-5)); return mix(film(c), c / m * film(vec3(m)), 0.55); }
vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 develop(vec3 c) { return encode(filmic(c)); }`

export const AIR = /* glsl */ `
#define EARTH 6360000.0
const vec3 RAY = ${v3(RAY)}, OZONE = ${v3(OZONE)};
const float MIE = ${MIE.toExponential(3)}, HR = ${HR}.0, HM = ${HM}.0;
float chapman(float X, float h, float mu) {
  float c = sqrt(X + h);
  if (mu >= 0.0) return c / (c * mu + 1.0) * exp(-h);
  float x0 = sqrt(1.0 - mu * mu) * (X + h);
  return 2.0 * sqrt(x0) * exp(min(40.0, X - x0)) - c / (1.0 - c * mu) * exp(-h);
}
vec3 sunlight(float height, float mu) {
  float r = HR * chapman(EARTH / HR, height / HR, mu), m = HM * chapman(EARTH / HM, height / HM, mu);
  return ${SUN}.0 * exp(-min(vec3(60.0), RAY * r + MIE * 1.1 * m + OZONE * r * 0.9));
}
/** How much light survives a straight path between two heights. */
vec3 clear(float h0, float h1, float t) {
  float a = h1 - h0;
  float r = abs(a) < 20.0 ? exp(-h0 / HR) : HR * (exp(-h0 / HR) - exp(-h1 / HR)) / a;
  float m = abs(a) < 20.0 ? exp(-h0 / HM) : HM * (exp(-h0 / HM) - exp(-h1 / HM)) / a;
  return exp(-t * (RAY * r + MIE * 1.1 * m));
}
/** The sky table: across is the turn from the sun, up is the height over the true horizon. */
vec2 skyAt(vec3 d, vec3 sun, float dip) {
  float turn = acos(clamp(dot(normalize(d.xz + 1e-6), normalize(sun.xz + 1e-6)), -1.0, 1.0)) / 3.14159265;
  float e = asin(clamp(d.y, -1.0, 1.0)) + dip;
  return vec2(turn, 0.5 + 0.5 * sign(e) * sqrt(min(1.0, abs(e) / 1.6)));
}`

export const skyVert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

/** The same, behind everything that has been drawn. */
export const farVert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }`

/** Fills the sky table. Small, so it can be redrawn every frame as the sun and height change. */
export const tableFrag = /* glsl */ `
varying vec2 vUv; uniform float height, dip, sunUp; uniform vec3 night;
${AIR}
void main() {
  float turn = vUv.x * 3.14159265, k = vUv.y * 2.0 - 1.0;
  float e = sign(k) * k * k * 1.6 - dip;
  vec3 d = vec3(cos(e) * cos(turn), sin(e), cos(e) * sin(turn));
  vec3 sun = vec3(sqrt(1.0 - sunUp * sunUp), sunUp, 0.0);
  float mu = dot(d, sun), g = 0.76;
  float pr = 0.0597 * (1.0 + mu * mu), pm = 0.0796 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
  float far = d.y > 0.02 ? min(400000.0, 70000.0 / d.y) : 400000.0;
  float a = (1.0 - d.y * d.y) / (2.0 * EARTH), q = d.y * d.y - 4.0 * a * height;
  if (k < 0.0 && d.y < 0.0) far = 2.0 * height / (-d.y + sqrt(max(q, 0.0)));
  vec3 col = vec3(0.0); float r = 0.0, m = 0.0, last = 0.0;
  for (int i = 0; i < 28; i++) {
    float f = (float(i) + 0.5) / 28.0, t = far * pow(f, 2.2), end = far * pow((float(i) + 1.0) / 28.0, 2.2), dt = end - last;
    last = end;
    float h = max(0.0, height + d.y * t + a * t * t);
    float dr = exp(-h / HR) * dt, dm = exp(-h / HM) * dt;
    vec3 T = exp(-(RAY * (r + dr * 0.5) + MIE * 1.1 * (m + dm * 0.5) + OZONE * r));
    r += dr; m += dm;
    col += sunlight(h, sun.y + t * d.x * sun.x / EARTH) * T * (RAY * dr * (pr + 0.035) + MIE * dm * (pm + 0.035));
  }
  col += night * (1.0 - exp(-r * 6e-5)) * 1.6;
  gl_FragColor = vec4(col, 1.0);
}`

/** Noise for the ground and thin cloud: fbm, ridges, fine grain and a second fbm. */
export function noiseTile(n = 256) {
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const grid = Float32Array.from({ length: n * n * 2 }, rnd)
  const ease = (t: number) => t * t * (3 - 2 * t)
  const at = (x: number, y: number, cells: number, plane: number) => {
    const u = (x / n) * cells, w = (y / n) * cells, i = Math.floor(u), j = Math.floor(w), a = ease(u - i), b = ease(w - j)
    const c = (p: number, q: number) => grid[plane * n * n + ((q % cells) * n + (p % cells) + cells * 131) % (n * n)]
    return (c(i, j) * (1 - a) + c(i + 1, j) * a) * (1 - b) + (c(i, j + 1) * (1 - a) + c(i + 1, j + 1) * a) * b
  }
  const out = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let f = 0, r = 0, s = 0, g = 0.5
      for (const cells of [8, 16, 32, 64, 128]) {
        const v = at(x, y, cells, 0), w = at(x, y, cells, 1)
        f += g * v; s += g * w; r += g * (1 - Math.abs(2 * w - 1))
        g *= 0.5
      }
      out.set([f * 263, r * 263, rnd() * 255, s * 263], (y * n + x) * 4)
    }
  return out
}
