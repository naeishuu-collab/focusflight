import { listen } from '@tauri-apps/api/event'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { api, type Airport, type Session, type Settings, type Snapshot } from './ipc'

export type Screen = 'home' | 'book' | 'passport' | 'settings' | 'flight'
export type Tab = 'stamps' | 'log' | 'stats' | 'member'
/** How the traveller likes the view on this flight. It lasts from the gate to the arrival. */
export interface Look { side: 'left' | 'right'; hour: string; weather: string; lamp: string }

interface State {
  settings: Settings
  home: Airport
  session: Session | null
  arrival: Snapshot['arrival']
  /** performance.now() when `session` was read, to run the display forward. */
  at: number
  screen: Screen
  mini: boolean
  notice: string
  /** Destination handed from Home to the booking screen. */
  dest: Airport | null
  /** The open page of the passport. */
  tab: Tab
  look: Look
  /** Nothing but the view. */
  bare: boolean
}

const FRESH: Look = { side: 'right', hour: 'auto', weather: 'auto', lamp: 'auto' }

let state: State | null = null
const listeners = new Set<() => void>()

export function set(patch: Partial<State>) {
  state = { ...state!, ...patch }
  listeners.forEach((f) => f())
}
export const get = () => state!

export function useStore<T>(pick: (s: State) => T): T {
  return useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => pick(state!))
}

export function apply({ session, arrival }: Snapshot) {
  const was = state!
  const patch: Partial<State> = { session, arrival, at: performance.now() }
  // Row letters run from A at the left window to K at the right one.
  if (session && session.id !== was.session?.id) Object.assign(patch, { look: { ...FRESH, side: session.seat.endsWith('A') ? 'left' : 'right' }, bare: false })
  // A flight that begins, lands or is recovered takes over the window.
  if ((session && session.id !== was.session?.id) || (arrival && !was.arrival)) patch.screen = 'flight'
  else if (!session && !arrival && was.screen === 'flight') patch.screen = 'home'
  set(patch)
}

/** Runs a command that answers with a snapshot, and shows it. */
export const run = (command: Promise<Snapshot>) => command.then(apply, fail)

export const fail = (e: unknown) => {
  console.error(e)
  set({ notice: t('処理できませんでした。もう一度お試しください。', 'That did not work. Please try again.') })
}

export async function start() {
  const { snapshot, ...rest } = await api.boot()
  state = { ...rest, session: null, arrival: null, at: 0, screen: 'home', notice: '', dest: null, tab: 'stamps', look: FRESH, bare: false }
  apply(snapshot)
  listen<Snapshot>('session', (e) => apply(e.payload))
  listen<string>('blocked', (e) => set({ notice: t(`${e.payload} は着陸まで開けません。`, `${e.payload} is off limits until you land.`) }))
  listen('mini', () => setMini(true))
  if (rest.mini) setMini(true) // asked for from the tray while no window was open
  document.addEventListener('visibilitychange', () => { if (!document.hidden) run(api.snapshot()) })
}

let saving = 0
/** Shows the change at once and writes it when the user stops moving. */
export function save(patch: Partial<Settings>) {
  set({ settings: { ...get().settings, ...patch } })
  clearTimeout(saving)
  saving = window.setTimeout(() => api.save(get().settings).then((settings) => set({ settings }), fail), 250)
}

export async function setMini(mini: boolean) {
  set({ mini })
  await api.mini(mini).catch(fail)
}

/** Both languages side by side, so neither can be forgotten. */
export function t(ja: string, en: string) {
  return state?.settings.lang === 'en' ? en : ja
}

export interface Clock { focusMs: number; leftMs: number; phaseLeftMs: number; progress: number }

/** Rust owns the time. This only carries its last answer forward for display. */
export function clock(s: Session, at: number, now = performance.now()): Clock {
  const dt = s.running ? Math.max(0, now - at) : 0
  const total = s.plan.focusMs
  const focusMs = Math.min(total, s.focusMs + (s.phase === 'break' ? 0 : dt))
  return { focusMs, leftMs: total - focusMs, phaseLeftMs: Math.max(0, s.phaseLeftMs - dt), progress: focusMs / total }
}

/** Re-renders once a second while the flight runs and the window is visible. */
export function useClock(): Clock | null {
  const session = useStore((s) => s.session)
  const at = useStore((s) => s.at)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!session?.running) return
    let id = 0
    const next = () => {
      const c = clock(session, at)
      const ms = session.phase === 'break' ? c.phaseLeftMs : c.leftMs
      // Wake just after the displayed second changes.
      id = window.setTimeout(() => { if (!document.hidden) tick((n) => n + 1); next() }, (ms % 1000) + 15)
    }
    next()
    return () => clearTimeout(id)
  }, [session, at])
  return session && clock(session, at)
}
