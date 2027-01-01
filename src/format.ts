import type { Airport } from './ipc'
import { get, t } from './store'

const en = () => get().settings.lang === 'en'
const locale = () => (en() ? 'en-GB' : 'ja-JP')

/** 1:05:09 or 24:59. Rounds up, so a countdown shows 0:00 only at the end. */
export function timer(ms: number) {
  const s = Math.ceil(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`
}

/** 1時間25分 / 1 h 25 min */
export function span(ms: number) {
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60)
  if (en()) return h ? (m % 60 ? `${h} h ${m % 60} min` : `${h} h`) : `${m} min`
  return h ? (m % 60 ? `${h}時間${m % 60}分` : `${h}時間`) : `${m}分`
}

export const number = (n: number) => Math.round(n).toLocaleString(locale())
export const km = (n: number) => `${number(n)} km`

export const date = (s: number) => new Date(s * 1000).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' })
export const time = (s: number) => new Date(s * 1000).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })

export const city = (a: Airport) => (!en() && a.cityJa ? a.cityJa.split(' ')[0] : a.city)
export const place = (a: Airport) => (!en() && a.cityJa ? a.cityJa : a.city)

const regions: Record<string, Intl.DisplayNames> = {}
export function country(code: string) {
  const l = locale()
  regions[l] ??= new Intl.DisplayNames(l, { type: 'region' })
  try { return regions[l].of(code) ?? code } catch { return code }
}

export const CATEGORIES = ['study', 'code', 'read', 'create', 'work', 'other']
export const category = (c: string) => ({
  study: t('勉強', 'Study'), code: t('プログラミング', 'Coding'), read: t('読書', 'Reading'),
  create: t('制作', 'Creative'), work: t('仕事', 'Work'),
} as Record<string, string>)[c] ?? t('その他', 'Other')

export const PLANES = ['tsubame', 'kamome', 'ahodori']
export const plane = (p: string) => ({
  tsubame: t('燕 Tsubame', 'Tsubame'), ahodori: t('信天翁 Ahodori', 'Ahodori'),
} as Record<string, string>)[p] ?? t('鴎 Kamome', 'Kamome')

export const tier = (k: string) => ({
  altocumulus: t('高積雲', 'Altocumulus'), cirrus: t('巻雲', 'Cirrus'), noctilucent: t('夜光雲', 'Noctilucent'),
} as Record<string, string>)[k] ?? t('層雲', 'Stratus')

export function achievement(k: string): [string, string] {
  return ({
    first: [t('初フライト', 'First flight'), t('フライトを1回完了', 'Complete a flight')],
    ten: [t('常連', 'Regular'), t('フライトを10回完了', 'Complete 10 flights')],
    fifty: [t('空の住人', 'At home up here'), t('フライトを50回完了', 'Complete 50 flights')],
    hours10: [t('10時間', '10 hours'), t('累計10時間の集中', '10 hours of focus')],
    hours50: [t('50時間', '50 hours'), t('累計50時間の集中', '50 hours of focus')],
    hours100: [t('100時間', '100 hours'), t('累計100時間の集中', '100 hours of focus')],
    streak3: [t('三日坊主の先へ', 'Past day three'), t('3日連続で飛ぶ', 'Fly 3 days in a row')],
    streak7: [t('毎日運航', 'Daily service'), t('7日連続で飛ぶ', 'Fly 7 days in a row')],
    streak30: [t('定期便', 'Scheduled route'), t('30日連続で飛ぶ', 'Fly 30 days in a row')],
    countries5: [t('五つの国', 'Five countries'), t('5か国に到着', 'Land in 5 countries')],
    countries20: [t('世界を知る', 'Well travelled'), t('20か国に到着', 'Land in 20 countries')],
    equator: [t('地球一周', 'Round the world'), t('累計40,075 kmを飛ぶ', 'Fly 40,075 km in all')],
    longhaul: [t('長距離路線', 'Long haul'), t('3時間のフライトを完了', 'Complete a 3-hour flight')],
    dawn: [t('始発便', 'First departure'), t('朝4時から7時に出発して完了', 'Depart between 4 and 7 am')],
    night: [t('夜行便', 'Red-eye'), t('夜22時から4時に出発して完了', 'Depart between 10 pm and 4 am')],
  } as Record<string, [string, string]>)[k] ?? [k, '']
}

/** Simulated, for atmosphere: height in metres and speed in km/h. */
export function instruments(climbed: number) {
  return { altitude: Math.round((climbed * 11_000) / 50) * 50, speed: Math.round((260 + 640 * climbed) / 5) * 5 }
}

/** 0 on the ground, 1 at cruise: climbs over the first fifth, descends over the last. */
export function climb(progress: number) {
  const ease = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t) }
  return Math.min(ease(progress / 0.2), ease((1 - progress) / 0.2))
}
