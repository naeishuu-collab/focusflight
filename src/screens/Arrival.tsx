import { useEffect, useRef } from 'react'
import { achievement, city, km, number, span, tier } from '../format'
import { api, type Arrival } from '../ipc'
import { get, run, set, setMini, t } from '../store'
import { Icon, Pass } from '../ui'

export function ArrivalScreen({ arrival: { flight: f, tier: now, tierBefore, unlocked } }: { arrival: Arrival }) {
  const next = useRef<HTMLButtonElement>(null)
  // Focus without scrolling, or a long list of badges would hide the headline.
  useEffect(() => next.current?.focus({ preventScroll: true }), [])
  // Landing is worth the full window.
  useEffect(() => { if (get().mini) setMini(false) }, [])
  const close = (screen: 'home' | 'book') => run(api.dismiss()).then(() => set({ screen }))
  return (
    <div className="page arrival">
      <h1>{f.completed ? t(`${city(f.dest)}に着きました。`, `Welcome to ${city(f.dest)}.`) : t('途中で着陸しました。', 'You landed early.')}</h1>
      <p className="lead">{f.completed
        ? t(`${span(f.focusMs)}、よく集中しました。`, `${span(f.focusMs)} of focus, well spent.`)
        : t(`${span(f.focusMs)}の集中を記録しました。`, `${span(f.focusMs)} of focus saved.`)}</p>
      <Pass flight={f} stamp={f.completed ? t('到着', 'Arrived') : t('途中着陸', 'Diverted')} />
      <dl className="pairs">
        <div><dt>{t('獲得マイル', 'Miles earned')}</dt><dd>+{number(f.miles)}</dd></div>
        <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(f.flownKm)}</dd></div>
      </dl>
      {now !== tierBefore && (
        <div className="promoted" data-tier={now}><p>{t('ランクが上がりました', 'You moved up')}</p><strong>{tier(tierBefore)} <Icon name="arrow" /> {tier(now)}</strong></div>
      )}
      {unlocked.length > 0 && (
        <ul className="unlocked">{unlocked.map((k) => { const [name, how] = achievement(k); return <li key={k}><Icon name="check" /><b>{name}</b><span>{how}</span></li> })}</ul>
      )}
      <div className="row">
        <button type="button" className="primary" ref={next} onClick={() => close('book')}>{t('次の便を予約する', 'Book the next flight')}</button>
        <button type="button" className="quiet" onClick={() => close('home')}>{t('ホームへ', 'Home')}</button>
      </div>
    </div>
  )
}
