// Buildings from OpenStreetMap, each as one upright box fitted round its real
// outline. Where the map has no height, a likely one is used.
import { BoxGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, type ShaderMaterial, Vector3 } from 'three'
import type { Tile } from '../flight/tiles'
import type { Queue } from './clip'

export interface Home { x: number; y: number; w: number; l: number; turn: number; high: number; from: number; guessed: boolean }

/** Reads the parts of a vector tile this needs: rings and heights of one layer. */
export function parse(bytes: Uint8Array, layer: string) {
  const out: { rings: [number, number][][]; tags: Record<string, unknown> }[] = []
  let extent = 4096
  const text = new TextDecoder()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const reader = (from: number, to: number) => {
    let at = from
    const num = () => { let v = 0, m = 1, b; do { b = bytes[at++]; v += (b & 127) * m; m *= 128 } while (b > 127 && at < to); return v }
    return { get more() { return at < to }, num, field() { const t = num(); return [Math.floor(t / 8), t % 8] as const }, block() { const n = num(), s = at; at += n; return [s, Math.min(to, at)] as const }, skip(w: number) { if (w === 0) num(); else if (w === 1) at += 8; else if (w === 5) at += 4; else at += num() }, get at() { return at }, set at(v) { at = v } }
  }
  const tile = reader(0, bytes.length)
  while (tile.more) {
    const [f, w] = tile.field()
    if (f !== 3 || w !== 2) { tile.skip(w); continue }
    const [s, e] = tile.block()
    const keys: string[] = [], values: unknown[] = [], features: (readonly [number, number])[] = []
    let name = ''
    const l = reader(s, e)
    while (l.more) {
      const [f, w] = l.field()
      if (w !== 2) { if (f === 5 && w === 0) extent = l.num(); else l.skip(w); continue }
      const [a, b] = l.block()
      if (f === 1) { name = text.decode(bytes.subarray(a, b)); if (name !== layer) break }
      else if (f === 2) features.push([a, b])
      else if (f === 3) keys.push(text.decode(bytes.subarray(a, b)))
      else if (f === 4) {
        const v = reader(a, b); let x: unknown = null
        while (v.more) {
          const [f, w] = v.field()
          if (f === 1) { const [p, q] = v.block(); x = text.decode(bytes.subarray(p, q)) }
          else if (f === 2) { x = view.getFloat32(v.at, true); v.at += 4 }
          else if (f === 3) { x = view.getFloat64(v.at, true); v.at += 8 }
          else if (f === 6) { const n = v.num(); x = n % 2 ? -(n + 1) / 2 : n / 2 }
          else if (w === 0) x = v.num()
          else v.skip(w)
        }
        values.push(x)
      }
    }
    if (name !== layer) continue
    for (const [a, b] of features) {
      const r = reader(a, b), tags: Record<string, unknown> = {}, rings: [number, number][][] = []
      let kind = 0
      while (r.more) {
        const [f, w] = r.field()
        if (f === 2 && w === 2) { const [s, e] = r.block(), t = reader(s, e); while (t.more) { const k = t.num(), v = t.num(); tags[keys[k]] = values[v] } }
        else if (f === 3 && w === 0) kind = r.num()
        else if (f === 4 && w === 2) {
          const [s, e] = r.block(), g = reader(s, e); let x = 0, y = 0
          const step = () => { const n = g.num(); return n % 2 ? -(n + 1) / 2 : n / 2 }
          while (g.more) {
            const c = g.num(), op = c & 7
            if (op === 7) continue
            for (let i = c >> 3; i > 0 && g.more; i--) { x += step(); y += step(); if (op === 1) rings.push([[x, y]]); else rings.at(-1)?.push([x, y]) }
          }
        } else r.skip(w)
      }
      if (kind === 3) out.push({ rings, tags })
    }
  }
  return { features: out, extent }
}

/** The smallest box along one of the outline's own walls. */
export function fit(all: [number, number][]) {
  // The work grows with the square of the corners; a few hundred say enough about any building.
  const every = Math.ceil(all.length / 240), ring = every > 1 ? all.filter((_, i) => i % every === 0) : all
  let best = { area: Infinity, x: 0, y: 0, w: 0, l: 0, turn: 0 }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], turn = Math.atan2(b[1] - a[1], b[0] - a[0])
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue
    const c = Math.cos(turn), s = Math.sin(turn)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
    for (const [x, y] of ring) { const u = x * c + y * s, v = y * c - x * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v) }
    const area = (u1 - u0) * (v1 - v0)
    if (area < best.area) { const u = (u0 + u1) / 2, v = (v0 + v1) / 2; best = { area, x: u * c - v * s, y: u * s + v * c, w: u1 - u0, l: v1 - v0, turn } }
  }
  return best
}
const FEW = 40_000
const areaOf = (r: [number, number][]) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1] } return a / 2 }

/** Buildings of a tile, in metres east and south of its corner. `size` is the tile's width in metres. */
export function homesOf(bytes: Uint8Array, size: number, least: number): Home[] {
  const { features, extent } = parse(bytes, 'building'), k = size / extent, out: Home[] = []
  for (const f of features) for (const ring of f.rings) {
    // Rings turned the other way are courtyards.
    if (ring.length < 3) continue
    if (out.length >= FEW) return out
    const area = areaOf(ring) * k * k
    if (area < least) continue
    const b = fit(ring), told = Number(f.tags.render_height), guessed = !(told > 0) || told === 5
    // The map gives five metres to every building it has no height for.
    const high = guessed ? Math.min(24, 5 + Math.sqrt(area) * 0.22) : told
    // A crooked outline fills less than its box; shrink the box to the same floor.
    const fill = Math.sqrt(Math.min(1, area / Math.max(1, b.area * k * k)))
    out.push({ x: b.x * k, y: b.y * k, w: b.w * k * fill, l: b.l * k * fill, turn: b.turn, high, from: Number(f.tags.render_min_height) || 0, guessed })
  }
  return out
}

async function unzip(b: ArrayBuffer) {
  const head = new Uint8Array(b, 0, 2)
  if (head[0] !== 0x1f || head[1] !== 0x8b) return new Uint8Array(b)
  // A few bytes can unpack to any size, so stop at more than any real tile holds.
  const parts: BlobPart[] = [], from = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  for (let size = 0; ;) {
    const { done, value } = await from.read()
    if (done) return new Uint8Array(await new Blob(parts).arrayBuffer())
    if ((size += value.length) > 24 << 20) { from.cancel(); throw new Error('too large') }
    parts.push(value)
  }
}

const LEAST = 45, MOST = 9000

export class Homes {
  readonly group = new Group()
  private blocks = new Map<string, { mesh: InstancedMesh | null; x: number; y: number; z: number; homes: Home[]; based: boolean }>()
  private busy = new Set<string>()
  private gone = false
  material!: ShaderMaterial
  constructor(private ground: (at: { x: number; y: number }) => number | null) { this.group.matrixAutoUpdate = false }

  get count() { let n = 0; for (const b of this.blocks.values()) n += b.mesh?.count ?? 0; return n }

  follow(want: Tile[], queue: Queue, changed: () => void) {
    const keep = new Set(want.map((t) => t.join('/')))
    for (const [k, b] of this.blocks) if (!keep.has(k)) { this.drop(b.mesh); this.blocks.delete(k) } else if (!b.based) this.settle(b)
    return want.filter((t) => !this.blocks.has(t.join('/')) && !this.busy.has(t.join('/')) && !queue.known(t)).map((tile) => ({
      tile, take: async (bytes: ArrayBuffer | null) => {
        const key = tile.join('/'), [, z, x, y] = tile
        if (!bytes || this.gone || this.blocks.has(key)) return
        this.busy.add(key)
        try {
          const n = 2 ** z, lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))), size = (2 * Math.PI * 6_360_000 * Math.cos(lat)) / n
          const all = homesOf(await unzip(bytes), size, LEAST)
          if (this.gone) return
          if (all.length > MOST) { all.sort((a, b) => b.w * b.l * b.high - a.w * a.l * a.high); all.length = MOST }
          const b = { mesh: this.build(all, size), x: x / n, y: y / n, z, homes: all, based: false }
          this.blocks.set(key, b)
          this.settle(b)
          changed()
        } catch (e) {
          console.warn('buildings', key, e)
          this.blocks.set(key, { mesh: null, x: 0, y: 0, z, homes: [], based: true }) // Broken; do not ask for it again and again.
        } finally { this.busy.delete(key) }
      },
    }))
  }

  private build(all: Home[], size: number) {
    if (!all.length) return null
    const g = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), mesh = new InstancedMesh(g, this.material, all.length)
    const look = new Float32Array(all.length * 4), m = new Matrix4()
    all.forEach((h, i) => {
      mesh.setMatrixAt(i, m.makeRotationY(-h.turn).scale(new Vector3(h.w, h.high - h.from + 6, h.l)).setPosition(h.x, h.from - 6, h.y))
      const r = ((i * 7919) % 997) / 997, tone = 0.34 + 0.34 * r
      look.set([tone * 1.02, tone, tone * (0.92 + 0.06 * r), r], i * 4)
    })
    g.setAttribute('look', new InstancedBufferAttribute(look, 4))
    mesh.matrixAutoUpdate = false
    mesh.userData.size = size
    mesh.computeBoundingSphere()
    this.group.add(mesh)
    return mesh
  }

  /** Stands the buildings on the ground once its height is known. */
  private settle(b: { mesh: InstancedMesh | null; x: number; y: number; z: number; homes: Home[]; based: boolean }) {
    if (!b.mesh) { b.based = true; return }
    const n = 2 ** b.z, size = b.mesh.userData.size as number, m = b.mesh.instanceMatrix.array
    if (this.ground({ x: b.x + 0.5 / n, y: b.y + 0.5 / n }) === null) return
    b.homes.forEach((h, i) => { m[i * 16 + 13] = h.from - 6 + (this.ground({ x: b.x + h.x / size / n, y: b.y + h.y / size / n }) ?? 0) })
    b.mesh.instanceMatrix.needsUpdate = true
    b.mesh.computeBoundingSphere()
    b.based = true
  }

  /** Puts every block where it lies on the map under the aircraft. */
  place(at: { x: number; y: number }, eye: Vector3, turn: { x: number; y: number }, cos: number, datum: number) {
    const R = 2 * Math.PI * 6_360_000 * cos
    for (const b of this.blocks.values()) {
      if (!b.mesh) continue
      const e = (b.x - at.x) * R, s = (b.y - at.y) * R
      // Tile axes are east and south; the map's are turned by the runway's bearing.
      const x = eye.x + e * turn.x - s * turn.y, z = eye.z + e * turn.y + s * turn.x
      const mid = b.mesh.userData.size / 2, far = Math.hypot(e + mid, s + mid)
      b.mesh.matrix.set(turn.x, 0, -turn.y, x, 0, 1, 0, -datum - (far * far) / (2 * 6_360_000), turn.y, 0, turn.x, z, 0, 0, 0, 1)
      b.mesh.matrixWorldNeedsUpdate = true
    }
  }

  private drop(mesh: InstancedMesh | null) { if (!mesh) return; this.group.remove(mesh); mesh.geometry.dispose(); mesh.dispose() }
  dispose() { this.gone = true; for (const b of this.blocks.values()) this.drop(b.mesh); this.blocks.clear() }
}
