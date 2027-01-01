import { useEffect, useRef, useState } from 'react'
import { giveBack, Globe } from '../Globe'
import { city, climb, instruments, km, number, span, timer } from '../format'
import { api } from '../ipc'
import { clock, get, run, save, set, setMini, t, useClock, useStore } from '../store'
import { Dialog, Icon, Pass, Range, Segments } from '../ui'
import type { Mode } from '../globe/engine'

export function Boarding() {
  const s = useStore((x) => x.session)!
  const [torn, setTorn] = useState(false)
  const leave = () => {
    setTorn(true)
    setTimeout(() => run(api.depart()), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 620)
  }
  return (
    <div className="page boarding">
      <h1>{t(`${city(s.plan.dest)}行き、搭乗中です。`, `Now boarding for ${city(s.plan.dest)}.`)}</h1>
      <Pass tear={torn} flight={{ ...s, ...s.plan }} />
      <div className="row">
        <button type="button" className="primary" autoFocus disabled={torn} onClick={leave}>{t('半券を切って離陸する', 'Tear the stub and take off')}</button>
        <button type="button" className="quiet" disabled={torn} onClick={() => run(api.end())}>{t('この便を取り消す', 'Cancel this flight')}</button>
      </div>
      {get().settings.block.enabled && <p className="muted with-icon"><Icon name="shield" />{t('離陸すると、集中保護が始まります。', 'Focus protection starts at takeoff.')}</p>}
    </div>
  )
}

const SOURCES = (): string[] => [t('機内', 'Cabin'), t('エンジン', 'Engine'), t('雨', 'Rain'), t('ホワイトノイズ', 'White noise'), t('ブラウンノイズ', 'Brown noise')]

export function Mixer() {
  const { mix, volume, muted } = useStore((s) => s.settings)
  return (
    <div className="mixer">
      <label><span>{t('全体の音量', 'Volume')}</span><Range label={t('全体の音量', 'Volume')} value={volume} onChange={(v) => save({ volume: v, muted: false })} /></label>
      {SOURCES().map((name, i) => (
        <label key={i}><span>{name}</span><Range label={name} value={mix[i]} onChange={(v) => save({ mix: mix.map((x, j) => (j === i ? v : x)) })} /></label>
      ))}
      <label className="check"><input type="checkbox" checked={muted} onChange={(e) => save({ muted: e.target.checked })} />{t('消音', 'Mute')}</label>
    </div>
  )
}

const SKIES: Record<string, number | undefined> = { auto: undefined, dawn: 0.03, day: 0.55, dusk: -0.02, night: -0.4 }

export function InFlight() {
  const s = useStore((x) => x.session)!
  const muted = useStore((x) => x.settings.muted)
  const elapsed = useStore((x) => x.settings.showElapsed)
  const c = useClock()!
  const [mode, setMode] = useState<Mode>('follow')
  const [sky, setSky] = useState('auto')
  const [panel, setPanel] = useState<'sound' | 'end' | 'release' | null>(null)
  const [quiet, setQuiet] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const { origin, dest, distanceKm } = s.plan

  // The controls step back when nobody is using them.
  useEffect(() => {
    let id = 0
    const wake = () => {
      setQuiet(false)
      clearTimeout(id)
      id = window.setTimeout(() => { if (!root.current?.querySelector('dialog, .popover, :focus-visible')) setQuiet(true) }, 4500)
    }
    wake()
    for (const e of ['pointermove', 'pointerdown', 'keydown']) addEventListener(e, wake)
    return () => { clearTimeout(id); for (const e of ['pointermove', 'pointerdown', 'keydown']) removeEventListener(e, wake) }
  }, [])
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.repeat || (e.target as HTMLElement).closest('input, button, dialog')) return
      if (e.key === ' ') run(get().session?.running ? api.pause() : api.resume())
      else if (e.key === '1') setMode('follow')
      else if (e.key === '2') setMode('globe')
      else if (e.key === '3') setMode('window')
      else if (e.key === 'm') save({ muted: !get().settings.muted })
      else return
      e.preventDefault()
    }
    addEventListener('keydown', press)
    return () => removeEventListener('keydown', press)
  }, [])

  const resting = s.phase === 'break'
  const progress = c.progress
  const up = climb(progress)
  const { altitude, speed } = instruments(up)
  const state = s.paused ? t('一時停止中', 'Paused') : ({
    takeoff: t('離陸しています', 'Taking off'), cruise: up === 1 ? t('巡航中', 'Cruising') : progress < 0.5 ? t('上昇中', 'Climbing') : t('降下中', 'Descending'), break: t('休憩', 'Break'), landing: t('着陸します', 'Landing'),
  } as Record<string, string>)[s.phase]
  const why = s.paused === 'sleep' ? t('PCがスリープしたため、その時点で止めました。', 'Your PC went to sleep, so the clock stopped there.')
    : s.paused === 'restart' ? t('アプリが閉じていた間は、集中時間に含めていません。', 'Time while the app was closed is not counted.') : ''
  const kept = Math.floor(c.focusMs / 60_000)

  return (
    <div ref={root} className="flight" data-quiet={quiet || undefined} data-mode={mode} data-paused={!!s.paused || undefined}>
      <Globe mode={mode} route={{ from: origin, to: dest }} aircraft={s.plan.aircraft} space keys live={s.running && !resting}
        progress={() => { const x = get(); return x.session ? clock(x.session, x.at).progress : 0 }} sunHeight={SKIES[sky]}
        label={mode === 'window' ? t('機内の窓から見た空', 'The sky from a cabin window') : t(`${city(origin)}から${city(dest)}へ飛ぶ飛行機`, `Aircraft flying from ${city(origin)} to ${city(dest)}`)} />

      <header>
        <div>
          <p className="phase" role="status">{state}</p>
          <p>{s.flightNo}{s.plan.task && <>{t('、', ', ')}{s.plan.task}</>}</p>
        </div>
        <Segments label={t('視点', 'View')} value={mode} onChange={setMode} options={[['follow', t('追従', 'Follow')], ['globe', t('地球', 'Globe')], ['window', t('窓', 'Window')]]} />
        <div className="tools">
          {s.guarded && <button type="button" className="icon" title={t('集中保護', 'Focus protection')} aria-label={t('集中保護がオン。緊急解除を開く', 'Focus protection is on. Open emergency release')} onClick={() => setPanel('release')}><Icon name="shield" /></button>}
          <button type="button" className="icon" title={t('音', 'Sound')} aria-label={t('環境音', 'Ambient sound')} aria-expanded={panel === 'sound'} onClick={() => setPanel(panel === 'sound' ? null : 'sound')}><Icon name={muted ? 'mute' : 'sound'} /></button>
          <button type="button" className="icon" title={t('ミニタイマー', 'Mini timer')} aria-label={t('ミニタイマーにする', 'Shrink to mini timer')} onClick={() => setMini(true)}><Icon name="mini" /></button>
          <button type="button" className="icon" title={t('ホーム', 'Home')} aria-label={t('飛行を続けたままホームへ', 'Home, keep flying')} onClick={() => set({ screen: 'home' })}><Icon name="home" /></button>
        </div>
      </header>

      {panel === 'sound' && <div className="popover" onKeyDown={(e) => { if (e.key === 'Escape') setPanel(null) }}><Mixer /></div>}
      {mode === 'window' && (
        <div className="skies"><Segments label={t('空の時間帯', 'Time of day')} value={sky} onChange={setSky} options={[['auto', t('現地', 'Local')], ['dawn', t('朝', 'Dawn')], ['day', t('昼', 'Day')], ['dusk', t('夕', 'Dusk')], ['night', t('夜', 'Night')]]} /></div>
      )}

      <footer>
        {why && <p className="why">{why}</p>}
        <div className="dial">
          <button type="button" className="icon big" aria-label={s.paused ? t('再開', 'Resume') : t('一時停止', 'Pause')} title={t('スペースキー', 'Space')} onClick={() => run(s.paused ? api.resume() : api.pause())}><Icon name={s.paused ? 'play' : 'pause'} size={26} /></button>
          <time role="timer">{resting ? timer(c.phaseLeftMs) : timer(elapsed ? Math.floor(c.focusMs / 1000) * 1000 : c.leftMs)}</time>
          <button type="button" className="icon big" aria-label={t('フライトを終える', 'End flight')} title={t('終える', 'End')} onClick={() => setPanel('end')}><Icon name="land" size={26} /></button>
        </div>
        <div className="track">
          <span><b translate="no">{origin.iata}</b>{city(origin)}</span>
          <div role="progressbar" aria-label={t('飛行の進み', 'Flight progress')} aria-valuenow={Math.round(progress * 100)}><i style={{ transform: `scaleX(${progress})` }} /></div>
          <span><b translate="no">{dest.iata}</b>{city(dest)}</span>
        </div>
        <dl className="gauges">
          <div><dt>{t('飛んだ距離', 'Flown')}</dt><dd>{km(distanceKm * progress)}</dd></div>
          <div><dt>{t('残りの距離', 'To go')}</dt><dd>{km(distanceKm * (1 - progress))}</dd></div>
          <div><dt>{t('高度', 'Altitude')}</dt><dd>{number(altitude)} m</dd></div>
          <div><dt>{t('速度', 'Speed')}</dt><dd>{number(s.running && !resting ? speed : 0)} km/h</dd></div>
        </dl>
      </footer>

      {panel === 'end' && (
        <Dialog title={t('ここで着陸しますか', 'Land here?')} onClose={() => setPanel(null)}>
          <p>{kept >= 1
            ? t(`ここまでの${span(c.focusMs)}は記録に残ります。${city(dest)}には到着しません。`, `Your ${span(c.focusMs)} so far will be saved. You will not reach ${city(dest)}.`)
            : t('まだ1分に満たないため、記録には残りません。', 'Less than a minute has passed, so nothing will be saved.')}</p>
          <div className="row"><button type="button" className="primary" autoFocus onClick={() => setPanel(null)}>{t('飛び続ける', 'Keep flying')}</button>
            <button type="button" className="quiet" onClick={() => run(api.end())}>{t('フライトを終える', 'End flight')}</button></div>
        </Dialog>
      )}
      {panel === 'release' && (
        <Dialog title={t('集中保護を解除しますか', 'Turn off protection?')} onClose={() => setPanel(null)}>
          <p>{t('この便が終わるまで、すべてのアプリとサイトを開けるようになります。タイマーは続きます。', 'All apps and sites open again until this flight ends. The timer keeps going.')}</p>
          <div className="row"><button type="button" className="primary" autoFocus onClick={() => setPanel(null)}>{t('保護を続ける', 'Stay protected')}</button>
            <button type="button" className="quiet" onClick={() => { run(api.release()); setPanel(null) }}>{t('緊急解除する', 'Release now')}</button></div>
        </Dialog>
      )}
    </div>
  )
}

export function Mini() {
  const s = useStore((x) => x.session)!
  const c = useClock()!
  // No 3D in the mini timer, so free the GPU straight away.
  useEffect(() => giveBack(0), [])
  return (
    <div className="mini" data-tauri-drag-region>
      <div data-tauri-drag-region>
        <span translate="no" data-tauri-drag-region>{s.plan.origin.iata} – {s.plan.dest.iata}{s.paused ? t(' 停止中', ' paused') : s.phase === 'break' ? t(' 休憩', ' break') : ''}</span>
        <time role="timer" data-tauri-drag-region>{timer(s.phase === 'break' ? c.phaseLeftMs : c.leftMs)}</time>
      </div>
      {s.phase !== 'boarding' && <button type="button" className="icon" aria-label={s.paused ? t('再開', 'Resume') : t('一時停止', 'Pause')} onClick={() => run(s.paused ? api.resume() : api.pause())}><Icon name={s.paused ? 'play' : 'pause'} /></button>}
      <button type="button" className="icon" aria-label={t('元の大きさに戻す', 'Back to full size')} onClick={() => setMini(false)}><Icon name="expand" /></button>
      <i style={{ transform: `scaleX(${c.progress})` }} />
    </div>
  )
}
