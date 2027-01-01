import { expect, it } from 'vitest'
import { turnTo } from './path'
import { route, whereabouts } from './where'

const CITY: Record<string, [number, number]> = { HND: [35.55, 139.79], CTS: [42.77, 141.69], DLC: [38.97, 121.54], AUH: [24.44, 54.65], LHR: [51.47, -0.45], SFO: [37.62, -122.38], SYD: [-33.95, 151.18] }
const ends = (s: number) => [25, 70, 102, 116, 356, s - 389, s - 149, s - 74, s - 40, s].map((v) => v * 1000)

it.each([['HND', 'CTS', 1500], ['HND', 'DLC', 1500], ['HND', 'AUH', 14_400], ['HND', 'LHR', 14_400], ['LHR', 'HND', 14_400], ['HND', 'SFO', 14_400], ['HND', 'SYD', 14_400]] as [string, string, number][])('clouds and land both pass along the nose, %s to %s', (a, b, s) => {
  const at = (k: string) => ({ lat: CITY[k][0], lon: CITY[k][1] }), e = ends(s)
  const path = route({ from: at(a), to: at(b), ends: e, runways: [null, null] }, 17.7), { way } = path
  for (let ms = e[3] + 1000; ms < e[7]; ms += (e[7] - e[3]) / 97) {
    const p = way.at(ms), q = way.at(ms + 100), nose = p.frame + p.heading
    const de = q.east - p.east, dn = q.north - p.north
    expect(Math.abs(turnTo(nose, Math.atan2(de, dn))), `clouds at ${ms}`).toBeLessThan(0.02)
    const m = whereabouts(path, p), n = whereabouts(path, q)
    const le = (n.lon - m.lon) * Math.cos((m.lat * Math.PI) / 180), ln = n.lat - m.lat
    expect(Math.abs(turnTo(nose, Math.atan2(le, ln))), `land at ${ms}`).toBeLessThan(0.06)
    if (p.place === 'air') expect(Math.abs(Math.hypot(de, dn) / (Math.hypot(le, ln) * (Math.PI / 180) * 6_360_000) - 1), `speed at ${ms}`).toBeLessThan(0.05)
  }
})

// Eight ways out of one place, and two over the date line.
const FROM = { lat: 35, lon: 137 }
const WAYS: [string, { lat: number; lon: number }, { lat: number; lon: number }, number][] = [
  ['north', FROM, { lat: 43, lon: 137 }, 0], ['north-east', FROM, { lat: 41, lon: 145 }, 45], ['east', FROM, { lat: 34.7, lon: 147 }, 90], ['south-east', FROM, { lat: 28, lon: 144.5 }, 135],
  ['south', FROM, { lat: 27, lon: 137 }, 180], ['south-west', FROM, { lat: 28, lon: 129.5 }, 225], ['west', FROM, { lat: 34.7, lon: 127 }, 270], ['north-west', FROM, { lat: 41, lon: 129 }, 315],
  ['east over the date line', { lat: 0, lon: 175 }, { lat: 0, lon: -172 }, 90], ['west over the date line', { lat: 0, lon: -172 }, { lat: 0, lon: 175 }, 270],
]
it.each(WAYS)('points the nose where the map says it goes: %s', (_, from, to, want) => {
  const e = ends(1500), path = route({ from, to, ends: e, runways: [null, null] }, 17.7), rad = Math.PI / 180
  for (let i = 1; i < 60; i++) {
    const ms = e[4] + ((e[5] - e[4]) * i) / 60, p = path.way.state(ms), a = whereabouts(path, path.way.at(ms - 50)), b = whereabouts(path, path.way.at(ms + 50))
    const east = turnTo(a.lon * rad, b.lon * rad) * Math.cos(a.lat * rad), north = (b.lat - a.lat) * rad, track = Math.atan2(east, north)
    expect(Math.abs(turnTo(p.frame + p.heading, track)) / rad, 'nose off the track').toBeLessThan(1)
    if (i > 8 && i < 52) expect(Math.abs(turnTo(want * rad, track)) / rad, 'track off the compass').toBeLessThan(8)
    // The ground passes as fast as the instruments say.
    expect(Math.abs((Math.hypot(east, north) * 6_360_000 * 10) / p.over - 1)).toBeLessThan(0.02)
  }
})
