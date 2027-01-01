import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { AIRFRAMES } from './airframes'
import { category, city, country, date, place, plane, span, time } from './format'
import { api, type Airport } from './ipc'
import { t } from './store'

const ICONS = {
  arrow: 'M4 12h15M13 6l6 6-6 6',
  swap: 'M7 4 3 8l4 4M3 8h13M17 12l4 4-4 4M21 16H8',
  shuffle: 'M3 7h3c5 0 6 10 11 10h4M18 14l3 3-3 3M3 17h3c1.6 0 2.8-1 3.8-2.4M14 9.3C15 8 16 7 17.5 7H21M18 4l3 3-3 3',
  pause: 'M8.5 5v14M15.5 5v14',
  play: 'M8 5.5v13l10.5-6.5z',
  land: 'M3 20h18M4 10.5l2.2.5L8 13l4 1-3.5-8 2.3.6L16.5 15l3.5 1c1 .3 1.5 1 1.3 1.7-.2.7-1 1-2 .7L6 15.3c-1-.3-1.6-.9-1.7-1.8z',
  sound: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 10l5 5M21 10l-5 5',
  mini: 'M3 5h18v14H3zM12 12h6.5v4.5H12z',
  shield: 'M12 3l7.5 2.8v5.7c0 4.7-3.2 8-7.5 9.5-4.3-1.5-7.5-4.8-7.5-9.5V5.8z',
  home: 'M4 11l8-7 8 7v9h-5.5v-6h-5v6H4z',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
} as const

export function Icon({ name, size = 20 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  )
}

/** Side view drawn from the same proportions as the 3D model. */
export function Silhouette({ kind }: { kind: string }) {
  const { length: L, radius: R, engines } = AIRFRAMES[kind] ?? AIRFRAMES.kamome
  const k = 200 / 11.6, l = L * k, r = R * k, y = 46
  const x = 4
  return (
    <svg className="silhouette" viewBox="0 0 212 68" aria-hidden="true">
      <path fill="currentColor" d={`M${x} ${y + r * 0.25}C${x + r * 0.5} ${y - r * 0.8} ${x + r * 1.6} ${y - r} ${x + r * 3} ${y - r}H${x + l * 0.79}L${x + l * 0.9} ${y - r * 3.5}h${l * 0.055}L${x + l * 0.965} ${y - r * 0.95}L${x + l} ${y - r * 0.7}C${x + l * 0.88} ${y + r * 0.4} ${x + l * 0.76} ${y + r} ${x + l * 0.66} ${y + r}H${x + r * 2.4}C${x + r} ${y + r} ${x} ${y + r * 0.8} ${x} ${y + r * 0.25}z`} />
      {Array.from({ length: engines / 2 }, (_, i) => (
        <rect key={i} x={x + l * (0.36 + i * 0.11)} y={y + r * 0.75} width={l * 0.095} height={r * 0.95} rx={r * 0.4} fill="currentColor" />
      ))}
      <path d={`M${x + l * 0.4} ${y + r * 0.45}L${x + l * 0.6} ${y + r * 0.2}h${l * 0.06}L${x + l * 0.62} ${y + r * 0.62}z`} fill="var(--page)" />
    </svg>
  )
}

export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, ReactNode][]; onChange: (v: T) => void }) {
  const name = useId()
  return (
    <div className="segments" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <label key={v}>
          <input type="radio" name={name} checked={v === value} onChange={() => onChange(v)} />
          <span>{text}</span>
        </label>
      ))}
    </div>
  )
}

export function Switch({ checked, onChange, labelledby }: { checked: boolean; onChange: (v: boolean) => void; labelledby: string }) {
  return <input type="checkbox" role="switch" className="switch" checked={checked} aria-labelledby={labelledby} onChange={(e) => onChange(e.target.checked)} />
}

export function Range({ label, value, min = 0, max = 1, step = 0.01, text, onChange }: { label: string; value: number; min?: number; max?: number; step?: number; text?: string; onChange: (v: number) => void }) {
  return (
    <input type="range" aria-label={label} aria-valuetext={text} min={min} max={max} step={step} value={value}
      style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(+e.target.value)} />
  )
}

/** Native modal: focus trap, Escape and backdrop come with it. */
export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose() }}>
      <div><h2 id={id}>{title}</h2>{children}</div>
    </dialog>
  )
}

export function AirportField({ label, value, onChange }: { label: string; value: Airport | null; onChange: (a: Airport) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [found, setFound] = useState<Airport[] | null>(null)
  const [at, setAt] = useState(0)
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    let old = false
    api.airports(text).then((r) => { if (!old) { setFound(r); setAt(0) } }, console.error)
    return () => { old = true }
  }, [open, text])

  const close = (refocus = true) => { setOpen(false); setText(''); setFound(null); if (refocus) button.current?.focus() }
  const pick = (a?: Airport) => { if (a) { onChange(a); close() } }

  return (
    <div className="airport" onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget)) close(false) }}>
      <button type="button" ref={button} aria-haspopup="listbox" aria-expanded={open} aria-label={value ? `${label}: ${place(value)} ${value.iata}` : label} onClick={() => (open ? close() : setOpen(true))}>
        <small>{label}</small>
        <strong translate="no">{value?.iata ?? '—'}</strong>
        <span>{value ? place(value) : t('空港を選ぶ', 'Choose an airport')}</span>
      </button>
      {open && (
        <div className="picker">
          <input autoFocus type="text" role="combobox" aria-label={t(`${label}を検索`, `Search ${label}`)} aria-expanded="true" aria-controls={id} aria-activedescendant={found?.length ? `${id}-${at}` : undefined}
            autoComplete="off" spellCheck={false} placeholder={t('都市、空港、IATAコード…', 'City, airport or IATA code…')} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              const n = found?.length ?? 0
              if (e.key === 'ArrowDown' && n) setAt((at + 1) % n)
              else if (e.key === 'ArrowUp' && n) setAt((at + n - 1) % n)
              else if (e.key === 'Enter') pick(found?.[at])
              else if (e.key === 'Escape') close()
              else return
              e.preventDefault()
            }} />
          <ul id={id} role="listbox" aria-label={label}>
            {found?.map((a, i) => (
              <li key={a.iata} id={`${id}-${i}`} role="option" aria-selected={i === at} ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                onPointerDown={(e) => e.preventDefault()} onClick={() => pick(a)}>
                <b translate="no">{a.iata}</b><span>{place(a)}<small>{a.name}</small></span><em>{country(a.country)}</em>
              </li>
            ))}
          </ul>
          {found?.length === 0 && <p role="status">{t('見つかりません。英語の都市名か3文字のコードでも探せます。', 'No match. Try the city name or its three-letter code.')}</p>}
        </div>
      )}
    </div>
  )
}

export interface Ticket {
  id: string; flightNo: string; seat: string; origin: Airport; dest: Airport; focusMs: number
  departedAt: number | null; task: string; category: string; aircraft: string; distanceKm: number
}

function Barcode({ id }: { id: string }) {
  let seed = [...id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7)
  const bars = []
  for (let x = 0; x < 150;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const w = 1 + ((seed >>> 24) % 4)
    bars.push(<rect key={x} x={x} width={w} height="40" />)
    x += w + 1 + ((seed >>> 16) % 3)
  }
  return <svg className="barcode" viewBox="0 0 154 40" preserveAspectRatio="none" aria-hidden="true">{bars}</svg>
}

export function Pass({ flight: f, stamp, tear }: { flight: Ticket; stamp?: string; tear?: boolean }) {
  return (
    <article className="pass" data-torn={tear || undefined} aria-label={t(`搭乗券 ${f.origin.iata} から ${f.dest.iata}`, `Boarding pass ${f.origin.iata} to ${f.dest.iata}`)}>
      <div className="pass-main">
        <header><b>{t('雲路', 'Kumoji')}</b><span>{plane(f.aircraft)}</span></header>
        <div className="pass-route">
          <div><strong translate="no">{f.origin.iata}</strong><span>{city(f.origin)}</span></div>
          <svg viewBox="0 0 100 24" aria-hidden="true"><path d="M4 20Q50-8 96 20" fill="none" stroke="currentColor" strokeWidth="1.5" /><circle cx="4" cy="20" r="2.5" /><circle cx="96" cy="20" r="2.5" /></svg>
          <div><strong translate="no">{f.dest.iata}</strong><span>{city(f.dest)}</span></div>
        </div>
        <dl>
          <div className="wide"><dt>{t('タスク', 'Task')}</dt><dd>{f.task || category(f.category)}</dd></div>
          <div><dt>{t('集中時間', 'Focus')}</dt><dd>{span(f.focusMs)}</dd></div>
          <div><dt>{t('出発', 'Departure')}</dt><dd>{f.departedAt ? `${date(f.departedAt)} ${time(f.departedAt)}` : t('搭乗後すぐ', 'On boarding')}</dd></div>
        </dl>
        {stamp && <p className="stamp">{stamp}</p>}
      </div>
      <div className="pass-stub">
        <dl>
          <div><dt>{t('便名', 'Flight')}</dt><dd translate="no">{f.flightNo}</dd></div>
          <div><dt>{t('座席', 'Seat')}</dt><dd translate="no">{f.seat}</dd></div>
        </dl>
        <Barcode id={f.id} />
      </div>
    </article>
  )
}
