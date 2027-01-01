import { useEffect, useState } from 'react'
import { readout } from './Globe'
import type { Readout } from './globe/world'

const deg = (r: number) => ((((r * 180) / Math.PI) % 360) + 360) % 360

/** For developers, Ctrl+Shift+D: what the picture was drawn from, and which way the ground should run in it. */
export function Debug() {
  const [r, setR] = useState<Readout | null | undefined>(null)
  useEffect(() => {
    let gone = false
    const id = setInterval(() => readout().then((x) => { if (!gone) setR(x) }), 200)
    return () => { gone = true; clearInterval(id) }
  }, [])
  if (!r) return <pre className="debug">no picture yet</pre>
  // The land goes against the nose. Seen in the picture: to the right of where the camera looks, and away from it.
  const back = r.track + Math.PI, right = Math.sin(back - r.gaze) * r.over, away = Math.cos(back - r.gaze) * r.over
  const n = Math.hypot(right, away) || 1
  const rows: [string, string][] = [
    ['leg', `${r.leg} ${(r.u * 100).toFixed(1)}%  focus ${(r.ms / 1000).toFixed(1)} s`],
    ['place', `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}  alt ${r.height.toFixed(0)} m`],
    ['heading', `${deg(r.track).toFixed(1)}° true`],
    ['attitude', `pitch ${((r.pitch * 180) / Math.PI).toFixed(1)}°  roll ${((r.roll * 180) / Math.PI).toFixed(1)}°`],
    ['camera', `${r.seat} ${r.seat === 'window' ? r.side : ''}  looks ${deg(r.gaze).toFixed(1)}°`],
    ['speed', `${r.speed.toFixed(1)} m/s × ${r.rate.toFixed(3)} = ${r.over.toFixed(0)} m/s over the map`],
    ['ground', `runs ${deg(back).toFixed(1)}°, in the picture ${right >= 0 ? 'right' : 'left'} ${Math.abs(right).toFixed(0)} m/s`],
  ]
  return (
    <div className="debug">
      <svg viewBox="-50 -50 100 100" aria-hidden="true">
        <circle r="46" /><path d={`M0 0L${(right / n) * 40} ${(-away / n) * 40}`} className="ground" /><path d="M0 0V-40" className="gaze" />
        <path d={`M0 0L${Math.sin(r.track - r.gaze) * 40} ${-Math.cos(r.track - r.gaze) * 40}`} className="nose" />
      </svg>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p>white camera, amber nose, blue ground</p>
    </div>
  )
}
