import { Vector3 } from 'three'

export interface LatLon { lat: number; lon: number }

const RAD = Math.PI / 180

/** Matches the UV layout of SphereGeometry, so textures and points agree. */
export function toVector({ lat, lon }: LatLon, radius = 1, out = new Vector3()) {
  const c = Math.cos(lat * RAD) * radius
  return out.set(c * Math.cos(lon * RAD), Math.sin(lat * RAD) * radius, -c * Math.sin(lon * RAD))
}

/** Point on the great circle between two unit vectors. */
export function slerp(a: Vector3, b: Vector3, t: number, out = new Vector3()) {
  const angle = a.angleTo(b)
  if (angle < 1e-6) return out.copy(a)
  if (Math.PI - angle < 1e-4) {
    // Antipodes: every great circle fits. Take the one over the nearer pole.
    const axis = new Vector3(0, 1, 0).cross(a)
    if (axis.lengthSq() < 1e-9) axis.set(1, 0, 0)
    return out.copy(a).applyAxisAngle(axis.normalize(), -angle * t)
  }
  const s = Math.sin(angle)
  const ka = Math.sin((1 - t) * angle) / s
  const kb = Math.sin(t * angle) / s
  return out.set(a.x * ka + b.x * kb, a.y * ka + b.y * kb, a.z * ka + b.z * kb)
}

/** Direction to the sun for a moment in time. Good to about a degree. */
export function sunDirection(ms: number, out = new Vector3()) {
  const days = ms / 86_400_000 - 10_957.5 // since J2000
  const g = (357.529 + 0.98560028 * days) * RAD
  const q = 280.459 + 0.98564736 * days
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
  const e = 23.439 * RAD
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) / RAD
  const lat = Math.asin(Math.sin(e) * Math.sin(l)) / RAD
  const sidereal = 280.46061837 + 360.98564736629 * days
  return toVector({ lat, lon: ra - sidereal }, 1, out)
}
