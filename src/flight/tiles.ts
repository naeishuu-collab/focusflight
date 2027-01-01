// Which map tiles a place in the sky needs. The picture asks this every moment,
// and a route downloaded ahead asks it for the whole flight, so both agree.
export type Kind = 'photo' | 'height' | 'night' | 'map'
export type Tile = [Kind, number, number, number]

const RAD = Math.PI / 180
/** Metres round the equator, as the rest of the picture has it. */
export const ROUND = 2 * Math.PI * 6_360_000

/** A place on the square map: 0 to 1 eastwards and southwards. */
export const toMap = (lat: number, lon: number) => ({
  x: (((lon + 180) / 360) % 1 + 1) % 1,
  y: 0.5 - Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * RAD) / 2)) / (2 * Math.PI),
})

/** A window of tiles that follows the aircraft, once for each zoom. */
export interface Window { tiles: number; levels: number; top: number; low: number }

/** Finest zoom worth having: a pixel on the map no smaller than one on the screen, and time to load it. */
export function zoomFor(height: number, lat: number, speed: number, pixel: number) {
  const cos = Math.cos(lat * RAD), sharp = Math.log2((ROUND / 256) * cos / (Math.max(height, 60) * pixel * 1.5))
  const fast = Math.log2((ROUND * cos) / (Math.max(speed, 1) * 8))
  return Math.min(sharp, fast)
}

/** The tiles of a window, nearest first, coarse before fine, and what lies ahead of the eye before what lies behind. */
export function around(kind: Kind, at: { x: number; y: number }, w: Window, look = { x: 0, y: 0 }): Tile[] {
  const out: [number, Tile][] = []
  for (let i = w.levels - 1; i >= 0; i--) {
    const z = w.top - i
    if (z < w.low) continue
    const n = 2 ** z, cx = at.x * n, cy = at.y * n, half = Math.min(w.tiles, n) / 2
    const x0 = Math.round(cx) - Math.floor(half), y0 = Math.round(cy) - Math.floor(half)
    for (let a = 0; a < Math.min(w.tiles, n); a++) for (let b = 0; b < Math.min(w.tiles, n); b++) {
      const y = y0 + b
      if (y < 0 || y >= n) continue
      const dx = x0 + a + 0.5 - cx, dy = y + 0.5 - cy
      out.push([Math.hypot(dx, dy) - 0.55 * (dx * look.x + dy * look.y) + (w.levels - 1 - i) * 0.8, [kind, z, (((x0 + a) % n) + n) % n, y]])
    }
  }
  return out.sort((a, b) => a[0] - b[0]).map((x) => x[1])
}

export const PHOTO_TOP = 16, HEIGHT_TOP = 12, NIGHT_TOP = 8, HOMES_TOP = 14
/** Windows for a height above the ground. */
export function windows(height: number, lat: number, speed: number, pixel: number, size: { photo: number; levels: number }) {
  const z = Math.max(8, Math.min(PHOTO_TOP, Math.ceil(zoomFor(height, lat, speed, pixel) - 0.35)))
  return {
    photo: { tiles: size.photo, levels: size.levels, top: z, low: 3 },
    height: { tiles: 4, levels: 6, top: Math.max(8, Math.min(HEIGHT_TOP, z - 1)), low: 3 },
    night: { tiles: 4, levels: 2, top: NIGHT_TOP, low: 7 },
  }
}

/** Buildings are drawn only from low down, and only close by. */
/** Whether a picture comes from the Japanese survey's aircraft. The same bounds as `japan` in tiles.rs. */
export function aerial([kind, z, x, y]: Tile) {
  if (kind !== 'photo' || z < 14) return false
  const n = 2 ** z, lon = ((x + 0.5) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI
  return lat >= 24 && lat < 45.7 && lon >= 122.8 && lon < 146 && !(lon < 129 && lat > 34) && !(lon < 139 && lat > 38.5)
}

/**
 * Levels single broken readings: the height data has a few, a kilometre high in
 * the middle of a plain. `cell` is the size of a pixel in metres.
 */
export function smooth(h: Float32Array, side: number, cell: number) {
  const limit = Math.max(40, cell * 1.2), out: [number, number][] = [], ring = new Float32Array(8)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const i = y * side + x, v = h[i]
    if (v <= limit || (v - h[x ? i - 1 : i + 1] <= limit && v - h[y ? i - side : i + side] <= limit && v - h[x < side - 1 ? i + 1 : i - 1] <= limit)) continue
    let n = 0
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (a || b) ring[n++] = x + a < 0 || y + b < 0 || x + a >= side || y + b >= side ? 0 : h[i + b * side + a]
    ring.sort()
    if (v - ring[4] > limit) out.push([i, ring[4]])
  }
  for (const [i, v] of out) h[i] = v
}

export const HOMES_BELOW = 1600
export function homesAround(at: { x: number; y: number }, across = 4): Tile[] {
  return around('map', at, { tiles: across, levels: 1, top: HOMES_TOP, low: HOMES_TOP })
}

export interface Step { lat: number; lon: number; height: number; speed: number }
/** Everything a flight will ask for, each tile once. */
export function along(steps: Iterable<Step>, homes: boolean, size = { photo: 6, levels: 7 }): Tile[] {
  const seen = new Map<string, Tile>()
  let was = ''
  for (const s of steps) {
    const at = toMap(s.lat, s.lon), w = windows(s.height, s.lat, s.speed, 0.0009, size)
    // Nothing new until the middle of the window moves on by half a tile.
    const n = 2 ** (w.photo.top + 1), key = `${w.photo.top}/${Math.floor(at.x * n)}/${Math.floor(at.y * n)}/${homes && s.height < HOMES_BELOW}`
    if (key === was) continue
    was = key
    const want = [...around('photo', at, w.photo), ...around('height', at, w.height), ...around('night', at, w.night), ...(homes && s.height < HOMES_BELOW ? homesAround(at) : [])]
    for (const t of want) seen.set(t.join('/'), t)
  }
  return [...seen.values()]
}
