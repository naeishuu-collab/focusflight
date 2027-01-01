import { expect, it } from 'vitest'
import { fit, homesOf, parse } from '../globe/homes'
import { tilesOf, route, whereabouts } from './where'
import { aerial, around, homesAround, smooth, toMap, windows, zoomFor } from './tiles'

const HND = { iata: 'HND', lat: 35.5523, lon: 139.78 }, CTS = { iata: 'CTS', lat: 42.7752, lon: 141.692 }
const RUN = { ends: ['16L', '34R'] as [string, string], heading: 150, length: 3360, width: 61, elevation: 11, lat: 35.5528, lon: 139.79584 }
const ENDS = [25, 70, 102, 116, 356, 1111, 1351, 1426, 1460, 1500].map((s) => s * 1000)
const TRIP = { from: HND, to: CTS, ends: ENDS, runways: [RUN, null] as [typeof RUN, null] }

it('finds a place on the map, across the date line too', () => {
  expect(toMap(0, 0)).toEqual({ x: 0.5, y: 0.5 })
  expect(toMap(0, 190).x).toBeCloseTo(toMap(0, -170).x)
  const h = toMap(HND.lat, HND.lon)
  expect(Math.floor(h.x * 2 ** 14)).toBe(14553)
  // The textbook form of the same projection.
  expect(h.y).toBeCloseTo((1 - Math.asinh(Math.tan((HND.lat * Math.PI) / 180)) / Math.PI) / 2, 12)
})

it('asks for a square of tiles round the aircraft, whole and in order', () => {
  const at = toMap(HND.lat, HND.lon), w = { tiles: 6, levels: 7, top: 13, low: 3 }
  const all = around('photo', at, w)
  expect(all).toHaveLength(6 * 6 * 7)
  expect(new Set(all.map(String)).size).toBe(all.length)
  expect(all[0][1]).toBe(7) // the widest first, so there is never nothing
  for (const [, z, x, y] of all) expect(x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z).toBe(true)
  // What lies ahead comes before what lies behind.
  const east = around('photo', at, { ...w, levels: 1 }, { x: 1, y: 0 })
  expect(east[0][2]).toBeGreaterThan(east.at(-1)![2])
})

it('wraps round the world and stops at its top', () => {
  const xs = around('photo', { x: 0.0001, y: 0.0001 }, { tiles: 4, levels: 1, top: 5, low: 3 })
  expect(new Set(xs.map((t) => t[2]))).toEqual(new Set([30, 31, 0, 1]))
  expect(xs.every((t) => t[3] >= 0)).toBe(true)
})

it('wants finer pictures lower down, and never more than can be fetched at speed', () => {
  expect(zoomFor(300, 35, 80, 0.0009)).toBeGreaterThan(zoomFor(11_000, 35, 80, 0.0009))
  expect(zoomFor(11_000, 35, 4000, 0.0009)).toBeLessThan(zoomFor(11_000, 35, 235, 0.0009))
  const size = { photo: 6, levels: 7 }
  expect(windows(5, 35, 0, 0.0009, size).photo.top).toBe(16)
  expect(windows(12_000, 35, 60_000, 0.0009, size).photo.top).toBe(8)
  expect(homesAround(toMap(35, 139), 2)).toHaveLength(4)
})

it('knows whose picture a tile is', () => {
  const of = (z: number, lat: number, lon: number) => { const p = toMap(lat, lon); return aerial(['photo', z, Math.floor(p.x * 2 ** z), Math.floor(p.y * 2 ** z)]) }
  expect([of(14, 35.6, 139.7), of(16, 43, 141.3), of(14, 26.2, 127.7)]).toEqual([true, true, true])
  expect([of(13, 35.6, 139.7), of(14, 37.5, 127), of(14, 51.5, 0)]).toEqual([false, false, false])
})

it('levels a broken reading and keeps a real mountain', () => {
  const side = 64, at = (x: number, y: number) => y * side + x
  const h = Float32Array.from({ length: side * side }, (_, i) => Math.max(0, 3776 - Math.hypot((i % side) - 40, Math.floor(i / side) - 40) * 180))
  const real = h.slice()
  h[at(5, 5)] = h[at(6, 5)] = 1252
  smooth(h, side, 300)
  expect(h).toEqual(real)
})

it('flies from the real runway to the real city without a jump', () => {
  const path = route(TRIP, 17.7), { way } = path
  let last = whereabouts(path, way.at(0))
  expect(Math.hypot(last.lat - RUN.lat, last.lon - RUN.lon)).toBeLessThan(0.03)
  for (let ms = 1000; ms <= ENDS[9]; ms += 1000) {
    const p = way.at(ms), h = whereabouts(path, p)
    const m = Math.hypot((h.lat - last.lat) * 111_000, (h.lon - last.lon) * 111_000 * Math.cos((h.lat * Math.PI) / 180))
    expect(m, `at ${ms} ms, ${p.leg}`).toBeLessThan(Math.max(130, p.over * 1.25))
    last = h
  }
  expect(Math.hypot(last.lat - CTS.lat, last.lon - CTS.lon)).toBeLessThan(0.04)
})

it('lists a route once, with the airports first', () => {
  const t = tilesOf(TRIP)
  expect(new Set(t.map(String)).size).toBe(t.length)
  expect(t.length).toBeGreaterThan(500)
  expect(t.length).toBeLessThan(6000)
  expect(t.some((x) => x[0] === 'map')).toBe(false)
})

/** A vector tile with one building of 100 by 40 units, written by hand. */
function tile(height?: number) {
  const block = (field: number, b: number[]) => [field * 8 + 2, ...num(b.length), ...b]
  const num = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...num(n >> 7)])
  const zig = (n: number) => num(n < 0 ? -2 * n - 1 : 2 * n), text = (s: string) => [...new TextEncoder().encode(s)]
  const ring = [9, ...zig(10), ...zig(20), (3 << 3) | 2, ...zig(100), ...zig(0), ...zig(0), ...zig(40), ...zig(-100), ...zig(0), 15]
  const f = new Uint8Array(new Float32Array([height ?? 0]).buffer)
  return new Uint8Array(block(3, [...block(1, text('building')), ...block(2, [...(height ? block(2, [0, 0]) : []), 24, 3, ...block(4, ring)]), ...block(3, text('render_height')), ...block(4, [21, ...f]), 40, ...num(4096), 120, 2]))
}

it('reads buildings and marks heights that are only likely', () => {
  expect(parse(tile(30), 'building').features[0].rings[0]).toEqual([[10, 20], [110, 20], [110, 60], [10, 60]])
  expect(parse(tile(30), 'road').features).toEqual([])
  const [told] = homesOf(tile(30), 4096, 10), [likely] = homesOf(tile(), 4096, 10)
  expect(told).toMatchObject({ x: 60, y: 40, high: 30, guessed: false })
  expect([told.w, told.l].sort((a, b) => a - b).map(Math.round)).toEqual([40, 100])
  expect(likely.guessed).toBe(true)
  expect(likely.high).toBeGreaterThan(5)
  expect(homesOf(tile(30), 4096, 1e6)).toEqual([])
})

it('fits a box along a slanted wall, and is not held up by a million corners', () => {
  const round = Array.from({ length: 200_000 }, (_, i): [number, number] => [Math.cos(i / 31831) * 20, Math.sin(i / 31831) * 20]), since = performance.now()
  expect(fit(round).w).toBeCloseTo(40, 0)
  expect(performance.now() - since).toBeLessThan(500)
  const s = Math.SQRT1_2, b = fit([[0, 0], [30 * s, 30 * s], [30 * s - 10 * s, 30 * s + 10 * s], [-10 * s, 10 * s]])
  expect(b.w * b.l).toBeCloseTo(300)
})
