import { useEffect, useRef } from 'react'
import { api } from './ipc'
import type { Globe as Engine, View } from './globe/engine'
import { useStore } from './store'

// One WebGL context for the whole app, moved between screens and let go when
// no screen has used it for a while.
let shared: Promise<Engine> | null = null
let leaving = 0

function borrow() {
  clearTimeout(leaving)
  return (shared ??= import('./globe/engine').then(({ Globe }) => new Globe(api)))
}

export function giveBack(ms = 15_000) {
  clearTimeout(leaving)
  leaving = window.setTimeout(() => { shared?.then((g) => g.dispose()); shared = null }, ms)
}

/** For the developer's overlay: what the picture on screen was drawn from. */
export const readout = async () => (await shared)?.readout

type Props = Omit<View, 'fps' | 'quality' | 'calm' | 'online'> & { label: string; keys?: boolean; onPick?: (iata: string) => void }

export function Globe({ label, keys, onPick, ...view }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const engine = useRef<Engine | null>(null)
  const fps = useStore((s) => s.settings.fps)
  const quality = useStore((s) => s.settings.quality)
  const calm = useStore((s) => s.settings.calm)
  const online = useStore((s) => s.settings.earth === 'online')
  const full = { ...view, fps, quality, calm, online }
  const latest = useRef(full)
  latest.current = full
  const key = JSON.stringify(full)
  const pick = useRef(onPick)
  pick.current = onPick

  useEffect(() => {
    let gone = false
    borrow().then((g) => {
      if (gone) return
      engine.current = g
      g.pick = (iata) => pick.current?.(iata)
      g.attach(host.current!)
      g.set(latest.current)
    }).catch((e) => { console.error(e); host.current?.classList.add('failed') })
    let nap = 0
    const wake = () => {
      clearTimeout(nap)
      if (!document.hidden) engine.current?.wake()
      else nap = window.setTimeout(() => engine.current?.rest(), 20_000)
    }
    document.addEventListener('visibilitychange', wake)
    return () => {
      gone = true
      document.removeEventListener('visibilitychange', wake)
      clearTimeout(nap)
      engine.current?.detach()
      engine.current = null
      giveBack()
    }
  }, [])
  useEffect(() => engine.current?.set(latest.current), [key])

  useEffect(() => {
    if (!keys) return
    const press = (e: KeyboardEvent) => {
      const g = engine.current
      if (!g || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, select, dialog, [role=radiogroup]')) return
      const move = ({ ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] } as Record<string, [number, number]>)[e.key]
      if (move) g.turn(...move)
      else if (e.key === '+' || e.key === ';') g.zoom(0.9)
      else if (e.key === '-') g.zoom(1.1)
      else return
      e.preventDefault()
    }
    addEventListener('keydown', press)
    return () => removeEventListener('keydown', press)
  }, [keys])

  return <div ref={host} className="globe" role="img" aria-label={label} />
}
