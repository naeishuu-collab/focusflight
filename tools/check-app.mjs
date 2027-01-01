// Drives the real app, off screen, muted and with its own data folder:
//   node tools/check-app.mjs <exe> <out folder> <part> [port]
// Parts: pass, tear, drags, cost-<eco|balanced|cinematic|globe|offline|60fps>, rest, lost,
// flight-<minutes>-<from>-<to>[-昼] (real time; films need ffmpeg)
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { connect, launch } from './drive.mjs'

const [exe, out, part, port = '9601'] = process.argv.slice(2)
const data = resolve(out, `data-${part}`)
mkdirSync(data, { recursive: true })
process.env.FOCUSFLIGHT_OFFSCREEN = '1'
if (part === 'lost') process.env.FOCUSFLIGHT_NO_LINE = '1'
const began = performance.now()
const app = launch(exe, { data, port: +port })
const ended = new Promise((r) => app.on('exit', r))
let page = await connect(+port, 20_000)
const say = (o) => console.log(JSON.stringify({ part, ...o }))
const call = (cmd, args = {}) => page.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`)
const session = async () => (await call('snapshot')).session
const measure = (label, seconds = 14) => JSON.parse(execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'tools/measure.ps1', '-Seconds', String(seconds), '-Label', label, '-Id', String(app.pid)], { encoding: 'utf8' }))
/** Counts the frames in which anything was drawn. */
const COUNT = `(() => { if (window.__drawn) return; window.__drawn = { n: 0, hot: false }; const P = WebGL2RenderingContext.prototype; for (const k of ['drawArrays', 'drawElements', 'drawElementsInstanced']) { const f = P[k]; P[k] = function (...a) { if (!__drawn.hot) { __drawn.hot = true; __drawn.n++; queueMicrotask(() => setTimeout(() => (__drawn.hot = false), 0)) } return f.apply(this, a) } } })()`
const fps = async (s = 5) => { const a = await page.eval('__drawn.n'); const t = performance.now(); await page.sleep(s * 1000); return +(((await page.eval('__drawn.n')) - a) / ((performance.now() - t) / 1000)).toFixed(1) }
// The window is looked up once, while it shows: once minimised, Windows names another as the main one.
let handle
const show = (state) => { handle ??= execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${app.pid}).MainWindowHandle`], { encoding: 'utf8' }).trim(); spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace U -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);'; [U.W]::ShowWindowAsync(${handle}, ${state})`]) }
const book = async (patch, from = 'HND', to = 'CTS', min = 25) => {
  const { settings } = await call('boot')
  await call('save_settings', { settings: { ...settings, lang: 'ja', muted: true, notify: false, ...patch } })
  await call('book', { booking: { origin: from, dest: to, focusMin: min, roundMin: 0, breakMin: 5, task: '検証', category: 'study', aircraft: 'kamome', passenger: '山田 花子' } })
  await page.eval('location.reload()').catch(() => {})
  await page.sleep(600)
  await page.until(`document.querySelector('.pass-stub canvas')`, 15_000)
}
const mouse = (type, [x, y], buttons = 1) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })

try {
  await page.until(`document.querySelector('nav, header')`, 15_000)
  const startMs = Math.round(performance.now() - began)
  // The page's own idea of its place can be stale, so Windows is asked.
  const places = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'tools/where.ps1', '-Id', String(app.pid)], { encoding: 'utf8' }).trim().split(/\r?\n/)
  assert.ok(places.every((p) => { const [l, , r] = p.split(' ').map(Number); return r < 0 || r - l < 60 }), `the window is in the user's sight; stopping: ${places}`)
  say({ startMs, hidden: await page.eval('document.hidden'), dpr: await page.eval('devicePixelRatio') })
  if (part === 'tear') {
    await book({ earth: 'offline', quality: 'balanced', view: 'window' })
    await page.sleep(2500)
    // Input that is not the test's own spoils the result, so keep what arrives.
    await page.eval(`(() => { window.__got = []; for (const k of ['keydown', 'click', 'pointerdown', 'pointerup', 'blur', 'focus']) addEventListener(k, (e) => __got.push([k, Math.round(e.timeStamp), e.key ?? e.target?.className ?? '', Math.round(e.clientX ?? 0), Math.round(e.clientY ?? 0)]), true) })()`)
    const b = await page.eval(`(() => { const r = document.querySelector('.pass-stub').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`), at = [b[0] + b[2] * 0.5, b[1] + b[3] * 0.4]
    const pull = async (dx, dy, n) => { for (let i = 1; i <= n; i++) { await mouse('mouseMoved', [at[0] + (dx * i) / n, at[1] + (dy * i) / n]); await page.sleep(16) } }
    await mouse('mousePressed', at); await pull(30, 80, 24)
    await page.shot(join(out, 'app-tearing.png'))
    await mouse('mouseReleased', [at[0] + 30, at[1] + 80], 0); await page.sleep(800)
    const early = (await session()).phase
    if (early !== 'boarding') say({ stub: b, got: await page.eval('__got') })
    assert.equal(early, 'boarding', 'let go early: still at the gate')
    await mouse('mousePressed', at); await pull(80, 260, 40); await mouse('mouseReleased', [at[0] + 80, at[1] + 260], 0)
    await page.until(`document.querySelector('[role=timer]')`, 4000); await page.sleep(1500)
    const a = await session()
    assert.ok(a.running && a.phase !== 'boarding', `departed: ${a.phase}`)
    await call('pause'); const p1 = await session(); await page.sleep(1500); const p2 = await session()
    assert.equal(p1.focusMs, p2.focusMs, 'a paused clock stands still')
    await call('resume'); await call('skip'); const s = await session()
    assert.ok(Math.abs(s.focusMs - p2.focusMs) < 500, 'skipping the show costs no time and gives none')
    for (const k of ['2', '3', '4', '5', '1']) { await page.key(k, `Digit${k}`, 48 + +k); await page.sleep(700) }
    const e = await session()
    assert.ok(Math.abs(e.focusMs - s.focusMs - 3500) < 1200, `time runs on while views change: ${e.focusMs - s.focusMs}`)
    // The page goes away and comes back.
    await page.eval('location.reload()').catch(() => {}); await page.sleep(1200)
    await page.until(`document.querySelector('[role=timer]')`, 8000)
    assert.equal((await session()).id, e.id)
    say({ ok: true, phase: e.phase })
  } else if (part === 'pass') {
    // Booked on the screen, printed, torn, flown for a minute, stamped and kept.
    const { settings } = await call('boot')
    await call('save_settings', { settings: { ...settings, lang: 'ja', muted: true, notify: false, earth: 'offline', quality: 'balanced', passenger: '山田 花子' } })
    await page.eval('location.reload()').catch(() => {}); await page.sleep(600)
    await page.until(`document.querySelector('.globe.ready')`, 20_000); await page.click('予約'); await page.sleep(1500)
    await page.eval(`document.querySelector('.near button').click()`); await page.sleep(500)
    await page.eval(`(() => { window.__log = []; const go = (n) => { const e = document.querySelector('.pass'); if (e) __log.push([n, new DOMMatrix(getComputedStyle(e).transform).f]); requestAnimationFrame(go) }; requestAnimationFrame(go) })()`)
    await page.click('搭乗券を発行する')
    await page.until(`document.querySelector('.tray')`, 5000)
    const mid = page.until(`__log.length && __log.at(-1)[1] > -190 && __log.at(-1)[1] < -40`, 8000).then(() => page.shot(join(out, 'pass-1-printing.png')))
    await mid; await page.until(`!document.querySelector('.tray').dataset.printing && !('printing' in document.querySelector('.tray').dataset)`, 8000); await page.sleep(400)
    const log = await page.eval('__log'), moving = log.filter((l, i) => i && l[1] !== log[i - 1][1]), gaps = log.slice(1).map((l, i) => [l[0] - log[i][0], l[0]]).filter(([, at]) => at >= moving[0][0] && at <= moving.at(-1)[0]).map(([g]) => g)
    say({ printed: { waitMs: Math.round(moving[0][0] - log[0][0]), takesMs: Math.round(moving.at(-1)[0] - moving[0][0]), frames: gaps.length, longestGapMs: Math.round(Math.max(...gaps)) } })
    await page.shot(join(out, 'pass-2-issued.png'))
    const s = await session(), words = await page.eval(`Object.fromEntries([...document.querySelectorAll('.pass dl div')].map((d) => [d.children[0].textContent, d.children[1].textContent]))`)
    const clock = (t) => new Date(t * 1000).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
    assert.deepEqual([words['搭乗者名'], words['座席'], words['便名'].replace(' ', ''), words['搭乗開始'], words['出発予定'], words['到着予定']], ['山田 花子', s.seat, s.flightNo, clock(s.issuedAt), clock(s.issuedAt + 120), clock(s.dueAt)])
    assert.equal(s.dueAt - s.issuedAt - 120, s.plan.focusMs / 1000, 'due after its focus')
    const t = performance.now(); for (let i = 0; i < 20; i++) await page.eval(`window.__TAURI_INTERNALS__.invoke('rip', { teeth: 0, off: false })`); const trip = (performance.now() - t) / 20
    say({ words, ripRoundTripMs: +trip.toFixed(1) })
    await call('end_flight')
    await book({}, 'HND', 'CTS', 1); await page.sleep(2500)
    const b = await page.eval(`(() => { const r = document.querySelector('.pass-stub').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`), at = [b[0] + b[2] * 0.5, b[1] + b[3] * 0.35]
    const pull = async (from, dx, dy, n) => { for (let i = 1; i <= n; i++) { await mouse('mouseMoved', [at[0] + from[0] + (dx * i) / n, at[1] + from[1] + (dy * i) / n]); await page.sleep(16) } }
    await mouse('mousePressed', at); await pull([0, 0], 50, 105, 34); await page.sleep(150); await page.shot(join(out, 'pass-3-tearing.png'))
    await mouse('mouseReleased', [at[0] + 50, at[1] + 105], 0); await page.sleep(700); await page.shot(join(out, 'pass-4-let-go.png'))
    await mouse('mousePressed', at); await pull([0, 0], 20, 130, 20); await mouse('mouseReleased', [at[0] + 20, at[1] + 130], 0)
    await page.sleep(60); await page.shot(join(out, 'pass-5-falling.png'))
    await page.until(`document.querySelector('[role=timer]')`, 5000); await page.shot(join(out, 'pass-6-boarded.png'))
    await page.until(`document.querySelector('.arrival')`, 90_000); await page.sleep(2500); await page.shot(join(out, 'pass-7-arrival.png'))
    await page.click('パスポートを見る'); await page.sleep(800); await page.click('搭乗券'); await page.sleep(1500); await page.shot(join(out, 'pass-8-kept.png'))
    const [f] = await call('flights', { filter: {} })
    assert.deepEqual([f.completed, f.passenger, f.focusMs, f.dueAt - f.issuedAt], [true, '山田 花子', 60_000, 180])
    say({ ok: true, kept: f })
  } else if (part === 'drags') {
    // Every way a hand may pull: [across, down, moves, pause between them in ms, comes off].
    const ways = [[0, 0, 1, 16, false], [6, 9, 3, 16, false], [10, 70, 12, 16, false], [-220, 30, 20, 16, false], [60, 60, 4, 8, false],
      [20, 200, 3, 8, true], [20, 200, 12, 16, true], [20, 210, 110, 16, true], [130, 170, 20, 16, true], [200, 20, 20, 16, true], [30, -215, 20, 16, true]]
    const done = []
    for (const [dx, dy, n, ms, off] of ways) {
      if (!(await session())) await book({ earth: 'offline', quality: 'eco', view: 'window' })
      await page.sleep(1300)
      const b = await page.eval(`(() => { const r = document.querySelector('.pass-stub').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`), at = [b[0] + b[2] * 0.5, b[1] + b[3] * (dy < 0 ? 0.8 : 0.3)]
      await mouse('mouseMoved', at, 0); await mouse('mousePressed', at)
      for (let i = 1; i <= n; i++) { await mouse('mouseMoved', [at[0] + (dx * i) / n, at[1] + (dy * i) / n]); await page.sleep(ms) }
      await mouse('mouseReleased', [at[0] + dx, at[1] + dy], 0)
      if (off) await page.until(`document.querySelector('[role=timer]')`, 5000).catch(async () => { await page.shot(join(out, 'drag-failed.png')); throw new Error(`${dx}, ${dy} in ${n} moves did not tear: ${await page.eval(`document.querySelector('.hint')?.textContent + ' ' + JSON.stringify(document.querySelector('.pass-stub')?.getBoundingClientRect())`)}, ${(await session())?.phase}`) })
      else await page.sleep(900)
      const s = await session()
      assert.equal(s.phase !== 'boarding', off, `${dx}, ${dy} in ${n} moves: ${s.phase}`)
      done.push(`${dx},${dy} in ${n * ms} ms: ${off ? 'off' : 'stays'}`)
      if (off) { await call('end_flight'); await call('dismiss'); await page.sleep(300) }
    }
    say({ ok: true, done })
  } else if (part.startsWith('cost')) {
    const kind = part.slice(5), plain = kind === 'globe' || kind === 'offline'
    await book({ earth: kind === 'offline' ? 'offline' : 'online', quality: plain || kind === '60fps' ? 'balanced' : kind, fps: kind === '60fps' ? 60 : 30, view: kind === 'globe' ? 'globe' : 'window' })
    await page.eval(COUNT)
    await call('depart'); await call('skip')
    await page.until(`document.querySelector('.globe.ready')`, 20_000)
    await page.sleep(9000)
    const f = await fps(), m = measure(kind), t = await call('tiles_info')
    say({ fps: f, ...m, received: t.received, stored: t.bytes, disk: statSync(join(data, 'tiles.db')).size })
    await page.shot(join(out, `app-${kind}.png`))
  } else if (part === 'rest') {
    say(measure('home', 8))
    await book({ earth: 'online', quality: 'balanced', view: 'window' })
    await call('depart'); await call('skip'); await page.sleep(6000)
    const a = await session(), t = performance.now()
    show(6); await page.sleep(24_000)
    say(measure('minimised', 10))
    const b = await session()
    assert.ok(Math.abs(b.focusMs - a.focusMs - (performance.now() - t)) < 600, 'minimised: the clock keeps time')
    show(4); await page.sleep(3000)
    assert.ok(await page.eval(`!!document.querySelector('.globe.ready')`), 'the view is back')
    await page.shot(join(out, 'app-restored.png'))
    // The same message the close button sends. The page goes; Rust flies on.
    const c = await session(), t2 = performance.now()
    spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace U -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'; [U.W]::PostMessage(${handle}, 0x10, 0, 0)`])
    await page.sleep(4000)
    const m = measure('tray', 10); say(m)
    assert.equal(m.processes, 1, 'only Rust is left in the tray')
    spawnSync(exe, [], { env: { ...process.env, FOCUSFLIGHT_DATA_DIR: data } })
    page.close(); page = await connect(+port, 15_000); await page.until(`document.querySelector('[role=timer]')`, 10_000)
    const d = await session()
    assert.equal(d.id, c.id)
    assert.ok(Math.abs(d.focusMs - c.focusMs - (performance.now() - t2)) < 800, 'tray and a new window: the clock kept time')
    say({ ok: true })
  } else if (part.startsWith('flight')) {
    // A whole flight in real time, from the paper to the stamp, photographed on the way: flight-<minutes>-<from>-<to>.
    const [, min = '10', from = 'HND', to = 'CTS', hour] = part.split('-'), shots = join(out, part)
    mkdirSync(shots, { recursive: true })
    const shot = (name) => page.shot(join(shots, `${name}.png`)), hover = () => mouse('mouseMoved', [600, 300], 0)
    const film = async (name, seconds) => {
      const dir = join(shots, name); mkdirSync(dir, { recursive: true })
      const got = [], ws = page.on('Page.screencastFrame', ({ data: d, metadata, sessionId }) => { got.push(metadata.timestamp); writeFileSync(join(dir, `${String(got.length).padStart(4, '0')}.jpg`), Buffer.from(d, 'base64')); page.send('Page.screencastFrameAck', { sessionId }).catch(() => {}) })
      await page.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 1280 })
      if (typeof seconds === 'function') await seconds(); else await page.sleep(seconds * 1000)
      await page.send('Page.stopScreencast'); ws()
      if (got.length > 1) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String((got.length - 1) / (got.at(-1) - got[0])), '-i', join(dir, '%04d.jpg'), '-c:v', 'libx264', '-crf', '24', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', join(shots, `${name}.mp4`)])
      return got.length
    }
    const sky = async (name) => { await hover(); await page.click('眺め'); await page.click(name); await page.click('眺め'); await page.sleep(1500) }
    const view = async (k) => { await page.key(String(k), `Digit${k}`, 48 + k); await page.sleep(2500) }
    const at = async (leg, u) => {
      for (;;) {
        const x = await session()
        if (!x) throw new Error(`landed before leg ${leg}`)
        const start = leg ? x.legs[leg - 1] : 0, left = start + (x.legs[leg] - start) * u - x.focusMs
        if (left <= 0) return
        await page.sleep(Math.min(left, 2000))
      }
    }
    await book({ earth: 'online', quality: 'balanced', view: 'exterior' }, from, to, +min)
    await page.sleep(9000); await shot('00-gate')
    const b = await page.eval(`(() => { const r = document.querySelector('.pass-stub').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`), p = [b[0] + b[2] * 0.5, b[1] + b[3] * 0.4]
    const frames = await film('tear', async () => {
      await mouse('mousePressed', p)
      for (let i = 1; i <= 60; i++) { await mouse('mouseMoved', [p[0] + i, p[1] + i * 1.7]); await page.sleep(16); if (i === 46) await shot('01-tearing') }
      for (let i = 1; i <= 30; i++) { await mouse('mouseMoved', [p[0] + 60 + i * 2, p[1] + 102 + i * 6]); await page.sleep(16) }
      await mouse('mouseReleased', [p[0] + 120, p[1] + 282], 0)
      await page.until(`document.querySelector('[role=timer]')`, 6000)
      await page.sleep(1200)
    })
    const wall = Date.now(), first = await session()
    await shot('02-boarded')
    let up, down
    // A short flight has no time to pose.
    if (+min >= 5) {
    if (hour) await sky(hour)
    await at(0, 0.3); await shot('03-terminal')
    await at(1, 0.4); await view(2); await shot('04-taxi')
    await at(2, 0.05)
    up = await film('takeoff', async () => { await at(2, 0.6); await shot('05-roll'); await view(1); await at(3, 0.5); await shot('06-liftoff'); await at(4, 0.08) })
    await at(4, 0.45); await shot('07-climb')
    await at(5, 0.15); await shot('08-cruise'); await view(2); await shot('08-cruise-chase'); await view(1)
    await sky('夕'); await shot('09-dusk'); await sky('夜'); await shot('10-night'); await view(5); await shot('10-globe'); await view(1); await sky(hour ?? '現地')
    await at(6, 0.6); await shot('11-descent')
    await at(7, 0.55); await shot('12-approach-window'); await view(2); await shot('12-approach')
    await at(7, 0.88)
    down = await film('landing', async () => { await at(8, 0.25); await shot('13-landing'); await at(8, 0.8) })
    }
    const last = await session(), drift = last.focusMs - first.focusMs - (Date.now() - wall)
    await page.until(`document.querySelector('.arrival')`, 180_000); await page.sleep(2500); await shot('14-arrival')
    const flights = await call('flights', { filter: {} }), after = await call('snapshot'), tiles = await call('tiles_info')
    say({ frames, up, down, drift, flights: flights.length, record: flights[0], session: after.session, received: tiles.received, stored: tiles.bytes })
    assert.equal(flights.length, 1, 'one flight, one record'); assert.equal(after.session, null)
    assert.ok(Math.abs(drift) < 1500, `the clock and the picture agree with real time: ${drift}`)
  } else if (part === 'lost') {
    // Every request fails: the flight must not notice.
    await book({ earth: 'online', quality: 'balanced', view: 'window' })
    await call('depart'); await call('skip'); await page.sleep(3000)
    const a = await session(), t = performance.now(); await page.sleep(8000); const b = await session(), i = await call('tiles_info')
    assert.ok(Math.abs(b.focusMs - a.focusMs - (performance.now() - t)) < 400)
    say({ ok: true, ...i })
    await page.shot(join(out, 'app-lost.png'))
  }
  const errors = [...new Set(page.errors)]
  if (errors.length) say({ errors: errors.map((e) => String(e).slice(0, 300)) })
} catch (e) { say({ failed: String(e.stack ?? e).slice(0, 700), errors: page.errors.slice(0, 5) }); process.exitCode = 1 } finally {
  spawnSync(exe, ['--quit'], { env: { ...process.env, FOCUSFLIGHT_DATA_DIR: data } })
  if (await Promise.race([ended.then(() => false), page.sleep(6000).then(() => true)])) { app.kill(); say({ note: 'had to be stopped by force' }) }
  process.exit()
}
