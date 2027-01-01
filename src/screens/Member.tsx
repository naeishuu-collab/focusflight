import { useEffect, useState } from 'react'
import { achievement, city, country, date, number, tier, span } from '../format'
import { api, type Member as Data } from '../ipc'
import { fail, t } from '../store'
import { Icon } from '../ui'

/** Real cloud heights, the reason the tiers are in this order. */
const HEIGHT: Record<string, string> = { stratus: '2 km', altocumulus: '7 km', cirrus: '13 km', noctilucent: '80 km' }

/** Position on the scale, 0 to 1, where every tier takes an equal step. */
export function rise(miles: number, tiers: [string, number][]) {
  const next = tiers.findIndex((x) => miles < x[1])
  if (next < 0) return 1
  const low = tiers[next - 1][1]
  return (next - 1 + (miles - low) / (tiers[next][1] - low)) / (tiers.length - 1)
}

export function Member() {
  const [m, setM] = useState<Data | null>(null)
  useEffect(() => { api.member().then(setM, fail) }, [])
  if (!m) return <div className="page" aria-busy="true" />
  const miles = m.totals.miles
  const next = m.tiers.find((x) => miles < x[1])
  const byCountry = Map.groupBy(m.cities, ([a]) => a.country)

  return (
    <div className="page member">
      <h1 className="sr">{t('会員', 'Membership')}</h1>
      <div className="member-top">
        <div>
          <article className="card" data-tier={m.tier}>
            <svg viewBox="0 0 400 252" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 178C60 150 104 190 168 164S290 128 400 160V252H0z" opacity=".16" /><path d="M0 206c70-20 120 12 196-8s130-22 204-4v58H0z" opacity=".28" />
            </svg>
            <b>{t('雲路', 'Kumoji')}</b>
            <strong>{tier(m.tier)}</strong>
            <p><span>{t(`${number(miles)}マイル`, `${number(miles)} miles`)}</span>{m.since && <span>{t(`${date(m.since)}入会`, `Since ${date(m.since)}`)}</span>}</p>
          </article>
          <p className="lead">{next
            ? t(`${tier(next[0])}まで、あと${number(next[1] - miles)}マイル。集中およそ${span(Math.ceil((next[1] - miles) / 12) * 60_000)}です。`, `${number(next[1] - miles)} miles to ${tier(next[0])}, about ${span(Math.ceil((next[1] - miles) / 12) * 60_000)} of focus.`)
            : t('いちばん高い雲まで届きました。', 'You have reached the highest clouds there are.')}</p>
        </div>
        <div className="scale" style={{ '--rise': rise(miles, m.tiers) } as React.CSSProperties}>
          <i /><ol>{[...m.tiers].reverse().map(([k, need]) => (
            <li key={k} aria-current={k === m.tier || undefined} data-done={miles >= need || undefined}><b>{tier(k)}</b><span>{t(`上空 ${HEIGHT[k]}`, `${HEIGHT[k]} up`)}</span><span>{t(`${number(need)}マイル`, `${number(need)} miles`)}</span></li>
          ))}</ol>
        </div>
      </div>

      <section>
        <h2>{t('実績', 'Achievements')}</h2>
        <ul className="feats">{m.achievements.map(([k, have, need, at]) => {
          const [name, how] = achievement(k)
          return <li key={k} data-done={!!at || undefined}><b>{at && <Icon name="check" size={18} />}{name}</b><span>{how}</span><small>{at ? date(at) : `${number(Math.min(have, need))} / ${number(need)}`}</small></li>
        })}</ul>
      </section>

      <section>
        <h2>{t('訪れた街', 'Cities visited')}</h2>
        {m.cities.length === 0 && <p className="muted">{t('最後まで飛ぶと、到着した街が増えていきます。', 'Complete a flight and its city joins the list.')}</p>}
        <dl className="cities">{[...byCountry].map(([c, list]) => (
          <div key={c}><dt>{country(c)}</dt><dd>{list.map(([a, n]) => <span key={a.iata}>{city(a)}{n > 1 && <small>{t(`${n}回`, `×${n}`)}</small>}</span>)}</dd></div>
        ))}</dl>
      </section>
    </div>
  )
}
