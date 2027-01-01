// Rebuilds src-tauri/assets from public-domain sources. Only needed when the sources change.
//   npm i --no-save sharp && node tools/build-assets.mjs <dir with the files below> [part ...]
// Parts: airports runways day night clouds height noise. None means all.
// day.jpg    NASA Blue Marble NG, August, 21600x10800
// night.jpg  NASA Black Marble 2016, grey, 3600x1800
// airports.csv, runways.csv  OurAirports
// ETOPO5.DAT  NOAA ETOPO5 elevation, 4320x2160, big-endian metres from 90N 0E
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const src = process.argv[2]
const out = new URL('../src-tauri/assets/', import.meta.url)
const sharp = createRequire(resolve(process.env.SHARP_FROM ?? '.', 'x.js'))('sharp')

// --- BC1 -----------------------------------------------------------------
const to565 = (r, g, b) => (Math.round((r / 255) * 31) << 11) | (Math.round((g / 255) * 63) << 5) | Math.round((b / 255) * 31)
const from565 = (c) => [((c >> 11) * 255) / 31, (((c >> 5) & 63) * 255) / 63, ((c & 31) * 255) / 31]
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v)

function bc1(rgb, w, h) {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4)
  const buf = Buffer.alloc(bw * bh * 8)
  const px = new Float32Array(48)
  for (let by = 0, o = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++, o += 8) {
      const m = [0, 0, 0]
      for (let i = 0; i < 16; i++) {
        const p = (Math.min(h - 1, by * 4 + (i >> 2)) * w + Math.min(w - 1, bx * 4 + (i & 3))) * 3
        for (let k = 0; k < 3; k++) m[k] += px[i * 3 + k] = rgb[p + k]
      }
      for (let k = 0; k < 3; k++) m[k] /= 16
      // principal axis by power iteration on the covariance
      let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0
      for (let i = 0; i < 16; i++) {
        const r = px[i * 3] - m[0], g = px[i * 3 + 1] - m[1], b = px[i * 3 + 2] - m[2]
        xx += r * r; xy += r * g; xz += r * b; yy += g * g; yz += g * b; zz += b * b
      }
      let a = [1, 1, 1]
      for (let n = 0; n < 4; n++) {
        const v = [a[0] * xx + a[1] * xy + a[2] * xz, a[0] * xy + a[1] * yy + a[2] * yz, a[0] * xz + a[1] * yz + a[2] * zz]
        const l = Math.hypot(...v)
        if (l < 1e-6) break
        a = v.map((c) => c / l)
      }
      let lo = Infinity, hi = -Infinity
      const l2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2]
      for (let i = 0; i < 16; i++) {
        const t = ((px[i * 3] - m[0]) * a[0] + (px[i * 3 + 1] - m[1]) * a[1] + (px[i * 3 + 2] - m[2]) * a[2]) / l2
        if (t < lo) lo = t
        if (t > hi) hi = t
      }
      const inset = (hi - lo) / 32
      const end = (t) => to565(...m.map((c, k) => clamp(c + a[k] * t)))
      let c0 = end(hi - inset), c1 = end(lo + inset)
      if (c0 < c1) [c0, c1] = [c1, c0]
      let bits = 0
      if (c0 !== c1) {
        const e0 = from565(c0), e1 = from565(c1)
        const d = e0.map((c, k) => c - e1[k])
        const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
        for (let i = 15; i >= 0; i--) {
          const t = ((px[i * 3] - e1[0]) * d[0] + (px[i * 3 + 1] - e1[1]) * d[1] + (px[i * 3 + 2] - e1[2]) * d[2]) / dd
          bits = (bits << 2) | [1, 3, 2, 0][Math.max(0, Math.min(3, Math.round(t * 3)))]
        }
      }
      buf.writeUInt16LE(c0, o); buf.writeUInt16LE(c1, o + 2); buf.writeUInt32LE(bits >>> 0, o + 4)
    }
  return buf
}

// File layout: u32 width, u32 height, then BC1 mips from largest down to 8 pixels wide.
async function texture(name, make, w) {
  const head = Buffer.alloc(8)
  head.writeUInt32LE(w, 0); head.writeUInt32LE(w / 2, 4)
  const parts = [head]
  for (let s = w; s >= 8; s /= 2) {
    const { data, info } = await make().resize(s, s / 2, { fit: 'fill', kernel: 'lanczos3' }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let rgb = data
    if (info.channels === 1) { rgb = Buffer.alloc(data.length * 3); for (let i = 0; i < data.length; i++) rgb.fill(data[i], i * 3, i * 3 + 3) }
    parts.push(bc1(rgb, s, s / 2))
  }
  const all = Buffer.concat(parts)
  writeFileSync(new URL(name, out), all)
  console.log(name, (all.length / 1e6).toFixed(1), 'MB')
}

// --- Clouds: domain-warped noise on the sphere, thinner in the subtropics -----------
function clouds(w) {
  const h = w / 2, perm = new Uint8Array(512)
  let s = 20261
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  const p = [...Array(256).keys()]
  for (let i = 255; i; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]
  const val = Float32Array.from({ length: 256 }, () => rnd() * 2 - 1)
  const f = (t) => t * t * t * (t * (t * 6 - 15) + 10)
  const noise = (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z)
    const u = f(x - X), v = f(y - Y), t = f(z - Z)
    const at = (i, j, k) => val[perm[perm[perm[(X + i) & 255] + ((Y + j) & 255)] + ((Z + k) & 255)]]
    const mix = (a, b, q) => a + (b - a) * q
    return mix(mix(mix(at(0, 0, 0), at(1, 0, 0), u), mix(at(0, 1, 0), at(1, 1, 0), u), v),
      mix(mix(at(0, 0, 1), at(1, 0, 1), u), mix(at(0, 1, 1), at(1, 1, 1), u), v), t)
  }
  const fbm = (x, y, z, n) => { let a = 0, g = 0.5; for (let i = 0; i < n; i++) { a += g * noise(x, y, z); x = x * 2.03 + 11; y = y * 2.03 + 5; z = z * 2.03 + 7; g *= 0.52 } return a }
  const img = Buffer.alloc(w * h)
  for (let j = 0; j < h; j++) {
    const lat = (0.5 - (j + 0.5) / h) * Math.PI, cl = Math.cos(lat), y = Math.sin(lat)
    const deg = Math.abs(lat) * 57.3
    const band = 0.05 + 0.2 * Math.exp(-(((deg - 4) / 9) ** 2)) - 0.16 * Math.exp(-(((deg - 24) / 11) ** 2)) + 0.2 * Math.exp(-(((deg - 55) / 14) ** 2))
    for (let i = 0; i < w; i++) {
      const lon = ((i + 0.5) / w) * 2 * Math.PI, x = cl * Math.cos(lon), z = cl * Math.sin(lon)
      const wx = fbm(x * 2.2 + 3, y * 3, z * 2.2, 4), wy = fbm(x * 2.2, y * 3 + 9, z * 2.2 + 4, 4), wz = fbm(x * 2.2 + 8, y * 3 + 2, z * 2.2 + 1, 4)
      const d = fbm(x * 3 + wx * 2.6, y * 5 + wy * 1.8, z * 3 + wz * 2.6, 8)
      const fine = fbm(x * 26 + wx * 7, y * 30 + wy * 7, z * 26 + wz * 7, 5)
      let c = (d + band + fine * 0.28 - 0.08) * 1.8
      c = Math.max(0, Math.min(1, c))
      img[j * w + i] = 255 * c * c * (3 - 2 * c)
    }
  }
  return sharp(img, { raw: { width: w, height: h, channels: 1 } })
}

// --- Relief: land height, as the square root of its share of 6000 m ------------
async function height() {
  const raw = readFileSync(join(src, 'ETOPO5.DAT')), W = 4320, H = 2160
  const img = Buffer.alloc(W * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const m = raw.readInt16BE((y * W + ((x + W / 2) % W)) * 2) // the map starts at 180W
    img[y * W + x] = 255 * Math.sqrt(Math.min(1, Math.max(0, m) / 6000))
  }
  const png = await sharp(img, { raw: { width: W, height: H, channels: 1 } }).blur(1).png().toBuffer()
  await texture('earth-height.bc1', () => sharp(png), 2048)
}

// --- Cloud detail: a 64-cube of tiling Perlin-Worley noise, one byte a cell --------
function noise() {
  const n = 64, cells = {}, data = Buffer.alloc(n ** 3)
  let s = 77
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (const k of [4, 8, 16]) cells[k] = Array.from({ length: k ** 3 }, () => [rnd(), rnd(), rnd(), rnd()])
  const at = (k, x, y, z) => cells[k][((z + k) % k) * k * k + ((y + k) % k) * k + ((x + k) % k)]
  const worley = (k, x, y, z) => {
    const X = Math.floor(x * k), Y = Math.floor(y * k), Z = Math.floor(z * k)
    let d = 9
    for (let c = -1; c < 2; c++) for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) {
      const p = at(k, X + a, Y + b, Z + c)
      d = Math.min(d, (X + a + p[0] - x * k) ** 2 + (Y + b + p[1] - y * k) ** 2 + (Z + c + p[2] - z * k) ** 2)
    }
    return 1 - Math.min(1, Math.sqrt(d))
  }
  const ease = (t) => t * t * (3 - 2 * t)
  const value = (k, x, y, z) => {
    const X = Math.floor(x * k), Y = Math.floor(y * k), Z = Math.floor(z * k), u = ease(x * k - X), v = ease(y * k - Y), w = ease(z * k - Z)
    let sum = 0
    for (let c = 0; c < 2; c++) for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) sum += at(k, X + a, Y + b, Z + c)[3] * (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w)
    return sum
  }
  let lo = 9, hi = -9
  const f = new Float32Array(n ** 3)
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
    const p = [x / n, y / n, z / n]
    f[i] = 0.35 * (0.6 * value(4, ...p) + 0.4 * value(8, ...p)) + 0.65 * (0.55 * worley(4, ...p) + 0.3 * worley(8, ...p) + 0.15 * worley(16, ...p))
    lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i])
  }
  for (let i = 0; i < f.length; i++) data[i] = (255 * (f[i] - lo)) / (hi - lo)
  writeFileSync(new URL('cloud-noise.bin', out), data)
  console.log('cloud-noise.bin', data.length)
}

// --- Airports ------------------------------------------------------------
const table = (file) => {
  const rows = readFileSync(join(src, file), 'utf8').split('\n').map((l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"')))
  const col = Object.fromEntries(rows[0].map((n, i) => [n, i]))
  return rows.slice(1).map((r) => (n) => (r[col[n]] ?? '').replace(/\s+/g, ' ').trim())
}

function airports() {
  const ja = Object.fromEntries(readFileSync(new URL('ja-cities.tsv', import.meta.url), 'utf8').trim().split(/\r?\n/).map((l) => l.split('\t')))
  const seen = new Set(), lines = []
  for (const g of table('airports.csv')) {
    const iata = g('iata_code'), type = g('type')
    if (!/^[A-Z]{3}$/.test(iata) || g('scheduled_service') !== 'yes' || !/^(large|medium)_airport$/.test(type) || seen.has(iata)) continue
    seen.add(iata)
    const city = (g('municipality') || g('name')).replace(/ \(.*\)$/, '')
    lines.push([iata, g('name'), city, ja[iata] ?? '', g('iso_country'), (+g('latitude_deg')).toFixed(4), (+g('longitude_deg')).toFixed(4), type === 'large_airport' ? 1 : 0].join('\t'))
  }
  for (const k of Object.keys(ja)) if (!seen.has(k)) console.warn('ja-cities.tsv: not in data', k)
  writeFileSync(new URL('airports.tsv', out), lines.sort().join('\n') + '\n')
  console.log('airports', lines.length)
}

/** The longest open hard runway of every airport we list: code, both ends, heading, length and width in metres, elevation, middle. */
function runways() {
  const ours = new Set(readFileSync(new URL('airports.tsv', out), 'utf8').split('\n').map((l) => l.slice(0, 3)).filter(Boolean))
  const best = {}
  for (const g of table('runways.csv')) {
    const at = g('airport_ident'), feet = +g('length_ft')
    if (g('closed') === '1' || !/^\d\d?[LRC]?$/.test(g('le_ident')) || !(feet > (best[at]?.feet ?? 0))) continue
    const [a, b, c, d] = ['le_latitude_deg', 'le_longitude_deg', 'he_latitude_deg', 'he_longitude_deg'].map((k) => (g(k) ? +g(k) * Math.PI / 180 : NaN))
    const drawn = (Math.atan2(Math.sin(d - b) * Math.cos(c), Math.cos(a) * Math.sin(c) - Math.sin(a) * Math.cos(c) * Math.cos(d - b)) * 180) / Math.PI
    const heading = Number.isFinite(drawn) ? (drawn + 360) % 360 : +g('le_heading_degT') || parseInt(g('le_ident')) * 10
    best[at] = { feet, line: [g('le_ident'), g('he_ident'), (Math.round(heading * 10) / 10 % 360).toFixed(1), Math.round(feet * 0.3048), Math.round((+g('width_ft') || 148) * 0.3048)], mid: Number.isFinite(drawn) && Math.abs(b - d) < 1 ? [(a + c) / 2, (b + d) / 2].map((v) => v * 180 / Math.PI) : null }
  }
  const lines = new Map()
  for (const g of table('airports.csv')) {
    const iata = g('iata_code'), r = best[g('ident')]
    if (r && ours.has(iata) && !lines.has(iata) && g('scheduled_service') === 'yes') lines.set(iata, [iata, ...r.line, Math.round((+g('elevation_ft') || 0) * 0.3048), ...(r.mid ?? [+g('latitude_deg'), +g('longitude_deg')]).map((v) => v.toFixed(5))].join('\t'))
  }
  writeFileSync(new URL('runways.tsv', out), [...lines.values()].sort().join('\n') + '\n')
  console.log('runways', lines.size, 'of', ours.size)
}

const parts = process.argv.slice(3), wanted = (n) => !parts.length || parts.includes(n)
if (wanted('airports')) airports()
if (wanted('runways')) runways()
if (wanted('noise')) noise()
await Promise.all([
  wanted('height') && height(),
  wanted('day') && texture('earth-day.bc1', () => sharp(join(src, 'day.jpg')), 8192),
  wanted('night') && texture('earth-night.bc1', () => sharp(join(src, 'night.jpg')), 4096),
  wanted('clouds') && (async () => { const raw = await clouds(2048).png().toBuffer(); writeFileSync(join(src, 'clouds.png'), raw); await texture('earth-clouds.bc1', () => sharp(raw), 2048) })(),
])
