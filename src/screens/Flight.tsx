import { useEffect, useRef, useState, type ReactNode } from 'react'
import { giveBack, Globe } from '../Globe'
import { LEGS, type Leg } from '../flight/path'
import { useWay } from '../flight/use'
import { SKIES } from '../flight/weather'
import { city, km, number, span, time, timer } from '../format'
import { api, type Airport } from '../ipc'
import { clock, get, type Look, run, save, set, setMini, t, useClock, useStore } from '../store'
import { Debug } from '../Debug'
import { Ahead, Ground, Sources } from '../Earth'
import { Pass } from '../Pass'
import { type Hold, Stub } from '../Stub'
import { Dialog, Icon, Range, Segments } from '../ui'
import type { Mode } from '../globe/engine'

const HOURS: Record<string, number | undefined> = { auto: undefined, dawn: 0.05, day: 0.66, dusk: 0.035, night: -0.5 }
const LAMPS: Record<string, number | undefined> = { auto: undefined, off: 0, low: 0.35, full: 1.2 }

/** The look chosen for this flight, as the pictures take it. */
function useView() {
  const { side, hour, weather, lamp } = useStore((s) => s.look)
  return { side, sunHeight: HOURS[hour], weather: weather === 'auto' ? undefined : SKIES[weather], lamp: LAMPS[lamp] }
}

/** The aircraft at its stand, filling the window behind a boarding pass or a result. */
export function Gate({ route, aircraft, legs, arrived = false, children }: { route: { from: Airport; to: Airport }; aircraft: string; legs: number[]; arrived?: boolean; children: ReactNode }) {
  const view = useView()
  return (
    <div className="flight at-gate">
      <Globe mode="gate" {...view} route={route} aircraft={aircraft} legs={legs} space live focus={() => (arrived ? 1 : 0)}
        label={arrived ? t(`${city(route.to)}の到着ゲートに停まった飛行機`, `Aircraft parked at the gate in ${city(route.to)}`) : t(`${city(route.from)}の搭乗ゲートで待つ飛行機`, `Aircraft waiting at the gate in ${city(route.from)}`)} />
      {children}
    </div>
  )
}

export function Boarding() {
  const s = useStore((x) => x.session)!
  const [auto, setAuto] = useState(false)
  const [gone, setGone] = useState(0)
  const left = useRef(false)
  const [hold, setHold] = useState<Hold>({ torn: 0, state: 'whole' })
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    api.gate(true).catch(console.error)
    return () => { api.gate(false).catch(console.error) }
  }, [])
  // One stub, one departure: Rust ignores a second one too.
  const leave = async () => {
    if (left.current) return
    left.current = true
    setLeaving(true)
    await run(api.depart())
    // It did not go through. Hand out a whole pass so the flight is not stuck.
    if (get().session?.phase === 'boarding') { left.current = false; setLeaving(false); setHold({ torn: 0, state: 'whole' }); setAuto(false); setGone((n) => n + 1) }
  }
  return (
    <Gate route={{ from: s.plan.origin, to: s.plan.dest }} aircraft={s.plan.aircraft} legs={s.legs}>
      <button type="button" className="icon away" title={t('ホーム', 'Home')} aria-label={t('ホームへ戻る', 'Back to home')} onClick={() => set({ screen: 'home' })}><Icon name="home" /></button>
      <div className="boarding" data-leaving={leaving || undefined}>
        <h1>{t(`${city(s.plan.dest)}行き、搭乗中です。`, `Now boarding for ${city(s.plan.dest)}.`)}</h1>
        <Pass flight={{ ...s, ...s.plan }} stub={(print) => <Stub key={gone} print={print} auto={auto} onTooth={(teeth, off) => api.rip(teeth, off).catch(console.error)} onTorn={leave} onKept={() => setAuto(false)} onHold={setHold} />} />
        <p className="hint" role="status" data-state={hold.state}>{{
          whole: t('半券をつかんで、ミシン目に沿って引いてください。', 'Take hold of the stub and pull it along the perforation.'),
          pulling: t(`そのまま引いてください。${hold.torn}%`, `Keep pulling. ${hold.torn}%`),
          enough: t('手を離すと、切り取れます。', 'Let go and it comes off.'),
          short: hold.torn ? t(`${hold.torn}%まで切れました。続きから引けます。`, `${hold.torn}% torn. Pull again to go on from there.`) : t('もう少し長く引くと、切れ始めます。', 'Pull a little further and it starts to tear.'),
        }[hold.state]}</p>
        <i className="torn" style={{ transform: `scaleX(${hold.torn / 100})` }} aria-hidden="true" />
        <div className="row">
          <button type="button" className="primary" autoFocus disabled={auto} onClick={() => setAuto(true)}>{t('半券を切って搭乗する', 'Tear the stub and board')}</button>
          <button type="button" className="quiet" disabled={auto} onClick={() => run(api.end())}>{t('この便を取り消す', 'Cancel this flight')}</button>
        </div>
        <Ahead session={s} />
        {get().settings.block.enabled && <p className="hint">{t('出発すると、集中保護が始まります。', 'Focus protection starts at departure.')}</p>}
      </div>
    </Gate>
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

const VIEWS: Mode[] = ['window', 'chase', 'exterior', 'cinema', 'globe']

/** 1× on the ground; more when a long way is folded into the sitting. */
const pace = (r: number) => `×${r >= 9.95 ? number(r) : r.toFixed(Math.abs(r - 1) < 0.05 ? 0 : r < 0.95 ? 2 : 1)}`

/** What the crew would say as each part begins. Shown, never spoken: the voices in Windows may need the network. */
const says = (leg: Leg, to: string, no: string): string | undefined => ({
  pushback: t(`${no}便、${to}行きです。ただいま出発します。`, `This is flight ${no} to ${to}. We are departing now.`),
  taxi: t('滑走路へ向かっています。シートベルトをお締めください。', 'We are taxiing to the runway. Please fasten your seat belt.'),
  roll: t('まもなく離陸します。', 'We are about to take off.'),
  cruise: t('巡航高度に達しました。よい集中を。', 'We have reached our cruising height. Enjoy your focus.'),
  descent: t(`${to}に向けて降下を始めました。`, `We have begun our descent into ${to}.`),
  approach: t('まもなく着陸します。', 'We will be landing shortly.'),
  arrival: t(`${to}に着陸しました。ゲートへ向かっています。`, `We have landed in ${to} and are on our way to the gate.`),
} as Partial<Record<Leg, string>>)[leg]

export function InFlight() {
  const s = useStore((x) => x.session)!
  const muted = useStore((x) => x.settings.muted)
  const elapsed = useStore((x) => x.settings.showElapsed)
  const saved = useStore((x) => x.settings.view)
  const mode: Mode = VIEWS.includes(saved as Mode) ? (saved as Mode) : 'window'
  const setMode = (view: Mode) => save({ view })
  const c = useClock()!
  const look = useStore((x) => x.look), view = useView()
  const like = (patch: Partial<Look>) => set({ look: { ...get().look, ...patch } })
  const bare = useStore((x) => x.bare), announce = useStore((x) => x.settings.announce)
  const [debug, setDebug] = useState(false)
  const [panel, setPanel] = useState<'sound' | 'sky' | 'end' | 'release' | null>(null)
  const [quiet, setQuiet] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const { origin, dest, distanceKm } = s.plan
  const way = useWay(s)
  // Every number on the screen comes from this one state, and so does the picture.
  const now = way.state(c.focusMs)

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
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyD') { e.preventDefault(); setDebug((d) => !d); return }
      if (get().bare && (e.key === 'Escape' || e.key === 'h')) { set({ bare: false }); return }
      if (e.ctrlKey || e.altKey || e.repeat || (e.target as HTMLElement).closest('input, button, dialog')) return
      if (e.key === ' ') run(get().session?.running ? api.pause() : api.resume())
      else if (VIEWS[+e.key - 1]) setMode(VIEWS[+e.key - 1])
      else if (e.key === 'm') save({ muted: !get().settings.muted })
      else if (e.key === 's') like({ side: get().look.side === 'left' ? 'right' : 'left' })
      else if (e.key === 'h') set({ bare: true })
      else return
      e.preventDefault()
    }
    addEventListener('keydown', press)
    return () => removeEventListener('keydown', press)
  }, [])

  const resting = s.phase === 'break'
  const state = s.paused ? t('一時停止中', 'Paused') : resting ? t('休憩', 'Break') : ({
    pushback: t('プッシュバック', 'Pushback'), taxi: t('地上走行中', 'Taxiing'), roll: t('離陸滑走', 'Take-off roll'), liftoff: t('離陸', 'Lift-off'), climb: t('上昇中', 'Climbing'),
    cruise: t('巡航中', 'Cruising'), descent: t('降下中', 'Descending'), approach: t('着陸進入中', 'On approach'), landing: t('着陸', 'Landing'), arrival: t('ゲートへ移動中', 'Taxiing to the gate'),
  } as Record<Leg, string>)[now.leg]
  const i = LEGS.indexOf(now.leg), began = i ? s.legs[i - 1] : 0
  const line = announce && !s.paused && !resting && c.focusMs - began < Math.min(9000, (s.legs[i] - began) * 0.8) ? says(now.leg, city(dest), s.flightNo) : undefined
  const show = now.leg !== 'cruise' && !resting
  const why = s.paused === 'sleep' ? t('スリープしたため、その時点で止めました。', 'Your computer went to sleep, so the clock stopped there.')
    : s.paused === 'restart' ? t('アプリが閉じていた間は、集中時間に含めていません。', 'Time while the app was closed is not counted.') : ''
  const kept = Math.floor(c.focusMs / 60_000)

  return (
    <div ref={root} className="flight" data-quiet={quiet || undefined} data-mode={mode} data-paused={!!s.paused || undefined} data-bare={bare || undefined} onClick={bare ? () => set({ bare: false }) : undefined}>
      <Globe mode={mode} {...view} route={{ from: origin, to: dest }} aircraft={s.plan.aircraft} legs={s.legs} space keys live={s.running && !resting}
        progress={() => { const x = get(); return x.session ? way.state(clock(x.session, x.at).focusMs).share : 0 }} focus={() => { const x = get(); return x.session ? clock(x.session, x.at).focusMs : 0 }}
        label={mode === 'window' ? t('機内の窓から見た外の景色', 'The view from a cabin window') : t(`${city(origin)}から${city(dest)}へ飛ぶ飛行機`, `Aircraft flying from ${city(origin)} to ${city(dest)}`)} />

      <header>
        <div>
          <p className="phase" role="status">{state}</p>
          <p>{s.flightNo}{s.plan.task && <>{t('、', ', ')}{s.plan.task}</>}</p>
        </div>
        <Segments label={t('視点', 'View')} value={mode} onChange={setMode} options={[['window', t('窓', 'Window')], ['chase', t('追従', 'Chase')], ['exterior', t('外観', 'Exterior')], ['cinema', t('シネマ', 'Cinematic')], ['globe', t('地球', 'Globe')]]} />
        <div className="tools">
          {s.guarded && <button type="button" className="icon" title={t('集中保護', 'Focus protection')} aria-label={t('集中保護がオン。緊急解除を開く', 'Focus protection is on. Open emergency release')} onClick={() => setPanel('release')}><Icon name="shield" /></button>}
          {mode !== 'globe' && <button type="button" className="icon" title={t('眺め', 'Scene')} aria-label={t('眺め', 'Scene')} aria-expanded={panel === 'sky'} onClick={() => setPanel(panel === 'sky' ? null : 'sky')}><Icon name="sky" /></button>}
          <button type="button" className="icon" title={t('音', 'Sound')} aria-label={t('環境音', 'Ambient sound')} aria-expanded={panel === 'sound'} onClick={() => setPanel(panel === 'sound' ? null : 'sound')}><Icon name={muted ? 'mute' : 'sound'} /></button>
          <button type="button" className="icon" title={t('景色だけにする（H）', 'Only the view (H)')} aria-label={t('景色だけにする', 'Only the view')} onClick={(e) => { e.stopPropagation(); setPanel(null); set({ bare: true, notice: t('クリックかHキーで、表示が戻ります。', 'Click or press H to bring the controls back.') }) }}><Icon name="eye" /></button>
          <button type="button" className="icon" title={t('ミニタイマー', 'Mini timer')} aria-label={t('ミニタイマーにする', 'Shrink to mini timer')} onClick={() => setMini(true)}><Icon name="mini" /></button>
          <button type="button" className="icon" title={t('ホーム', 'Home')} aria-label={t('飛行を続けたままホームへ', 'Home, keep flying')} onClick={() => set({ screen: 'home' })}><Icon name="home" /></button>
        </div>
      </header>

      {panel === 'sound' && <div className="popover" onKeyDown={(e) => { if (e.key === 'Escape') setPanel(null) }}><Mixer /></div>}
      {panel === 'sky' && mode !== 'globe' && (
        <div className="popover sky" onKeyDown={(e) => { if (e.key === 'Escape') setPanel(null) }}>
          {mode === 'window' && <>
            <span>{t('座席', 'Seat')}</span>
            <Segments label={t('座席', 'Seat')} value={look.side} onChange={(side) => like({ side })} options={[['left', t('左の窓', 'Left window')], ['right', t('右の窓', 'Right window')]]} />
            <span>{t('機内照明', 'Cabin lights')}</span>
            <Segments label={t('機内照明', 'Cabin lights')} value={look.lamp} onChange={(lamp) => like({ lamp })} options={[['auto', t('自動', 'Auto')], ['off', t('消灯', 'Off')], ['low', t('暗め', 'Low')], ['full', t('明るめ', 'Bright')]]} />
          </>}
          <span>{t('時間帯', 'Time of day')}</span>
          <Segments label={t('時間帯', 'Time of day')} value={look.hour} onChange={(hour) => like({ hour })} options={[['auto', t('現地', 'Local')], ['dawn', t('朝', 'Dawn')], ['day', t('昼', 'Day')], ['dusk', t('夕', 'Dusk')], ['night', t('夜', 'Night')]]} />
          <span>{t('天気', 'Weather')}</span>
          <Segments label={t('天気', 'Weather')} value={look.weather} onChange={(weather) => like({ weather })} options={[['auto', t('おまかせ', 'Any')], ['clear', t('晴れ', 'Clear')], ['cloud', t('曇り', 'Cloudy')], ['rain', t('雨', 'Rain')], ['fog', t('霧', 'Fog')]]} />
          <Ground />
        </div>
      )}

      {mode !== 'globe' && <Sources />}

      <footer>
        <p className="says" data-on={!!line || !!why || undefined}>{why || line}</p>
        {show && s.running && <button type="button" className="quiet skip" onClick={() => run(api.skip())}>{i < 5 ? t('離陸の演出をスキップ', 'Skip the departure') : t('到着の演出をスキップ', 'Skip the arrival')}</button>}
        <div className="bar">
          <div className="dial">
            <time role="timer">{resting ? timer(c.phaseLeftMs) : timer(elapsed ? Math.floor(c.focusMs / 1000) * 1000 : c.leftMs)}</time>
            <button type="button" className="icon big" aria-label={s.paused ? t('再開', 'Resume') : t('一時停止', 'Pause')} title={t('スペースキー', 'Space')} onClick={() => run(s.paused ? api.resume() : api.pause())}><Icon name={s.paused ? 'play' : 'pause'} size={24} /></button>
            <button type="button" className="icon big" aria-label={t('フライトを終える', 'End flight')} title={t('終える', 'End')} onClick={() => setPanel('end')}><Icon name="land" size={24} /></button>
          </div>
          <div className="track">
            <span><b translate="no">{origin.iata}</b>{city(origin)}</span>
            <div role="progressbar" aria-label={t('飛行の進み', 'Flight progress')} aria-valuenow={Math.round(now.share * 100)}><i style={{ transform: `scaleX(${now.share})` }} /></div>
            <span><b translate="no">{dest.iata}</b>{s.running && !resting && !s.plan.roundMs ? t(`${time((Date.now() + c.leftMs) / 1000)}着`, `at ${time((Date.now() + c.leftMs) / 1000)}`) : city(dest)}</span>
          </div>
          <dl className="gauges">
            <div><dt>{t('残りの距離', 'To go')}</dt><dd>{km(way.left(c.focusMs, distanceKm * 1000) / 1000)}</dd></div>
            <div><dt>{t('高度', 'Altitude')}</dt><dd>{number(Math.round(now.y / 10) * 10)} m</dd></div>
            <div><dt>{t('速度', 'Speed')}</dt><dd>{number(Math.round((now.speed * 3.6) / 5) * 5)} km/h</dd></div>
            <div title={t('長い旅を集中時間に収めるため、上空では時間を速めて飛びます。残りの距離は、速度とこの倍率のとおりに減ります。', 'Time runs faster up here, to fit a long journey into your focus. The distance falls by speed times this.')}><dt>{t('時間の進み', 'Time')}</dt><dd>{s.running && !resting ? pace(now.rate) : t('停止中', 'Stopped')}</dd></div>
          </dl>
        </div>
      </footer>

      {debug && <Debug />}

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
