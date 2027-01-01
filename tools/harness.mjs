// Drives the page in a headless Edge with a stand-in for Rust, so scenes can be
// looked at without putting a window on the user's screen. The stand-in keeps
// time like session.rs, but `at(ms)` can jump anywhere in a flight.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from './drive.mjs'

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

export const AIRPORTS = {
  NRT: { iata: 'NRT', name: 'Narita', city: 'Tokyo', cityJa: '東京 成田', country: 'JP', lat: 35.7686, lon: 140.3886 },
  KIX: { iata: 'KIX', name: 'Kansai', city: 'Osaka', cityJa: '大阪 関西', country: 'JP', lat: 34.4273, lon: 135.244 },
  LHR: { iata: 'LHR', name: 'Heathrow', city: 'London', cityJa: 'ロンドン ヒースロー', country: 'GB', lat: 51.4706, lon: -0.4619 },
  ZRH: { iata: 'ZRH', name: 'Zurich', city: 'Zurich', cityJa: 'チューリッヒ', country: 'CH', lat: 47.4647, lon: 8.5492 },
  MXP: { iata: 'MXP', name: 'Malpensa', city: 'Milan', cityJa: 'ミラノ', country: 'IT', lat: 45.6306, lon: 8.7281 },
  HND: { iata: 'HND', name: 'Tokyo Haneda', city: 'Tokyo', cityJa: '東京 羽田', country: 'JP', lat: 35.5523, lon: 139.78 },
  CTS: { iata: 'CTS', name: 'New Chitose', city: 'Sapporo', cityJa: '札幌 新千歳', country: 'JP', lat: 42.7752, lon: 141.6923 },
  // For a date line that lies on land.
  PWE: { iata: 'PWE', name: 'Pevek', city: 'Pevek', cityJa: 'ペヴェク', country: 'RU', lat: 69.7833, lon: 170.597 },
  PVS: { iata: 'PVS', name: 'Provideniya', city: 'Provideniya', cityJa: 'プロヴィデニヤ', country: 'RU', lat: 64.3781, lon: -173.243 },
  HNL: { iata: 'HNL', name: 'Daniel K Inouye', city: 'Honolulu', cityJa: 'ホノルル', country: 'US', lat: 21.3206, lon: -157.9242 },
}

/** The same sums as src-tauri/src/legs.rs. */
export function legs(minutes) {
  const s = minutes * 60, k = Math.max(0, Math.min(1, (s - 60) / 1440)), fit = Math.min(1, s / 60)
  const short = [2, 3, 7, 4, 7, 0, 6, 7, 6, 4], full = [25, 45, 32, 14, 240, 0, 240, 75, 34, 40]
  const len = short.map((v, i) => Math.floor((v + (full[i] - v) * k) * fit * 1000)), out = Array(10)
  let at = 0
  for (let i = 0; i < 5; i++) out[i] = at += len[i]
  at = s * 1000
  for (let i = 9; i > 5; i--) { out[i] = at; at -= len[i] }
  out[5] = at
  return out
}

// Real tiles for the page, kept in the temp folder so a scene is fetched once. The addresses are those of src-tauri/src/tiles.rs.
let map = null
async function tileFrom(kind, z, x, y) {
  const at = join(tmpdir(), 'ff-tiles'), f = join(at, `${kind}-${z}-${x}-${y}`)
  if (existsSync(f)) return readFileSync(f)
  const lon = ((x + 0.5) / 2 ** z) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z))) * 180) / Math.PI
  const japan = lat > 24 && lat < 45.7 && lon > 122.8 && lon < 146 && !(lon < 129 && lat > 34) && !(lon < 139 && lat > 38.5)
  if (kind === 'map') map ??= (await (await fetch('https://tiles.openfreemap.org/planet')).json()).tiles[0]
  const url = kind === 'photo' ? (z >= 14 && japan ? `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg` : z <= 8 ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/${z}/${y}/${x}.jpg` : z <= 14 ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/${z}/${y}/${x}.jpg` : null)
    : kind === 'height' ? `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`
    : kind === 'night' ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png`
    : map.replace('{z}', z).replace('{x}', x).replace('{y}', y)
  const r = url && await fetch(url)
  if (r && !r.ok && r.status !== 404) throw new Error(`${r.status} ${url}`)
  const b = r?.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0)
  mkdirSync(at, { recursive: true }); writeFileSync(f, b)
  return b
}

function backend(options) {
  const { airports, minutes, from, to, settings: extra, aircraft } = options
  const settings = {
    theme: 'system', lang: 'ja', home: 'HND', passenger: '山田 花子', focusMin: 25, roundMin: 25, breakMin: 5, showElapsed: false, volume: 0.5, muted: false, effects: true,
    mix: [0.7, 0.3, 0, 0, 0], notify: true, quality: 'auto', fps: 30, autostart: false, block: { enabled: false, allowOnly: false, apps: [], sites: [] },
    flightSounds: true, paper: true, ceremony: true, calm: false, announce: true, view: 'window', earth: 'offline', cacheMb: 512,
    ...extra,
  }
  const plan = { origin: airports[from], dest: airports[to], distanceKm: 820, focusMs: minutes * 60000, roundMs: 0, breakMs: 0, task: '線形代数 第3章', category: 'study', aircraft }
  const me = (window.__me = { issued: options.fresh ? Math.floor(Date.now() / 1000) : 1798359900, calls: [], phase: 'boarding', bank: 0, since: null, arrival: null, legs: null, listeners: {} })
  const focus = () => Math.min(plan.focusMs, me.bank + (me.since === null ? 0 : performance.now() - me.since))
  const view = () => {
    if (me.phase === 'none') return { session: null, arrival: me.arrival }
    const f = focus()
    return { arrival: null, session: { id: 'harness', flightNo: 'KJ512', seat: '12A', passenger: settings.passenger, issuedAt: me.issued, dueAt: me.issued + 120 + plan.focusMs / 1000, departedAt: me.phase === 'boarding' ? null : Math.floor(Date.now() / 1000), plan, phase: me.phase, focusMs: f, phaseLeftMs: plan.focusMs - f, running: me.since !== null, paused: me.phase !== 'boarding' && me.since === null ? 'user' : null, guarded: false, legs: me.legs ?? options.legs } }
  }
  me.push = () => (me.listeners.session ?? []).forEach((id) => window['_' + id]?.({ event: 'session', id: 0, payload: view() }))
  /** Puts the flight at `ms` of focus and holds it there, or lets it run. */
  me.at = (ms, run = false) => { me.phase = 'cruise'; me.bank = ms; me.since = run ? performance.now() : null; me.push() }
  const flight = { id: 'harness', flightNo: 'KJ512', seat: '12A', passenger: settings.passenger, issuedAt: 1798359900, dueAt: 1798361520, origin: plan.origin, dest: plan.dest, distanceKm: 820, flownKm: 820, task: plan.task, category: 'study', aircraft, plannedMs: plan.focusMs, focusMs: plan.focusMs, completed: true, departedAt: 1798360000, endedAt: 1798361500, miles: 300 }
  me.land = () => { me.phase = 'none'; me.arrival = { flight, tierBefore: 'stratus', tier: 'altocumulus', unlocked: ['first'] }; me.push() }
  const flown = ['CTS', 'KIX', 'HNL', 'LHR', 'ZRH', 'CTS'].map((d, i) => ({ ...flight, id: `f${i}`, dest: airports[d], endedAt: 1798361500 - i * 4e5 }))
  const totals = { flights: 12, completed: 11, focusMs: 36e6, flownKm: 42000, miles: 5200, cities: 6, countries: 4, longestMs: 72e5, bestStreak: 4, streak: 2 }
  const file = (path) => fetch('/src-tauri/assets/' + path).then((r) => { if (!r.ok) throw new Error(path); return r.arrayBuffer() })
  const answer = {
    boot: () => ({ settings, home: airports.HND, mini: false, snapshot: options.start === 'home' ? { session: null, arrival: null } : view() }),
    snapshot: view, dismiss: () => ((me.arrival = null), view()),
    depart: () => { if (me.phase === 'boarding') { me.phase = 'takeoff'; me.since = performance.now() } return view() },
    pause: () => { me.bank = focus(); me.since = null; return view() },
    resume: () => { me.since = performance.now(); return view() },
    skip: () => { const e = [...(me.legs ?? options.legs)], c = plan.focusMs; me.legs = focus() < c / 2 ? e.map((x, i) => (i < 5 ? 0 : x)) : e.map((x, i) => (i < 5 ? x : c)); return view() },
    end_flight: () => { me.phase = 'none'; return view() },
    book: () => { me.phase = 'boarding'; return view() },
    search_airports: () => Object.values(airports), destinations: () => Object.values(airports).filter((a) => a.iata !== 'HND'), route: () => [820, 89], recent_tasks: () => [],
    flights: () => flown, member: () => ({ totals, tier: 'altocumulus', tiers: [['stratus', 0], ['altocumulus', 3000], ['cirrus', 15000], ['noctilucent', 50000]], achievements: [['first', 1, 1, 1798360000]], cities: ['CTS', 'KIX', 'HNL', 'LHR', 'ZRH'].map((c, i) => [airports[c], 5 - i]), since: 1798000000 }),
    stats: () => ({ todayMs: 3e6, weekMs: 9e6, monthMs: 3e7, yearMs: 3e7, buckets: [3e6, 0, 5e6, 2e6, 4e6, 0, 1e6], categories: [['study', 2e7]], tasks: [['線形代数', 2e7]], totals }),
    save_settings: (a) => a.settings, running_apps: () => [],
    runway: (a) => options.runways?.[a.iata] ?? null,
    async texture({ name, skip }) {
      const all = await file(`earth-${name}.bc1`)
      let [w, h] = new Uint32Array(all, 0, 2), from = 8
      for (let i = 0; i < skip; i++) { from += (w * h) / 2; w /= 2; h /= 2 }
      const out = new Uint8Array(8 + all.byteLength - from)
      new Uint32Array(out.buffer, 0, 2).set([w, h])
      out.set(new Uint8Array(all, from), 8)
      return out.buffer
    },
    asset: ({ name }) => file(name),
    tile: async ({ tile }) => { if (settings.earth !== 'online') throw 'offline'; const r = await fetch(`http://localhost:${options.tilePort}/${tile.join('/')}`); if (!r.ok) throw 'away'; return r.arrayBuffer() },
    tiles_info: () => ({ bytes: settings.earth === 'online' ? 187e6 : 0, received: 0, done: 0, of: 0, away: false }), tiles_clear: () => ({ bytes: 0, received: 0, done: 0, of: 0, away: false }), tiles_estimate: ({ tiles }) => ({ tiles: tiles.length, bytes: tiles.length * 30000 }), tiles_preload: () => null,
  }
  let n = 0
  window.__TAURI_INTERNALS__ = {
    transformCallback: (f) => { const id = ++n; window['_' + id] = f; return id },
    invoke: async (cmd, args) => {
      me.calls.push([cmd, args])
      if (cmd === 'plugin:event|listen') { (me.listeners[args.event] ??= []).push(args.handler); return ++n }
      return cmd in answer ? answer[cmd](args ?? {}) : null
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

/** What the stand-in starts from. */
function flight(rest = {}) {
  return { airports: AIRPORTS, minutes: 25, from: 'HND', to: 'CTS', aircraft: 'kamome', settings: {}, legs: legs(rest.minutes ?? 25), runways: Object.fromEntries(readFileSync(new URL('../src-tauri/assets/runways.tsv', import.meta.url), 'utf8').split('\n').map((l) => l.split('\t')).filter((l) => l[0] in AIRPORTS).map(([i, a, b, ...n]) => { const [heading, length, width, elevation, lat, lon] = n.map(Number); return [i, { ends: [a, b], heading, length, width, elevation, lat, lon }] })), ...rest }
}

/** The stand-in as a script, for a browser that is not driven from here. */
export const standIn = (rest) => `(${backend})(${JSON.stringify(flight(rest))})`

export async function openPage({ width = 1240, height = 800, scale = 1, port = 9444, url = 'http://localhost:5173', dark = false, reduce = false, ...rest } = {}) {
  const options = { ...flight(rest), tilePort: port + 1000 }
  const tiles = createServer((q, s) => { const [k, ...n] = q.url.slice(1).split('/'); tileFrom(k, ...n.map(Number)).then((b) => { s.writeHead(200, { 'access-control-allow-origin': '*' }); s.end(b) }, () => { s.writeHead(502, { 'access-control-allow-origin': '*' }); s.end() }) }).listen(options.tilePort)
  const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ff-'))}`, '--no-first-run', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars', '--mute-audio', 'about:blank'], { stdio: 'ignore' })
  const page = await connect(port)
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${backend})(${JSON.stringify(options)})` })
  await page.send('Page.navigate', { url })
  await page.until(`document.querySelector('#root')?.children.length`, 20_000)
  page.mouse = (type, x, y, more = {}) => page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !more.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...more })
  /** A real press, a drag along the points, and a release. */
  page.drag = async (points, { release = true, wait = 16 } = {}) => {
    await page.mouse('mouseMoved', ...points[0])
    await page.mouse('mousePressed', ...points[0], { buttons: 1 })
    for (const p of points.slice(1)) { await page.mouse('mouseMoved', ...p, { buttons: 1 }); await page.sleep(wait) }
    if (release) await page.mouse('mouseReleased', ...points.at(-1))
  }
  page.box = (css) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })()`)
  page.quit = () => { page.close(); edge.kill(); tiles.closeAllConnections(); tiles.close() }
  return page
}
