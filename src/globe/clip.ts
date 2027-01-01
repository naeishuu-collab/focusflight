// Map tiles on the GPU. Each zoom has one square texture that repeats across the
// land; as the aircraft moves, new tiles overwrite the ones left behind. Memory
// is fixed however far the flight goes, and there are no edges between tiles.
import { DataTexture, ExternalTexture, NearestFilter, RedFormat, UnsignedByteType, Vector2, Vector4, type Texture, type WebGLRenderer } from 'three'
import { bc1 } from './bc1'
import { aerial, around, type Kind, ROUND, smooth, type Tile, type Window } from '../flight/tiles'

const SIDE = 256, LANES = 4
type Fetch = (t: Tile) => Promise<ArrayBuffer>
type Upload = { data: Uint16Array | Uint8Array; peak: number }
/** Heights are kept in 16 bits, in steps of 14 cm. */
const TOP = 9000, STEP = TOP / 65535

/** Asks for tiles a few at a time, always the most wanted first. */
export class Queue {
  private want: { tile: Tile; take: (b: ArrayBuffer | null) => void }[] = []
  private busy: Record<string, number> = {}
  /** Tiles that nobody has, or that could not be had; asked again after a while. */
  private missing = new Map<string, number>()
  constructor(private fetch: Fetch) {}

  known(t: Tile) { return (this.missing.get(t.join('/')) ?? 0) > performance.now() }
  forget() { this.missing.clear() }
  /** Replaces everything that has not been started. */
  ask(want: { tile: Tile; take: (b: ArrayBuffer | null) => void }[]) { this.want = want; this.run() }
  private run() {
    for (;;) {
      // Four lines to a service at most, so a slow one holds up only itself.
      const next = this.want.findIndex((w) => (this.busy[w.tile[0]] ?? 0) < LANES)
      if (next < 0) return
      const [{ tile, take }] = this.want.splice(next, 1), key = tile.join('/'), kind = tile[0]
      this.busy[kind] = (this.busy[kind] ?? 0) + 1
      this.fetch(tile).then((b) => {
        if (!b.byteLength) this.missing.set(key, Infinity)
        take(b.byteLength ? b : null)
      }, () => { this.missing.set(key, performance.now() + 15_000); take(null) }).finally(() => { this.busy[kind]--; this.run() })
    }
  }
}

const paper = () => { const c = new OffscreenCanvas(SIDE, SIDE); return c.getContext('2d', { willReadFrequently: true })! }
let sheet: OffscreenCanvasRenderingContext2D | null = null

/** Air photographs are paler and bluer than the satellite's; this lays them on the same mean and spread, measured over Tokyo. */
const MATCH = [[0.86, -20], [0.82, -15], [0.76, -16]].map(([k, c]) => Uint8ClampedArray.from({ length: 256 }, (_, v) => v * k + c))

async function read(tile: Tile, bytes: ArrayBuffer, cell: number): Promise<Upload> {
  const kind = tile[0]
  const image = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  if (image.width !== SIDE || image.height !== SIDE) { image.close(); throw new Error('not a tile') }
  sheet ??= paper()
  sheet.drawImage(image, 0, 0)
  image.close()
  const px = sheet.getImageData(0, 0, SIDE, SIDE).data
  if (aerial(tile)) for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 12) for (let c = 0; c < 3; c++) px[i + c] = MATCH[c][px[i + c]]
  if (kind === 'photo') return { data: bc1(px, SIDE), peak: 0 }
  if (kind === 'night') {
    const data = new Uint8Array(SIDE * SIDE)
    for (let i = 0; i < data.length; i++) data[i] = px[i * 4] * 0.5 + px[i * 4 + 1] * 0.4 + px[i * 4 + 2] * 0.1
    return { data, peak: 0 }
  }
  const data = new Float32Array(SIDE * SIDE)
  let peak = 0
  for (let i = 0; i < data.length; i++) {
    const h = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768
    // The sea floor is of no use here, and broken pixels lie outside the Earth.
    data[i] = h > 0 && h < TOP ? h : 0
  }
  smooth(data, SIDE, cell)
  for (const h of data) if (h > peak) peak = h
  return { data: Uint16Array.from(data, (h) => h / STEP), peak }
}

interface Slot { key: string; fade: number; peak: number; busy: string; data?: Uint16Array }

/** Night lights may not be stored on disk, so what this page has seen is kept here instead of being asked for on every screen. */
const lit = new Map<string, Upload>()
function remember(key: string, got: Upload) {
  lit.set(key, got)
  if (lit.size > 48) lit.delete(lit.keys().next().value!)
}

export class Clip {
  private tex: WebGLTexture
  private format: number
  private slots: Slot[]
  private fades: DataTexture
  readonly uniforms: Record<string, { value: any }>
  /** Tiles laid down since the start, for the tests and the notes. */
  loaded = 0

  constructor(private three: WebGLRenderer, readonly kind: Kind, readonly tiles: number, readonly levels: number, private keep = false) {
    const gl = three.getContext() as WebGL2RenderingContext, px = tiles * SIDE
    this.tex = gl.createTexture()!
    three.state.activeTexture(gl.TEXTURE0)
    three.state.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
    const srgb = gl.getExtension('WEBGL_compressed_texture_s3tc_srgb'), fine = gl.getExtension('EXT_texture_norm16')
    if (!srgb || !fine) throw new Error('this graphics card cannot hold the terrain')
    this.format = kind === 'photo' ? srgb.COMPRESSED_SRGB_S3TC_DXT1_EXT : kind === 'height' ? fine.R16_EXT : gl.R8
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, this.format, px, px, levels)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.REPEAT]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v)
    three.state.unbindTexture()
    this.slots = Array.from({ length: tiles * tiles * levels }, () => ({ key: '', fade: 0, peak: 0, busy: '' }))
    this.fades = new DataTexture(new Uint8Array(this.slots.length), tiles * tiles, levels, RedFormat, UnsignedByteType)
    this.fades.minFilter = this.fades.magFilter = NearestFilter
    this.fades.unpackAlignment = 1
    this.fades.needsUpdate = true
    this.uniforms = {
      [`${kind}Map`]: { value: new ExternalTexture(this.tex) as Texture }, [`${kind}Live`]: { value: this.fades },
      // Tiles across, levels, finest zoom, metres across one finest tile at the equator.
      [`${kind}Clip`]: { value: new Vector4(tiles, levels, 0, 1) }, [`${kind}At`]: { value: Array.from({ length: 8 }, () => new Vector2()) },
    }
  }

  private index(z: number, x: number, y: number) { const n = this.tiles; return (z % this.levels) * n * n + (y % n) * n + (x % n) }

  /** Any of it ready to be seen. */
  /** How much of what is round the aircraft has arrived, 0 to 1. */
  get share() { return this.slots.filter((s) => s.fade > 0 && this.wanted.has(s.key)).length / Math.max(1, this.wanted.size) }
  get any() { return this.slots.some((s) => s.fade > 0) }
  get peak() { return this.slots.reduce((m, s) => Math.max(m, s.fade > 0 ? s.peak : 0), 0) }
  /** Tiles still on their way to the screen. */
  settle(dt: number) {
    let moving = false
    this.slots.forEach((s, i) => {
      if (!s.key || s.fade >= 1) return
      s.fade = Math.min(1, s.fade + dt / 0.7); moving = true
      ;(this.fades.image.data as Uint8Array)[i] = s.fade * 255
    })
    if (moving) this.fades.needsUpdate = true
    return moving
  }

  /** Moves the window and says what is missing from it. */
  follow(at: { x: number; y: number }, w: Window, queue: Queue, changed: () => void, look?: { x: number; y: number }) {
    const { tiles: n, levels, uniforms: u, kind } = this
    ;(u[`${kind}Clip`].value as Vector4).set(n, levels, w.top, ROUND / 2 ** w.top)
    for (let i = 0; i < levels; i++) {
      const k = 2 ** Math.max(0, w.top - i) / n
      ;(u[`${kind}At`].value[i] as Vector2).set((at.x * k) % 1, (at.y * k) % 1)
    }
    const want: { tile: Tile; take: (b: ArrayBuffer | null) => void }[] = []
    let dropped = false
    const all = around(kind, at, w, look)
    for (const tile of all) {
      const [, z, x, y] = tile, key = `${z}/${x}/${y}`, i = this.index(z, x, y), s = this.slots[i]
      if (s.key === key) continue
      if (s.key) { s.key = ''; s.fade = 0; s.data = undefined; (this.fades.image.data as Uint8Array)[i] = 0; dropped = true }
      const had = kind === 'night' && lit.get(key)
      if (had) { this.put(i, key, z, x, y, had); continue }
      if (s.busy === key || queue.known(tile)) continue
      want.push({ tile, take: async (b) => {
        if (s.busy === key) s.busy = ''
        if (!b) return
        try { const got = await read(tile, b, (ROUND / 2 ** z / SIDE) * Math.sqrt(1 - Math.tanh((1 - 2 * at.y) * Math.PI) ** 2)); if (kind === 'night') remember(key, got); if (this.wanted.has(key)) this.put(i, key, z, x, y, got); changed() } catch (e) { console.warn('tile', key, e) }
      } })
    }
    if (dropped) this.fades.needsUpdate = true
    this.wanted = new Set(all.map(([, z, x, y]) => `${z}/${x}/${y}`))
    return want
  }
  private wanted = new Set<string>()
  private gone = false

  private put(i: number, key: string, z: number, x: number, y: number, got: Upload) {
    if (this.gone) return
    const gl = this.three.getContext() as WebGL2RenderingContext, n = this.tiles
    this.three.state.activeTexture(gl.TEXTURE0)
    this.three.state.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    const at = [gl.TEXTURE_2D_ARRAY, 0, (x % n) * SIDE, (y % n) * SIDE, z % this.levels, SIDE, SIDE, 1] as const
    const s = this.slots[i]
    if (this.kind === 'photo') gl.compressedTexSubImage3D(...at, this.format, got.data)
    else { gl.texSubImage3D(...at, gl.RED, this.kind === 'height' ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE, got.data); s.peak = got.peak; if (this.keep) s.data = got.data as Uint16Array }
    this.three.state.unbindTexture()
    s.key = key; s.fade = Math.max(s.fade, 0.01)
    ;(this.fades.image.data as Uint8Array)[i] = 3
    this.fades.needsUpdate = true
    this.loaded++
  }

  /** The value at a place, from the finest tile there is. Only when the numbers are kept. */
  value(at: { x: number; y: number }) {
    const top = (this.uniforms[`${this.kind}Clip`].value as Vector4).z
    for (let z = top; z > top - this.levels && z >= 0; z--) {
      const n = 2 ** z, x = Math.floor(at.x * n), y = Math.floor(at.y * n), s = this.slots[this.index(z, x, y)]
      if (s.data && s.key === `${z}/${x}/${y}`) return s.data[Math.floor((at.y * n - y) * SIDE) * SIDE + Math.floor((at.x * n - x) * SIDE)] * STEP
    }
    return null
  }

  dispose() { this.gone = true; (this.three.getContext() as WebGL2RenderingContext).deleteTexture(this.tex); this.fades.dispose() }
}

/** Pictures from the air are printed brighter than the ground is. */
export const PHOTO = '\n#define PHOTO(v) ((v) * vec3(1.72, 1.50, 1.32) / (1.0 + dot(v, vec3(0.3, 0.6, 0.1)) * 2.1) + 0.003)\n'
/** Reads a clip in a shader: `<kind>Read(m, lod)` gives the value and, in the last part, how much of it has arrived. */
export const clipGlsl = (kind: string, type: string, swizzle: string, pack: string) => /* glsl */ `
uniform highp sampler2DArray ${kind}Map; uniform highp sampler2D ${kind}Live; uniform vec4 ${kind}Clip; uniform vec2 ${kind}At[8];
/** m: metres east and north of the eye on the map as it is at the equator. */
vec4 ${kind}Tap(int i, vec2 m, vec2 along) {
  float n = ${kind}Clip.x, layer = mod(${kind}Clip.z - float(i), ${kind}Clip.y), wide = ${kind}Clip.w * exp2(float(i)) * n;
  vec2 uv = ${kind}At[i] + vec2(m.x, -m.y) / wide, slot = floor(fract(uv) * n);
  float live = texelFetch(${kind}Live, ivec2(int(slot.y * n + slot.x), int(layer)), 0).r;
  if (live <= 0.0) return vec4(0.0);
  vec2 s = vec2(along.x, -along.y) / wide;
  ${type} v = ${type}(0.0);
  #if TAPS > 1
  for (int k = 0; k < TAPS; k++) v += textureLod(${kind}Map, vec3(uv + s * ((float(k) + 0.5) / float(TAPS) - 0.5), layer), 0.0).${swizzle};
  v /= float(TAPS);
  #else
  v = textureLod(${kind}Map, vec3(uv, layer), 0.0).${swizzle};
  #endif
  ${kind === 'height' ? `v *= ${TOP}.0;` : ''}
  return vec4(${pack}, live);
}
vec4 ${kind}Read(vec2 m, float lod, vec2 along) {
  // Nothing is known beyond half the window, so coarser levels take over before its edge.
  float edge = log2(max(abs(m.x), abs(m.y)) / (${kind}Clip.w * (${kind}Clip.x * 0.5 - 0.62)) + 1e-6) + 0.15;
  lod = clamp(max(lod, edge), 0.0, ${kind}Clip.y - 1.0);
  int i = int(floor(lod)), top = int(${kind}Clip.y);
  float part = 1.0 - (lod - floor(lod)), left = 1.0; vec4 sum = vec4(0.0);
  if (edge > ${kind}Clip.y - 0.5) return sum;
  for (int k = 0; k < 5; k++) {
    if (i >= top) break;
    vec4 a = ${kind}Tap(i, m, along); a.a *= part;
    sum += vec4(a.rgb * a.a, a.a) * left; left *= 1.0 - a.a;
    if (left < 0.01) break;
    part = 1.0; i++;
  }
  return sum;
}`
