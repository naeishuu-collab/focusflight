// The real ground under the flight: satellite pictures laid over measured
// heights. The mesh is a set of square rings round the eye, each twice as coarse
// as the one inside, so detail follows the aircraft and nothing is loaded twice.
import { BufferAttribute, BufferGeometry, Mesh, Scene, ShaderMaterial, Vector2, Vector4, type PerspectiveCamera, type WebGLRenderer } from 'three'
import { homesAround, HOMES_BELOW, ROUND, type Tile, toMap, windows } from '../flight/tiles'
import { Clip, clipGlsl, Queue } from './clip'
import { Homes } from './homes'

export interface Ground { taps: number; photo: number; levels: number; grid: number; homes: number }

export const HEIGHTS = /* glsl */ `
#define TAPS 1
${clipGlsl('height', 'float', 'r', 'v, 0.0, 0.0')}
#undef TAPS`

/** The part of the mesh that a finer ring draws, a little inside its edge so that no gap can show. */
const RINGS = 10, LAP = 0.3

export const meshVert = /* glsl */ `
precision highp float; precision highp sampler2DArray;
attribute vec2 cell;
uniform vec4 ring; // where this ring starts, size of its cells, half its cells
uniform vec4 turn, strip; uniform vec3 eye; uniform vec2 globe; // sine and cosine of the latitude
uniform float datum, port;
varying vec3 vRel; varying vec2 vM; varying float vH;
#define EARTH 6360000.0
${HEIGHTS}
void main() {
  // Towards its edge each ring takes the shape of the next one out, so the two meet.
  float out_ = max(abs(cell.x), abs(cell.y)) / ring.w;
  vec2 g = cell - mod(cell, 2.0) * smoothstep(0.62, 0.92, out_);
  vec2 m = ring.xy + g * ring.z;
  float lod = log2(max(max(abs(m.x), abs(m.y)) * 1.6 / ring.w / (heightClip.w / 256.0), 1.0));
  vec4 h = heightRead(m, lod, vec2(0.0));
  // Straight from the map onto the ball, exact near the eye and good to the horizon.
  float y = m.y / EARTH, b = globe.y * y - 0.5 * globe.x * globe.y * y * y, a = m.x / EARTH;
  float cb = cos(b), lat = globe.y * cb - globe.x * sin(b), sa = sin(a * 0.5), sb = sin(b * 0.5);
  float e = EARTH * lat * sin(a), n = EARTH * (sin(b) + lat * globe.x * 2.0 * sa * sa), fall = EARTH * (2.0 * sb * sb + globe.y * lat * 2.0 * sa * sa);
  vec2 p = vec2(e * turn.x + n * turn.y, e * turn.y - n * turn.x);
  float up = h.r / max(h.a, 1e-3) * step(0.02, h.a) - datum;
  if (h.a < 0.98) up = mix(-datum * 0.0, up, h.a);
  if (port > 0.5) {
    // An airport is level, and the ground eases down to it.
    vec2 q = p + eye.xz, k = max(vec2(-500.0, -320.0) - q, q - vec2(strip.x + 500.0, 760.0));
    up *= smoothstep(0.0, 1600.0, length(max(k, 0.0)));
  }
  vH = up; vM = m;
  vRel = vec3(p.x, up - fall - eye.y, p.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vRel + vec3(eye.x, eye.y, eye.z), 1.0);
}`

/** Drops the part of a ring that the finer one inside it draws. */
export const HOLE = /* glsl */ `if (max(abs(vM.x - inner.x), abs(vM.y - inner.y)) < inner.z) discard;`

function grid(n: number) {
  const g = new BufferGeometry(), half = n / 2, at = new Float32Array((n + 1) ** 2 * 2), idx: number[] = []
  for (let j = 0, k = 0; j <= n; j++) for (let i = 0; i <= n; i++) { at[k++] = i - half; at[k++] = j - half }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + n + 1
    idx.push(a, a + 1, b, b, a + 1, b + 1)
  }
  g.setAttribute('cell', new BufferAttribute(at, 2))
  g.setAttribute('position', new BufferAttribute(new Float32Array(at.length / 2 * 3), 3))
  g.setIndex(idx)
  return g
}

export class Terrain {
  readonly photo: Clip
  readonly height: Clip
  readonly night: Clip
  readonly homes: Homes
  readonly uniforms: Record<string, { value: any }>
  private queue: Queue
  private geometry: BufferGeometry
  private scene = new Scene()
  private mesh: Mesh
  private asked = 0
  private shown = 0

  constructor(private gl: WebGLRenderer, readonly size: Ground, fetch: (t: Tile) => Promise<ArrayBuffer>, private changed: () => void) {
    this.photo = new Clip(gl, 'photo', size.photo, size.levels)
    this.height = new Clip(gl, 'height', 4, 6, true)
    this.night = new Clip(gl, 'night', 4, 2)
    this.queue = new Queue(fetch)
    this.homes = new Homes((at) => this.height.value(at))
    this.geometry = grid(size.grid)
    this.mesh = new Mesh(this.geometry)
    this.mesh.frustumCulled = false
    this.scene.add(this.mesh)
    this.uniforms = { ...this.photo.uniforms, ...this.height.uniforms, ...this.night.uniforms, ring: { value: new Vector4() }, inner: { value: new Vector4() }, globe: { value: new Vector2(0, 1) }, datum: { value: 0 } }
  }

  /** True when there is real ground to draw. */
  get ready() { return this.height.any && this.photo.any }
  get peak() { return this.height.peak }
  /** The network was switched on or off. */
  retry() { this.queue.forget(); this.asked = 0 }

  follow(lat: number, lon: number, up: number, speed: number, pixel: number, now: number, dt: number, look: { x: number; y: number }, dark: boolean) {
    const at = toMap(lat, lon), w = windows(up, lat, speed, pixel, this.size)
    const u = this.uniforms
    ;(u.globe.value as Vector2).set(Math.sin((lat * Math.PI) / 180), Math.cos((lat * Math.PI) / 180))
    if ([this.photo.settle(dt), this.height.settle(dt), this.night.settle(dt)].some(Boolean)) this.changed()
    // The place in the texture moves every frame; what to fetch can wait a little.
    const ask = now - this.asked > 0.3 || now < this.asked
    const p = this.photo.follow(at, w.photo, this.queue, this.changed, look), h = this.height.follow(at, w.height, this.queue, this.changed, look), n = dark ? this.night.follow(at, w.night, this.queue, this.changed, look) : []
    if (!ask) return
    this.asked = now
    const homes = this.size.homes && up < HOMES_BELOW ? homesAround(at, this.size.homes) : []
    const b = this.homes.follow(homes, this.queue, this.changed)
    // Shape first, then the picture, close and coarse before far and fine.
    const mix: typeof p = []
    for (let i = 0; i < Math.max(p.length, h.length, n.length, b.length); i++) for (const l of [h, p, n]) if (l[i]) mix.push(l[i])
    this.queue.ask([...mix, ...b])
  }

  draw(material: ShaderMaterial, camera: PerspectiveCamera, at: { x: number; y: number }, up: number) {
    const m = this.size.grid, half = m / 2, { ring, inner } = this.uniforms
    const least = 2 ** Math.ceil(Math.log2(Math.max(24, up * 0.02) * (64 / half)))
    const X = at.x * ROUND, Y = -at.y * ROUND
    this.mesh.material = material
    ;(inner.value as Vector4).set(0, 0, 0, 0)
    this.shown = 0
    for (let k = 0; k < RINGS; k++) {
      const c = least * 2 ** k, s = c * 2
      const ox = Math.floor(X / s) * s - X, oy = Math.floor(Y / s) * s - Y
      ;(ring.value as Vector4).set(ox, oy, c, half)
      material.uniformsNeedUpdate = true
      this.gl.render(this.scene, camera)
      ;(inner.value as Vector4).set(ox, oy, (half - LAP) * c, 0)
      this.shown++
      if (half * c > 420_000) break
    }
  }

  dispose() { this.queue.ask([]); this.photo.dispose(); this.height.dispose(); this.night.dispose(); this.homes.dispose(); this.geometry.dispose() }
}
