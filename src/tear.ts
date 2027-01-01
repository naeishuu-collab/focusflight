/** Tearing a stub along its perforation. Positions are pixels from the stub's top left; the perforation is its left edge. */
export interface Tear {
  grab: [number, number]
  at: [number, number]
  height: number
  /** 1 opens from the top, -1 from the bottom. Settled by the first real pull. */
  from: 1 | -1 | 0
  /** How much of the perforation has given way, 0 to 1. */
  front: number
  /** Clockwise turn of the loose part, in radians. */
  angle: number
  /** How far the freed corner rolls up, in radians. */
  curl: number
  /** What was torn when this hold began: a second pull goes on from there. */
  base: number
  held: boolean
  /** Let go after pulling far enough: the rest gives way by itself. */
  going: boolean
  off: boolean
}

export const TEETH = 26
/** Pixels of pull before the first tooth gives, and pull for the whole edge as a share of its length. */
const SLACK = 14, REACH = 0.62
/** Quickest possible tear of the whole edge, in milliseconds. */
const FASTEST = 170
/** Let go beyond this share of the pull and the stub comes off. Short of it the torn ties stay torn and the corner hangs open. */
export const ENOUGH = 0.8

/** Takes hold; `kept` is the same stub as an earlier pull left it. */
export const grab = (x: number, y: number, height: number, kept?: Tear | null): Tear =>
  ({ grab: [x, y], at: [x, y], height, from: kept?.front ? kept.from : 0, front: kept?.front ?? 0, angle: kept?.angle ?? 0, curl: kept?.curl ?? 0, base: kept?.front ?? 0, held: true, going: false, off: false })

export function pull(t: Tear, x: number, y: number) {
  t.at = [x, y]
  if (!t.from && Math.hypot(x - t.grab[0], y - t.grab[1]) > SLACK) t.from = y >= t.grab[1] ? 1 : -1
}

/** How much of the edge the hand is asking for, 0 to 1. */
export function want(t: Tear) {
  const dx = t.at[0] - t.grab[0], dy = Math.abs(t.at[1] - t.grab[1])
  // Pushing the stub back against the pass tears nothing.
  const force = Math.hypot(Math.max(0, dx), dy) - Math.max(0, -dx) - SLACK
  return Math.min(1, t.base + Math.max(0, force / (t.height * REACH)))
}

/** The hand opens. A quick flick may be over before a frame was drawn, so what counts is where the hand got to, not what has torn by now. */
export function release(t: Tear): boolean {
  t.going = t.from !== 0 && Math.max(want(t), t.front) >= ENOUGH
  t.held = t.going
  return t.going
}
/** Called off: nothing more tears, and what is torn hangs open. */
export function drop(t: Tear) { t.held = t.going = false }

/** Height of the point where torn and whole paper meet. */
export const hinge = (t: Tear) => (t.from < 0 ? 1 - t.front : t.front) * t.height

/** Nothing moves any more: the hand is off and the paper has come to rest. */
export const resting = (t: Tear) => !t.held && t.angle === t.from * 0.05 * t.front && t.curl === (t.front ? 0.28 : 0)

/** Moves time on. Returns how many teeth gave way. */
export function step(t: Tear, ms: number): number {
  if (t.off) return 0
  if (!t.held) {
    // The hand is gone: paper springs most of the way back, but a torn corner keeps some of its bend.
    const k = 1 - Math.exp(-ms / 80), rest = t.from * 0.05 * t.front, set = t.front ? 0.28 : 0
    t.angle += (rest - t.angle) * k; t.curl += (set - t.curl) * k
    if (Math.abs(t.angle - rest) < 0.002 && Math.abs(t.curl - set) < 0.004) { t.angle = rest; t.curl = set }
    return 0
  }
  const before = Math.round(t.front * TEETH)
  const now = Math.max(before, Math.min(Math.floor((t.going ? 1 : want(t)) * TEETH + 1e-6), before + Math.max(1, Math.round((ms / FASTEST) * TEETH))))
  t.front = now / TEETH

  const y = hinge(t)
  const turn = Math.atan2(t.at[1] - y, Math.max(20, t.at[0])) - Math.atan2(t.grab[1] - y, Math.max(20, t.grab[0]))
  const most = 0.03 + 0.17 * t.front
  const angle = Math.max(t.from < 0 ? -most : 0, Math.min(t.from < 0 ? 0 : most, turn))
  t.angle += (angle - t.angle) * (1 - Math.exp(-ms / 45))
  // The pull gathers in the sheet until a tie gives, and then it eases.
  const strain = Math.min(1, Math.max(0, want(t) * TEETH - now))
  t.curl += (0.35 + 0.95 * t.front + 0.2 * strain - t.curl) * (1 - Math.exp(-ms / 60))
  t.off = now === TEETH
  return now - before
}
