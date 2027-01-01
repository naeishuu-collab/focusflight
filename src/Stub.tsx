import { useEffect, useRef } from 'react'
import { type Fall, paper } from './paper'
import { t } from './store'
import { drop, ENOUGH, grab, pull, release, resting, step, type Tear, want } from './tear'
import { CUT, SEAM, W } from './ticket'

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The part of the pass that is torn off by hand. `onTooth` fires as the
 * perforation gives way, `onTorn` once, when the stub has come off and fallen.
 * `auto` tears it without a hand, for the button; `onKept` says that this was called off.
 */
export type Hold = { torn: number; state: 'whole' | 'pulling' | 'enough' | 'short' }
export function Stub({ print, auto, onTooth, onTorn, onKept, onHold }: { print: (px: number) => HTMLCanvasElement; auto: boolean; onTooth: (teeth: number, off: boolean) => void; onTorn: () => void; onKept: () => void; onHold: (h: Hold) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const flat = useRef<HTMLCanvasElement>(null)
  const latest = useRef({ print, onTooth, onTorn, onKept, onHold })
  latest.current = { print, onTooth, onTorn, onKept, onHold }
  const start = useRef<() => void>(() => {})

  useEffect(() => {
    const el = box.current!, cv = canvas.current!, sheet = el.closest<HTMLElement>('.sheet')!
    const off = new AbortController()
    let tear: Tear | null = null, fall: Fall | null = null, skin = paper(cv)
    let frame = 0, last = 0, w = 0, h = 0, scale = 0, pointer = -1, gone = false, script: number | null = null
    let told = ''
    const tell = (state: Hold['state']) => { const torn = Math.round((tear?.front ?? 0) * 100), key = state + torn; if (key !== told) { told = key; latest.current.onHold({ torn, state }) } }
    let speed: [number, number] = [0, 0], seen: [number, number, number] = [0, 0, 0]

    // The sheet is drawn over the whole window, so that it can bend, swing and fall anywhere in it.
    let ox = 0, oy = 0, cw = 0, ch = 0, left = 0, top = 0
    const show = () => skin?.draw(tear, fall, w, h, (SEAM / (W - CUT)) * w, ox, oy, cw, ch)
    const fit = () => {
      const size = Math.min(3, devicePixelRatio), same = el.clientWidth === w && el.clientHeight === h && size === scale
      if (!el.clientWidth) return
      // Where the box lies when nothing leans, gives or is being printed: offsets know no transforms.
      let x = 0, y = 0
      for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) { x += e.offsetLeft - (e === el ? 0 : e.scrollLeft); y += e.offsetTop - (e === el ? 0 : e.scrollTop) }
      if (!same || innerWidth !== cw || innerHeight !== ch || Math.hypot(x - ox, y - oy) > 0.5) {
        cw = innerWidth; ch = innerHeight; ox = x; oy = y
        cv.width = cw * size; cv.height = ch * size
        Object.assign(cv.style, { width: `${cw}px`, height: `${ch}px`, left: `${-ox}px`, top: `${-oy}px` })
      }
      if (!same) {
        w = el.clientWidth; h = el.clientHeight; scale = size
        if (tear && !tear.off) cancel()
        repaint()
      }
      show()
    }
    const repaint = () => {
      const c = latest.current.print((w / (W - CUT)) * scale), f = flat.current!
      skin?.print(c)
      f.width = c.width; f.height = c.height; f.getContext('2d')?.drawImage(c, 0, 0)
      el.toggleAttribute('data-bends', !!skin)
    }
    // Client pixels are CSS pixels at any DPI or zoom. The box is measured when it is taken hold of: after that the pass gives with the pull.
    const hold = () => { fit(); const r = el.getBoundingClientRect(); left = r.x; top = r.y }
    const local = (e: PointerEvent): [number, number] => [e.clientX - left, e.clientY - top]
    /** The whole pass follows the hand a little: that is the pull one feels before a tie gives. */
    const give = () => {
      const soft = (n: number, most: number) => most * Math.tanh(n / (most * 9)), on = tear?.held && !tear.off && (pointer >= 0 || script !== null)
      sheet.style.transform = on ? `translate(${soft(tear!.at[0] - tear!.grab[0], 9).toFixed(1)}px, ${soft(tear!.at[1] - tear!.grab[1], 7).toFixed(1)}px) rotate(${(soft(tear!.at[1] - tear!.grab[1], 7) * 0.07).toFixed(2)}deg)` : ''
    }
    const run = () => { if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick) } }

    const tick = (now: number) => {
      frame = 0
      const ms = Math.min(40, Math.max(1, now - last)); last = now
      if (!tear) return
      if (fall) {
        fall.ms += ms
        fall.vy += ms * 0.0038
        fall.x += fall.vx * ms; fall.y += fall.vy * ms; fall.angle += fall.spin * ms
        if (fall.ms > 640 || still()) { finish(); return }
      } else {
        if (script !== null) {
          // The button and the keyboard pull with an even hand.
          script += ms
          const k = Math.min(1, script / 620), s = k * k * (3 - 2 * k)
          pull(tear, w * 0.6 + 46 * s, h * 0.35 + h * 0.75 * s * (tear.from < 0 ? -1 : 1))
        }
        const teeth = step(tear, ms)
        if (teeth) { latest.current.onTooth(teeth, tear.off); el.setAttribute('aria-valuenow', String(Math.round(tear.front * 100))) }
        if (pointer >= 0 || tear.going) tell(want(tear) >= ENOUGH ? 'enough' : 'pulling')
        if (tear.off) {
          const v = (n: number) => Math.max(-0.5, Math.min(0.5, n))
          fall = { ms: 0, x: tear.at[0] - tear.grab[0], y: tear.at[1] - tear.grab[1], vx: v(speed[0]) + 0.12, vy: v(speed[1]) * 0.6, angle: tear.angle, spin: 0.0011 * tear.from }
          el.dataset.off = ''
        } else if (resting(tear) && !tear.front) tear = null
      }
      give(); show()
      if (tear && (fall || (!tear.held && !resting(tear)) || tear.going || script !== null || pointer >= 0)) frame = requestAnimationFrame(tick)
    }
    const finish = () => {
      if (gone) return
      gone = true
      skin?.clear()
      latest.current.onTorn()
    }
    const cancel = () => { if (script !== null && !fall && !gone) latest.current.onKept(); script = null; pointer = -1; delete el.dataset.held; if (tear && !fall) { drop(tear); tell('whole'); run() } }
    /** The hand lets go of its own accord: far enough and the stub comes off, else the paper settles and says so. */
    const let_go = () => {
      pointer = -1; delete el.dataset.held
      if (!tear || fall) return
      const pulled = tear.from !== 0
      if (!release(tear)) tell(pulled ? 'short' : 'whole')
      run()
    }

    start.current = () => {
      if (fall || gone) return
      cancel()
      hold()
      tear = grab(w * 0.6, h * 0.35, h, tear)
      script = 0
      run()
    }

    const on = <K extends keyof HTMLElementEventMap>(name: K, f: (e: HTMLElementEventMap[K]) => void) => el.addEventListener(name, f, { signal: off.signal })
    on('pointerdown', (e) => {
      if (e.button || !e.isPrimary || fall || gone || script !== null || tear?.going) return
      e.preventDefault() // no text selection, no native drag
      pointer = e.pointerId
      // Keeps the paper in the hand outside the stub, and outside the window.
      el.setPointerCapture?.(pointer)
      el.dataset.held = ''
      hold()
      const [x, y] = local(e)
      tear = grab(x, y, h, tear)
      speed = [0, 0]; seen = [x, y, e.timeStamp]
      run()
    })
    on('pointermove', (e) => {
      if (e.pointerId !== pointer || !tear || fall) return
      // The button was let go where no event could reach us.
      if (!e.buttons) return let_go()
      const [x, y] = local(e), dt = Math.max(1, e.timeStamp - seen[2])
      speed = [speed[0] * 0.6 + ((x - seen[0]) / dt) * 0.4, speed[1] * 0.6 + ((y - seen[1]) / dt) * 0.4]
      seen = [x, y, e.timeStamp]
      pull(tear, x, y)
      run()
    })
    on('pointerup', (e) => {
      if (e.pointerId !== pointer) return
      if (tear && !fall) pull(tear, ...local(e))
      let_go()
    })
    for (const name of ['pointercancel', 'lostpointercapture'] as const) on(name, (e) => { if (e.pointerId === pointer) cancel() })
    on('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) start.current() }
    })
    addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel() }, { signal: off.signal })
    addEventListener('blur', cancel, { signal: off.signal })
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    // Moving to a screen with another scale changes the pixels, not the layout.
    addEventListener('resize', fit, { signal: off.signal })
    cv.addEventListener('webglcontextlost', (e) => e.preventDefault(), { signal: off.signal })
    cv.addEventListener('webglcontextrestored', () => { skin = paper(cv); repaint(); show() }, { signal: off.signal })
    fit()
    return () => { off.abort(); watch.disconnect(); cancelAnimationFrame(frame); cv.width = cv.height = 0 }
  }, [])
  useEffect(() => { if (auto) start.current() }, [auto])

  return (
    <div className="pass-stub" ref={box} tabIndex={0} role="slider" aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}
      aria-label={t('半券。Enterキーで切り取れます', 'Stub. Press Enter to tear it off')}>
      <canvas className="flat" ref={flat} style={{ left: `${(-SEAM / (W - CUT)) * 100}%`, width: `${((W - CUT + SEAM) / (W - CUT)) * 100}%` }} aria-hidden="true" />
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  )
}
