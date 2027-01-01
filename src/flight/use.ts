import { useEffect, useMemo, useState } from 'react'
import { api, type Runway, type Session } from '../ipc'
import { NOSE, route } from './where'

/** The flight as the instruments and the globe read it: the same sum, runways and all, as the pictures. */
export function useWay({ id, legs, plan: { origin, dest } }: Session) {
  const [runways, setRunways] = useState<[Runway | null, Runway | null]>([null, null])
  useEffect(() => {
    let gone = false
    Promise.all([api.runway(origin.iata), api.runway(dest.iata)]).then((r) => { if (!gone) setRunways(r) }, console.error)
    return () => { gone = true }
  }, [id])
  return useMemo(() => route({ from: origin, to: dest, ends: legs, runways }, NOSE).way, [id, legs.join(), runways])
}
