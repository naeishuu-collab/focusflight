import { useEffect, useState } from 'react'
import { city, country, km, number, span } from '../format'
import { Globe } from '../Globe'
import { api, type Airport, type Flight, type Member, type Stats } from '../ipc'
import { arrivals, Stamp } from '../Stamp'
import { fail, get, run, set, t, useStore } from '../store'
import { Icon } from '../ui'

export function Home() {
  const home = useStore((s) => s.home)
  const minutes = useStore((s) => s.settings.focusMin)
  const session = useStore((s) => s.session)
  const [data, setData] = useState<{ stats: Stats; member: Member; flights: Flight[] } | null>(null)
  const [places, setPlaces] = useState<Airport[]>([])
  const [at, setAt] = useState(0)
  const dest = session ? session.plan.dest : places[at % places.length]

  useEffect(() => {
    Promise.all([api.stats('day'), api.member(), api.flights({})])
      .then(([stats, member, flights]) => setData({ stats, member, flights }), fail)
  }, [])
  useEffect(() => {
    // Flights are compressed, so reach further than real time would allow.
    api.destinations(home.iata, minutes * 6).then((list) => { setPlaces(list); setAt(Math.floor(Math.random() * list.length)) }, fail)
  }, [home.iata, minutes])

  const go = () => run(api.book({ origin: home.iata, dest: dest.iata, focusMin: minutes, roundMin: 0, breakMin: 0, task: '', category: 'study', aircraft: 'kamome', side: '', passenger: get().settings.passenger }))
  const today = data?.stats.todayMs ?? 0, T = data?.member.totals, seen = arrivals(data?.flights ?? []).slice(0, 4)

  return (
    <div className="home">
      <section className="hero" data-stage>
        {dest && <Globe mode="still" route={{ from: session?.plan.origin ?? home, to: dest }} shift={[0, 0.52]} zoom={1.75} space label={t(`${city(home)}から${city(dest)}への航路を示す地球儀`, `Globe showing the route from ${city(home)} to ${city(dest)}`)} />}
        <div className="hero-text">
          <h1>{session ? t('空の上です。', 'You are in the air.') : today ? t(`今日は${span(today)}、飛びました。`, `${span(today)} in the air today.`) : t('集中する時間を、旅に。', 'Turn focus into a journey.')}</h1>
          {session ? (
            <button type="button" className="primary" onClick={() => set({ screen: 'flight' })}>{t('フライトに戻る', 'Back to your flight')}</button>
          ) : dest && (
            <>
              <p className="offer"><span>{t(`${city(home)}から${city(dest)}へ、${span(minutes * 60_000)}。`, `${city(home)} to ${city(dest)} in ${span(minutes * 60_000)}.`)}</span>
                <button type="button" className="icon" aria-label={t('別の行き先にする', 'Try another destination')} title={t('別の行き先', 'Another destination')} onClick={() => setAt(at + 1)}><Icon name="shuffle" /></button></p>
              <div className="row">
                <button type="button" className="primary" onClick={go}>{t('この便に乗る', 'Take this flight')}</button>
                <button type="button" className="line" onClick={() => set({ screen: 'book', dest })}>{t('行き先を選ぶ', 'Choose a destination')}</button>
              </div>
            </>
          )}
        </div>
      </section>
      {T && seen.length > 0 && (
        <section className="so-far">
          <h2>{t(`これまでに、${km(T.flownKm)}。`, `${km(T.flownKm)} so far.`)}</h2>
          <p className="lead">{t(`${number(T.completed)}回着陸して、${number(T.cities)}の街を訪れました。集中した時間は${span(T.focusMs)}です。`, `${number(T.completed)} landings in ${number(T.cities)} cities, and ${span(T.focusMs)} of focus.`)}</p>
          <ul>{seen.map(({ flight: f }) => <li key={f.dest.iata}><Stamp at={f.dest} when={f.endedAt} /><span>{city(f.dest)}<small>{country(f.dest.country)}</small></span></li>)}</ul>
          <button type="button" className="link" onClick={() => set({ screen: 'passport', tab: 'stamps' })}>{t('パスポートを開く', 'Open your passport')}</button>
        </section>
      )}
    </div>
  )
}
