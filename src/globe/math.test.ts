import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { climb } from '../format'
import { slerp, sunDirection, toVector } from './math'

const HND = { lat: 35.55, lon: 139.79 }, JFK = { lat: 40.64, lon: -73.78 }
const back = (v: Vector3) => ({ lat: (Math.asin(v.y / v.length()) * 180) / Math.PI, lon: (Math.atan2(-v.z, v.x) * 180) / Math.PI })

describe('great-circle route', () => {
  it('starts and ends at the airports', () => {
    const a = toVector(HND), b = toVector(JFK)
    expect(back(slerp(a, b, 0)).lon).toBeCloseTo(HND.lon, 3)
    expect(back(slerp(a, b, 1)).lat).toBeCloseTo(JFK.lat, 3)
  })
  it('crosses the far north between Tokyo and New York', () => {
    const top = Math.max(...Array.from({ length: 101 }, (_, i) => back(slerp(toVector(HND), toVector(JFK), i / 100)).lat))
    expect(top).toBeGreaterThan(65)
    expect(top).toBeLessThan(75)
  })
  it('stays on the sphere at a steady pace, even between antipodes', () => {
    for (const [a, b] of [[HND, JFK], [{ lat: 0, lon: 0 }, { lat: 0, lon: 180 }], [{ lat: 90, lon: 0 }, { lat: -90, lon: 0 }], [HND, HND]]) {
      const p = [0, 0.25, 0.5, 0.75, 1].map((t) => slerp(toVector(a), toVector(b), t))
      for (const v of p) expect(v.length()).toBeCloseTo(1, 6)
      const steps = p.slice(1).map((v, i) => v.angleTo(p[i]))
      expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(1e-3)
    }
  })
})

describe('sun', () => {
  it('stands over the tropics at the solstices and the equator at the equinox', () => {
    expect(back(sunDirection(Date.UTC(2026, 5, 21, 12))).lat).toBeCloseTo(23.4, 0)
    expect(back(sunDirection(Date.UTC(2026, 11, 21, 12))).lat).toBeCloseTo(-23.4, 0)
    expect(Math.abs(back(sunDirection(Date.UTC(2026, 2, 20, 14, 46))).lat)).toBeLessThan(0.3)
  })
  it('is over Greenwich around noon UTC and over Japan around noon there', () => {
    expect(Math.abs(back(sunDirection(Date.UTC(2026, 3, 15, 12))).lon)).toBeLessThan(2)
    expect(Math.abs(back(sunDirection(Date.UTC(2026, 3, 15, 3))).lon - 135)).toBeLessThan(2)
  })
})

it('climbs, cruises and descends', () => {
  expect([climb(0), climb(0.5), climb(1)]).toEqual([0, 1, 0])
  expect(climb(0.06)).toBeCloseTo(climb(0.94), 6)
})
