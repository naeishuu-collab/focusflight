import { useEffect, useRef } from 'react'
import { achievement, category, city, km, number, span, tier, time } from '../format'
import { api, type Arrival } from '../ipc'
import { Stamp } from '../Stamp'
import { get, run, set, setMini, t } from '../store'
import { Icon } from '../ui'
import { Gate } from './Flight'

// The clock has stopped: any whole flight will do to find the gate.
const LEGS_ANY = [25, 70, 102, 116, 356, 1111, 1351, 1426, 1460, 1500].map((s) => s * 1000)

export function ArrivalScreen({ arrival: { flight: f, tier: now, tierBefore, unlocked } }: { arrival: Arrival }) {
  const next = useRef<HTMLButtonElement>(null)
  // Focus without scrolling, or a long list of badges would hide the headline.
  useEffect(() => next.current?.focus({ preventScroll: true }), [])
  // Landing is worth the full window.
  useEffect(() => { if (get().mini) setMini(false) }, [])
  const close = (screen: 'home' | 'book' | 'passport') => run(api.dismiss()).then(() => set({ screen, tab: 'stamps' }))
  return (
    <Gate route={{ from: f.origin, to: f.dest }} aircraft={f.aircraft} legs={LEGS_ANY} arrived={f.completed}>
      <div className="arrival">
        <h1>{f.completed ? t(`${city(f.dest)}に着きました。`, `Welcome to ${city(f.dest)}.`) : t('途中で着陸しました。', 'You landed early.')}</h1>
        <article className="visa" aria-label={t('この旅の記録', 'This journey')}>
          <div>
            <p>{t('集中した時間', 'Focus')}</p>
            <strong>{span(f.focusMs)}</strong>
            <p>{f.task || category(f.category)}</p>
            <dl>
              <div><dt>{t('区間', 'Route')}</dt><dd translate="no">{f.origin.iata} – {f.dest.iata}</dd></div>
              <div><dt>{t('飛行距離', 'Distance')}</dt><dd>{km(f.flownKm)}</dd></div>
              <div><dt>{t('時刻', 'Time')}</dt><dd>{time(f.departedAt)} – {time(f.endedAt)}</dd></div>
              <div><dt>{t('マイル', 'Miles')}</dt><dd>+{number(f.miles)}</dd></div>
            </dl>
          </div>
          {f.completed ? <Stamp at={f.dest} when={f.endedAt} fresh /> : <p className="nostamp">{t(`${city(f.dest)}のスタンプは、最後まで飛ぶと押されます。`, `Fly all the way for the ${city(f.dest)} stamp.`)}</p>}
        </article>
        {now !== tierBefore && <p className="won">{t('ランクが上がりました。', 'You moved up.')}<b>{tier(tierBefore)} <Icon name="arrow" /> {tier(now)}</b></p>}
        {unlocked.length > 0 && <ul className="won">{unlocked.map((k) => { const [name, how] = achievement(k); return <li key={k}><Icon name="check" /><b>{name}</b><span>{how}</span></li> })}</ul>}
        <p className="hint">{f.completed ? t('到着印を押した搭乗券を、パスポートに残しました。', 'Your stamped boarding pass is in your passport.') : t('搭乗券をパスポートに残しました。', 'Your boarding pass is in your passport.')}</p>
        <div className="row">
          <button type="button" className="primary" ref={next} onClick={() => close('book')}>{t('次の便を予約する', 'Book the next flight')}</button>
          {f.completed && <button type="button" className="quiet" onClick={() => close('passport')}>{t('パスポートを見る', 'See your passport')}</button>}
          <button type="button" className="quiet" onClick={() => close('home')}>{t('ホームへ', 'Home')}</button>
        </div>
      </div>
    </Gate>
  )
}
