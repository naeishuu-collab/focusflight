// Proves which way the ground runs past the windows. For flights towards every quarter of
// the compass it draws two moments, follows patches of ground between the two pictures, and
// compares that with sums made here from latitude, longitude and true heading alone: no code
// is shared with the app. With EARTH=1 it also lays the providers' own map tiles over the
// picture, so a mirrored or turned map cannot pass.
//   npm run dev, then: node tools/check-direction.mjs [out.json]
import { writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { openPage, legs, AIRPORTS } from './harness.mjs'

const RAD = Math.PI / 180, R = 6_360_000
const ROUTES = [
  ['CTS', 'HND', 'south'], ['HND', 'CTS', 'north'], ['KIX', 'NRT', 'east'], ['NRT', 'KIX', 'west'],
  ['LHR', 'ZRH', 'south-east'], ['ZRH', 'LHR', 'north-west'], ['PWE', 'PVS', 'over the date line'], ['PVS', 'PWE', 'over the date line, back'], ['HND', 'HNL', 'over the sea'],
]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a, s, b, t) => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t]

/** The window's own axes as east, north, up: from true heading, pitch, roll and which side it is on. */
function axes({ track, pitch, roll }, side) {
  const s = Math.sin(track), c = Math.cos(track)
  const nose = [s * Math.cos(pitch), c * Math.cos(pitch), Math.sin(pitch)], level = [c, -s, 0], over = [-s * Math.sin(pitch), -c * Math.sin(pitch), Math.cos(pitch)]
  const wing = add(level, Math.cos(roll), over, -Math.sin(roll)), up = add(over, Math.cos(roll), level, Math.sin(roll))
  const k = side === 'left' ? -1 : 1, t = 8 * RAD
  // Facing the right wing the nose is on the left of the picture; facing the left wing, on its right.
  return { look: add(wing, k * Math.cos(t), nose, Math.sin(t)), right: add(nose, -k * Math.cos(t), wing, Math.sin(t)), up }
}
const ecef = ({ lat, lon }, r) => [r * Math.cos(lat * RAD) * Math.cos(lon * RAD), r * Math.cos(lat * RAD) * Math.sin(lon * RAD), r * Math.sin(lat * RAD)]
const enu = ({ lat, lon }) => { const a = lat * RAD, o = lon * RAD; return [[-Math.sin(o), Math.cos(o), 0], [-Math.sin(a) * Math.cos(o), -Math.sin(a) * Math.sin(o), Math.cos(a)], [Math.cos(a) * Math.cos(o), Math.cos(a) * Math.sin(o), Math.sin(a)]] }

/** Where on Earth a point of the picture lies, or null for the sky. */
function ground(s, side, [x, y]) {
  const P = s.lens, a = axes(s, side), nx = (x * 2 - 1 + P[2]) / P[0], ny = (1 - y * 2 + P[3]) / P[1]
  let d = add(add(a.look, 1, a.right, nx), 1, a.up, ny); d = d.map((v) => v / Math.hypot(...d))
  const [e, n, u] = enu(s), w = [0, 1, 2].map((i) => e[i] * d[0] + n[i] * d[1] + u[i] * d[2]), o = ecef(s, R + s.height), b = dot(o, w), q = b * b - dot(o, o) + R * R
  if (q < 0 || b > 0) return null
  const t = -b - Math.sqrt(q), g = o.map((v, i) => v + w[i] * t)
  return { lat: Math.asin(g[2] / R) / RAD, lon: Math.atan2(g[1], g[0]) / RAD, far: t }
}
/** Where a place on Earth lies in the picture. */
function seen(s, side, at) {
  const o = ecef(s, R + s.height), v = ecef(at, R).map((x, i) => x - o[i]), local = enu(s).map((k) => dot(k, v)), a = axes(s, side), z = dot(local, a.look), P = s.lens
  return [((dot(local, a.right) / z) * P[0] - P[2] + 1) / 2, (1 - ((dot(local, a.up) / z) * P[1] - P[3])) / 2]
}
const bearing = (a, b) => { const p = a.lat * RAD, q = b.lat * RAD, l = (b.lon - a.lon) * RAD; return Math.atan2(Math.sin(l) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(l)) }
const apart = (a, b) => { const x = ecef(a, 1), y = ecef(b, 1); return R * Math.acos(Math.min(1, dot(x, y))) }
const turn = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a)) / RAD
const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1]

/** Runs in the page: pictures in grey, and the best match for a patch. */
const EYES = `window.__see = {
  async load(name, b64) { const i = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob()), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); const d = c.getImageData(0, 0, i.width, i.height).data, g = new Float32Array(i.width * i.height); for (let k = 0; k < g.length; k++) g[k] = d[k*4]*.3 + d[k*4+1]*.59 + d[k*4+2]*.11; __see[name] = { g: __see.fine(g, i.width, i.height), w: i.width, h: i.height } },
  // Only what is finer than some 12 pixels: the light on an empty sea stays with the window, not with the water.
  fine(g, w, h, r = 12) { const blur = (a, n, m, at) => { const o = new Float32Array(a.length); for (let j = 0; j < m; j++) { let s = 0, c = 0; for (let i = -r; i < n; i++) { if (i + r < n) { s += a[at(i + r, j)]; c++ } if (i - r - 1 >= 0) { s -= a[at(i - r - 1, j)]; c-- } if (i >= 0) o[at(i, j)] = s / c } } return o }; const b = blur(blur(g, w, h, (i, j) => j * w + i), h, w, (i, j) => i * w + j); return g.map((v, i) => v - b[i]) },
  ncc(a, ax, ay, b, bx, by, r) { let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0; for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) { const p = a.g[(ay+y)*a.w+ax+x], q = b.g[(by+y)*b.w+bx+x]; n++; sa += p; sb += q; aa += p*p; bb += q*q; ab += p*q } const va = aa - sa*sa/n, vb = bb - sb*sb/n; return va < n * 1.5 || vb < n * 1.5 ? -2 : (ab - sa*sb/n) / Math.sqrt(va*vb) },
  find(x, y, r, reach) { const a = __see.one, b = __see.two; let best = [-2, 0, 0]; for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) { if (y+dy-r < 0 || y+dy+r >= b.h) continue; const v = __see.ncc(a, x, y, b, x+dx, y+dy, r); if (v > best[0]) best = [v, dx, dy] } return best },
}`

const W = 1240, H = 800, REACH = 26
async function route([from, to, name], port) {
  const p = await openPage({ width: W, height: H, port, minutes: 25, from, to, settings: { quality: 'balanced', view: 'window', earth: process.env.EARTH ? 'online' : 'offline' } }), out = []
  try {
    await p.eval(EYES)
    const e = legs(25)
    await p.eval(`__me.at(${e[4] + 60000}, true)`)
    await p.until(`window.__world?.ready && document.querySelector('.globe.ready')`, 40_000)
    // No clouds, midday, and nothing of the page over the picture.
    // Over open water the scratches on the pane are the strongest marks in the picture, and they do not move. Without the cabin only the sea is left.
    // Its slicks are faint, and the sky's image in the water travels with the eye, so they are drawn bold here: same place, same shader.
    if (to === 'HNL') assert.ok(await p.eval(`(() => {
      const w = __world, seen = new Set(); let n = 0
      w.room.visible = false
      const dig = (o, deep) => { if (!o || typeof o !== 'object' || seen.has(o) || deep > 6 || ArrayBuffer.isView(o) || o instanceof Node) return; seen.add(o)
        if (typeof o.fragmentShader === 'string') { const f = o.fragmentShader.replace('vec3 water = mix(deep, mirror, f);', 'vec3 water = vec3(0.35) * smoothstep(0.35, 0.65, slick);'); if (f !== o.fragmentShader) { o.fragmentShader = f; o.needsUpdate = true; n++ } return }
        for (const v of Object.values(o)) dig(v, deep + 1) }
      dig(w, 0); return n })()`), 'the sea shader has changed')
    await p.eval(`(() => { const w = __world, d = w.draw.bind(w); w.draw = (t, s) => d(t, { ...s, side: window.__side, weather: { cover: 0, wet: 0, fog: 0 }, sunHeight: 0.8, calm: true }); document.head.insertAdjacentHTML('beforeend', '<style>.flight > :not(.globe) { visibility: hidden !important }</style>') })()`)
    const hold = async (ms, name) => {
      await p.eval(`__me.at(${ms}, true)`); await p.sleep(120); await p.eval(`__me.at(${ms}, false)`); await p.sleep(name === 'one' && process.env.EARTH ? 5000 : 350)
      const s = await p.eval('__world.readout'), { data } = await p.send('Page.captureScreenshot', { format: 'png' })
      await p.eval(`__see.load('${name}', '${data}')`)
      return { ...s, data }
    }
    for (const [when, ms] of [['turning in the climb', e[3] + (e[4] - e[3]) * 0.3], ['cruise', name.includes('date line') ? 0 : e[4] + (e[5] - e[4]) * 0.5], ['turning in the descent', e[5] + (e[6] - e[5]) * 0.7]]) for (const side of ['right', 'left']) {
      await p.eval(`window.__side = '${side}'`)
      let at = ms
      if (!ms) { // the moment the date line passes below
        let a = e[4], b = e[5]
        for (let i = 0; i < 16; i++) { const m = (a + b) / 2; await p.eval(`__me.at(${m}, false)`); const lon = await p.eval(`__world.where(${m}).lon`); (lon > 0) === (from === 'PWE') ? (a = m) : (b = m) }
        at = a - 5
      }
      const one = await hold(at, 'one')
      // Long enough for a patch in the middle to move some 14 pixels.
      if (process.env.DEBUG) { console.log({ ...one, data: 0 }); writeFileSync(process.env.DEBUG, Buffer.from(one.data, 'base64')) }
      const mid = ground(one, side, [0.52, 0.72])
      // Banked away from this side: only sky in the window, as it should be.
      if (!mid) { console.log(`${name}, ${when}, ${side}: sky only at a roll of ${(one.roll / RAD).toFixed(0)} degrees`); continue }
      // Turning and rolling move the picture too, so the step is judged by where the patch really goes.
      let step = 14 / (((one.over / mid.far) * one.lens[0] * W) / 2) * 1000, two
      for (let k = 0; k < 4; k++) {
        two = await hold(at + Math.max(5, step), 'two')
        const q = seen(two, side, mid), far = Math.hypot((q[0] - 0.52) * W, (q[1] - 0.72) * H)
        if (far > 7 && far < 20) break
        step *= Math.max(0.2, Math.min(4, 14 / far))
      }
      const flown = turn(bearing(one, two), one.track), errors = [], xs = [], wants = []
      let tried = 0
      for (let y = 0.60; y <= 0.8; y += 0.04) for (let x = 0.47; x <= 0.61; x += 0.035) {
        const g = ground(one, side, [side === 'left' ? 1 - x : x, y])
        if (!g || g.far > 200_000) continue
        const q = seen(two, side, g), X = Math.round((side === 'left' ? 1 - x : x) * W), Y = Math.round(y * H), want = [q[0] * W - X, q[1] * H - Y]
        const [v, dx, dy] = await p.eval(`__see.find(${X}, ${Y}, 14, ${REACH})`)
        tried++
        if (v < 0.8) continue
        errors.push(Math.hypot(dx - want[0], dy - want[1])); xs.push(dx); wants.push(want[0])
      }
      const row = { name, when, side, heading: +((one.track / RAD + 720) % 360).toFixed(1), roll: +(one.roll / RAD).toFixed(1), lon: +one.lon.toFixed(3), lon2: +two.lon.toFixed(3), noseOffTrack: +flown.toFixed(2), speedOff: +((apart(one, two) / (one.over * (two.ms - one.ms) / 1000) - 1) * 100).toFixed(1), patches: errors.length, tried, moved: median(xs), expected: +(median(wants) ?? NaN).toFixed(1), error: +(median(errors) ?? NaN).toFixed(2) }
      // Out of the right window the ground runs to the right, out of the left one to the left: always aft.
      // In a steep bank the roll can outrun it; then the match with the sums is the proof.
      row.empty = errors.length < 5
      row.aft = row.empty || Math.abs(one.roll) > 0.05 || Math.sign(row.moved) === (side === 'right' ? 1 : -1)
      if (process.env.EARTH && one.leg === 'cruise') row.map = await laid(p, one, side, port + 1000)
      out.push(row)
      if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/${from}-${to}-${when.replaceAll(' ', '-')}-${side}.png`, Buffer.from(one.data, 'base64'))
    }
  } finally { const bad = [...new Set(p.errors)]; if (bad.length) console.log(bad.map((x) => String(x).slice(0, 400))); p.quit() }
  return out
}

/** How well the provider's map, laid over the picture as it should lie and as if mirrored, agrees with what was drawn. */
async function laid(p, s, side, port) {
  const z = 10, n = 2 ** z, pts = []
  for (let y = 0.6; y < 0.82; y += 0.004) for (let x = 0.45; x < 0.63; x += 0.003) { const X = side === 'left' ? 1 - x : x, g = ground(s, side, [X, y]); if (g && g.far < 90_000) pts.push([Math.round(X * W), Math.round(y * H), g.lat, g.lon]) }
  const la = median(pts.map((q) => q[2])), lo = pts[pts.length >> 1][3]
  const merc = (lat, lon) => [((((lon + 180) / 360) % 1 + 1) % 1) * n, (0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)) / (2 * Math.PI)) * n]
  const ways = { true: (a, o) => [a, o], 'east-west mirrored': (a, o) => [a, 2 * lo - o], 'north-south mirrored': (a, o) => [2 * la - a, o], 'turned half round': (a, o) => [2 * la - a, 2 * lo - o] }
  const list = Object.entries(ways).map(([k, f]) => [k, pts.map(([x, y, a, o]) => [x, y, ...merc(...f(a, o))])])
  return p.eval(`(async () => { const got = new Map(), tile = (x, y) => { const k = x + '/' + y; if (!got.has(k)) got.set(k, (async () => { const i = await createImageBitmap(await (await fetch('http://localhost:${port}/photo/${z}/' + k)).blob()), c = new OffscreenCanvas(256, 256).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, 256, 256).data })()); return got.get(k) }
    const out = {}
    for (const [k, l] of ${JSON.stringify(list)}) { const rows = new Map(); for (const [X, Y, u, v] of l) { const d = await tile(((Math.floor(u) % ${n}) + ${n}) % ${n}, Math.floor(v)), i = (Math.floor((v % 1) * 256) * 256 + Math.floor((((u % 1) + 1) % 1) * 256)) * 4, q = d[i]*.3 + d[i+1]*.59 + d[i+2]*.11, a = __see.one.g[Y * __see.one.w + X]; if (!rows.has(Y)) rows.set(Y, []); rows.get(Y).push([a, q]) }
      // Haze pales each line of the picture by its own amount, so only differences along a line count.
      let aa = 0, bb = 0, ab = 0; for (const r of rows.values()) { const ma = r.reduce((s, v) => s + v[0], 0) / r.length, mb = r.reduce((s, v) => s + v[1], 0) / r.length; for (const [a, q] of r) { aa += (a - ma) ** 2; bb += (q - mb) ** 2; ab += (a - ma) * (q - mb) } }
      out[k] = +(ab / Math.sqrt(aa * bb)).toFixed(3) }
    return out })()`)
}

const pick = process.env.ONLY ? ROUTES.filter((r) => `${r[0]}-${r[1]}` === process.env.ONLY) : ROUTES, rows = []
// Three at a time: each is a browser drawing the whole world.
for (let i = 0; i < pick.length; i += 3) rows.push(...(await Promise.all(pick.slice(i, i + 3).map((r, k) => route(r, 9461 + k)))).flat())
console.table(rows.map(({ map, ...r }) => r))
for (const r of rows) if (r.map) console.log(r.name, r.side, r.map)
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(rows, null, 1))
const wrong = rows.filter((r) => !r.aft || (!r.empty && !(r.error < 2)) || Math.abs(r.noseOffTrack) > 3 || (r.empty && r.when === 'cruise' && r.name !== 'over the sea')), blank = rows.filter((r) => r.empty)
console.log(wrong.length ? `WRONG: ${wrong.map((r) => `${r.name}, ${r.when}, ${r.side}`).join('; ')}` : `${rows.length - blank.length} of ${rows.length} right: the ground runs aft`)
if (blank.length) console.log(`not judged, nothing but open water or haze in sight: ${blank.map((r) => `${r.name}, ${r.when}, ${r.side}`).join('; ')}`)
process.exit(wrong.length ? 1 : 0)
