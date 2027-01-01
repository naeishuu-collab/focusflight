import { expect, it } from 'vitest'
import { rise } from './screens/Member'
import { ceiling } from './screens/Stats'

const TIERS: [string, number][] = [['a', 0], ['b', 3000], ['c', 15_000], ['d', 50_000]]

it('places miles on the altitude scale, tier by tier', () => {
  expect(rise(0, TIERS)).toBe(0)
  expect(rise(1500, TIERS)).toBeCloseTo(1 / 6)
  expect(rise(15_000, TIERS)).toBeCloseTo(2 / 3)
  expect(rise(999_999, TIERS)).toBe(1)
})

it('tops the chart with a round number that fits every bar', () => {
  expect(ceiling(0)).toBe(15)
  expect(ceiling(61 * 60_000)).toBe(120)
  expect(ceiling(5000 * 60_000)).toBe(6000)
})
