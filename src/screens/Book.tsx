import { useEffect, useState } from 'react'
import { CATEGORIES, category, city, km, plane, PLANES, span } from '../format'
import { api, type Airport } from '../ipc'
import { fail, get, run, set, t, useStore } from '../store'
import { AirportField, Icon, Pass, Range, Segments, Silhouette, Switch } from '../ui'

const PRESETS = [25, 50, 90, 120, 180]

export function Book() {
  const flying = useStore((s) => !!s.session)
  const settings = useStore((s) => s.settings)
  const [from, setFrom] = useState<Airport>(get().home)
  const [to, setTo] = useState<Airport | null>(get().dest)
  const [minutes, setMinutes] = useState(settings.focusMin)
  const [breaks, setBreaks] = useState(false)
  const [task, setTask] = useState('')
  const [kind, setKind] = useState('study')
  const [aircraft, setAircraft] = useState('kamome')
  const [near, setNear] = useState<Airport[]>([])
  const [tasks, setTasks] = useState<string[]>([])
  const [route, setRoute] = useState<[number, number] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api.tasks().then(setTasks, fail); return () => set({ dest: null }) }, [])
  useEffect(() => {
    const id = setTimeout(() => api.destinations(from.iata, minutes).then(setNear, fail), 120)
    return () => clearTimeout(id)
  }, [from.iata, minutes])
  useEffect(() => {
    setRoute(null)
    if (to) api.route(from, to).then(setRoute, fail)
  }, [from.iata, to?.iata])

  const same = to?.iata === from.iata
  const roundMin = breaks && minutes > settings.roundMin ? settings.roundMin : 0
  const random = () => { const list = near.filter((a) => a.iata !== to?.iata); setTo(list[Math.floor(Math.random() * list.length)] ?? null) }
  const submit = async () => {
    if (!to || same) return
    setBusy(true)
    await run(api.book({ origin: from.iata, dest: to.iata, focusMin: minutes, roundMin, breakMin: settings.breakMin, task, category: kind, aircraft }))
    setBusy(false)
  }

  if (flying) return (
    <div className="page"><h1>{t('予約', 'Book')}</h1><p>{t('いまのフライトが終わると、次の便を予約できます。', 'You can book again once this flight ends.')}</p>
      <button type="button" className="primary" onClick={() => set({ screen: 'flight' })}>{t('フライトに戻る', 'Back to your flight')}</button></div>
  )

  return (
    <form className="page book" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <div className="book-form">
        <h1 className="sr">{t('フライトを予約', 'Book a flight')}</h1>
        <div className="route">
          <AirportField label={t('出発', 'From')} value={from} onChange={setFrom} />
          <button type="button" className="icon" aria-label={t('出発と到着を入れ替える', 'Swap from and to')} disabled={!to} onClick={() => { if (to) { setFrom(to); setTo(from) } }}><Icon name="swap" /></button>
          <AirportField label={t('到着', 'To')} value={to} onChange={setTo} />
        </div>
        {same && <p className="error" role="alert">{t('出発と到着が同じです。別の空港を選んでください。', 'From and to are the same. Choose another airport.')}</p>}

        <fieldset className="time">
          <legend>{t('集中時間', 'Focus time')}</legend>
          <output>{span(minutes * 60_000)}</output>
          <Range label={t('集中時間', 'Focus time')} min={5} max={240} step={5} value={minutes} text={span(minutes * 60_000)} onChange={setMinutes} />
          <div className="row small">{PRESETS.map((m) => <button type="button" key={m} aria-pressed={m === minutes} onClick={() => setMinutes(m)}>{span(m * 60_000)}</button>)}</div>
          <p className="near">{t('この時間で届く街', 'Within reach')}
            {near.slice(0, 5).map((a) => <button type="button" key={a.iata} aria-pressed={a.iata === to?.iata} onClick={() => setTo(a)}>{city(a)}</button>)}
            <button type="button" className="with-icon" onClick={random}><Icon name="shuffle" size={16} />{t('おまかせ', 'Surprise me')}</button>
          </p>
        </fieldset>

        <div className="setting">
          <div><b id="breaks">{t('途中で休憩する', 'Take breaks on the way')}</b>
            <p>{t(`${settings.roundMin}分ごとに${settings.breakMin}分。休憩中は機体も待ちます。`, `${settings.breakMin} min every ${settings.roundMin} min. The plane waits for you.`)}</p></div>
          <Switch labelledby="breaks" checked={breaks} onChange={setBreaks} />
        </div>

        <label className="field">{t('タスク', 'Task')}
          <input name="task" type="text" list="tasks" autoComplete="off" maxLength={80} placeholder={t('例: 第3章の演習問題…', 'e.g. Chapter 3 exercises…')} value={task} onChange={(e) => setTask(e.target.value)} />
        </label>
        <datalist id="tasks">{tasks.map((x) => <option key={x} value={x} />)}</datalist>
        <Segments label={t('カテゴリ', 'Category')} value={kind} onChange={setKind} options={CATEGORIES.map((c) => [c, category(c)])} />

        <div className="hangar" role="radiogroup" aria-label={t('機体', 'Aircraft')}>
          {PLANES.map((p) => (
            <label key={p}><input type="radio" name="aircraft" checked={p === aircraft} onChange={() => setAircraft(p)} /><Silhouette kind={p} /><span>{plane(p)}</span></label>
          ))}
        </div>
      </div>

      <aside className="book-pass">
        <Pass flight={{ id: `${from.iata}${to?.iata}${minutes}${aircraft}`, flightNo: '—', seat: '—', origin: from, dest: to ?? { ...from, iata: '—', city: t('未定', 'Undecided'), cityJa: '' }, focusMs: minutes * 60_000, departedAt: null, task, category: kind, aircraft, distanceKm: route?.[0] ?? 0 }} />
        <p className="muted">{to && !same && route
          ? t(`${km(route[0])}。実際は約${span(route[1] * 60_000)}の路線を、${span(minutes * 60_000)}で飛びます。`, `${km(route[0])}. About ${span(route[1] * 60_000)} in real life, flown in ${span(minutes * 60_000)}.`)
          : t('行き先を選ぶと、距離と所要時間がわかります。', 'Choose a destination to see the distance.')}</p>
        <button type="submit" className="primary wide" disabled={!to || same || busy}>{t('搭乗券を発行する', 'Issue boarding pass')}</button>
      </aside>
    </form>
  )
}
