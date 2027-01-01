import { expect, it, vi } from 'vitest'
import type { Airport } from './ipc'
import { code128, edge, facts, H, type Ticket, TIES } from './ticket'
import { TEETH } from './tear'

vi.mock('./store', () => ({ get: () => ({ settings: { lang: 'ja' } }), t: (ja: string) => ja }))

const at = (iata: string): Airport => ({ iata, name: iata, city: iata, cityJa: '', country: 'JP', lat: 0, lon: 0 })
const ticket: Ticket = { id: 'abc', flightNo: 'KJ512', seat: '12A', origin: at('HND'), dest: at('CTS'), focusMs: 50 * 60_000, departedAt: null, task: '', category: 'study', distanceKm: 820, issuedAt: 1_798_360_000, dueAt: 1_798_363_120 }

/** Reads the bars back the way a scanner does: start, each sign, the check sum, stop. */
function read(widths: number[]) {
  const table = new Map(Array.from({ length: 95 }, (_, v) => [code128(String.fromCharCode(v + 32)).slice(6, 12).join(''), v]))
  expect(table.size).toBe(95)
  const signs = Array.from({ length: (widths.length - 7) / 6 }, (_, i) => widths.slice(i * 6, i * 6 + 6))
  for (const s of signs) expect(s.reduce((a, b) => a + b)).toBe(11)
  expect(signs[0].join('')).toBe('211214')
  const values = signs.slice(1, -1).map((s) => table.get(s.join(''))!)
  const sum = (104 + values.reduce((a, v, i) => a + v * (i + 1), 0)) % 103
  if (sum < 95) expect(table.get(signs.at(-1)!.join(''))).toBe(sum)
  return values.map((v) => String.fromCharCode(v + 32)).join('')
}

it('prints bars that read back as the flight', () => {
  const { code } = facts(ticket)
  expect(code).toMatch(/^KUMOJI KJ512 HNDCTS 12A [A-Z2-9]{6}$/)
  expect(read(code128(code))).toBe(code)
})

it('prints what was booked, in order of time, and the same every time', () => {
  const x = facts(ticket)
  expect(x).toEqual(facts({ ...ticket }))
  expect([x.seat, x.group, x.gate]).toEqual(['12A', '3', expect.stringMatching(/^K([1-9]|[1-3]\d|4[0-8])$/)])
  const clock = (s: number) => new Date(s * 1000).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
  expect([x.boarding, x.leaves, x.due]).toEqual([clock(1_798_360_000), clock(1_798_360_120), clock(1_798_363_120)])
  expect(facts({ ...ticket, passenger: 'Yamada Hanako' }).name).toBe('YAMADA HANAKO')
})

it('reads sensibly for a flight older than the printed pass', () => {
  const x = facts({ ...ticket, issuedAt: 0, dueAt: 0, departedAt: 1_798_360_000, endedAt: 1_798_363_000 })
  expect(x.leaves).toBe(new Date(1_798_360_000_000).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }))
})

it('tears roughly across the ties, cleanly along the cuts, and the same way for the same pass', () => {
  expect(TIES).toBe(TEETH)
  const a = edge('abc'), b = edge('abc'), other = edge('xyz')
  let most = 0, differs = false
  for (let y = 0; y <= H; y += 0.05) { expect(a(y)).toBe(b(y)); most = Math.max(most, Math.abs(a(y))); differs ||= a(y) !== other(y) }
  expect(most).toBeGreaterThan(0.2); expect(most).toBeLessThan(0.8); expect(differs).toBe(true)
  expect(a(0)).toBe(0)
})
