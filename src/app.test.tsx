import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Airport, Session, Snapshot } from './ipc'

const ap = (iata: string, city: string, cityJa: string, country = 'JP'): Airport => ({ iata, name: `${city} Airport`, city, cityJa, country, lat: 35, lon: 139 })
const HND = ap('HND', 'Tokyo', '東京 羽田'), CTS = ap('CTS', 'Sapporo', '札幌 新千歳')
const settings = {
  theme: 'system', lang: 'ja', home: 'HND', passenger: '', focusMin: 25, roundMin: 25, breakMin: 5, showElapsed: false, volume: 0.5, muted: false, effects: true,
  mix: [0.7, 0.3, 0, 0, 0], notify: true, quality: 'auto', fps: 30, autostart: false, block: { enabled: false, allowOnly: false, apps: [], sites: [] },
  flightSounds: true, paper: true, ceremony: true, calm: false, announce: true, view: 'window', earth: 'offline', cacheMb: 512,
}
const flying = (patch: Partial<Session> = {}): Session => ({
  id: 'a', flightNo: 'KJ101', seat: '12A', passenger: '', issuedAt: 1, dueAt: 2, departedAt: 1, phase: 'cruise', focusMs: 600_000, phaseLeftMs: 800_000, running: true, paused: null, guarded: false,
  legs: [25, 70, 102, 116, 356, 1111, 1351, 1426, 1460, 1500].map((s) => s * 1000),
  plan: { origin: HND, dest: CTS, distanceKm: 820, focusMs: 1_500_000, roundMs: 0, breakMs: 0, task: '復習', category: 'study', aircraft: 'kamome' }, ...patch,
})
const totals = { flights: 0, completed: 0, focusMs: 0, flownKm: 0, miles: 0, cities: 0, countries: 0, longestMs: 0, bestStreak: 0, streak: 0 }
const calls: [string, any][] = []
let current: Snapshot
let mini = false
const tiles = { bytes: 0, received: 0, done: 0, of: 0, away: false }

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
      case 'set_mini': case 'chrome': case 'rip': case 'gate': case 'tiles_preload': case 'credit': return null
      case 'tiles_info': case 'tiles_clear': return tiles
      case 'tiles_estimate': return { tiles: 900, bytes: 40 << 20 }
      case 'runway': return null
      default: return current
    }
  },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('./Globe', () => ({ Globe: ({ label }: { label: string }) => <div role="img" aria-label={label} />, giveBack: () => {}, readout: async () => null }))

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
  tiles.bytes = 0
  Object.assign(settings, { earth: 'offline', lang: 'ja', view: 'window' })
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any
  HTMLCanvasElement.prototype.getContext = (() => null) as any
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
  fireEvent.click(screen.getByRole('radio', { name: '左' }))
  fireEvent.click(issue)
  await waitFor(() => expect(calls.find((c) => c[0] === 'book')?.[1].booking).toEqual({
    origin: 'HND', dest: 'CTS', focusMin: 50, roundMin: 25, breakMin: 5, task: '線形代数', category: 'code', aircraft: 'kamome', side: 'left', passenger: '',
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
  fireEvent.click(screen.getByRole('button', { name: 'パスポート' }))
  await screen.findByRole('heading', { level: 1, name: 'まだ、まっさらです。' })
  for (const [tab, seen] of [['搭乗券', '搭乗券'], ['集中の記録', '0分'], ['会員', '会員']]) {
    fireEvent.click(screen.getByRole('radio', { name: tab }))
    await screen.findByRole('heading', { level: 1, name: seen })
  }
  fireEvent.click(screen.getByRole('button', { name: '設定' }))
  await screen.findByRole('heading', { level: 1, name: '設定' })
  fireEvent.click(screen.getByRole('radio', { name: 'English' }))
  await screen.findByRole('heading', { level: 1, name: 'Settings' })
  expect(store.t('窓', 'Window')).toBe('Window')
})

const boarding = () => flying({ phase: 'boarding', focusMs: 0, departedAt: null, running: false })
const times = (cmd: string) => calls.filter((c) => c[0] === cmd).length

it('departs once when the stub is torn by the button, however often it is asked', async () => {
  await open({ session: boarding(), arrival: null })
  const button = screen.getByRole('button', { name: '半券を切って搭乗する' })
  fireEvent.click(button)
  fireEvent.click(button)
  fireEvent.keyDown(screen.getByRole('slider', { name: /半券/ }), { key: 'Enter' })
  expect(times('depart')).toBe(0) // not before the paper is off
  await waitFor(() => expect(times('depart')).toBe(1), { timeout: 4000 })
  await new Promise((r) => setTimeout(r, 300))
  expect(times('depart')).toBe(1)
  expect(calls.some((c) => c[0] === 'rip')).toBe(true)
})

it('hands the buttons back when the tear is called off', async () => {
  await open({ session: boarding(), arrival: null })
  const button = screen.getByRole<HTMLButtonElement>('button', { name: '半券を切って搭乗する' })
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  fireEvent(window, new Event('blur')) // Alt+Tab
  await waitFor(() => expect(button.disabled).toBe(false))
  await new Promise((r) => setTimeout(r, 900))
  expect(times('depart')).toBe(0)
  fireEvent.click(button)
  await waitFor(() => expect(times('depart')).toBe(1), { timeout: 4000 })
})

it('does not depart when the stub is only touched, and cancels the flight when asked', async () => {
  await open({ session: boarding(), arrival: null })
  const stub = screen.getByRole('slider', { name: /半券/ })
  fireEvent.pointerDown(stub, { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 5, clientY: 5 })
  fireEvent.pointerUp(stub, { pointerId: 1, isPrimary: true })
  await new Promise((r) => setTimeout(r, 200))
  expect(times('depart')).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: 'この便を取り消す' }))
  await waitFor(() => expect(times('end_flight')).toBe(1))
})

it('fetches nothing until the user agrees, then shows the size before fetching a route', async () => {
  await open({ session: boarding(), arrival: null })
  fireEvent.click(await screen.findByRole('button', { name: '実際の衛星画像と地形で飛ぶ' }))
  expect(screen.getByRole('dialog').textContent).toContain('IPアドレス')
  expect(times('tiles_estimate') + times('tiles_preload')).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: '取得する' }))
  const fetch = await screen.findByRole('button', { name: 'この路線の景色を先に取得（約40 MB）' })
  expect(times('tiles_preload')).toBe(0)
  fireEvent.click(fetch)
  expect(calls.find((c) => c[0] === 'tiles_preload')![1].tiles.length).toBeGreaterThan(500)
})

it('names the data providers in flight only when their pictures may be shown', async () => {
  await open({ session: flying(), arrival: null })
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByRole('button', { name: /© EOX/ })).toBeNull()
  cleanup()
  tiles.bytes = 9 << 20 // stored from an earlier flight, now offline
  await open({ session: flying(), arrival: null })
  fireEvent.click(await screen.findByRole('button', { name: /© EOX/ }))
  expect(screen.getByRole('dialog').textContent).toContain('Contains modified Copernicus Sentinel data 2016 & 2017')
})

it('skips the show and changes the view without touching the clock', async () => {
  await open({ session: flying({ phase: 'takeoff', focusMs: 30_000 }), arrival: null })
  fireEvent.click(screen.getByRole('button', { name: '離陸の演出をスキップ' }))
  await waitFor(() => expect(times('skip')).toBe(1))
  fireEvent.keyDown(document.body, { key: '5' })
  await waitFor(() => expect(calls.some((c) => c[0] === 'save_settings' && c[1].settings.view === 'globe')).toBe(true))
  expect(screen.getByRole('timer').textContent).toBe('24:30')
  expect(times('pause') + times('resume') + times('end_flight')).toBe(0)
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
