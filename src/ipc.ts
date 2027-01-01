import { invoke } from '@tauri-apps/api/core'
import type { Tile } from './flight/tiles'

export interface Airport { iata: string; name: string; city: string; cityJa: string; country: string; lat: number; lon: number }
export interface Plan {
  origin: Airport; dest: Airport; distanceKm: number; focusMs: number; roundMs: number; breakMs: number
  task: string; category: string; aircraft: string
}
export type Phase = 'boarding' | 'takeoff' | 'cruise' | 'break' | 'landing' | 'completed' | 'cancelled'
export interface Session {
  id: string; flightNo: string; seat: string; plan: Plan; departedAt: number | null
  /** As printed on the pass; 0 when it is older than that. */
  passenger: string; issuedAt: number; dueAt: number
  phase: Phase; focusMs: number; phaseLeftMs: number; running: boolean
  paused: 'user' | 'sleep' | 'restart' | null; guarded: boolean
  /** Focus time at which each leg of the flight ends; see flight/path.ts. */
  legs: number[]
}
export interface Flight {
  id: string; flightNo: string; seat: string; origin: Airport; dest: Airport; distanceKm: number; flownKm: number
  task: string; category: string; aircraft: string; plannedMs: number; focusMs: number; completed: boolean
  departedAt: number; endedAt: number; miles: number
  passenger: string; issuedAt: number; dueAt: number
}
export interface Arrival { flight: Flight; tierBefore: string; tier: string; unlocked: string[] }
export interface Snapshot { session: Session | null; arrival: Arrival | null }
export interface Settings {
  theme: string; lang: string; home: string; passenger: string; focusMin: number; roundMin: number; breakMin: number; showElapsed: boolean
  volume: number; muted: boolean; effects: boolean; mix: number[]; notify: boolean; quality: 'auto' | 'eco' | 'balanced' | 'cinematic'; fps: number
  flightSounds: boolean; paper: boolean; ceremony: boolean; calm: boolean; announce: boolean; view: string; earth: 'offline' | 'online'; cacheMb: number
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
  /** The window asked for; empty leaves it to chance. */
  side: '' | 'left' | 'right'
  passenger: string
}
export interface Runway { ends: [string, string]; heading: number; length: number; width: number; elevation: number; lat: number; lon: number }
export interface TilesInfo { bytes: number; received: number; done: number; of: number; away: boolean }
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
  /** Leaves out the rest of the departure or the arrival. The clock is not touched. */
  skip: () => invoke<Snapshot>('skip'),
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
  asset: (name: string) => invoke<ArrayBuffer>('asset', { name }),
  runway: (iata: string) => invoke<Runway | null>('runway', { iata }),
  /** A map tile: empty when there is none, an error when it cannot be had now. */
  tile: (tile: Tile) => invoke<ArrayBuffer>('tile', { tile }),
  tilesInfo: () => invoke<TilesInfo>('tiles_info'),
  tilesClear: () => invoke<TilesInfo>('tiles_clear'),
  tilesEstimate: (tiles: Tile[]) => invoke<{ tiles: number; bytes: number }>('tiles_estimate', { tiles }),
  /** Opens a data provider's own page in the browser. */
  credit: (name: string) => invoke<void>('credit', { name }),
  /** Fetches a route ahead of the flight; an empty list stops it. */
  tilesPreload: (tiles: Tile[]) => invoke<void>('tiles_preload', { tiles }),
  /** The terminal is heard while the boarding pass is up. */
  gate: (on: boolean) => invoke<void>('gate', { on }),
  /** Paper giving way, one call per frame in which teeth broke. */
  rip: (teeth: number, off: boolean) => invoke<void>('rip', { teeth, off }),
  /** The desk prints a pass. */
  issue: () => invoke<void>('issue'),
  /** Asks where to keep a picture; false when that was called off. */
  savePicture: (name: string, png: Uint8Array) => invoke<boolean>('save_picture', png, { headers: { name } }),
  mini: (on: boolean) => invoke<void>('set_mini', { on }),
  chrome: (rgb: number, theme: string) => invoke<void>('chrome', { rgb, theme }),
}
