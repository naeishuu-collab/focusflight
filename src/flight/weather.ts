export interface Weather {
  /** How much of the sky is cloud, 0 to 1. */
  cover: number
  wet: number
  fog: number
}

export const seedOf = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2147483646, 7) + 1

/** The weather of a place for a few hours, the same each time it is asked for. */
export function weatherAt(iata: string, now = Date.now()): Weather {
  let s = seedOf(iata + Math.floor(now / 10_800_000))
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  r(); r()
  const kind = r(), cover = 0.36 + r() * 0.26
  if (kind < 0.12) return { cover: 0.92, wet: 1, fog: 0.12 }
  if (kind < 0.18) return { cover: 0.55, wet: 0.15, fog: 0.75 }
  if (kind < 0.36) return { cover: 0.72, wet: 0, fog: 0.04 }
  return { cover, wet: 0, fog: 0 }
}
export const SKIES: Record<string, Weather> = { clear: { cover: 0.22, wet: 0, fog: 0 }, cloud: { cover: 0.72, wet: 0, fog: 0.03 }, rain: { cover: 0.94, wet: 1, fog: 0.14 }, fog: { cover: 0.55, wet: 0.15, fog: 0.8 } }
