// The aircraft from Blender, with its moving parts worked by the pose.
import { Box3, BufferAttribute, Group, Mesh, MeshStandardMaterial, Object3D, Quaternion, Vector3 } from 'three'
import type { Pose } from '../flight/path'

/** Metres the wing tip rises once the wing carries the weight. */
const FLEX = 0.62

const Z = new Vector3(0, 0, 1)

interface Hinge { node: Object3D; axis: Vector3; angle: number; slide: Vector3; rest: Vector3; turn: Quaternion; part: string; span: number }

export interface Glow { at: Vector3; color: [number, number, number]; size: number; kind: 'steady' | 'beacon' | 'strobe' | 'landing' | 'taxi' }

export class Craft {
  readonly group = new Group()
  readonly glows: Glow[] = []
  readonly spots: Record<string, Vector3> = {}
  /** Metres from the main wheels to the nose. */
  readonly nose: number
  private hinges: Hinge[] = []
  private fans: Object3D[] = []
  private flex = { value: 0 }
  private panes: MeshStandardMaterial[] = []

  constructor(model: Object3D) {
    this.group.rotation.order = 'YXZ'
    this.group.add(model)
    model.updateMatrixWorld(true)
    let nose = 0
    const bends: Mesh[] = []
    model.traverse((o) => {
      const { name } = o
      const part = /^(flap|slat|spoiler|aileron|gear_door|gear)/.exec(name)?.[1]
      const x = o.userData as { axis?: number[]; angle?: number; slide?: number[] }
      if (part && x.axis) {
        this.hinges.push({
          node: o, part, axis: new Vector3(...(x.axis as [number, number, number])).normalize(), angle: x.angle!, slide: new Vector3(...((x.slide ?? [0, 0, 0]) as [number, number, number])),
          rest: o.position.clone(), turn: o.quaternion.clone(), span: /^(flap|slat|spoiler|aileron)/.test(part) ? center(o) : 0,
        })
      }
      if (name.startsWith('fan')) this.fans.push(o)
      if (/^(window|door)_/.test(name)) this.spots[name] = o.position.clone()
      if (name.startsWith('light_')) this.glow(name, o.position)
      if (!(o instanceof Mesh)) return
      o.castShadow = o.receiveShadow = true
      const body = name === 'body' || o.parent?.name === 'body'
      // The flaps share the wing's paint but must not bend with it, so the body gets its own.
      if (body) o.material = (o.material as MeshStandardMaterial).clone()
      this.finish(o.material as MeshStandardMaterial)
      if (body) { bends.push(o); nose = Math.max(nose, -metres(o).z) }
    })
    this.nose = nose
    // Everything ahead of this is wing, and behind it tail, on all three types.
    const tail = Math.max(...bends.map((o) => o.geometry.boundingBox!.max.x)) / 2
    for (const o of bends) this.bend(o.material as MeshStandardMaterial, tail)
  }

  private finish(m: MeshStandardMaterial) {
    m.envMapIntensity = 1
    if (m.name === 'window') { this.panes.push(m); m.emissive.set(1, 0.78, 0.5) }
    if (m.name === 'skin') m.roughness = 0.34
    if (m.name === 'navy') m.roughness = 0.45
    if (m.name === 'wing') m.roughness = 0.42
  }

  /** Only the body holds the wing itself; flaps and slats ride on it whole. */
  private bend(m: MeshStandardMaterial, tail: number) {
    m.onBeforeCompile = (s) => {
      s.uniforms.flex = this.flex
      s.vertexShader = 'uniform float flex;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        float out_ = max(abs(transformed.x) - 2.2, 0.0) / 15.0;
        transformed.y += flex * out_ * out_ * step(transformed.z, ${tail.toFixed(2)});`)
    }
    m.customProgramCacheKey = () => `bend ${tail.toFixed(2)}`
  }

  private glow(name: string, at: Vector3) {
    const kind = name.includes('beacon') ? 'beacon' : name.includes('strobe') ? 'strobe' : name.includes('landing') ? 'landing' : name.includes('taxi') ? 'taxi' : 'steady'
    const color: Glow['color'] = kind === 'beacon' || name === 'light_nav_L' ? [1, 0.06, 0.03] : name === 'light_nav_R' ? [0.05, 1, 0.3] : [1, 0.96, 0.9]
    this.glows.push({ at: at.clone(), color, kind, size: kind === 'landing' ? 1.5 : kind === 'strobe' ? 1.4 : 0.5 })
  }

  /** Puts the parts where the pose wants them. `gust` is a slow sway from -1 to 1. */
  pose(p: Pose, gust: number, time: number, cabin: number) {
    const lift = Math.min(1, p.y / 6) * (0.8 + 0.2 * Math.cos(p.roll) ** -2) - (1 - Math.min(1, p.y / 6)) * 0.12
    this.flex.value = FLEX * (lift + gust * 0.09)
    const want: Record<string, number> = { flap: p.flaps, slat: p.slats, spoiler: p.spoilers, gear: 1 - p.gear, gear_door: 1 - Math.min(1, p.gear * 2.5) }
    const q = new Quaternion()
    for (const h of this.hinges) {
      const side = h.node.name.includes('_R') ? 1 : -1
      // Rolling is done by the ailerons, with a little help from one spoiler.
      const t = h.part === 'aileron' ? Math.max(-1, Math.min(1, -side * (p.roll * 0.5 + gust * 0.10))) : want[h.part]
      h.node.quaternion.copy(h.turn).multiply(q.setFromAxisAngle(h.axis, h.angle * t))
      h.node.position.copy(h.rest).addScaledVector(h.slide, t)
      if (h.span) {
        // Ride up with the wing and lie along its bend.
        const o = Math.max(Math.abs(h.span) - 2.2, 0) / 15, slope = ((2 * o) / 15) * this.flex.value * Math.sign(h.span)
        h.node.position.y += this.flex.value * o * o + (h.rest.x - h.span) * slope
        h.node.quaternion.premultiply(q.setFromAxisAngle(Z, slope))
      }
      if (h.part === 'gear') h.node.visible = p.gear > 0.03
    }
    for (const f of this.fans) f.rotation.z = time * (4 + 22 * p.power)
    for (const m of this.panes) m.emissiveIntensity = cabin
    this.group.rotation.set(p.pitch, -p.heading - Math.PI / 2, -p.roll)
  }

  /** How high a light on the wing rides with the bend. */
  lift(x: number) { const o = Math.max(Math.abs(x) - 2.2, 0) / 15; return this.flex.value * o * o }
}

/** How far out along the wing a part sits. */
const center = (o: Object3D) => new Box3().setFromObject(o).getCenter(new Vector3()).x

/** Undoes the packing of a mesh, so its shader can work in metres. Returns its lowest corner. */
function metres(o: Mesh) {
  const from = o.geometry.attributes.position, at = new Float32Array(from.count * 3), v = new Vector3()
  for (let i = 0; i < from.count; i++) o.localToWorld(v.fromBufferAttribute(from, i)).toArray(at, i * 3)
  o.geometry.setAttribute('position', new BufferAttribute(at, 3))
  for (let p: Object3D | null = o; p && p.name !== ''; p = p.parent) { p.position.set(0, 0, 0); p.scale.set(1, 1, 1); p.quaternion.identity(); if (p.name === 'body') break }
  o.updateMatrixWorld(true)
  o.geometry.computeBoundingBox(); o.geometry.computeBoundingSphere()
  return o.geometry.boundingBox!.min
}

export function drop(o: Object3D) {
  o.traverse((m) => {
    if (!(m instanceof Mesh)) return
    m.geometry.dispose()
    for (const x of [m.material].flat()) x.dispose()
  })
}
