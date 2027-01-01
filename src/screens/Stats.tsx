import { useEffect, useState } from 'react'
import { category, km, number, span } from '../format'
import { api, type Stats as Data } from '../ipc'
import { fail, set, t, useStore } from '../store'
import { Segments } from '../ui'

type Range = 'day' | 'week' | 'month' | 'year'

/** A round number of minutes at or above the tallest bar. */
export function ceiling(ms: number) {
  const m = ms / 60_000
  return [15, 30, 60, 120, 180, 240, 360, 480, 720, 1440].find((x) => x >= m) ?? Math.ceil(m / 1200) * 1200
}

function labels(range: Range, n: number): string[] {
  const l = useStore((s) => s.settings.lang) === 'en' ? 'en-GB' : 'ja-JP'
  return Array.from({ length: n }, (_, i) => {
    if (range === 'day') return t(`${i}時`, `${i}:00`)
    if (range === 'week') return new Date(2024, 0, 1 + i).toLocaleDateString(l, { weekday: 'short' })
    if (range === 'month') return t(`${i + 1}日`, `${i + 1}`)
    return new Date(2024, i, 1).toLocaleDateString(l, { month: 'short' })
  })
}

function Bars({ range, values }: { range: Range; values: number[] }) {
  const names = labels(range, values.length)
  const top = ceiling(Math.max(...values))
  const every = range === 'day' ? 6 : range === 'month' ? 7 : 1
  return (
    <figure className="chart">
      <div className="plot">
        {[1, 0.5].map((g) => <span key={g} className="rule" style={{ bottom: `${g * 100}%` }}>{span(top * g * 60_000)}</span>)}
        <ol style={{ gridTemplateColumns: `repeat(${values.length}, 1fr)` }}>
          {values.map((v, i) => (
            <li key={i} tabIndex={v ? 0 : undefined} aria-label={`${names[i]} ${span(v)}`}>
              <i style={{ height: `${(v / (top * 60_000)) * 100}%` }} />
              <span className="tip" data-side={i > values.length * 0.8 ? 'left' : undefined}><b>{span(v)}</b>{names[i]}</span>
            </li>
          ))}
        </ol>
      </div>
      <ol className="ticks" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${values.length}, 1fr)` }}>
        {names.map((x, i) => <li key={i}>{i % every === 0 ? x : ''}</li>)}
      </ol>
    </figure>
  )
}

function Share({ title, rows }: { title: string; rows: [string, number][] }) {
  const top = Math.max(1, ...rows.map((r) => r[1]))
  return (
    <section>
      <h2>{title}</h2>
      <ul className="share">{rows.map(([name, ms]) => <li key={name}><span>{name}</span><b>{span(ms)}</b><i style={{ transform: `scaleX(${ms / top})` }} /></li>)}</ul>
    </section>
  )
}

export function Stats() {
  const [range, setRange] = useState<Range>('week')
  const [got, setGot] = useState<{ range: Range; data: Data } | null>(null)
  useEffect(() => {
    let old = false
    api.stats(range).then((data) => { if (!old) setGot({ range, data }) }, fail)
    return () => { old = true }
  }, [range])
  if (!got) return <div className="page" aria-busy="true" />
  const { data } = got
  const T = data.totals
  const shown = { day: data.todayMs, week: data.weekMs, month: data.monthMs, year: data.yearMs }[got.range]

  return (
    <div className="page stats">
      <div className="stats-head">
        <h1>{span(shown)}</h1>
        <Segments label={t('期間', 'Period')} value={range} onChange={setRange} options={[['day', t('今日', 'Today')], ['week', t('今週', 'This week')], ['month', t('今月', 'This month')], ['year', t('今年', 'This year')]]} />
      </div>
      <Bars range={got.range} values={data.buckets} />
      {shown === 0 && <p className="muted">{t('この期間のフライトはまだありません。', 'No flights in this period yet.')} <button type="button" className="link" onClick={() => set({ screen: 'book' })}>{t('予約する', 'Book one')}</button></p>}
      {shown > 0 && (
        <div className="halves">
          <Share title={t('カテゴリ別', 'By category')} rows={data.categories.map(([c, ms]) => [category(c), ms])} />
          <Share title={t('タスク別', 'By task')} rows={data.tasks.map(([x, ms]) => [x || t('名前なし', 'Untitled'), ms])} />
        </div>
      )}
      <section>
        <h2>{t('これまで', 'All time')}</h2>
        <dl className="pairs">
          <div><dt>{t('集中時間', 'Focus')}</dt><dd>{span(T.focusMs)}</dd></div>
          <div><dt>{t('フライト', 'Flights')}</dt><dd>{number(T.flights)}<small>{t(`完了 ${T.completed}`, `${T.completed} completed`)}</small></dd></div>
          <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(T.flownKm)}</dd></div>
          <div><dt>{t('連続日数', 'Streak')}</dt><dd>{t(`${T.streak}日`, `${T.streak} days`)}<small>{t(`最長 ${T.bestStreak}日`, `best ${T.bestStreak}`)}</small></dd></div>
          <div><dt>{t('訪れた街', 'Cities')}</dt><dd>{number(T.cities)}<small>{t(`${T.countries}か国`, `${T.countries} countries`)}</small></dd></div>
        </dl>
      </section>
    </div>
  )
}
