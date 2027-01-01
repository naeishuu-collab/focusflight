import { expect, it } from 'vitest'
import { shape } from './paper'
import { drop, grab, hinge, pull, release, resting, step, TEETH, type Tear } from './tear'

const H = 280
/** Pulls in a straight line over `ms`, then holds, at 60 frames a second. */
function drag(t: Tear, dx: number, dy: number, ms = 400) {
  let pops = 0
  for (let at = 0; at <= ms + 400; at += 16) {
    const k = Math.min(1, at / ms)
    pull(t, 100 + dx * k, 90 + dy * k)
    pops += step(t, 16)
  }
  return pops
}

it('tears tooth by tooth along the perforation and only then comes off', () => {
  const t = grab(100, 90, H)
  const seen: number[] = []
  for (let i = 0; i < 80 && !t.off; i++) { pull(t, 100 + i * 2, 90 + i * 4); step(t, 16); seen.push(t.front) }
  expect(seen.every((f, i) => !i || f >= seen[i - 1])).toBe(true)
  expect(new Set(seen).size).toBeGreaterThan(12)
  expect(t.off).toBe(true)
})

it('makes one sound per tooth', () => {
  expect(drag(grab(100, 90, H), 60, 300)).toBe(TEETH)
})

it('does not tear for a click, a tremble or a push towards the pass', () => {
  for (const [dx, dy] of [[0, 0], [4, -5], [-160, 0], [-200, 60]]) {
    const t = grab(100, 90, H)
    expect(drag(t, dx, dy)).toBe(0)
    expect(t.front).toBe(0)
  }
})

it('cannot be ripped through in a single frame, however fast the flick', () => {
  const t = grab(100, 90, H)
  pull(t, 900, 900)
  step(t, 16)
  expect(t.front).toBeLessThan(0.3)
})

it('stays torn where it was when let go too early, and a second pull goes on from there', () => {
  const t = grab(100, 90, H)
  drag(t, 40, 90)
  const half = t.front
  expect(half).toBeGreaterThan(0.2)
  expect(half).toBeLessThan(0.95)
  pull(t, 100, 90)
  step(t, 16)
  expect(t.front).toBe(half)
  release(t)
  for (let i = 0; i < 60; i++) step(t, 16)
  expect([t.front, t.off, resting(t)]).toEqual([half, false, true])
  const again = grab(100, 90, H, t)
  drag(again, 30, 60)
  expect(again.front).toBeGreaterThan(half)
  expect(again.from).toBe(t.from)
})

it('starts at the end the hand opens: the top when pulled down, the bottom when pulled up', () => {
  const down = grab(100, 90, H), up = grab(100, 200, H)
  pull(down, 130, 190); pull(up, 130, 100)
  expect([down.from, up.from]).toEqual([1, -1])
})

it('turns the stub with the hand, never past what the paper still attached allows', () => {
  const t = grab(100, 90, H)
  drag(t, 40, 90)
  expect(t.angle).toBeGreaterThan(0.02)
  expect(t.angle).toBeLessThan(0.5)
})

/** A press, some moves, and a release, with a frame only now and then, as a real mouse and screen do it. */
function flick(dx: number, dy: number, ms: number) {
  const t = grab(100, 90, H)
  for (let at = 16; at < ms; at += 16) { pull(t, 100 + (dx * at) / ms, 90 + (dy * at) / ms); step(t, 16) }
  pull(t, 100 + dx, 90 + dy)
  const kept = release(t)
  for (let i = 0; i < 60 && !t.off; i++) step(t, 16)
  return { kept, off: t.off }
}

it('comes off at any speed once pulled far enough, down, up and aslant', () => {
  for (const ms of [10, 40, 90, 200, 600, 2000]) for (const [dx, dy] of [[0, 190], [20, 200], [120, 160], [170, 90], [40, -190], [190, 0]])
    expect(flick(dx, dy, ms), `${dx}, ${dy} in ${ms} ms`).toEqual({ kept: true, off: true })
})

it('stays on when let go short of that, however fast it was', () => {
  for (const ms of [10, 90, 600]) for (const [dx, dy] of [[0, 0], [6, 8], [0, 60], [40, 90], [-220, 40]])
    expect(flick(dx, dy, ms), `${dx}, ${dy} in ${ms} ms`).toEqual({ kept: false, off: false })
})

it('tears no further when called off, even after a long pull', () => {
  const t = grab(100, 90, H)
  pull(t, 130, 300); step(t, 16); drop(t)
  const torn = t.front
  for (let i = 0; i < 80; i++) step(t, 16)
  expect([t.front, t.off, resting(t)]).toEqual([torn, false, true])
})

it('holds the sheet at the perforation that is still whole, and keeps the paper its size', () => {
  const t = grab(100, 90, H)
  drag(t, 40, 90)
  const w = 215
  for (let y = 0; y <= H; y += 7) {
    const [x, at, z] = shape(t, null, w, H, 0, y)
    if (y > hinge(t) + 1) expect(Math.hypot(x, at - y, z)).toBeLessThan(0.5)
  }
  expect(shape(t, null, w, H, 0, 0)[2]).toBeGreaterThan(3)
  for (let y = 0; y < H; y += 10) for (let x = 0; x < w; x += 10) {
    const a = shape(t, null, w, H, x, y), b = shape(t, null, w, H, x + 1, y)
    expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeCloseTo(1, 1)
  }
  expect(shape(grab(0, 0, H), null, w, H, 50, 60)).toEqual([50, 60, 0])
})
