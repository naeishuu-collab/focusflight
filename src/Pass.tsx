import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { api } from './ipc'
import { t, useStore } from './store'
import { cut, CUT, facts, H, kept, sheet, SEAM, type Ticket, W } from './ticket'

/** The printer feeds in eight pulls: how many, seconds from one to the next, seconds moving. audio.rs has the same. */
const FEED = [8, 0.11, 0.078] as const
let printed = ''

/** What is on the paper, for those who do not see the picture. */
function Spoken({ flight }: { flight: Ticket }) {
  const x = facts(flight)
  return (
    <dl className="sr">{([
      [t('搭乗者名', 'Passenger'), x.name], [t('便名', 'Flight'), x.flight], [t('搭乗日', 'Date'), x.day], [t('クラス', 'Class'), x.cabin],
      [t('搭乗口', 'Gate'), x.gate], [t('搭乗開始', 'Boarding'), x.boarding], [t('座席', 'Seat'), x.seat], [t('搭乗グループ', 'Group'), x.group],
      [t('出発予定', 'Departs'), x.leaves], [t('到着予定', 'Arrives'), x.due], [t('予約番号', 'Booking'), x.ref],
      [t('集中時間', 'Focus'), x.focus], [t('飛行距離', 'Distance'), x.distance], [t('タスク', 'Task'), x.task],
    ] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  )
}

/** Draws into a canvas at the size it is shown, and again when that or the screen changes. */
function useInk(draw: (canvas: HTMLCanvasElement, px: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current!
    let was = 0
    const fit = () => { const px = (c.parentElement!.clientWidth / W) * Math.min(3, devicePixelRatio); if (px && Math.abs(px - was) > 0.001) draw(c, (was = px)) }
    const watch = new ResizeObserver(fit)
    watch.observe(c.parentElement!); addEventListener('resize', fit); fit()
    return () => { watch.disconnect(); removeEventListener('resize', fit) }
  }, deps)
  return ref
}
const copy = (to: HTMLCanvasElement, from: HTMLCanvasElement) => { to.width = from.width; to.height = from.height; to.getContext('2d')?.drawImage(from, 0, 0) }

/** A pass in the hand: fresh from the printer, its stub still on. `stub` gets the picture of the part that tears off. */
export function Pass({ flight: f, stub }: { flight: Ticket; stub: (print: (px: number) => HTMLCanvasElement) => ReactNode }) {
  const calm = useStore((s) => s.settings.calm), lang = useStore((s) => s.settings.lang)
  const article = useRef<HTMLElement>(null), tray = useRef<HTMLDivElement>(null)
  const key = [f.id, lang, f.passenger]
  // Both halves come from one printing.
  const last = useRef<{ px: number; key: string; whole: HTMLCanvasElement } | null>(null)
  const whole = (px: number) => { const k = key.join(); if (last.current?.px !== px || last.current.key !== k) last.current = { px, key: k, whole: sheet(f, px) }; return last.current.whole }
  const main = useInk((c, px) => copy(c, cut(whole(px), 'main', f.id, px)), key)

  useEffect(() => {
    const el = article.current!
    const still = calm || matchMedia('(prefers-reduced-motion: reduce)').matches
    // Printed once. Coming back to the gate finds it lying there.
    if (printed === f.id || still || !el.animate || Date.now() / 1000 - (f.issuedAt ?? 0) > 6) { printed = f.id; return }
    printed = f.id
    const [n, every, moving] = FEED, feed = n * every, all = (feed + 0.42) * 1000, frames: Keyframe[] = []
    const at = (s: number, transform: string, easing = 'linear') => frames.push({ offset: (s * 1000) / all, transform, easing })
    for (let i = 0; i < n; i++) { const y = (k: number) => `translateY(${-103 + (k / n) * 99}%)`; at(i * every, y(i)); at(i * every + moving, y(i + 1)) }
    at(feed + 0.03, 'translateY(-4%)', 'cubic-bezier(.3, 0, .7, 1)')
    at(feed + 0.13, 'translateY(1.6%) rotate(.35deg)', 'cubic-bezier(.3, 0, .3, 1)')
    at(feed + 0.42, 'none')
    tray.current!.dataset.printing = ''
    const go = el.animate(frames, { duration: all, fill: 'backwards' })
    go.pause()
    let here = true, began = 0, last = 0, smooth = 0, frame = 0
    // Setting up the stand behind it can hold the page up for a moment, and the printing would be over unseen.
    const wait = (now: number) => {
      began ||= now
      smooth = now - last < 60 ? smooth + 1 : 0
      last = now
      if (now - began < 6000 && (smooth < 3 || (now - began < 2500 && !document.querySelector('.at-gate .globe.ready')))) { frame = requestAnimationFrame(wait); return }
      go.play()
      go.ready.then(() => api.issue().catch(console.error), () => {})
    }
    frame = requestAnimationFrame(wait)
    const done = () => { if (here && tray.current) delete tray.current.dataset.printing }
    go.finished.then(done, done)
    return () => { here = false; printed = ''; cancelAnimationFrame(frame); go.cancel() }
  }, [f.id])

  // It leans a little towards the pointer, as a card does on the fingers. Not while it is pulled.
  useEffect(() => {
    if (calm || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = article.current!
    const lean = (e: PointerEvent) => {
      if (e.buttons) return
      el.style.setProperty('--rx', `${((0.5 - e.clientY / innerHeight) * 5).toFixed(2)}deg`); el.style.setProperty('--ry', `${((e.clientX / innerWidth - 0.5) * 6).toFixed(2)}deg`)
    }
    addEventListener('pointermove', lean)
    return () => removeEventListener('pointermove', lean)
  }, [calm])

  return (
    <div className="tray" ref={tray}>
      <i className="slot" aria-hidden="true" />
      <article className="pass" ref={article} style={{ '--cut': `${(CUT / W) * 100}%`, aspectRatio: `${W} / ${H}` } as React.CSSProperties} aria-label={t(`搭乗券 ${f.origin.iata} から ${f.dest.iata}`, `Boarding pass ${f.origin.iata} to ${f.dest.iata}`)}>
        <div className="sheet">
          <canvas className="pass-main" ref={main} style={{ width: `${((CUT + SEAM) / W) * 100}%` }} aria-hidden="true" />
          {stub((px) => cut(whole(px), 'stub', f.id, px))}
        </div>
        <Spoken flight={f} />
      </article>
    </div>
  )
}

/** A pass that has been used: what stays after the stub is gone, with its stamp. `thumb` leaves the words to what it stands in. */
export function Used({ flight: f, thumb }: { flight: Ticket; thumb?: boolean }) {
  const lang = useStore((s) => s.settings.lang)
  const ref = useInk((c, px) => copy(c, kept(f, px * (W / (CUT + SEAM)))), [f.id, lang])
  return <div className="used"><canvas ref={ref} style={{ aspectRatio: `${CUT + SEAM} / ${H}` }} aria-hidden="true" />{!thumb && <Spoken flight={f} />}</div>
}
