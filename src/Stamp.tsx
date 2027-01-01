import { useId } from 'react'
import { seedOf } from './flight/weather'
import { country } from './format'
import type { Airport, Flight } from './ipc'

const INKS = ['#1f4e8c', '#a3281f', '#1d6b4a', '#5a3a86', '#8a4b10', '#22616e']

/** An arrival stamp. Shape, ink and tilt belong to the city, so the same place always leaves the same mark. */
export function Stamp({ at, when, fresh }: { at: Airport; when: number; fresh?: boolean }) {
  const id = useId(), seed = seedOf(at.iata + at.city), ink = INKS[seed % INKS.length], shape = seed % 4, tilt = (seed % 17) - 8
  const day = new Date(when * 1000), date = `${String(day.getDate()).padStart(2, '0')} ${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][day.getMonth()]} ${day.getFullYear()}`
  const name = at.city.toUpperCase().slice(0, 18), size = Math.min(17, 190 / Math.max(8, name.length))
  const line = { fill: 'none', stroke: ink }
  return (
    <svg className="mark" viewBox="0 0 200 200" role="img" data-fresh={fresh || undefined} style={{ '--tilt': `${tilt}deg` } as React.CSSProperties}
      aria-label={`${at.city} ${at.iata}, ${country(at.country)}, ${date}`}>
      {/* Ink never takes evenly. */}
      <filter id={id} x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".055" numOctaves="3" seed={seed % 97} /><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.6 2.45" /><feComposite in="SourceGraphic" operator="in" /></filter>
      <g filter={`url(#${id})`} fill={ink} textAnchor="middle" fontFamily="var(--display)" fontWeight="700">
        {shape === 0 && <><circle cx="100" cy="100" r="88" {...line} strokeWidth="5" /><circle cx="100" cy="100" r="79" {...line} strokeWidth="1.6" /></>}
        {shape === 1 && <><rect x="10" y="34" width="180" height="132" rx="14" {...line} strokeWidth="5" /><rect x="18" y="42" width="164" height="116" rx="8" {...line} strokeWidth="1.6" /></>}
        {shape === 2 && <><path d="M56 22h88l44 78-44 78H56L12 100z" {...line} strokeWidth="5" strokeLinejoin="round" /><path d="M61 31h78l39 69-39 69H61l-39-69z" {...line} strokeWidth="1.6" /></>}
        {shape === 3 && <><ellipse cx="100" cy="100" rx="93" ry="70" {...line} strokeWidth="5" /><ellipse cx="100" cy="100" rx="85" ry="62" {...line} strokeWidth="1.6" /></>}
        <text x="100" y="72" fontSize={size} letterSpacing="1">{name}</text>
        <text x="100" y="116" fontSize="42" letterSpacing="3">{at.iata}</text>
        <text x="100" y="137" fontSize="13" letterSpacing="1.4">{date}</text>
        <path d="M84 152h32M110 147l6 5-6 5" {...line} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  )
}

/** The first arrival in each city, newest first, with how often the traveller has been. */
export function arrivals(flights: Flight[]) {
  const seen = new Map<string, { flight: Flight; times: number }>()
  for (const f of flights) if (f.completed) { const s = seen.get(f.dest.iata); seen.set(f.dest.iata, { flight: f, times: (s?.times ?? 0) + 1 }) }
  return [...seen.values()].sort((a, b) => b.flight.endedAt - a.flight.endedAt)
}
