import { seedOf } from './flight/weather'
import { category, km, span, time } from './format'
import type { Airport } from './ipc'
import { get, t } from './store'

/** The sheet in millimetres: 8 by 3¼ inches, as airline card stock is cut, with the stub beyond `CUT`. */
export const W = 203.2, H = 82.5, CUT = 148
/** Ties of the perforation. tear.ts breaks the same number. */
export const TIES = 26
const PITCH = H / TIES

export interface Ticket {
  id: string; flightNo: string; seat: string; origin: Airport; dest: Airport; focusMs: number
  departedAt: number | null; task: string; category: string; distanceKm: number
  passenger?: string; issuedAt?: number; dueAt?: number
  /** Once flown. */
  endedAt?: number; completed?: boolean; flownKm?: number
}

const en = () => get().settings.lang === 'en'
const day = (s: number) => {
  const d = new Date(s * 1000)
  return en() ? `${String(d.getDate()).padStart(2, '0')} ${d.toLocaleDateString('en-GB', { month: 'short' }).slice(0, 3)} ${d.getFullYear()}` : d.toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

/** Everything printed on a pass. What no one chose (gate, group, reference) comes from the flight's id, so it never changes. */
export function facts(f: Ticket) {
  const issued = f.issuedAt || (f.departedAt ?? Date.now() / 1000) - 120
  // Two minutes at the gate; session.rs works out the arrival from the same.
  const leaves = issued + 120, due = f.dueAt || f.endedAt || leaves + f.focusMs / 1000
  const nights = Math.round((new Date(due * 1000).setHours(12, 0, 0, 0) - new Date(leaves * 1000).setHours(12, 0, 0, 0)) / 864e5)
  const minutes = f.focusMs / 60_000, row = parseInt(f.seat) || 1
  let n = seedOf(f.id), ref = ''
  for (let i = 0; i < 6; i++) { ref += 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]; n = (Math.imul(n, 1664525) + 1013904223) >>> 3 }
  return {
    name: (f.passenger || t('ゲスト', 'Guest')).toUpperCase(),
    flight: f.flightNo.replace(/^KJ/, 'KJ '), seat: f.seat, day: day(leaves), boarding: time(issued), leaves: time(leaves), due: time(due) + (nights > 0 ? ` +${nights}` : ''),
    gate: `K${1 + (seedOf(`${f.id}gate`) % 48)}`, group: String(1 + Math.min(3, Math.floor((38 - row) / 10))), ref,
    /** How deep a sitting it is, in place of what was paid. */
    cabin: minutes >= 120 ? t('ロングホール', 'Long Haul') : minutes >= 50 ? t('ディープ', 'Deep') : t('スタンダード', 'Standard'),
    focus: span(f.focusMs), distance: km(f.flownKm ?? f.distanceKm), task: f.task || category(f.category),
    code: `KUMOJI ${f.flightNo} ${f.origin.iata}${f.dest.iata} ${f.seat} ${ref}`,
  }
}
export type Facts = ReturnType<typeof facts>

// --- Bars ---------------------------------------------------------------------

const BARS = '212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232'.match(/.{6}/g)!

/** Code 128, set B: widths of bar, space, bar… in modules. It can be read, and says only what the pass says. */
export function code128(text: string) {
  const values = [104, ...[...text].map((c) => c.charCodeAt(0) - 32)]
  const sum = values.reduce((s, v, i) => s + v * Math.max(1, i), 0) % 103
  return [...[...values, sum].map((v) => BARS[v]).join(''), ...'2331112'].map(Number)
}

// --- Paper and ink --------------------------------------------------------------

/** Middle and radius of the arrival stamp. */
const STAMP = [126, 69.2, 11.8] as const
const INK = '#1a1c20', PRE = '#16365c', LABEL = '#4c5660', STOCK = '#f5f6f3'
const DATA = "Bahnschrift, 'Yu Gothic UI', 'Segoe UI', 'DIN Alternate', 'Hiragino Sans', sans-serif"

function canvas(w: number, h: number) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c }

/** A seeded dice, so that a pass has the same fibres and the same torn edge every time it is drawn. */
function dice(seed: number) { let s = seed || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2 ** 32 } }

let fibres: HTMLCanvasElement | undefined, grain: HTMLCanvasElement | undefined
/** Card seen close: a fine tooth with short fibres lying in it. */
function card() {
  if (fibres) return fibres
  const c = fibres = canvas(512, 512), g = c.getContext('2d')!, r = dice(77), d = g.createImageData(512, 512)
  for (let i = 0; i < d.data.length; i += 4) { const v = r() < 0.5 ? 0 : 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = r() * 9 }
  g.putImageData(d, 0, 0)
  g.lineWidth = 0.7
  for (let i = 0; i < 900; i++) {
    const x = r() * 512, y = r() * 512, a = r() * 7, l = 4 + r() * 12
    g.strokeStyle = r() < 0.5 ? '#6a6f6417' : '#ffffff55'
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l, y + Math.sin(a) * l, x + Math.cos(a + 0.7) * l * 1.6, y + Math.sin(a + 0.7) * l * 1.6); g.stroke()
  }
  return c
}
/** Where ink did not take. */
function bare() {
  if (grain) return grain
  const c = grain = canvas(256, 256), g = c.getContext('2d')!, r = dice(5), d = g.createImageData(256, 256)
  for (let i = 3; i < d.data.length; i += 4) { const v = r(); d.data[i] = v > 0.93 ? 150 * r() : v * 26 }
  g.putImageData(d, 0, 0)
  return c
}

/** Distance of the torn edge from the perforation at height `y`, in millimetres: straight along a cut, rough across a tie. */
export function edge(id: string) {
  const r = dice(seedOf(id)), N = 9, rough = Array.from({ length: TIES * N + 1 }, () => r() - 0.5), lean = Array.from({ length: TIES }, () => (r() - 0.5) * 0.7)
  return (y: number) => {
    const at = Math.max(0, Math.min(TIES - 1e-6, y / PITCH)), i = Math.floor(at), u = at - i
    if (u < 0.3 || u > 0.7) return 0
    const k = Math.sin(((u - 0.3) / 0.4) * Math.PI), p = at * N, j = Math.floor(p)
    return k * (lean[i] + (rough[j] + (rough[j + 1] - rough[j]) * (p - j)) * 0.75)
  }
}

/** The whole printed sheet, `px` pixels to the millimetre. */
export function sheet(f: Ticket, px: number, used = false) {
  const c = canvas(W * px, H * px), g = c.getContext('2d')
  if (!g) return c
  const x = facts(f), two = !en()
  g.scale(px, px)
  g.fillStyle = STOCK
  g.beginPath(); g.roundRect(0, 0, W, H, 2.6); g.fill()
  g.globalCompositeOperation = 'source-atop'

  // Printed before the flight was known: the line's colour, its mark, and a sky of pressure lines.
  g.strokeStyle = '#d9e3ea'; g.lineWidth = 0.17
  for (let k = 0; k < 17; k++) {
    g.beginPath()
    for (let i = 0; i <= W; i += 2) { const y = 10 + k * 5.2 + Math.sin(i / 21 + k * 0.23) * (3 + k * 0.16) + Math.sin(i / 47 - k * 0.11) * 5; i ? g.lineTo(i, y) : g.moveTo(i, y) }
    g.stroke()
  }
  g.fillStyle = PRE; g.fillRect(0, 0, W, 12)
  const mark = (ox: number) => {
    g.save(); g.translate(ox, 2.9); g.scale(0.34, 0.34); g.lineWidth = 2.5; g.lineCap = 'round'
    g.strokeStyle = '#ffb02e'; g.stroke(new Path2D('M1 17C9 13 16 8 22 1'))
    g.strokeStyle = '#fff'; g.stroke(new Path2D('M1 17Q13 9 25 17'))
    g.restore()
  }
  const put = (on: CanvasRenderingContext2D, s: string, at: number, y: number, size: number, o: { weight?: number; max?: number; fill?: string; align?: CanvasTextAlign; wide?: boolean; space?: number } = {}) => {
    on.font = `${o.weight ?? 600} ${size}px ${DATA}`
    on.fontStretch = o.wide ? 'normal' : 'semi-condensed'
    on.letterSpacing = `${o.space ?? 0}px`
    on.fillStyle = o.fill ?? INK; on.textAlign = o.align ?? 'left'
    if (o.max) { const w = on.measureText(s).width; if (w > o.max * 1.25) { while (s.length > 2 && on.measureText(`${s}…`).width > o.max * 1.25) s = s.slice(0, -1); s += '…' } }
    on.fillText(s, at, y, o.max)
  }
  mark(6); mark(CUT + 5)
  put(g, 'KUMOJI', 17, 7.9, 5, { weight: 700, fill: '#fff', wide: true, space: 0.35 })
  if (two) put(g, '雲路', 40, 7.7, 3.7, { fill: '#fff' })
  put(g, two ? 'BOARDING PASS  搭乗券' : 'BOARDING PASS', CUT - 6, 7.7, 4, { fill: '#fff', align: 'right', wide: true, space: 0.25 })
  put(g, 'KUMOJI', CUT + 15.5, 7.7, 4, { weight: 700, fill: '#fff', wide: true, space: 0.25 })
  g.strokeStyle = '#e79a1c'; g.lineWidth = 0.55; g.lineCap = 'round'
  g.beginPath(); g.moveTo(40.5, 36.6); g.quadraticCurveTo(46.5, 31, 52.5, 36.6); g.stroke()
  g.beginPath(); g.moveTo(50.6, 36.3); g.lineTo(52.5, 36.6); g.lineTo(52.4, 34.6); g.stroke()
  const label = (ja: string, english: string, at: number, y: number) => put(g, two ? `${ja} ${english}` : english, at, y, 2.35, { weight: 400, fill: LABEL })

  // Printed at the desk, in black, by a head that misses a speck here and there.
  const top = canvas(c.width, c.height), b = top.getContext('2d')!
  b.scale(px, px)
  const field = (ja: string, english: string, value: string, at: number, y: number, size = 4.4, max = 40, gap = 5) => { label(ja, english, at, y); put(b, value, at, y + gap, size, { max }) }
  const bars = (text: string, at: number, y: number, w: number, h: number) => {
    const widths = code128(text), m = w / widths.reduce((s, n) => s + n, 0)
    b.fillStyle = INK
    widths.reduce((p, n, i) => { if (!(i % 2)) b.fillRect(at + p * m, y, n * m, h); return p + n }, 0)
  }
  field('搭乗者名', 'Passenger', x.name, 6, 17, 4.6, 56)
  field('便名', 'Flight', x.flight, 66, 17, 4.6)
  field('搭乗日', 'Date', x.day, 86, 17, 4.6)
  field('クラス', 'Class', x.cabin, 115, 17, 4.6, 28)
  for (const [a, at] of [[f.origin, 6], [f.dest, 57]] as const) {
    put(b, a.iata, at - 0.5, 40, 15.5, { weight: 700, wide: true, space: -0.3 })
    put(b, two ? `${a.cityJa || a.city}` : a.name.includes(a.city) ? a.name : `${a.city} ${a.name}`, at, 44.6, 3, { weight: 400, max: at < 50 ? 48 : 34 })
  }
  field('搭乗口', 'Gate', x.gate, 94, 29.5, 8.6, 20, 9.3)
  field('搭乗開始', 'Boarding', x.boarding, 110.5, 29.5, 8.6, 22, 9.3)
  field('座席', 'Seat', x.seat, 131, 29.5, 8.6, 14, 9.3)
  field('出発予定', 'Departs', x.leaves, 6, 51.5)
  field('到着予定', 'Arrives', x.due, 28, 51.5)
  field('搭乗グループ', 'Group', x.group, 49, 51.5)
  field('予約番号', 'Booking', x.ref, 71, 51.5)
  field('集中時間', 'Focus', x.focus, 94, 51.5, 4.4, 24)
  field('飛行距離', 'Distance', x.distance, 117, 51.5, 4.4, 20)
  field('タスク', 'Task', x.task, 6, 61.5, 4.4, 84)
  bars(x.code, 6, 68.8, 84, 7.4)
  // Left open for the stamp of arrival.
  if (!used) {
    g.strokeStyle = '#b9c8d3'; g.lineWidth = 0.25; g.setLineDash([1.1, 1]); g.beginPath(); g.arc(STAMP[0], STAMP[1], STAMP[2] - 1.2, 0, 7); g.stroke(); g.setLineDash([])
    put(g, t('到着印', 'Arrival stamp'), STAMP[0], STAMP[1] + 0.9, 2.6, { weight: 400, fill: '#8397a5', align: 'center' })
  }
  put(g, t('FocusFlightの中だけの航空会社です。便と搭乗口は実在しません。時刻はこのコンピューターの時計です。', 'An airline that exists only in FocusFlight. Flight and gate are not real. Times are this computer’s clock.'), 6, 79.4, 2.2, { weight: 400, fill: LABEL, max: 138 })

  const s = CUT + 5
  field('搭乗者名', 'Passenger', x.name, s, 17, 4, 46)
  put(b, `${f.origin.iata} – ${f.dest.iata}`, s, 31, 7.4, { weight: 700, wide: true })
  field('便名', 'Flight', x.flight, s, 37, 4)
  field('搭乗日', 'Date', x.day, s + 22, 37, 4)
  field('搭乗口', 'Gate', x.gate, s, 47.5, 5.6, 15, 5.8)
  field('搭乗開始', 'Boarding', x.boarding, s + 15, 47.5, 5.6, 16, 5.8)
  field('座席', 'Seat', x.seat, s + 35.5, 47.5, 5.6, 12, 5.8)
  field('グループ', 'Group', x.group, s, 58.8, 4, 20, 4.5)
  field('予約番号', 'Booking', x.ref, s + 22, 58.8, 4, 24, 4.5)
  bars(x.ref, s, 66.5, 45, 9.5)

  const pattern = (on: CanvasRenderingContext2D, from: HTMLCanvasElement, mm: number) => { const p = on.createPattern(from, 'repeat')!; p.setTransform(new DOMMatrix().scale(mm / from.width)); on.fillStyle = p; on.fillRect(0, 0, W, H) }
  b.globalCompositeOperation = 'destination-out'
  pattern(b, bare(), 27)
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 0.95; g.drawImage(top, 0, 0); g.restore()

  // The cuts between the ties, and the tooth of the card over everything.
  g.strokeStyle = '#3c444c8c'; g.lineWidth = 0.17; g.lineCap = 'butt'
  g.beginPath()
  for (let i = 0; i <= TIES; i++) { g.moveTo(CUT, (i - 0.3) * PITCH); g.lineTo(CUT, (i + 0.3) * PITCH) }
  g.stroke()
  // Solid ink lies over most of the fibres.
  for (const [y, h, a] of [[0, 12, 0.22], [12, H, 1]]) { g.save(); g.beginPath(); g.rect(0, y, W, h); g.clip(); g.globalAlpha = a; pattern(g, card(), 58); g.restore() }
  return c
}

/** One side of the perforation, with the edge that tearing leaves. The stub's picture starts `SEAM` before the cut. */
export const SEAM = 1
export function cut(whole: HTMLCanvasElement, part: 'main' | 'stub', id: string, px: number) {
  const main = part === 'main', from = main ? 0 : CUT - SEAM, c = canvas((main ? CUT + SEAM : W - from) * px, H * px), g = c.getContext('2d')
  if (!g) return c
  const off = edge(id), line = (shift: number) => { for (let y = 0; y <= H; y += 0.11) g.lineTo(CUT - from + off(y) + shift, y) }
  g.scale(px, px)
  const side = (shift: number) => { g.beginPath(); g.moveTo(main ? 0 : W - from, 0); line(shift); g.lineTo(main ? 0 : W - from, H); g.closePath() }
  side(0); g.save(); g.clip(); g.drawImage(whole, -from, 0, W, H)
  // Bare pulp where a tie gave way.
  g.strokeStyle = '#fdfdfb'; g.lineWidth = 0.42; g.lineJoin = 'round'; g.globalCompositeOperation = 'source-atop'
  g.beginPath()
  for (let i = 0; i < TIES; i++) for (let u = 0.3; u <= 0.7; u += 0.04) { const y = (i + u) * PITCH; u === 0.3 ? g.moveTo(CUT - from + off(y), y) : g.lineTo(CUT - from + off(y), y) }
  g.stroke()
  g.restore()
  return c
}

/** The mark of a flight that was flown, in stamp ink over the print. */
export function stamp(c: HTMLCanvasElement, f: Ticket, px: number) {
  const ink = canvas(34 * px, 34 * px), g = ink.getContext('2d'), on = c.getContext('2d')
  if (!g || !on || !f.endedAt) return
  g.scale(px, px); g.translate(17, 17)
  g.strokeStyle = g.fillStyle = '#b3261e'; g.textAlign = 'center'
  g.lineWidth = 0.9; g.beginPath(); g.arc(0, 0, 15, 0, 7); g.stroke()
  g.lineWidth = 0.3; g.beginPath(); g.arc(0, 0, 13.5, 0, 7); g.stroke()
  const word = (s: string, y: number, size: number, max = 23) => { g.font = `700 ${size}px ${DATA}`; g.fillText(s, 0, y, max) }
  word(f.completed ? f.dest.iata : f.origin.iata, -5.2, 5)
  word(f.completed ? t('搭乗済', 'FLOWN') : t('途中着陸', 'DIVERTED'), 2.6, 7)
  word(day(f.endedAt), 7, 3); word(time(f.endedAt), 10.6, 3)
  g.globalCompositeOperation = 'destination-out'
  const p = g.createPattern(bare(), 'repeat')!; p.setTransform(new DOMMatrix().scale(0.19)); g.fillStyle = p
  g.globalAlpha = 1; g.fillRect(-17, -17, 34, 34); g.fillRect(-17, -17, 34, 34)
  on.save(); on.setTransform(px, 0, 0, px, STAMP[0] * px, STAMP[1] * px); on.rotate(-0.17); on.scale(STAMP[2] / 15, STAMP[2] / 15)
  on.globalCompositeOperation = 'multiply'; on.globalAlpha = 0.84; on.drawImage(ink, -17, -17, 34, 34); on.restore()
}

/** The pass as it is kept: its stub gone, its stamp on it. */
export function kept(f: Ticket, px: number) { const c = cut(sheet(f, px, true), 'main', f.id, px); stamp(c, f, px); return c }

export async function png(f: Ticket) {
  // 300 dots to the inch.
  const blob = await new Promise<Blob | null>((done) => kept(f, 300 / 25.4).toBlob(done, 'image/png'))
  if (!blob) throw new Error('no picture')
  return new Uint8Array(await blob.arrayBuffer())
}
