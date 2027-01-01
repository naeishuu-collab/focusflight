import { useEffect, useState } from 'react'
import { useDark } from '../App'
import { city, country, date, number, span, tier } from '../format'
import { Globe } from '../Globe'
import { api, type Airport, type Flight, type Member, type Stats } from '../ipc'
import { fail, get, run, set, t, useStore } from '../store'
import { Icon } from '../ui'

export function Home() {
  const home = useStore((s) => s.home)
  const minutes = useStore((s) => s.settings.focusMin)
  const session = useStore((s) => s.session)
  const dark = useDark()
  const [data, setData] = useState<{ stats: Stats; member: Member; recent: Flight[] } | null>(null)
  const [places, setPlaces] = useState<Airport[]>([])
  const [at, setAt] = useState(0)
  const dest = places[at % places.length]

  useEffect(() => {
    Promise.all([api.stats('day'), api.member(), api.flights({ limit: 4 })])
      .then(([stats, member, recent]) => setData({ stats, member, recent }), fail)
  }, [])
  useEffect(() => {
    // Flights are compressed, so reach further than real time would allow.
    api.destinations(home.iata, minutes * 6).then((list) => { setPlaces(list); setAt(Math.floor(Math.random() * list.length)) }, fail)
  }, [home.iata, minutes])

  const go = () => {
    const s = get().settings
    run(api.book({ origin: home.iata, dest: dest.iata, focusMin: s.focusMin, roundMin: 0, breakMin: 0, task: '', category: 'study', aircraft: 'kamome' }))
  }
  const today = data?.stats.todayMs ?? 0

  return (
    <div className="home">
      <section className="hero">
        {dest && <Globe mode="still" route={{ from: home, to: dest }} shift={[0.21, 0.09]} zoom={1.34} space={dark} label={t(`${city(home)}から${city(dest)}への航路を示す地球儀`, `Globe showing the route from ${city(home)} to ${city(dest)}`)} />}
        <div className="hero-text">
          <h1>{today ? t(`今日は${span(today)}、`, `${span(today)} in the air`) : t('今日の一便を、', 'Ready for')}<br />{today ? t('集中しました。', 'today.') : t('飛ばしましょう。', 'today’s flight?')}</h1>
          {session ? (
            <button type="button" className="primary" onClick={() => set({ screen: 'flight' })}>{t('フライトに戻る', 'Back to your flight')}</button>
          ) : dest && (
            <>
              <p className="offer">
                <span>{city(home)}</span><Icon name="arrow" /><span>{city(dest)}</span>
                <button type="button" className="icon" aria-label={t('別の行き先にする', 'Try another destination')} onClick={() => setAt(at + 1)}><Icon name="shuffle" /></button>
              </p>
              <p className="muted">{country(dest.country)}{t('、', ', ')}{span(minutes * 60_000)}</p>
              <div className="row">
                <button type="button" className="primary" onClick={go}>{t('この便に乗る', 'Take this flight')}</button>
                <button type="button" className="quiet" onClick={() => set({ screen: 'book', dest })}>{t('時間や行き先を変える', 'Change time or place')}</button>
              </div>
            </>
          )}
        </div>
      </section>
      <section className="home-below" aria-busy={!data}>
        <div>
          <h2>{t('最近のフライト', 'Recent flights')}</h2>
          {data?.recent.length === 0 && <p className="muted">{t('着陸した便が、ここに並びます。', 'Flights appear here once you land.')}</p>}
          <ul className="recent">
            {data?.recent.map((f) => (
              <li key={f.id}>
                <b translate="no">{f.origin.iata} – {f.dest.iata}</b><span>{f.task || city(f.dest)}</span><span>{span(f.focusMs)}</span><time>{date(f.departedAt)}</time>
              </li>
            ))}
          </ul>
        </div>
        {data && (
          <div>
            <h2>{t('会員', 'Membership')}</h2>
            <dl className="pairs">
              <div><dt>{t('ランク', 'Tier')}</dt><dd>{tier(data.member.tier)}</dd></div>
              <div><dt>{t('マイル', 'Miles')}</dt><dd>{number(data.member.totals.miles)}</dd></div>
              <div><dt>{t('連続', 'Streak')}</dt><dd>{t(`${data.member.totals.streak}日`, `${data.member.totals.streak} days`)}</dd></div>
            </dl>
          </div>
        )}
      </section>
    </div>
  )
}
