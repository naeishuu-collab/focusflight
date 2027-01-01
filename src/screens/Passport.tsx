import { useEffect, useMemo, useState } from 'react'
import { achievement, city, country, date, km, number, span } from '../format'
import { Globe } from '../Globe'
import { api, type Flight, type Member as Data } from '../ipc'
import { arrivals, Stamp } from '../Stamp'
import { fail, set, t, useStore, type Tab } from '../store'
import { Segments } from '../ui'
import { Log } from './Log'
import { Member } from './Member'
import { Stats } from './Stats'

/** Everything that has been flown: the stamps, the passes, the hours and the membership. */
export function Passport() {
  const tab = useStore((s) => s.tab)
  return (
    <>
      <div className="tabs"><Segments<Tab> label={t('パスポート', 'Passport')} value={tab} onChange={(tab) => set({ tab })}
        options={[['stamps', t('スタンプ', 'Stamps')], ['log', t('搭乗券', 'Passes')], ['stats', t('集中の記録', 'Focus')], ['member', t('会員', 'Membership')]]} /></div>
      {tab === 'stamps' && <Stamps />}
      {tab === 'log' && <Log />}
      {tab === 'stats' && <Stats />}
      {tab === 'member' && <Member />}
    </>
  )
}

function Stamps() {
  const home = useStore((s) => s.home)
  const [data, setData] = useState<{ member: Data; flights: Flight[] } | null>(null)
  const [open, setOpen] = useState('')
  useEffect(() => { Promise.all([api.member(), api.flights({})]).then(([member, flights]) => setData({ member, flights }), fail) }, [])
  const list = useMemo(() => arrivals(data?.flights ?? []), [data])
  const one = list.find((x) => x.flight.dest.iata === open) ?? list[0]
  const pins = useMemo(() => (data?.member.cities ?? []).map(([a]) => ({ iata: a.iata, lat: a.lat, lon: a.lon, name: city(a), visited: true, chosen: a.iata === one?.flight.dest.iata })), [data, one])
  if (!data) return <div className="page" aria-busy="true" />
  const T = data.member.totals, last = data.member.achievements.filter((a) => a[3]).sort((a, b) => b[3]! - a[3]!)[0]

  if (!list.length) return (
    <div className="page empty"><h1>{t('まだ、まっさらです。', 'Not a single stamp yet.')}</h1>
      <p className="lead">{t('最後まで飛ぶと、着いた街のスタンプがここに押されます。', 'Fly to the end and the city you land in is stamped here.')}</p>
      <button type="button" className="primary" onClick={() => set({ screen: 'book' })}>{t('行き先を選ぶ', 'Choose a destination')}</button></div>
  )
  return (
    <div className="stamps">
      <section className="atlas">
        <Globe mode="still" pins={pins} route={one && { from: one.flight.origin, to: one.flight.dest }} shift={[0.2, 0]} zoom={1.12} space label={t(`訪れた${T.cities}の街を示す地球儀`, `Globe with the ${T.cities} cities visited`)} onPick={setOpen} />
        <div>
          <h1>{t(`${number(T.cities)}の街へ、`, `${number(T.cities)} ${T.cities === 1 ? 'city' : 'cities'},`)}<br />{t('飛びました。', 'by focus alone.')}</h1>
          <dl className="pairs">
            <div><dt>{t('国と地域', 'Countries')}</dt><dd>{number(T.countries)}</dd></div>
            <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(T.flownKm)}</dd></div>
            <div><dt>{t('集中時間', 'Focus')}</dt><dd>{span(T.focusMs)}</dd></div>
          </dl>
          {last && <p className="muted">{t(`いちばん新しい実績は「${achievement(last[0])[0]}」です。`, `Latest achievement: ${achievement(last[0])[0]}.`)}</p>}
        </div>
      </section>
      <section className="book-page" aria-label={t('スタンプ', 'Stamps')}>
        <header><b>{t('雲路 旅券', 'Kumoji Passport')}</b><span>{t(`拠点 ${city(home)}`, `Home ${city(home)}`)}</span></header>
        <ul>{list.map(({ flight: f, times }) => (
          <li key={f.dest.iata}>
            <button type="button" aria-pressed={f.dest.iata === one?.flight.dest.iata} onClick={() => setOpen(f.dest.iata)}>
              <Stamp at={f.dest} when={f.endedAt} />
              <b>{city(f.dest)}</b><small>{country(f.dest.country)}{times > 1 && t(`、${times}回`, `, ${times} times`)}</small>
            </button>
          </li>
        ))}</ul>
        {one && <p className="muted" role="status">{t(`${city(one.flight.dest)}には、${date(one.flight.endedAt)}に${span(one.flight.focusMs)}集中して着きました。`, `You first landed in ${city(one.flight.dest)} on ${date(one.flight.endedAt)}, after ${span(one.flight.focusMs)} of focus.`)}{one.flight.task && t(`「${one.flight.task}」に取り組みました。`, ` You were working on “${one.flight.task}”.`)}</p>}
      </section>
    </div>
  )
}
