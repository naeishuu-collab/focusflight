// How much to draw. Three fixed levels, and an automatic one that watches the
// real time between frames and moves between them.
import type { Quality } from './world'

export type Level = 'eco' | 'balanced' | 'cinematic'
const ORDER: Level[] = ['eco', 'balanced', 'cinematic']

interface Rung extends Quality { ratio: number; fps: number }
/** Every level draws the same things; only their fineness differs. */
export const LEVELS: Record<Level, Rung> = {
  eco: { ratio: 0.8, fps: 30, steps: 14, cloud: 0.34, detail: 0, shadow: 512, rich: false, ground: { taps: 1, photo: 4, levels: 6, grid: 64, homes: 2 } },
  balanced: { ratio: 1, fps: 60, steps: 26, cloud: 0.5, detail: 1, shadow: 1024, rich: true, ground: { taps: 2, photo: 6, levels: 7, grid: 96, homes: 4 } },
  cinematic: { ratio: 1.5, fps: 60, steps: 48, cloud: 0.6, detail: 2, shadow: 2048, rich: true, ground: { taps: 4, photo: 8, levels: 7, grid: 128, homes: 4 } },
}

export class Pace {
  private want: Level | 'auto' = 'auto'
  private at = 1
  /** A finer step than the levels: fewer pixels first. */
  private scale = 1
  private seen = 0
  private slow = 0
  private calm = 0

  reset(want: Level | 'auto') {
    this.want = want
    this.at = want === 'auto' ? 1 : ORDER.indexOf(want)
    if (this.at < 0) this.at = 1
    this.scale = 1
    this.seen = this.slow = this.calm = 0
  }

  get level() { return ORDER[this.at] }
  get world(): Quality { return LEVELS[this.level] }

  pixels(device: number, close: boolean) {
    const top = close ? LEVELS[this.level].ratio : { eco: 1, balanced: 1.5, cinematic: 2 }[this.level]
    return Math.min(device, top) * this.scale
  }

  fps(limit: number, close: boolean, busy: boolean) {
    return Math.min(limit, close ? LEVELS[this.level].fps : busy ? limit : 30)
  }

  /** Notes one frame. True when the picture has to change size. */
  late(dt: number, want: number) {
    if (this.want !== 'auto' || dt > 500) { this.seen = this.slow = 0; return false }
    this.seen++
    if (dt > want * 1.6) this.slow++
    if (this.seen < 90) return false
    const bad = this.slow / this.seen
    this.seen = this.slow = 0
    if (bad > 0.33) {
      this.calm = 0
      if (this.scale > 0.75) this.scale -= 0.15
      else if (this.at > 0) { this.at--; this.scale = 1 }
      else if (this.scale > 0.5) this.scale -= 0.1
      else return false
      return true
    }
    // Climb back slowly, and only after a long smooth stretch, so it cannot hunt.
    if (bad < 0.02 && ++this.calm >= 12 && this.scale < 1) { this.calm = 0; this.scale = Math.min(1, this.scale + 0.15); return true }
    return false
  }
}
