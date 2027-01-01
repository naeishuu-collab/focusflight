import { expect, it } from 'vitest'
import { Pace } from './pace'

const run = (p: Pace, dt: number, frames: number) => { let changes = 0; for (let i = 0; i < frames; i++) if (p.late(dt, 16.7)) changes++; return changes }

it('lowers the pixels first and the level after when frames come late', () => {
  const p = new Pace()
  p.reset('auto')
  expect(p.level).toBe('balanced')
  const full = p.pixels(1, true)
  run(p, 40, 90)
  expect(p.pixels(1, true)).toBeLessThan(full)
  expect(p.level).toBe('balanced')
  run(p, 40, 900)
  expect(p.level).toBe('eco')
  expect(p.pixels(1, true)).toBeGreaterThan(0.3)
})

it('comes back only after a long smooth stretch', () => {
  const p = new Pace()
  p.reset('auto')
  run(p, 40, 90)
  expect(run(p, 16, 90 * 11)).toBe(0)
  expect(run(p, 16, 90 * 2)).toBe(1)
})

it('leaves a level the user chose alone', () => {
  const p = new Pace()
  p.reset('cinematic')
  expect(run(p, 80, 2000)).toBe(0)
  expect(p.level).toBe('cinematic')
})
