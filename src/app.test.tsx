import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Airport, Session, Snapshot } from './ipc'

const ap = (iata: string, city: string, cityJa: string, country = 'JP'): Airport => ({ iata, name: `${city} Airport`, city, cityJa, country, lat: 35, lon: 139 })
const HND = ap('HND', 'Tokyo', '東京 羽田'), CTS = ap('CTS', 'Sapporo', '札幌 新千歳')
const settings = {
  theme: 'system', lang: 'ja', home: 'HND', focusMin: 25, roundMin: 25, breakMin: 5, showElapsed: false, volume: 0.5, muted: false, effects: true,
  mix: [0.7, 0.3, 0, 0, 0], notify: true, quality: 'auto', fps: 30, autostart: false, block: { enabled: false, allowOnly: false, apps: [], sites: [] },
}
const flying = (patch: Partial<Session> = {}): Session => ({
  id: 'a', flightNo: 'KJ101', seat: '12A', departedAt: 1, phase: 'cruise', focusMs: 600_000, phaseLeftMs: 800_000, running: true, paused: null, guarded: false,
  plan: { origin: HND, dest: CTS, distanceKm: 820, focusMs: 1_500_000, roundMs: 0, breakMs: 0, task: '復習', category: 'study', aircraft: 'kamome' }, ...patch,
})
const totals = { flights: 0, completed: 0, focusMs: 0, flownKm: 0, miles: 0, cities: 0, countries: 0, longestMs: 0, bestStreak: 0, streak: 0 }
const calls: [string, any][] = []
let current: Snapshot
let mini = false

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: any) => {
    calls.push([cmd, args])
    switch (cmd) {
      case 'boot': return { settings, home: HND, mini, snapshot: current }
      case 'search_airports': return args.text === 'zzz' ? [] : [CTS, HND]
      case 'destinations': return [CTS]
      case 'route': return [820, 89]
      case 'recent_tasks': return ['復習']
      case 'flights': return []
      case 'stats': return { todayMs: 0, weekMs: 0, monthMs: 0, yearMs: 0, buckets: Array(7).fill(0), categories: [], tasks: [], totals }
      case 'member': return { totals, tier: 'stratus', tiers: [['stratus', 0], ['altocumulus', 3000], ['cirrus', 15000], ['noctilucent', 50000]], achievements: [], cities: [], since: null }
      case 'save_settings': return args.settings
      case 'set_mini': case 'chrome': return null
      default: return current
    }
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('./Globe', () => ({ Globe: ({ label }: { label: string }) => <div role="img" aria-label={label} />, giveBack: () => {} }))

async function open(snapshot: Snapshot) {
  vi.resetModules()
  current = snapshot
  const store = await import('./store')
  await store.start()
  const { App } = await import('./App')
  render(<App />)
  return store
}

beforeEach(() => {
  calls.length = 0
  mini = false
  globalThis.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any
  Element.prototype.scrollTo = () => {}
  Element.prototype.scrollIntoView = () => {}
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
})
afterEach(cleanup)

it('books a flight with the keyboard and sends exactly what was chosen', async () => {
  await open({ session: null, arrival: null })
  fireEvent.click(screen.getByRole('button', { name: '予約' }))
  const issue = screen.getByRole<HTMLButtonElement>('button', { name: '搭乗券を発行する' })
  expect(issue.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '到着' }))
  const box = screen.getByRole('combobox', { name: '到着を検索' })
  fireEvent.change(box, { target: { value: 'さっぽろ' } })
  await screen.findByRole('option', { name: /CTS/ })
  fireEvent.keyDown(box, { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: '50分' }))
  fireEvent.click(screen.getByRole('switch'))
  fireEvent.change(screen.getByRole('combobox', { name: 'タスク' }), { target: { value: '線形代数' } })
  fireEvent.click(screen.getByRole('radio', { name: 'プログラミング' }))
  fireEvent.click(issue)
  await waitFor(() => expect(calls.find((c) => c[0] === 'book')?.[1].booking).toEqual({
    origin: 'HND', dest: 'CTS', focusMin: 50, roundMin: 25, breakMin: 5, task: '線形代数', category: 'code', aircraft: 'kamome',
  }))
})

it('explains an airport search with no match', async () => {
  await open({ session: null, arrival: null })
  fireEvent.click(screen.getByRole('button', { name: '予約' }))
  fireEvent.click(screen.getByRole('button', { name: '到着' }))
  fireEvent.change(screen.getByRole('combobox', { name: '到着を検索' }), { target: { value: 'zzz' } })
  await screen.findByText(/見つかりません/)
})

it('opens on a flight in progress, and Space pauses it', async () => {
  await open({ session: flying(), arrival: null })
  expect(screen.getByRole('timer').textContent).toBe('15:00')
  expect(screen.getByText('巡航中')).toBeTruthy()
  fireEvent.keyDown(document.body, { key: ' ' })
  await waitFor(() => expect(calls.some((c) => c[0] === 'pause')).toBe(true))
})

it('shrinks the window when the tray asked for the mini timer before it opened', async () => {
  mini = true
  await open({ session: flying(), arrival: null })
  expect(calls.find((c) => c[0] === 'set_mini')?.[1]).toEqual({ on: true })
})

it('says why a recovered flight is paused', async () => {
  await open({ session: flying({ running: false, paused: 'restart' }), arrival: null })
  expect(screen.getByText('アプリが閉じていた間は、集中時間に含めていません。')).toBeTruthy()
  expect(screen.getByRole('button', { name: '再開' })).toBeTruthy()
})

it('asks before ending a flight', async () => {
  await open({ session: flying(), arrival: null })
  fireEvent.click(screen.getByRole('button', { name: 'フライトを終える' }))
  expect(screen.getByRole('dialog', { name: 'ここで着陸しますか' })).toBeTruthy()
  expect(calls.some((c) => c[0] === 'end_flight')).toBe(false)
})

it('visits every screen, and switches language at once', async () => {
  const store = await open({ session: null, arrival: null })
  for (const [tab, seen] of [['搭乗記録', '搭乗記録'], ['統計', '0分'], ['会員', '会員'], ['設定', '設定']]) {
    fireEvent.click(screen.getByRole('button', { name: tab }))
    await screen.findByRole('heading', { level: 1, name: seen })
  }
  fireEvent.click(screen.getByRole('radio', { name: 'English' }))
  await screen.findByRole('heading', { level: 1, name: 'Settings' })
  expect(store.t('窓', 'Window')).toBe('Window')
})

it('carries the clock forward only while focus is running', async () => {
  const { clock } = await import('./store')
  expect(clock(flying(), 1000, 61_000).focusMs).toBe(660_000)
  expect(clock(flying({ running: false }), 1000, 61_000).focusMs).toBe(600_000)
  const resting = clock(flying({ phase: 'break', phaseLeftMs: 300_000 }), 1000, 61_000)
  expect([resting.focusMs, resting.phaseLeftMs]).toEqual([600_000, 240_000])
  expect(clock(flying(), 0, 9e9).progress).toBe(1)
})

it('formats time without ever showing zero early', async () => {
  await open({ session: null, arrival: null })
  const { span, timer } = await import('./format')
  expect([timer(1), timer(59_001), timer(3_600_000), timer(0)]).toEqual(['0:01', '1:00', '1:00:00', '0:00'])
  expect([span(59_999), span(5_400_000), span(7_200_000)]).toEqual(['0分', '1時間30分', '2時間'])
})
