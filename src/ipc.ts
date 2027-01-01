import { invoke } from '@tauri-apps/api/core'

export interface Airport { iata: string; name: string; city: string; cityJa: string; country: string; lat: number; lon: number }
export interface Plan {
  origin: Airport; dest: Airport; distanceKm: number; focusMs: number; roundMs: number; breakMs: number
  task: string; category: string; aircraft: string
}
export type Phase = 'boarding' | 'takeoff' | 'cruise' | 'break' | 'landing' | 'completed' | 'cancelled'
export interface Session {
  id: string; flightNo: string; seat: string; plan: Plan; departedAt: number | null
  phase: Phase; focusMs: number; phaseLeftMs: number; running: boolean
  paused: 'user' | 'sleep' | 'restart' | null; guarded: boolean
}
export interface Flight {
  id: string; flightNo: string; seat: string; origin: Airport; dest: Airport; distanceKm: number; flownKm: number
  task: string; category: string; aircraft: string; plannedMs: number; focusMs: number; completed: boolean
  departedAt: number; endedAt: number; miles: number
}
export interface Arrival { flight: Flight; tierBefore: string; tier: string; unlocked: string[] }
export interface Snapshot { session: Session | null; arrival: Arrival | null }
export interface Settings {
  theme: string; lang: string; home: string; focusMin: number; roundMin: number; breakMin: number; showElapsed: boolean
  volume: number; muted: boolean; effects: boolean; mix: number[]; notify: boolean; quality: string; fps: number
  autostart: boolean; block: { enabled: boolean; allowOnly: boolean; apps: string[]; sites: string[] }
}
export interface Totals {
  flights: number; completed: number; focusMs: number; flownKm: number; miles: number; cities: number; countries: number
  longestMs: number; bestStreak: number; streak: number
}
export interface Stats {
  todayMs: number; weekMs: number; monthMs: number; yearMs: number; buckets: number[]
  categories: [string, number][]; tasks: [string, number][]; totals: Totals
}
export interface Member {
  totals: Totals; tier: string; tiers: [string, number][]; achievements: [string, number, number, number | null][]
  cities: [Airport, number][]; since: number | null
}
export interface Booking {
  origin: string; dest: string; focusMin: number; roundMin: number; breakMin: number
  task: string; category: string; aircraft: string
}
export interface Filter { text: string; category: string; from: string; to: string; limit: number }

export const api = {
  boot: () => invoke<{ settings: Settings; home: Airport; mini: boolean; snapshot: Snapshot }>('boot'),
  snapshot: () => invoke<Snapshot>('snapshot'),
  book: (booking: Booking) => invoke<Snapshot>('book', { booking }),
  depart: () => invoke<Snapshot>('depart'),
  pause: () => invoke<Snapshot>('pause'),
  resume: () => invoke<Snapshot>('resume'),
  end: () => invoke<Snapshot>('end_flight'),
  dismiss: () => invoke<Snapshot>('dismiss'),
  release: () => invoke<Snapshot>('release'),
  airports: (text: string) => invoke<Airport[]>('search_airports', { text }),
  destinations: (origin: string, minutes: number) => invoke<Airport[]>('destinations', { origin, minutes }),
  route: (a: Airport, b: Airport) => invoke<[number, number]>('route', { origin: [a.lat, a.lon], dest: [b.lat, b.lon] }),
  flights: (filter: Partial<Filter>) => invoke<Flight[]>('flights', { filter }),
  tasks: () => invoke<string[]>('recent_tasks'),
  stats: (range: string) => invoke<Stats>('stats', { range }),
  member: () => invoke<Member>('member'),
  save: (settings: Settings) => invoke<Settings>('save_settings', { settings }),
  apps: () => invoke<string[]>('running_apps'),
  backup: () => invoke<string | null>('backup'),
  restore: () => invoke<Settings | null>('restore'),
  texture: (name: string, skip: number) => invoke<ArrayBuffer>('texture', { name, skip }),
  mini: (on: boolean) => invoke<void>('set_mini', { on }),
  chrome: (rgb: number, theme: string) => invoke<void>('chrome', { rgb, theme }),
}
