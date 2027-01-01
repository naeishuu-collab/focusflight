import { useEffect, useState } from 'react'
import { useDark } from '../App'
import { CATEGORIES, category, city, country, date, km, number, span, time } from '../format'
import { Globe } from '../Globe'
import { api, type Flight } from '../ipc'
import { fail, set, t } from '../store'
import { Pass } from '../ui'

const NONE = { text: '', category: '', from: '', to: '' }

export function Log() {
  const [filter, setFilter] = useState(NONE)
  const [list, setList] = useState<Flight[] | null>(null)
  const [id, setId] = useState('')
  const dark = useDark()
  const filtered = Object.values(filter).some(Boolean)

  useEffect(() => {
    let old = false
    const wait = setTimeout(() => api.flights(filter).then((r) => { if (!old) setList(r) }, fail), 120)
    return () => { old = true; clearTimeout(wait) }
  }, [filter])

  const f = list?.find((x) => x.id === id) ?? list?.[0]
  const field = (key: keyof typeof NONE) => ({ value: filter[key], onChange: (e: { target: { value: string } }) => setFilter({ ...filter, [key]: e.target.value }) })

  if (list?.length === 0 && !filtered) return (
    <div className="page"><h1>{t('搭乗記録', 'Flight log')}</h1><p className="lead">{t('最初のフライトを終えると、搭乗券がここに残ります。', 'Finish your first flight and its boarding pass stays here.')}</p>
      <button type="button" className="primary" onClick={() => set({ screen: 'book' })}>{t('フライトを予約する', 'Book a flight')}</button></div>
  )
  return (
    <div className="page log">
      <h1>{t('搭乗記録', 'Flight log')}</h1>
      <search className="filters">
        <input type="search" name="q" autoComplete="off" aria-label={t('タスク、都市、便名で検索', 'Search task, city or flight')} placeholder={t('タスク、都市、便名…', 'Task, city or flight…')} {...field('text')} />
        <select name="category" aria-label={t('カテゴリ', 'Category')} {...field('category')}>
          <option value="">{t('すべてのカテゴリ', 'All categories')}</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{category(c)}</option>)}
        </select>
        <label>{t('開始日', 'From')}<input type="date" name="from" {...field('from')} /></label>
        <label>{t('終了日', 'To')}<input type="date" name="to" {...field('to')} /></label>
      </search>
      <div className="log-body">
        <ul className="flights" aria-label={t('フライト一覧', 'Flights')}>
          {list?.map((x) => (
            <li key={x.id}>
              <button type="button" aria-current={x.id === f?.id || undefined} onClick={() => setId(x.id)}>
                <b translate="no">{x.origin.iata} – {x.dest.iata}</b><span>{span(x.focusMs)}</span>
                <small>{x.task || category(x.category)}</small><small>{date(x.departedAt)}</small>
              </button>
            </li>
          ))}
          {list?.length === 0 && <li><p className="muted">{t('条件に合うフライトはありません。', 'No flights match.')}</p><button type="button" className="quiet" onClick={() => setFilter(NONE)}>{t('条件を消す', 'Clear filters')}</button></li>}
        </ul>
        {f && (
          <div className="log-detail">
            <div className="log-map"><Globe mode="still" zoom={0.95} route={{ from: f.origin, to: f.dest }} space={dark} label={t(`${city(f.origin)}から${city(f.dest)}への航路`, `Route from ${city(f.origin)} to ${city(f.dest)}`)} /></div>
            <Pass key={f.id} flight={f} stamp={f.completed ? t('到着', 'Arrived') : t('途中着陸', 'Diverted')} />
            <dl className="pairs">
              <div><dt>{t('行き先', 'Destination')}</dt><dd>{city(f.dest)}<small>{country(f.dest.country)}</small></dd></div>
              <div><dt>{t('時刻', 'Time')}</dt><dd>{time(f.departedAt)}<small>{t(`着 ${time(f.endedAt)}`, `to ${time(f.endedAt)}`)}</small></dd></div>
              <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(f.flownKm)}</dd></div>
              <div><dt>{t('マイル', 'Miles')}</dt><dd>{number(f.miles)}</dd></div>
            </dl>
          </div>
        )}
      </div>
    </div>
  )
}
