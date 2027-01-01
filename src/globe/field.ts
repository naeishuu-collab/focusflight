// The buildings, vehicles, trees, town and lights of an airport. Every airport
// is laid out the same way: a generic one, not a copy of the real place. Only
// the runway's length, direction and numbers are the real ones.
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, Group, InstancedBufferAttribute, InstancedMesh, LinearFilter, LinearMipmapLinearFilter,
  Matrix4, Mesh, type Object3D, ShaderMaterial, Vector3,
} from 'three'
import { seedOf } from '../flight/weather'
import { FRONT, GATE_OUT, STAND, TAXILANE, TAXIWAY } from '../flight/path'

export interface Spot { piece: string; x: number; z: number; turn: number; size?: number; mirror?: boolean }

const WALL = FRONT + 6

function random(seed: number) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647) }

/** Where things stand, from the gate and the runway alone. */
export function layout(gate: number, length: number, seed: string) {
  const r = random(seedOf(seed)), out: Spot[] = []
  const put = (piece: string, x: number, z: number, turn: number, size?: number) => out.push({ piece, x, z, turn, size })
  // The gate used is never at the very end of the building.
  const left = 2 + Math.floor(r() * 2), right = 4 + Math.floor(r() * 2)
  const from = gate + 30 - 60 * left, to = gate + 30 + 60 * right
  for (let i = 0; i < left + right; i++) put('terminal', from + 30 + i * 60, WALL, Math.PI)
  // The end cap is modelled for the +X end of the kit, which is -X here.
  put('terminal_end', from, WALL, Math.PI)
  out.push({ piece: 'terminal_end', x: to, z: WALL, turn: Math.PI, mirror: true })
  const tilt = (50 * Math.PI) / 180
  for (let i = -left; i <= right; i++) {
    const x = gate + i * 60
    if (x < from + 20 || x > to - 20) continue
    const busy = i === 0 || r() < 0.62
    put('jetbridge', x + 22 + (busy ? 0 : 3), 429.5, Math.PI + (busy ? tilt : 0.12))
    put('gate_sign', x + 7, WALL - 5, Math.PI)
    if (i && busy) put('parked', x, STAND - 17.4, Math.PI)
    put('floodmast', x + 30, WALL - 6, Math.PI)
    // Vehicles wait between the stands, clear of wings and of the way out.
    const tools = ['baggage', 'loader', 'fuel', 'catering', 'van', 'baggage'].sort(() => r() - 0.5)
    for (let k = 0; k < (i === 0 ? 4 : 2); k++) put(tools[k], x - 21 - 5 * (k % 2) - r() * 2, 422 - 9 * Math.floor(k / 2) - 8 * r() - k * 3, [0, Math.PI, 0.2, -0.3][Math.floor(r() * 4)])
    for (const [dx, dz] of [[-3, 1.5], [3, 1.5], [0, 3]]) if (busy && i) put('cone', x + dx, STAND + dz, 0)
  }
  put('bus', gate + 95, 428, Math.PI / 2); put('van', gate - 50, 430, -Math.PI / 2); put('bus', gate - 130, 426, -Math.PI / 2)
  put('tower', gate + 150, WALL + 74, 0)
  put('hangar', to + 95, WALL + 6, Math.PI); put('hangar', to + 185, WALL + 6, Math.PI)
  put('cargo', from - 100, WALL + 4, Math.PI); put('cargo', from - 200, WALL + 4, Math.PI)
  put('carpark', gate - 40, WALL + 66, Math.PI); put('carpark', gate + 50, WALL + 66, Math.PI)
  put('hotel', gate + 250, WALL + 92, Math.PI); put('hotel', from - 40, WALL + 110, Math.PI)
  put('localizer', length + 240, 0, -Math.PI / 2); put('localizer', -240, 0, Math.PI / 2)
  put('windsock', 330, -70, 0.7); put('windsock', length - 330, -70, 0.7)
  for (const x of [60, length - 60]) { put('sign', x - 18, 86, Math.PI / 2); put('sign', x + 18, 150, -Math.PI / 2) }
  for (let x = 400; x < length - 200; x += 420) put('sign', x, TAXIWAY - 24, 0)
  for (let i = 0; i < 420; i++) {
    const far = r() < 0.45
    const x = -500 + r() * (length + 1000), z = far ? -210 - r() * 500 : WALL + 130 + r() * 260
    if (!far && Math.abs(x - gate) < 420 && z < WALL + 160) continue
    put(r() < 0.6 ? 'tree_a' : 'tree_b', x, z, r() * 6.28, 0.75 + r() * 0.7)
  }
  return { spots: out, stands: [from, to] as [number, number] }
}

const cityVert = /* glsl */ `
attribute vec4 look; varying vec3 vN, vP; varying vec4 vLook; varying float vFar;
#ifdef REAL
uniform vec3 eye; uniform vec4 turn; varying vec2 vHere, vMid; varying float vHigh;
vec2 map(vec2 v) { return vec2(v.x * turn.x + v.y * turn.y, v.x * turn.y - v.y * turn.x) * turn.w; }
#endif
void main() {
  vLook = look; vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * (normal / vec3(dot(instanceMatrix[0], instanceMatrix[0]), dot(instanceMatrix[1], instanceMatrix[1]), dot(instanceMatrix[2], instanceMatrix[2]))));
  vec4 w = instanceMatrix * vec4(position, 1.0);
  vec3 size = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vP = position * size;
  vec4 e = modelViewMatrix * w; vFar = -e.z;
  #ifdef REAL
  vec4 g = modelMatrix * w, o = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vHere = map((g.xz - eye.xz)); vMid = map(o.xz - eye.xz); vHigh = size.y;
  #endif
  gl_Position = projectionMatrix * e;
}`
const cityFrag = /* glsl */ `
varying vec3 vN, vP; varying vec4 vLook; varying float vFar;
uniform vec3 sun, sunCol, skyCol, haze; uniform float exposure, night, thick;
#ifdef REAL
uniform float pixel; uniform vec4 turn; varying vec2 vHere, vMid; varying float vHigh;
#endif
TONE
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float side = 1.0 - step(0.6, vN.y);
  vec2 q = vec2(abs(vN.x) > abs(vN.z) ? vP.z : vP.x, vP.y) / vec2(3.4, 3.3), id = floor(q), f = q - id;
  float px = clamp(fwidth(q.x) * 1.4, 0.0, 1.0);
  float pane = side * step(0.16, f.x) * step(f.x, 0.86) * step(0.28, f.y) * step(f.y, 0.80);
  pane = mix(pane, side * 0.37, px);
  vec3 c = mix(vLook.rgb, vec3(0.045, 0.060, 0.075), pane * 0.85);
  if (vN.y > 0.6) c = vLook.rgb * 0.6;
  #ifdef REAL
  // Roofs are the picture itself, and walls take after what stands there.
  vec4 top = photoRead(vHere, log2(max(vFar * pixel * turn.w * 256.0 / photoClip.w, 1.0)), vec2(0.0)), about = photoRead(vMid, 1.5, vec2(0.0));
  vec3 wall = mix(vec3(dot(about.rgb, vec3(0.33))), about.rgb, 0.4) * 0.7 + 0.20;
  // Sheds and houses are mostly wall.
  float glass = pane * mix(0.35, 0.75, smoothstep(9.0, 30.0, vHigh));
  if (vN.y > 0.6) c = mix(c, PHOTO(top.rgb / max(top.a, 1e-3)), step(0.05, top.a)); else c = mix(mix(c, wall * (0.8 + 0.4 * vLook.a), step(0.05, about.a)), vec3(0.055, 0.070, 0.085), glass);
  #endif
  vec3 n = normalize(vN);
  vec3 col = c * (sunCol * (max(dot(n, sun), 0.0) + 0.20 * max(sun.y, 0.0)) + skyCol * (0.72 + 0.28 * n.y) * (0.62 + 0.38 * smoothstep(0.0, 24.0, vP.y))) / 3.14159;
  float on = step(0.60, hash(id + vLook.a * 57.0)); on = mix(on, 0.40, smoothstep(0.3, 1.0, px));
  col += night * pane * on * mix(vec3(1.0, 0.72, 0.42), vec3(0.85, 0.93, 1.0), step(0.72, hash(id.yy + vLook.a * 9.0))) * 0.34;
  col = filmic(col * exposure);
  col = mix(haze, encode(col), exp(-vFar * thick));
  gl_FragColor = vec4(col, 1.0);
}`

export const lightVert = /* glsl */ `
attribute vec3 tint; attribute vec4 aim; // aim: direction the lamp faces in xz, how narrow, metres across
uniform float pixel, night, power, tall; varying vec3 vC; varying float vA;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0), e = viewMatrix * w; gl_Position = projectionMatrix * e;
  vec2 to = normalize(cameraPosition.xz - w.xz);
  float face = mix(1.0, smoothstep(0.0, 0.5, dot(to, aim.xy)), aim.z);
  float d = max(1.0, -e.z), real = aim.w * tall / (d * pixel), size = max(real, 1.6);
  gl_PointSize = min(size * 3.4, 90.0);
  vC = tint; vA = face * power * clamp(1.0 / (1.0 + d * 0.00012), 0.2, 1.0) * min(1.0, 0.45 + real);
}`
export const lightFrag = /* glsl */ `
varying vec3 vC; varying float vA;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard;
  float core = exp(-r * r * 22.0), halo = pow(1.0 - r, 3.0) * 0.30;
  vec3 c = mix(vC, vec3(1.0), core * 0.28) * (core + halo) * vA;
  gl_FragColor = vec4(c, 1.0);
}`

/** The lamps along the ground. */
function lamps(length: number, half: number, exit: number, stands: [number, number]) {
  const at: number[] = [], tint: number[] = [], aim: number[] = []
  const add = (x: number, y: number, z: number, c: number[], dx = 0, narrow = 0, size = 0.32) => { at.push(x, y, z); tint.push(...c); aim.push(dx, 0, narrow, size) }
  const W = [1, 0.93, 0.78], Y = [1, 0.62, 0.14], R = [1, 0.05, 0.03], G = [0.08, 1, 0.42], B = [0.10, 0.28, 1]
  for (let x = 0; x <= length; x += 60) for (const s of [-1, 1]) add(x, 0.4, s * (half + 1.5), x > length - 600 ? Y : W)
  for (let x = 15; x < length; x += 30) { const left = length - x; add(x, 0.05, 0.6, left < 300 ? R : left < 900 && Math.round(x / 30) % 2 ? R : W, -1, 0.6, 0.2) }
  for (let z = -half; z <= half; z += 3) {
    add(-1, 0.3, z, G, -1, 1); add(length + 1, 0.3, z, R, -1, 1); add(-1.5, 0.3, z, R, 1, 1); add(length + 1.5, 0.3, z, G, 1, 1)
  }
  // Touchdown zone, and the approach lights with their crossbar.
  for (let x = 60; x <= 900; x += 60) for (const s of [-1, 1]) for (const k of [9, 10.5, 12]) add(x, 0.05, s * k, W, -1, 1, 0.2)
  for (let d = 30; d <= 900; d += 30) {
    for (const k of [-1.6, 0, 1.6]) add(-d, 0.6 + d * 0.004, k, W, -1, 0.9, 0.5)
    if (d <= 270) for (const s of [-1, 1]) for (const k of [9, 10.5, 12]) add(-d, 0.6 + d * 0.004, s * k, R, -1, 0.9)
    if (d === 300 || d === 150) for (let k = 4; k <= (d === 300 ? 27 : 12); k += 1.6) for (const s of [-1, 1]) add(-d, 1.4, s * k, W, -1, 0.9, 0.42)
  }
  for (let k = 0; k < 4; k++) add(330, 0.8, -half - 12 - k * 9, k < 2 ? [1, 1, 1] : R, -1, 1, 0.8)
  const blue = (x: number, z: number) => add(x, 0.35, z, B, 0, 0, 0.24)
  for (let x = 90; x < length - 60; x += 45) { if (Math.abs(x - exit) > 24) { blue(x, 176); if (x > 150) blue(x, 204) } }
  for (const x of [60, exit]) for (let z = half + 20; z < TAXILANE - 20; z += 30) if (Math.abs(z - TAXIWAY) > 18) { blue(x - 14, z); blue(x + 14, z) }
  for (let x = 100; x < stands[1] + 60; x += 15) add(x, 0.03, TAXILANE, [0.1, 0.95, 0.4], 0, 0, 0.14)
  for (let z = 40; z < 290; z += 15) { add(60, 0.03, z, [0.1, 0.95, 0.4], 0, 0, 0.14); add(exit, 0.03, z, [0.1, 0.95, 0.4], 0, 0, 0.14) }
  return { at, tint, aim }
}

export function points(at: number[], tint: number[], aim: number[]) {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3))
  g.setAttribute('tint', new BufferAttribute(new Float32Array(tint), 3))
  g.setAttribute('aim', new BufferAttribute(new Float32Array(aim), 4))
  return g
}

export type Kit = Map<string, Object3D>

export class Field {
  readonly group = new Group()
  readonly stands: [number, number]
  readonly lights: BufferGeometry
  /** The runway's two numbers, drawn once. */
  readonly writing: CanvasTexture
  private city: InstancedMesh
  private woods: InstancedMesh[] = []

  constructor(kit: Kit, readonly length: number, readonly half: number, readonly gate: number, readonly exit: number, names: [string, string], seed: string, cityMaterial: ShaderMaterial, rich: boolean) {
    const { spots, stands } = layout(gate, length, seed)
    this.stands = stands
    const m = new Matrix4(), k = new Matrix4()
    const by = new Map<string, Spot[]>()
    for (const s of spots) by.set(s.piece, [...(by.get(s.piece) ?? []), s])
    for (const [piece, list] of by) {
      const src = kit.get(piece)
      if (!src) continue
      // Turned inside out, a mesh is lit right only on its own, never as an instance.
      for (const s of list.filter((x) => x.mirror)) {
        const one = src.clone()
        one.position.set(s.x, 0, s.z); one.rotation.y = s.turn; one.scale.x *= -1
        this.group.add(one)
      }
      const some = piece.startsWith('tree') && !rich ? list.filter((_, i) => i % 2) : list.filter((x) => !x.mirror)
      src.updateMatrixWorld(true)
      // Where the piece stands in the kit is dropped; its scale is part of the shape.
      const home = new Matrix4().makeTranslation(src.position.clone().negate())
      src.traverse((o) => {
        if (!(o instanceof Mesh)) return
        const inst = new InstancedMesh(o.geometry, o.material, some.length)
        const local = new Matrix4().multiplyMatrices(home, o.matrixWorld)
        some.forEach((s, i) => inst.setMatrixAt(i, m.makeRotationY(s.turn).scale(new Vector3().setScalar(s.size ?? 1)).setPosition(s.x, 0, s.z).multiply(k.copy(local))))
        inst.castShadow = !/tree|cone|sign/.test(piece); inst.receiveShadow = true
        inst.computeBoundingSphere()
        if (piece.startsWith('tree')) this.woods.push(inst)
        this.group.add(inst)
      })
    }

    // The town beyond: plain blocks, tall in places, thinning out with distance.
    const r = random(seedOf(seed) + 11), n = rich ? 1500 : 700
    this.city = new InstancedMesh(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), cityMaterial, n)
    const look = new Float32Array(n * 4), c = new Color()
    const heart = [(r() - 0.3) * length, 2600 + r() * 900]
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 5200
      let x = length / 2 + Math.cos(a) * d * 1.3, z = 1050 + Math.abs(Math.sin(a)) * d
      x = Math.round(x / 74) * 74 + (r() - 0.5) * 14; z = Math.round(z / 62) * 62 + (r() - 0.5) * 10
      const core = Math.exp(-((x - heart[0]) ** 2 + (z - heart[1]) ** 2) / 700_000)
      const high = 7 + r() * 16 + core * (30 + 130 * r() ** 2), w = 18 + r() * 24 + core * 8, l = 16 + r() * 20 + core * 8
      this.city.setMatrixAt(i, m.makeRotationY(r() < 0.8 ? 0.5 : 0.5 + r()).scale(new Vector3(w, high, l)).setPosition(x, 0, z))
      c.setHSL(0.06 + r() * 0.08, 0.05 + r() * 0.12, 0.42 + r() * 0.35)
      look.set([c.r, c.g, c.b, r()], i * 4)
    }
    this.city.geometry.setAttribute('look', new InstancedBufferAttribute(look, 4))
    this.city.computeBoundingSphere()
    this.group.add(this.city)

    const l = lamps(length, half, exit, stands)
    this.lights = points(l.at, l.tint, l.aim)

    const cv = document.createElement('canvas')
    cv.width = 256; cv.height = 128
    const g = cv.getContext('2d')!
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 128)
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '700 66px "Segoe UI", sans-serif'
    names.forEach((name, i) => {
      const digits = name.replace(/\D/g, ''), side = name.replace(/\d/g, '')
      g.save(); g.translate(64 + 128 * i, 0); g.scale(0.95, 1)
      if (side) { g.fillText(side, 0, 122, 110); g.fillText(digits, 0, 58, 110) } else { g.font = '700 96px "Segoe UI", sans-serif'; g.fillText(digits, 0, 98, 112); g.font = '700 66px "Segoe UI", sans-serif' }
      g.restore()
    })
    this.writing = new CanvasTexture(cv)
    this.writing.generateMipmaps = true; this.writing.minFilter = LinearMipmapLinearFilter; this.writing.magFilter = LinearFilter
  }

  /** The made-up town and trees step aside where the real ones can be seen. */
  set invented(on: boolean) { this.city.visible = on; for (const w of this.woods) w.visible = on }

  dispose() {
    for (const o of this.group.children) if (o instanceof InstancedMesh) o.dispose()
    this.city.geometry.dispose()
    this.lights.dispose()
    this.writing.dispose()
  }
}

export const cityShaders = (tone: string, photo = '') => {
  const real = photo && 'precision highp sampler2DArray;\n#define REAL\n'
  return { vertexShader: real + cityVert, fragmentShader: real + cityFrag.replace('TONE', () => tone + photo) }
}
export { GATE_OUT }
