import { useEffect, useMemo, useState } from 'react'
import { CATEGORIES, category, city, km, plane, PLANES, span } from '../format'
import { Globe } from '../Globe'
import { api, type Airport } from '../ipc'
import { fail, get, run, save, set, t, useStore } from '../store'
import { AirportField, Icon, Range, Segments, Silhouette, Switch } from '../ui'

const PRESETS = [25, 50, 90, 120, 180]

export function Book() {
  const flying = useStore((s) => !!s.session)
  const settings = useStore((s) => s.settings)
  const [from, setFrom] = useState<Airport>(get().home)
  const [to, setTo] = useState<Airport | null>(get().dest)
  const [minutes, setMinutes] = useState(settings.focusMin)
  const [breaks, setBreaks] = useState(false)
  const [passenger, setPassenger] = useState(settings.passenger)
  const [side, setSide] = useState<'' | 'left' | 'right'>('')
  const [task, setTask] = useState('')
  const [kind, setKind] = useState('study')
  const [aircraft, setAircraft] = useState('kamome')
  const [near, setNear] = useState<Airport[]>([])
  const [been, setBeen] = useState<Airport[]>([])
  const [tasks, setTasks] = useState<string[]>([])
  const [route, setRoute] = useState<[number, number] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { api.tasks().then(setTasks, fail); api.member().then((m) => setBeen(m.cities.map((c) => c[0])), fail); return () => set({ dest: null }) }, [])
  useEffect(() => {
    // A short sitting may still go far, so the planet offers near and distant places alike.
    const id = setTimeout(() => Promise.all([api.destinations(from.iata, minutes), api.destinations(from.iata, minutes * 6)])
      .then((l) => setNear([...new Map(l.flat().map((a) => [a.iata, a])).values()]), fail), 120)
    return () => clearTimeout(id)
  }, [from.iata, minutes])
  useEffect(() => {
    setRoute(null)
    if (to) api.route(from, to).then(setRoute, fail)
  }, [from.iata, to?.iata])

  const same = to?.iata === from.iata
  const all = useMemo(() => new Map([...near, ...been, ...(to ? [to] : [])].map((a) => [a.iata, a])), [near, been, to])
  const pins = useMemo(() => [...all.values()].filter((a) => a.iata !== from.iata && a.iata !== to?.iata).map((a) => ({ iata: a.iata, lat: a.lat, lon: a.lon, name: city(a), visited: been.some((b) => b.iata === a.iata) })), [all, been, from, to])
  const roundMin = breaks && minutes > settings.roundMin ? settings.roundMin : 0
  const random = () => { const list = near.filter((a) => a.iata !== to?.iata); setTo(list[Math.floor(Math.random() * list.length)] ?? null) }
  const submit = async () => {
    if (!to || same) return
    setBusy(true)
    if (passenger !== settings.passenger) save({ passenger })
    await run(api.book({ origin: from.iata, dest: to.iata, focusMin: minutes, roundMin, breakMin: settings.breakMin, task, category: kind, aircraft, side, passenger }))
    setBusy(false)
  }

  if (flying) return (
    <div className="page empty"><h1>{t('いまは空の上です。', 'You are in the air.')}</h1><p className="lead">{t('このフライトが終わると、次の便を予約できます。', 'You can book again once this flight ends.')}</p>
      <button type="button" className="primary" onClick={() => set({ screen: 'flight' })}>{t('フライトに戻る', 'Back to your flight')}</button></div>
  )

  return (
    <form className="book" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <Globe mode="still" pins={pins} route={to && !same ? { from, to } : undefined} shift={[0.2, 0]} zoom={1.05} space onPick={(iata) => { const a = all.get(iata); if (a) setTo(a) }}
        label={to ? t(`${city(from)}から${city(to)}への航路を示す地球儀`, `Globe showing the route from ${city(from)} to ${city(to)}`) : t('行き先を選ぶ地球儀', 'Globe for choosing a destination')} />
      <div className="desk">
        <h1>{to && !same ? t(`${city(to)}へ。`, `To ${city(to)}.`) : t('どこへ行きますか。', 'Where to?')}</h1>
        <div className="route">
          <AirportField label={t('出発', 'From')} value={from} onChange={setFrom} />
          <button type="button" className="icon" aria-label={t('出発と到着を入れ替える', 'Swap from and to')} disabled={!to} onClick={() => { if (to) { setFrom(to); setTo(from) } }}><Icon name="swap" /></button>
          <AirportField label={t('到着', 'To')} value={to} onChange={setTo} />
        </div>
        {same && <p className="error" role="alert">{t('出発と到着が同じです。別の空港を選んでください。', 'From and to are the same. Choose another airport.')}</p>}
        <p className="near">
          {near.slice(0, 4).map((a) => <button type="button" key={a.iata} aria-pressed={a.iata === to?.iata} onClick={() => setTo(a)}>{city(a)}</button>)}
          <button type="button" className="with-icon" onClick={random}><Icon name="shuffle" size={16} />{t('おまかせ', 'Surprise me')}</button>
        </p>

        <fieldset className="time">
          <legend>{t('集中時間', 'Focus time')}</legend>
          <output>{span(minutes * 60_000)}</output>
          <Range label={t('集中時間', 'Focus time')} min={5} max={240} step={5} value={minutes} text={span(minutes * 60_000)} onChange={setMinutes} />
          <div className="row small">{PRESETS.map((m) => <button type="button" key={m} aria-pressed={m === minutes} onClick={() => setMinutes(m)}>{span(m * 60_000)}</button>)}</div>
        </fieldset>

        <label className="field">{t('タスク', 'Task')}
          <input name="task" type="text" list="tasks" autoComplete="off" maxLength={80} placeholder={t('例: 第3章の演習問題…', 'e.g. Chapter 3 exercises…')} value={task} onChange={(e) => setTask(e.target.value)} />
        </label>
        <datalist id="tasks">{tasks.map((x) => <option key={x} value={x} />)}</datalist>

        <details onToggle={(e) => { if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'start' }) }}>
          <summary>{t('搭乗者、座席、休憩、機体', 'Passenger, seat, breaks and aircraft')}</summary>
          <label className="field">{t('搭乗者名', 'Passenger name')}
            <input name="passenger" type="text" autoComplete="off" maxLength={30} placeholder={t('ゲスト', 'Guest')} value={passenger} onChange={(e) => setPassenger(e.target.value)} />
          </label>
          <div className="setting"><b>{t('窓', 'Window')}</b><Segments label={t('窓', 'Window')} value={side} onChange={setSide} options={[['', t('おまかせ', 'Any')], ['left', t('左', 'Left')], ['right', t('右', 'Right')]]} /></div>
          <div className="setting">
            <div><b id="breaks">{t('途中で休憩する', 'Take breaks on the way')}</b>
              <p>{t(`${settings.roundMin}分ごとに${settings.breakMin}分。機体も待ちます。`, `${settings.breakMin} min every ${settings.roundMin} min. The plane waits.`)}</p></div>
            <Switch labelledby="breaks" checked={breaks} onChange={setBreaks} />
          </div>
          <Segments label={t('カテゴリ', 'Category')} value={kind} onChange={setKind} options={CATEGORIES.map((c) => [c, category(c)])} />
          <div className="hangar" role="radiogroup" aria-label={t('機体', 'Aircraft')}>
            {PLANES.map((p) => (
              <label key={p}><input type="radio" name="aircraft" checked={p === aircraft} onChange={() => setAircraft(p)} /><Silhouette kind={p} /><span>{plane(p)}</span></label>
            ))}
          </div>
        </details>
        <div className="go">
          <p className="muted">{to && !same && route
            ? t(`${km(route[0])}。実際は約${span(route[1] * 60_000)}の路線です。`, `${km(route[0])}. About ${span(route[1] * 60_000)} in real life.`)
            : t('地球儀を回して、街を選べます。', 'Turn the globe and pick a city.')}</p>
          <button type="submit" className="primary wide" disabled={!to || same || busy}>{t('搭乗券を発行する', 'Issue boarding pass')}</button>
        </div>
      </div>
    </form>
  )
}
