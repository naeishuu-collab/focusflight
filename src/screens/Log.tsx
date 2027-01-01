import { useEffect, useRef, useState } from 'react'
import { CATEGORIES, category, city, country, date, km, number, span, time } from '../format'
import { api, type Flight } from '../ipc'
import { fail, set, t } from '../store'
import { Used } from '../Pass'
import { png } from '../ticket'

const NONE = { text: '', category: '', from: '', to: '' }

/** Draws its pass once it comes near the window: a long history costs nothing until it is looked at. */
function Thumb({ flight }: { flight: Flight }) {
  const box = useRef<HTMLSpanElement>(null), [near, setNear] = useState(false)
  useEffect(() => {
    const eye = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); eye.disconnect() } }, { rootMargin: '300px' })
    eye.observe(box.current!)
    return () => eye.disconnect()
  }, [])
  return <span className="thumb" ref={box}>{near && <Used flight={flight} thumb />}</span>
}

export function Log() {
  const [filter, setFilter] = useState(NONE)
  const [list, setList] = useState<Flight[] | null>(null)
  const [id, setId] = useState('')
  const [saving, setSaving] = useState(false)
  const detail = useRef<HTMLElement>(null)
  const filtered = Object.values(filter).some(Boolean)

  useEffect(() => {
    let old = false
    const wait = setTimeout(() => api.flights(filter).then((r) => { if (!old) setList(r) }, fail), 120)
    return () => { old = true; clearTimeout(wait) }
  }, [filter])

  const f = list?.find((x) => x.id === id) ?? list?.[0]
  const keep = async (x: Flight) => {
    setSaving(true)
    try {
      const day = new Date(x.departedAt * 1000).toLocaleDateString('sv')
      if (await api.savePicture(`FocusFlight-${day}-${x.origin.iata}-${x.dest.iata}`, await png(x))) set({ notice: t('搭乗券を画像で保存しました。', 'Saved the pass as a picture.') })
    } catch (e) { fail(e) }
    setSaving(false)
  }
  const field = (key: keyof typeof NONE) => ({ value: filter[key], onChange: (e: { target: { value: string } }) => setFilter({ ...filter, [key]: e.target.value }) })

  if (list?.length === 0 && !filtered) return (
    <div className="page empty"><h1>{t('搭乗券', 'Boarding passes')}</h1><p className="lead">{t('最初のフライトを終えると、搭乗券がここに残ります。', 'Finish your first flight and its boarding pass stays here.')}</p>
      <button type="button" className="primary" onClick={() => set({ screen: 'book' })}>{t('フライトを予約する', 'Book a flight')}</button></div>
  )
  return (
    <div className="page log">
      <h1>{t('搭乗券', 'Boarding passes')}</h1>
      <search className="filters">
        <input type="search" name="q" autoComplete="off" aria-label={t('タスク、都市、便名で検索', 'Search task, city or flight')} placeholder={t('タスク、都市、便名…', 'Task, city or flight…')} {...field('text')} />
        <select name="category" aria-label={t('カテゴリ', 'Category')} {...field('category')}>
          <option value="">{t('すべてのカテゴリ', 'All categories')}</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{category(c)}</option>)}
        </select>
        <label>{t('開始日', 'From')}<input type="date" name="from" {...field('from')} /></label>
        <label>{t('終了日', 'To')}<input type="date" name="to" {...field('to')} /></label>
      </search>
      {f && (
        <section className="log-detail" ref={detail} aria-label={t('選んだ搭乗券', 'Selected pass')}>
          <Used key={f.id} flight={f} />
          <div>
            <dl className="pairs">
              <div><dt>{f.completed ? t('訪れた街', 'City') : t('行き先', 'Bound for')}</dt><dd>{city(f.dest)}<small>{country(f.dest.country)}</small></dd></div>
              <div><dt>{t('集中時間', 'Focus')}</dt><dd>{span(f.focusMs)}</dd></div>
              <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(f.flownKm)}</dd></div>
              <div><dt>{f.completed ? t('到着', 'Landed') : t('途中着陸', 'Diverted')}</dt><dd>{date(f.endedAt)}<small>{time(f.departedAt)} – {time(f.endedAt)}</small></dd></div>
              <div><dt>{t('マイル', 'Miles')}</dt><dd>{number(f.miles)}</dd></div>
            </dl>
            <button type="button" className="quiet" disabled={saving} onClick={() => keep(f)}>{t('PNG画像で保存', 'Save as PNG')}</button>
          </div>
        </section>
      )}
      <ul className="passes" aria-label={t('搭乗券の一覧', 'All passes')}>
        {list?.map((x) => (
          <li key={x.id}>
            <button type="button" aria-current={x.id === f?.id || undefined} onClick={() => { setId(x.id); detail.current?.scrollIntoView({ block: 'nearest' }) }}>
              <Thumb flight={x} />
              <b>{x.completed ? city(x.dest) : t(`${city(x.dest)}へ、途中まで`, `Towards ${city(x.dest)}`)}</b><small>{date(x.departedAt)}{t('、', ', ')}{span(x.focusMs)}</small>
            </button>
          </li>
        ))}
      </ul>
      {list?.length === 0 && <div><p className="muted">{t('条件に合うフライトはありません。', 'No flights match.')}</p><button type="button" className="quiet" onClick={() => setFilter(NONE)}>{t('条件を消す', 'Clear filters')}</button></div>}
    </div>
  )
}
