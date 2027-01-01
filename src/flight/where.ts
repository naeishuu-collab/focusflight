// Where on Earth a flight is at each moment, and which map tiles that needs.
// Plain sums, so that the instruments can use it without loading the 3D part.
import type { Runway } from '../ipc'
import { plot, turnTo, type Pose } from './path'
import { along, type Step, type Tile } from './tiles'

export interface LatLon { lat: number; lon: number }
export const EARTH = 6_360_000

const RAD = Math.PI / 180

export interface Ends { from: LatLon; to: LatLon; ends: number[]; runways: [Runway | null, Runway | null] }

const bearing = (a: LatLon, b: LatLon) => {
  const p = a.lat * RAD, q = b.lat * RAD, l = (b.lon - a.lon) * RAD
  return Math.atan2(Math.sin(l) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(l))
}

/** The end of the runway that a flight uses: the one with the airport on the picture's side, or else the one that points where it is going. */
export function useRunway(r: Runway | null, course: number, at: LatLon) {
  const run = r ?? { ends: ['09', '27'], heading: 90, length: 3000, width: 45, elevation: 0, lat: at.lat, lon: at.lon }
  const h = run.heading * RAD
  // The terminal here is always on the right, so take the end that puts it on the side where the airport really is.
  const side = r ? (Math.cos(h) * (at.lon - r.lon) * Math.cos(r.lat * RAD) - Math.sin(h) * (at.lat - r.lat)) * RAD * EARTH : 0
  const near = Math.abs(side) > 200 ? side > 0 : Math.abs(turnTo(h, course)) <= Math.PI / 2
  // Under 1.9 km there would be no room for this picture's take-off and landing.
  return { heading: near ? h : h + Math.PI, lat: run.lat, lon: run.lon, elevation: run.elevation, names: (near ? run.ends : [run.ends[1], run.ends[0]]) as [string, string], length: Math.max(1900, run.length), half: Math.max(22.5, Math.min(30, run.width / 2)) }
}
export type Strip = ReturnType<typeof useRunway>

type Spot = { x: number; z: number }
const geo = (o: Strip, { x, z }: Spot) => {
  const f = o.heading, dx = x - o.length / 2
  const e = dx * Math.sin(f) + z * Math.cos(f), n = dx * Math.cos(f) - z * Math.sin(f)
  return { lat: o.lat + n / EARTH / RAD, lon: o.lon + e / (EARTH * Math.cos(o.lat * RAD)) / RAD }
}
/** The great circle between two places: how long it is, and the place at a share of it. */
export function circle(a: LatLon, b: LatLon) {
  const point = ({ lat, lon }: LatLon) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)]
  const p = point(a), q = point(b), angle = Math.atan2(Math.hypot(p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]), p[0] * q[0] + p[1] * q[1] + p[2] * q[2])
  // Exactly opposite places: every great circle fits, so go over the pole.
  const far = Math.PI - angle < 1e-4 ? point({ lat: a.lat + 90, lon: a.lon }) : null
  const at = (f: number): LatLon => {
    if (angle < 1e-9) return a
    const [k, l, m] = far ? [Math.cos(f * angle), Math.sin(f * angle), far] : [Math.sin((1 - f) * angle) / Math.sin(angle), Math.sin(f * angle) / Math.sin(angle), q]
    const v = p.map((x, i) => x * k + m[i] * l)
    return { lat: Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD, lon: Math.atan2(v[1], v[0]) / RAD }
  }
  return { length: angle * EARTH, at }
}

export function route(trip: Ends, nose: number) {
  const out = bearing(trip.from, trip.to), back = bearing(trip.to, trip.from) + Math.PI
  const strips: [Strip, Strip] = [useRunway(trip.runways[0], out, trip.from), useRunway(trip.runways[1], back, trip.to)]
  const between = (top0: Spot, fix: Spot) => circle(geo(strips[0], top0), geo(strips[1], fix))
  const way = plot(trip.ends, {
    nose, runways: [strips[0].heading, strips[1].heading], course: [out, back], distance: circle(trip.from, trip.to).length,
    arc(top0, fix) { const c = between(top0, fix); return { length: Math.max(1000, c.length), bearing: (far) => bearing(c.at(Math.max(0, far - 0.004)), c.at(Math.min(1, far + 0.004))) } },
  })
  return { strips, way, line: between(way.top0, way.fix) }
}
export type Route = ReturnType<typeof route>

/** Latitude and longitude, and the bearing of the map's +X there. */
export function whereabouts({ strips, line }: Route, p: Pose): LatLon & { frame: number } {
  if (p.place !== 'air') return { ...geo(strips[p.place === 'origin' ? 0 : 1], p), frame: p.frame }
  return { ...line.at(p.far), frame: p.frame }
}

/** Wheels to nose on the middle aircraft. The three differ by metres, which no instrument shows. */
export const NOSE = 17.7

/** Every tile of a flight, both airports first. */
export function tilesOf(trip: Ends): Tile[] {
  const path = route(trip, NOSE), { way } = path, last = trip.ends[9], steps: Step[] = []
  for (let ms = 0; ms <= last; ms += 2500) {
    const p = way.at(ms), h = whereabouts(path, p)
    steps.push({ lat: h.lat, lon: h.lon, height: p.y + 6, speed: p.over })
  }
  return along(steps.sort((a, b) => a.height - b.height), false)
}
