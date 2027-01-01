import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CircleGeometry, Color, DoubleSide, Group, LatheGeometry, Mesh,
  MeshStandardMaterial, Points, ShaderMaterial, Vector2,
} from 'three'
import { AIRFRAMES } from '../airframes'

type Section = { at: [number, number, number]; chord: number; thick: number }

/** Skins an airfoil through a list of sections. `side` true stands it up as a fin. */
function loft(sections: Section[], fin = false) {
  // Half profile as (chord fraction, thickness fraction), front to back.
  const top: [number, number][] = [[0, 0], [0.04, 0.42], [0.14, 0.82], [0.32, 1], [0.58, 0.72], [0.82, 0.3], [1, 0]]
  const ring = [...top, ...top.slice(1, -1).reverse().map(([x, y]) => [x, -y * 0.7] as [number, number])]
  const pos: number[] = [], idx: number[] = []
  for (const s of sections)
    for (const [x, y] of ring) {
      const lift = y * s.thick
      pos.push(s.at[0] + (fin ? lift : 0), s.at[1] + (fin ? 0 : lift), s.at[2] + x * s.chord)
    }
  const n = ring.length
  for (let i = 0; i < sections.length - 1; i++)
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + ((j + 1) % n)
      idx.push(a, b, a + n, b, b + n, a + n)
    }
  const end = (sections.length - 1) * n
  for (let j = 1; j < n - 1; j++) idx.push(end, end + j, end + j + 1)
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

export function buildPlane(kind: string) {
  const f = AIRFRAMES[kind] ?? AIRFRAMES.kamome
  const { length: L, radius: R } = f
  const plane = new Group()
  const skin = new MeshStandardMaterial({ color: 0xf6f7f8, roughness: 0.42, metalness: 0.08, side: DoubleSide })
  const metal = new MeshStandardMaterial({ color: 0xb9c0c8, roughness: 0.35, metalness: 0.5, side: DoubleSide })
  const navy = new MeshStandardMaterial({ color: 0x16365c, roughness: 0.45, side: DoubleSide })
  const lamp = new MeshStandardMaterial({ color: 0xffb02e, roughness: 0.5, side: DoubleSide })
  const glass = new MeshStandardMaterial({ color: 0x10151c, roughness: 0.2, side: DoubleSide })
  const add = (g: BufferGeometry, m: MeshStandardMaterial) => { const o = new Mesh(g, m); plane.add(o); return o }

  // Fuselage: blunt nose, long parallel body, tail that rises to a point.
  const body: Vector2[] = []
  for (let i = 0; i <= 40; i++) {
    const t = i / 40
    let r = 1
    if (t < 0.16) r = Math.sqrt(1 - (1 - t / 0.16) ** 2.1)
    else if (t > 0.66) r = 1 - ((t - 0.66) / 0.34) ** 1.7 * 0.93
    body.push(new Vector2(Math.max(r * R, 0.002), t * L))
  }
  const hull = new LatheGeometry(body, 28)
  hull.rotateX(Math.PI / 2)
  hull.translate(0, 0, -L / 2)
  const p = hull.attributes.position as BufferAttribute
  for (let i = 0; i < p.count; i++) {
    const t = p.getZ(i) / L + 0.5
    if (t > 0.66) p.setY(i, p.getY(i) + ((t - 0.66) / 0.34) ** 1.6 * R * 0.72)
    if (t < 0.12) p.setY(i, p.getY(i) - (1 - t / 0.12) ** 2 * R * 0.18)
  }
  hull.computeVertexNormals()
  add(hull, skin)

  // Cockpit glass and a cabin window line, just proud of the skin.
  const strip = (from: number, to: number, low: number, high: number, side: number) => {
    const pos: number[] = [], idx: number[] = []
    const steps = 24
    for (let i = 0; i <= steps; i++) {
      const t = from + ((to - from) * i) / steps
      const r = (t < 0.16 ? Math.sqrt(1 - (1 - t / 0.16) ** 2.1) : 1) * R * 1.012
      const dip = t < 0.12 ? -((1 - t / 0.12) ** 2) * R * 0.18 : 0
      for (const a of [low, high]) pos.push(side * Math.cos(a) * r, Math.sin(a) * r + dip, t * L - L / 2)
      if (i < steps) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g
  }
  for (const side of [-1, 1]) {
    add(strip(0.17, 0.64, 0.2, 0.36, side), glass)
    add(strip(0.045, 0.085, 0.5, 1.45, side), glass)
    add(strip(0.13, 0.66, -0.34, -0.22, side), lamp)

    const root = -L * 0.12
    const x = (v: number) => side * v
    add(loft([
      { at: [x(R * 0.5), -R * 0.45, root], chord: L * 0.235, thick: R * 0.34 },
      { at: [x(f.span * 0.36), -R * 0.28, root + f.sweep * 0.42], chord: L * 0.145, thick: R * 0.2 },
      { at: [x(f.span * 0.96), 0.02, root + f.sweep * 1.12], chord: L * 0.062, thick: R * 0.09 },
    ]), metal)
    // Winglet
    add(loft([
      { at: [x(f.span * 0.96), 0.02, root + f.sweep * 1.12], chord: L * 0.062, thick: R * 0.09 },
      { at: [x(f.span * 1.02), R * 0.22, root + f.sweep * 1.12 + L * 0.022], chord: L * 0.045, thick: R * 0.06 },
      { at: [x(f.span * 1.05), R * 0.95, root + f.sweep * 1.12 + L * 0.055], chord: L * 0.022, thick: R * 0.04 },
    ]), navy)
    add(loft([
      { at: [x(R * 0.15), R * 0.5, L * 0.385], chord: L * 0.105, thick: R * 0.14 },
      { at: [x(f.span * 0.37), R * 0.72, L * 0.45], chord: L * 0.045, thick: R * 0.06 },
    ]), metal)

    for (let e = 0; e < f.engines / 2; e++) {
      const at = f.engines === 2 ? 0.34 : 0.3 + e * 0.27
      const N = f.nacelle, len = N * 3.1
      const pod = new LatheGeometry([[0.78, 0.06], [0.92, 0], [1.04, 0.1], [1.06, 0.4], [0.9, 0.78], [0.62, 1]].map(([r, z]) => new Vector2(r * N, z * len)), 20)
      pod.rotateX(Math.PI / 2)
      const z = root + f.sweep * (at + 0.08) - len * 0.62
      const y = -R * 0.45 - N * 0.72
      add(pod, skin).position.set(x(f.span * at), y, z)
      const fan = new CircleGeometry(N * 0.85, 20)
      const disc = add(fan, glass)
      disc.position.set(x(f.span * at), y, z + len * 0.09)
    }
  }
  add(loft([
    { at: [0, R * 0.55, L * 0.31], chord: L * 0.165, thick: R * 0.16 },
    { at: [0, R * 1.0, L * 0.345], chord: L * 0.13, thick: R * 0.13 },
    { at: [0, R * 3.35, L * 0.46], chord: L * 0.062, thick: R * 0.06 },
  ], true), navy)

  const lights = new BufferGeometry()
  const tip = -L * 0.12 + f.sweep * 1.14
  lights.setAttribute('position', new BufferAttribute(new Float32Array([-f.span * 1.03, 0.1, tip, f.span * 1.03, 0.1, tip, 0, R * 1.02, 0]), 3))
  lights.setAttribute('color', new BufferAttribute(new Float32Array([...new Color(0xff2a1a).toArray(), ...new Color(0x1aff5a).toArray(), 1, 0.35, 0.25]), 3))
  const beacons = new Points(lights, new ShaderMaterial({
    vertexShader: 'attribute vec3 color; varying vec3 c; uniform float s; void main() { c = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = s; }',
    fragmentShader: 'varying vec3 c; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - r), 2.2); gl_FragColor = vec4(mix(c, vec3(1.0), smoothstep(0.35, 0.0, r)), a); }',
    uniforms: { s: { value: 14 } }, transparent: true, blending: AdditiveBlending, depthWrite: false,
  }))
  plane.add(beacons)

  return {
    group: plane,
    /** Length in model units, to scale the plane to a wanted size. */
    length: L,
    blink(t: number) { (beacons.material as ShaderMaterial).uniforms.s.value = t % 1.4 < 0.09 ? 44 : 16 },
    dispose() {
      plane.traverse((o) => { if (o instanceof Mesh || o instanceof Points) { o.geometry.dispose(); (o.material as MeshStandardMaterial).dispose() } })
    },
  }
}
