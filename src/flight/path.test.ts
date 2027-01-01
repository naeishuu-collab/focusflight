import { expect, it } from 'vitest'
import { CRUISE, LEGS, locate, plot, turnTo, type Pose } from './path'

// Ends of the legs as Rust sends them (legs.rs), for 1, 25 and 90 minutes.
const ENDS: Record<number, number[]> = {
  1: [2000, 5000, 12000, 16000, 23000, 37000, 43000, 50000, 56000, 60000],
  25: [25000, 70000, 102000, 116000, 356000, 1111000, 1351000, 1426000, 1460000, 1500000],
  90: [25000, 70000, 102000, 116000, 356000, 5011000, 5251000, 5326000, 5360000, 5400000],
}
const run = (min: number) => {
  const way = plot(ENDS[min], { nose: 17, runways: [2.6, 6.1], course: [1.4, 0.3] })
  return { way, at: (ms: number) => way.at(ms), ends: ENDS[min] }
}
const gap = (a: Pose, b: Pose) => Math.hypot(a.x - b.x, a.z - b.z)

it('names the same leg at the same moment as Rust', () => {
  expect(locate(ENDS[25], 0)).toEqual(['pushback', 0])
  expect(locate(ENDS[25], 25_000)).toEqual(['taxi', 0])
  expect(locate(ENDS[25], 9e9)).toEqual(['arrival', 1])
  expect(locate([0, 0, 0, 0, 0, 60_000, 60_000, 60_000, 60_000, 60_000], 0)[0]).toBe('cruise')
})

for (const min of [1, 25, 90]) {
  it(`flies ${min} min without a jump: no leg starts away from where the last one ended`, () => {
    const { at, ends, way } = run(min)
    LEGS.slice(0, -1).forEach((name, i) => {
      const a = at(ends[i] - 0.5), b = at(ends[i] + 0.5)
      if (!way.cuts.includes(ends[i])) expect(Math.abs(turnTo(a.frame + a.heading, b.frame + b.heading)), `bearing after ${name}`).toBeLessThan(0.02)
      if (!way.cuts.includes(ends[i])) expect(Math.hypot(a.east - b.east, a.north - b.north), `clouds after ${name}`).toBeLessThan(2 + a.over / 1000)
      expect(Math.abs(a.y - b.y), `height after ${name}`).toBeLessThan(1)
      expect(Math.abs(a.pitch - b.pitch), `pitch after ${name}`).toBeLessThan(0.02)
      expect(Math.abs(a.speed - b.speed), `speed after ${name}`).toBeLessThan(6)
      // Crossing to the other airport's map, and cuts on short flights, are covered by a dip.
      if (a.place === b.place && !way.cuts.includes(ends[i])) expect(gap(a, b), `place after ${name}`).toBeLessThan(2)
    })
  })

  it(`moves smoothly within every leg of ${min} min`, () => {
    const { at, ends } = run(min)
    for (let i = 0, from = 0; i < ends.length; from = ends[i++]) {
      const n = 200, dt = (ends[i] - from) / n
      for (let k = 1; k < n; k++) {
        const a = at(from + dt * k), b = at(from + dt * (k - 1) + 0.001)
        expect(gap(a, b), `${LEGS[i]} ${k}`).toBeLessThan((Math.max(a.over, b.over) + 90) * (dt / 1000) * 1.3 + 0.5)
      }
    }
  })
}

it('takes off by rolling, turning the nose up and only then leaving the ground', () => {
  const { at, ends } = run(25)
  const speeds = [71, 80, 90, 101].map((s) => at(s * 1000).speed)
  expect(speeds).toEqual([...speeds].sort((a, b) => a - b))
  expect(at(ends[2]).y).toBe(0)
  let nose = 0, off = 0
  for (let ms = ends[2]; ms < ends[3]; ms += 50) {
    const p = at(ms)
    if (!nose && p.pitch > 0.03) nose = ms
    if (!off && p.y > 0.05) off = ms
  }
  expect(nose).toBeGreaterThan(0)
  expect(off).toBeGreaterThan(nose)
})

it('stays over the runway from the start of the roll to the first metres of the climb', () => {
  const { at, ends } = run(25)
  for (let ms = ends[1]; ms < ends[2] + 8000; ms += 500) {
    const p = at(ms)
    expect(Math.abs(p.z)).toBeLessThan(1)
    expect(p.x).toBeGreaterThan(0)
    expect(p.x).toBeLessThan(3000)
  }
  for (let ms = ends[7] + 6000; ms < ends[8]; ms += 500) {
    expect(Math.abs(at(ms).z)).toBeLessThan(1)
    expect(at(ms).x).toBeGreaterThan(0)
    expect(at(ms).x).toBeLessThan(3000)
  }
})

it('puts out flaps, gear and spoilers when a real crew would', () => {
  const { at, ends } = run(25)
  expect(at(0).gear).toBe(1)
  expect(at(0).flaps).toBe(0)
  expect(at(ends[1]).flaps).toBeGreaterThan(0.2)
  expect(at(ends[4]).gear).toBe(0)
  expect(at(ends[4]).flaps).toBe(0)
  const cruise = at(700_000)
  expect([cruise.gear, cruise.flaps, cruise.spoilers]).toEqual([0, 0, 0])
  expect(at(ends[7]).flaps).toBe(1)
  expect(at(ends[7]).gear).toBe(1)
  expect(at(ends[7]).spoilers).toBe(0)
  expect(at(ends[7] + 12_000).spoilers).toBe(1)
  expect(at(ends[8]).spoilers).toBe(0)
})

it('banks into the turns onto and off the course, and never far', () => {
  const { at, ends } = run(25)
  let most = 0
  for (let ms = ends[3]; ms < ends[7]; ms += 1000) most = Math.max(most, Math.abs(at(ms).roll))
  expect(most).toBeGreaterThan(0.1)
  expect(most).toBeLessThan(0.45)
  // The course lies to the left of the first runway.
  expect(at(ends[3] + (ends[4] - ends[3]) * 0.37).roll).toBeLessThan(0)
})

it('counts the distance down to nothing, in step with the picture', () => {
  for (const min of [1, 25, 90]) for (const whole of [30_000, 820_000, 9_600_000]) {
    const { way, ends } = run(min)
    let last = whole
    for (let i = 0; i <= 400; i++) {
      const d = way.left((ends[9] * i) / 400, whole)
      expect(d).toBeGreaterThanOrEqual(-1)
      expect(d).toBeLessThanOrEqual(last + 300) // circling onto the course may add a little
      last = d
    }
    expect(way.left(0, whole)).toBe(whole)
    expect(last).toBe(0)
  }
  const { way, ends } = run(25)
  expect(way.left(ends[7] - 5000, 820_000)).toBeLessThan(2000)
})

it('takes exactly speed times rate off the distance, everywhere in the air', () => {
  for (const min of [1, 25, 90]) for (const distance of [30_000, 400_000, 820_000, 9_600_000]) {
    const ends = ENDS[min], way = plot(ends, { nose: 17, distance })
    for (let i = 1; i < 300; i++) {
      const ms = ends[2] + ((ends[7] - ends[2]) * i) / 300, h = 40
      if (ends.some((e) => Math.abs(e - ms) <= h)) continue
      const s = way.state(ms), fell = ((way.left(ms - h) - way.left(ms + h)) / (2 * h)) * 1000
      expect(Math.abs(fell / (s.speed * s.rate) - 1), `${min} min, ${distance} m, ${s.leg} ${s.u}`).toBeLessThan(0.04)
      // However long the way, the aircraft itself flies like one.
      expect(s.speed).toBeLessThanOrEqual(CRUISE)
    }
    expect(way.state(0).flightMs).toBe(0)
    expect(way.state(ends[9]).flightMs).toBeCloseTo(way.state(ends[9]).lengthMs, 3)
    expect(way.state(ends[9]).share).toBeCloseTo(1, 9)
  }
})

it('ends parked at the gate, at a standstill', () => {
  for (const min of [1, 25]) {
    const { at, ends } = run(min)
    const p = at(ends[9])
    expect(p.y).toBe(0)
    expect(p.speed).toBeCloseTo(0, 1)
    expect(p.heading).toBeCloseTo(Math.PI / 2, 2)
  }
})
