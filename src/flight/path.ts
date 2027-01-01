// Where the aircraft is and how it sits in the air, from the focus time alone.
// It shows time and never makes any: Rust sends the end of each leg (legs.rs),
// so a pause, a new window or a slow frame cannot put the picture out of step.
//
// Every airport has the same map, in metres: the runway runs along +X from 0,
// the terminal is on its right at +Z, and up is +Y.

export const LEGS = ['pushback', 'taxi', 'roll', 'liftoff', 'climb', 'cruise', 'descent', 'approach', 'landing', 'arrival'] as const
export type Leg = (typeof LEGS)[number]

export interface Pose {
  leg: Leg
  /** Progress through the leg, 0 to 1. */
  u: number
  /** Which map x, y, z are on. */
  place: 'origin' | 'air' | 'dest'
  x: number; y: number; z: number
  /** Compass bearing of the map's +X. */
  frame: number
  /** Metres flown to the east and north since the gate, never jumping: clouds are laid out on it. */
  east: number; north: number
  /** Radians. 0 looks along +X, a quarter turn along +Z. */
  heading: number
  pitch: number
  /** Positive lowers the right wing. */
  roll: number
  /** Metres a second, as the crew would read it. */
  speed: number
  /**
   * Seconds of the flight that pass in one second of focus. 1 on the ground and
   * near it, more in the air: a long way is folded into a short sitting by
   * letting its time run faster, never by a faster aircraft.
   */
  rate: number
  /** Metres a second over the real map in focus time: `speed` times `rate`. */
  over: number
  /** Share of the way from the end of the climb to the start of the descent. */
  far: number
  flaps: number; slats: number; gear: number; spoilers: number; power: number
  /** Rattle from the ground, 0 to 1. */
  shake: number
}

/** Lines of the map, as distances from the runway. */
export const TAXIWAY = 190, TAXILANE = 330, STAND = 418, FRONT = 430
export const GATE_OUT = 400
/** Cruising speed, metres a second. */
export const CRUISE = 235
/** When the wheels touch, as a share of the landing leg. The sound uses the same share. */
export const TOUCH = 0.15

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const ease = (v: number) => { const t = clamp(v); return t * t * (3 - 2 * t) }
const ramp = (u: number, a: number, b: number) => ease((u - a) / (b - a))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** Cubic through two heights with a given slope at each end. */
const hermite = (a: number, sa: number, b: number, sb: number, t: number) =>
  (2 * t ** 3 - 3 * t ** 2 + 1) * a + (t ** 3 - 2 * t ** 2 + t) * sa + (3 * t ** 2 - 2 * t ** 3) * b + (t ** 3 - t ** 2) * sb

export function locate(ends: readonly number[], ms: number): [Leg, number] {
  let i = ends.findIndex((e) => ms < e)
  if (i < 0) i = LEGS.length - 1
  const from = i ? ends[i - 1] : 0, len = ends[i] - from
  return [LEGS[i], len > 0 ? clamp((ms - from) / len) : 1]
}

// --- Ground tracks: straight lines joined by quarter turns -------------------------

type Spot = { x: number; z: number; heading: number }
type Part = { len: number; at: (s: number) => Spot }

const line = (x: number, z: number, heading: number, len: number): Part =>
  ({ len, at: (s) => ({ x: x + Math.cos(heading) * s, z: z + Math.sin(heading) * s, heading }) })
/** `side` 1 turns right, -1 left. */
const bend = (x: number, z: number, heading: number, r: number, side: number): Part => {
  const cx = x + Math.cos(heading + (side * Math.PI) / 2) * r, cz = z + Math.sin(heading + (side * Math.PI) / 2) * r
  return { len: (Math.PI / 2) * r, at: (s) => { const a = heading + (side * s) / r; return { x: cx + Math.cos(a - (side * Math.PI) / 2) * r, z: cz + Math.sin(a - (side * Math.PI) / 2) * r, heading: a } } }
}
const track = (parts: Part[]) => ({
  len: parts.reduce((n, p) => n + p.len, 0),
  at(s: number): Spot { for (const p of parts) { if (s <= p.len) return p.at(Math.max(0, s)); s -= p.len } const p = parts.at(-1)!; return p.at(p.len) },
})

/** Speeds up, holds and slows down over a leg: share covered, and speed as a multiple of the mean. */
function glide(u: number, a: number, b: number): [number, number] {
  const top = 1 / (1 - (a + b) / 2)
  if (u < a) return [(top * u * u) / (2 * a), (top * u) / a]
  if (u > 1 - b) return [1 - (top * (1 - u) ** 2) / (2 * b), (top * (1 - u)) / b]
  return [top * (u - a / 2), top]
}

export interface Shape {
  /** Metres from the main wheels to the nose. */
  nose: number
  /** Bearings the two runways are used in, and of the course leaving one city and reaching the other. */
  runways?: [number, number]
  course?: [number, number]
  /** Metres between the two cities. */
  distance?: number
  /** The way over the globe between two spots on the airports' maps: how long it is, and its bearing at a share of it. */
  arc?: (top0: Spot2, fix: Spot2) => { length: number; bearing: (far: number) => number }
}
type Spot2 = { x: number; z: number }

/** The shorter way round from one bearing to another. */
export const turnTo = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from))

/** A track flown at a changing speed on a changing heading, from a table fine enough to read straight lines off. */
function drift(seconds: number, speed: (u: number) => number, heading: (u: number) => number) {
  const n = 256, xs = new Float64Array(n + 1), zs = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n, d = (speed(u) * seconds) / n
    xs[i + 1] = xs[i] + Math.cos(heading(u)) * d
    zs[i + 1] = zs[i] + Math.sin(heading(u)) * d
  }
  const read = (t: Float64Array, u: number) => { const f = clamp(u) * n, i = Math.min(n - 1, Math.floor(f)); return mix(t[i], t[i + 1], f - i) }
  return (u: number) => ({ x: read(xs, u), z: read(zs, u) })
}
/** A running total of something that changes over a leg. */
function total(seconds: number, f: (u: number) => number) {
  const n = 256, sum = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + (f((i + 0.5) / n) * seconds) / n
  return (u: number) => { const x = clamp(u) * n, i = Math.min(n - 1, Math.floor(x)); return mix(sum[i], sum[i + 1], x - i) }
}
/** Metres east and north of a step on a map whose +X points along a bearing. */
export const compass = (x: number, z: number, frame: number) => ({ east: x * Math.sin(frame) + z * Math.cos(frame), north: x * Math.cos(frame) - z * Math.sin(frame) })

export function plot(ends: readonly number[], { nose, runways = [0, 0], course = runways, distance = 820_000, arc }: Shape) {
  const dur = ends.map((e, i) => Math.max(0.001, (e - (i ? ends[i - 1] : 0)) / 1000))
  const [push, taxi, roll, lift, climb, cruise, descent, approach, landing, arrive] = dur
  /** 1 for the full show, towards 0 as short flights squeeze it. */
  const full = clamp((roll - 7) / 25)
  const stand = STAND - nose
  // Short hops and short sittings stay lower, still above the clouds.
  const top = Math.max(4200, Math.min(mix(6500, 11_000, full), 1500 + distance * 0.02))

  // Departure. The aircraft backs out in a quarter turn, so its track runs from the taxilane to the gate.
  const R = 35
  const back = track([line(GATE_OUT, stand, -Math.PI / 2, stand - TAXILANE - R), bend(GATE_OUT, TAXILANE + R, -Math.PI / 2, R, 1)])
  const pushed = Math.min(back.len, push * 3.7)
  const out = track([
    line(GATE_OUT + R, TAXILANE, Math.PI, GATE_OUT + R - 100), bend(100, TAXILANE, Math.PI, 40, 1),
    line(60, TAXILANE - 40, -Math.PI / 2, TAXILANE - 80), bend(60, 40, -Math.PI / 2, 40, 1),
  ])
  const taxied = Math.min(out.len, taxi * 15)
  const vr = mix(46, 76, full), v2 = vr + 8
  const rollEnd = 100 + (vr * roll) / 2
  const liftEnd = rollEnd + ((vr + v2) / 2) * lift
  const rise = 13, h1 = rise * lift * 0.36
  // The turns onto the course and off it. A few seconds of climb have no room for one.
  let angleOut = turnTo(runways[0], course[0]), angleIn = turnTo(course[1], runways[1]), turnOut = angleOut * full, turnIn = angleIn * full
  // Both are flown low down, while time still runs at its own pace.
  const climbTurn = (u: number) => turnOut * ramp(u, 0.06, 0.45)
  const climbSpeed = (u: number) => v2 + (CRUISE - v2) * u

  // Arrival, worked out backwards from the touchdown point.
  const va = mix(52, 70, full), sink = mix(9, 3.9, full)
  const touch = 380, flare = 9
  const over = touch - va * landing * TOUCH
  const h2 = flare + sink * approach
  const run = landing * (1 - TOUCH)
  // From the runway to the gate: the length does not depend on where it leaves the runway.
  const inLen = 1.5 * Math.PI * 40 + (TAXILANE - 80) + 80 + (stand - TAXILANE - 40)
  const v3 = Math.min(17, inLen / (0.875 * arrive))
  const rollout = touch + ((va + v3) / 2) * run
  const off = rollout + 40, gate = off + 40 + 80 + 40
  const inn = track([
    bend(off - 40, 0, 0, 40, 1), line(off, 40, Math.PI / 2, TAXILANE - 80), bend(off, TAXILANE - 40, Math.PI / 2, 40, -1),
    line(off + 40, TAXILANE, 0, 80), bend(off + 120, TAXILANE, 0, 40, 1), line(gate, TAXILANE + 40, Math.PI / 2, stand - TAXILANE - 40),
  ])
  const arrived = Math.min(inn.len, 0.875 * v3 * arrive)
  const downTurn = (u: number) => -turnIn * (1 - ramp(u, 0.55, 0.94))
  const downSpeed = (u: number) => CRUISE + (va - CRUISE) * u

  // How fast time runs. It is 1 at the runway, quickens as the ground falls away
  // to `fold` at the top of the climb, and the cruise takes up whatever the
  // distance still asks for. The descent gives it back the same way.
  const quicken = (u: number) => ramp(u, 0.08, 0.6)
  const off0 = (1.4 * h1) / (0.72 * lift)
  const rateUp = (fold: number) => (u: number) => 1 + (fold - 1) * quicken(u)
  const rateDown = (fold: number) => (u: number) => 1 + (fold - 1) * quicken(1 - u)
  // A climb like an airliner's, a little steeper when there are only seconds for it.
  const brisk = mix(32, 16, full), most = Math.min(0.22 * distance, 260_000)
  const least = (seconds: number, speed: (u: number) => number) => {
    const one = total(seconds, () => 1)(1), more = total(seconds, quicken)(1), way0 = total(seconds, speed)(1), way1 = total(seconds, (u) => quicken(u) * speed(u))(1)
    return Math.min(1 + (top / brisk - one) / more, 1 + (most - way0) / way1)
  }
  let fold = Math.max(0.25, Math.min(least(climb, climbSpeed), least(descent, (u) => downSpeed(1 - u))))
  const ways = () => {
    const wu = rateUp(fold), wd = rateDown(fold)
    const up = drift(climb, (u) => climbSpeed(u) * wu(u), climbTurn), down = drift(descent, (u) => downSpeed(u) * wd(u), downTurn)
    const top0 = { x: liftEnd + up(1).x, z: up(1).z }, fix = { x: over - va * approach - down(1).x, z: -down(1).z }
    const line = arc?.(top0, fix) ?? { length: Math.max(1000, distance - Math.hypot(top0.x, top0.z) - Math.hypot(fix.x, fix.z)), bearing: undefined }
    return { wu, wd, up, down, top0, fix, line, need: line.length / cruise }
  }
  let w = ways()
  // The turns end where the way over the globe really begins and ends, a little off the straight course.
  for (let i = 0; i < 3 && w.line.bearing; i++) {
    angleOut += turnTo(runways[0] + angleOut, w.line.bearing(0)); angleIn += turnTo(w.line.bearing(1), runways[1] - angleIn)
    turnOut = angleOut * full; turnIn = angleIn * full; w = ways()
  }
  // A long sitting on a short route: the cruise must be able to slow down to what is left of it.
  for (let i = 0; i < 12 && (CRUISE * fold) / w.need > 4; i++) { fold = Math.max(0.02, (3.6 * w.need) / CRUISE); w = ways() }
  const { wu, wd, up, down, need } = w
  /** Where the flight had got to when it reached the cruise, and when it left it. */
  const { top0, fix } = w
  // Height gained is the rate of climb over the time that passes up there.
  const joinUp = (u: number) => ramp(u, 0, 0.12), joinDown = (u: number) => ramp(u, 0.82, 1)
  const easeUp = total(climb, (u) => wu(u) * off0 * (1 - joinUp(u))), hardUp = total(climb, (u) => wu(u) * joinUp(u) * (1 - ramp(u, 0.78, 1)))
  const vsUp = (top - h1 - easeUp(1)) / hardUp(1), climbed = (u: number) => h1 + easeUp(u) + vsUp * hardUp(u)
  const easeDown = total(descent, (u) => wd(u) * sink * joinDown(u)), hardDown = total(descent, (u) => wd(u) * ramp(u, 0, 0.2) * (1 - joinDown(u)))
  const vsDown = (top - h2 - easeDown(1)) / hardDown(1), sunk = (u: number) => top - easeDown(u) - vsDown * hardDown(u)

  // The bearing drifts from the one course to the other along the cruise.
  const from = runways[0] + turnOut, bank = turnTo(from, runways[1] - turnIn)
  const first = clamp((CRUISE * fold) / need, 0, 4), peak = (1 - 0.15 * first) / 0.85
  const passing = (u: number) => need * (first + (peak - first) * Math.min(1, Math.min(u, 1 - u) / 0.15))
  const farAt = (u: number) => { const a = 0.15, k = peak - first, c = Math.min(u, 1 - u); const s = first * c + k * (c < a ? (c * c) / (2 * a) : a / 2 + c - a); return u < 0.5 ? s : 1 - s }
  // The nose points along the route over the globe; at both ends it joins the headings flown there.
  const frameAt = (u: number) => { const f = from + bank * u; return w.line.bearing ? f + turnTo(f, w.line.bearing(farAt(u))) * ease(Math.min(u, 1 - u) / 0.12) : f }
  // Clouds pass along the nose and as fast as the land, or they would seem to fly themselves.
  // shortcut: their tops (3300 m) pass below at half a radian a second at most, so a far city in a short time has slower clouds than land.
  const cruiseAt = drift(cruise, (u) => Math.min(passing(u), Math.max(CRUISE * fold, (top - 3300) / 2)), (u) => frameAt(u) - from)
  const e0 = compass(top0.x, top0.z, runways[0])
  const e1 = compass(cruiseAt(1).x, cruiseAt(1).z, from)

  /** The bank that a turn at this rate and speed needs, in the aircraft's own time. */
  const lean = (heading: (u: number) => number, speed: (u: number) => number, rate: (u: number) => number, u: number, seconds: number) =>
    clamp(Math.atan(((heading(u + 0.004) - heading(u - 0.004)) / (0.008 * seconds * rate(u))) * speed(u) / 9.8), -0.42, 0.42)

  const flat = { rate: 1, pitch: 0, roll: 0, flaps: 0, slats: 0, gear: 1, spoilers: 0, shake: 0 }

  function at(ms: number): Pose {
    const p = pose(ms)
    const s = p.place === 'dest' ? compass(p.x - fix.x, p.z - fix.z, p.frame) : p.place === 'air' ? compass(cruiseAt(p.u).x, cruiseAt(p.u).z, from) : compass(p.x, p.z, p.frame)
    if (p.place !== 'origin') { s.east += e0.east; s.north += e0.north }
    if (p.place === 'dest') { s.east += e1.east; s.north += e1.north }
    return { ...p, ...s, over: p.speed * p.rate, far: p.place === 'air' ? farAt(p.u) : p.place === 'dest' ? 1 : 0 }
  }
  function pose(ms: number): Omit<Pose, 'east' | 'north' | 'over' | 'far'> {
    const [leg, u] = locate(ends, ms)
    const base = { leg, u, y: 0, z: 0, heading: 0, frame: leg === 'cruise' ? frameAt(u) : LEGS.indexOf(leg) < 5 ? runways[0] : runways[1], ...flat }
    switch (leg) {
      case 'pushback': {
        const [k, v] = glide(clamp((u - 0.06) / 0.94), 0.25, 0.25)
        const p = back.at(k * pushed)
        // It rolls tail first, so it faces the other way.
        return { ...base, place: 'origin', x: p.x, z: p.z, heading: p.heading + Math.PI, speed: u < 0.06 ? 0 : (v * pushed) / push, power: 0.2 * u, shake: 0.12 }
      }
      case 'taxi': {
        const [k, v] = glide(u, 0.12, 0.14)
        const p = out.at(out.len - taxied + k * taxied)
        const f = ramp(u, 0.2, 0.55)
        return { ...base, place: 'origin', ...p, speed: (v * taxied) / taxi, flaps: 0.35 * f, slats: f, power: 0.25, shake: 0.3 }
      }
      case 'roll':
        return { ...base, place: 'origin', x: 100 + (vr * roll * u * u) / 2, heading: 0, speed: vr * u, flaps: 0.35, slats: 1, power: 0.25 + 0.75 * ramp(u, 0, 0.3), shake: 0.3 + 0.7 * u }
      case 'liftoff': {
        const x = rollEnd + (vr + ((v2 - vr) * u) / 2) * u * lift
        // The wheels leave after the nose, a third of the way in.
        const t = clamp((u - 0.28) / 0.72)
        return { ...base, place: 'origin', x, y: h1 * t * t * (1.6 - 0.6 * t), pitch: 0.2 * ramp(u, 0.05, 0.62), speed: vr + (v2 - vr) * u, flaps: 0.35, slats: 1, gear: 1 - ramp(u, 0.65, 1), power: 1, shake: 1 - ramp(u, 0.24, 0.32) }
      }
      case 'climb': {
        const p = up(u)
        return { ...base, place: 'origin', x: liftEnd + p.x, z: p.z, y: climbed(u), rate: wu(u), heading: climbTurn(u), roll: lean(climbTurn, climbSpeed, wu, u, climb), pitch: mix(0.2, 0.035, ramp(u, 0.02, 0.96)), speed: climbSpeed(u), flaps: 0.35 * (1 - ramp(u, 0.03, 0.12)), slats: 1 - ramp(u, 0.05, 0.16), gear: 0, power: 1 - 0.36 * u }
      }
      case 'cruise':
        return { ...base, place: 'air', x: 0, y: top, rate: passing(u) / CRUISE, pitch: 0.035, speed: CRUISE, gear: 0, power: 0.6 }
      case 'descent': {
        const p = down(u)
        const f = ramp(u, 0.8, 0.95)
        return { ...base, place: 'dest', x: fix.x + p.x, z: fix.z + p.z, y: sunk(u), rate: wd(u), heading: downTurn(u), roll: lean(downTurn, downSpeed, wd, u, descent), pitch: mix(0.035, -0.025, ramp(u, 0, 0.12)) + 0.05 * ramp(u, 0.75, 1), speed: downSpeed(u), flaps: 0.35 * f, slats: f, gear: 0, spoilers: 0.3 * ramp(u, 0.2, 0.26) * (1 - ramp(u, 0.6, 0.66)), power: 0.3 }
      }
      case 'approach': {
        const x = over - va * approach * (1 - u)
        return { ...base, place: 'dest', x, y: h2 - sink * approach * u, pitch: 0.025 + 0.02 * u, roll: 0.02 * Math.sin(u * 17) * (1 - u), speed: va, flaps: 0.35 + 0.65 * ramp(u, 0.45, 0.62), slats: 1, gear: ramp(u, 0.12, 0.3), power: 0.42 }
      }
      case 'landing': {
        const t = u / TOUCH
        if (t < 1) return { ...base, place: 'dest', x: over + (touch - over) * t, y: hermite(flare, -sink * landing * TOUCH, 0, -0.5 * landing * TOUCH, t), pitch: 0.045 + 0.03 * ease(t), speed: va, flaps: 1, slats: 1, power: 0.3 }
        const w = (u - TOUCH) / (1 - TOUCH), d = (va + ((v3 - va) * w) / 2) * w * run
        return { ...base, place: 'dest', x: touch + d, pitch: 0.075 * (1 - ramp(w, 0.03, 0.16)), speed: va + (v3 - va) * w, flaps: 1, slats: 1, spoilers: ramp(w, 0.01, 0.06) * (1 - ramp(w, 0.86, 1)), power: 0.8 * ramp(w, 0.05, 0.16) * (1 - ramp(w, 0.5, 0.7)) + 0.2, shake: 1 - 0.7 * w + 0.6 * Math.exp(-w * 30) }
      }
      default: {
        const [k, v] = glide(u, 0, 0.25)
        const p = inn.at(inn.len - arrived + k * arrived)
        return { ...base, place: 'dest', ...p, speed: (v * arrived) / arrive, flaps: 1 - ramp(u, 0.1, 0.5), slats: 1 - ramp(u, 0.1, 0.5), power: 0.22 * (1 - u), shake: 0.3 * Math.min(1, v) }
      }
    }
  }

  // One sum for everything that is read off the flight. Each leg is worth the
  // metres it covers, so distance falls by exactly speed times rate.
  const wayUp = total(climb, (u) => climbSpeed(u) * wu(u)), wayDown = total(descent, (u) => downSpeed(u) * wd(u))
  const timeUp = total(climb, wu), timeDown = total(descent, wd)
  const none = () => 0
  const metres: ((u: number) => number)[] = [none, none, (u) => (vr * roll * u * u) / 2, (u) => (vr + ((v2 - vr) * u) / 2) * u * lift, wayUp, (u) => w.line.length * farAt(u), wayDown, (u) => va * approach * u, (u) => va * landing * Math.min(u, TOUCH), none]
  const passed: ((u: number) => number)[] = dur.map((d, i) => (i === 4 ? timeUp : i === 5 ? (u: number) => (w.line.length * farAt(u)) / CRUISE : i === 6 ? timeDown : (u: number) => d * u))
  const flown = metres.reduce((n, f) => n + f(1), 0), length = passed.reduce((n, f) => n + f(1), 0)
  const upTo = (parts: ((u: number) => number)[], ms: number) => { const [leg, u] = locate(ends, ms), i = LEGS.indexOf(leg); let n = parts[i](u); for (let k = 0; k < i; k++) n += parts[k](1); return n }

  /** Metres still to fly, from the start of the take-off roll to the touchdown. */
  const left = (ms: number, whole = distance) => Math.max(0, whole * (1 - upTo(metres, ms) / flown))
  /**
   * The one state of the flight that instruments and every view read from.
   * `rate` is what the traveller sees: metres off the distance for each metre flown.
   */
  function state(ms: number) {
    const p = at(ms), airborne = p.y > 0 || p.leg === 'roll'
    return { ...p, rate: airborne ? (p.rate * distance) / flown : 1, left: left(ms), share: upTo(metres, ms) / flown, flightMs: upTo(passed, ms) * 1000, lengthMs: length * 1000 }
  }

  return {
    at, left, state,
    /** Focus times at which a short flight leaves out some taxiing. The picture dips there. */
    cuts: [pushed < back.len - 1 || taxied < out.len - 1 ? ends[0] : -1, arrived < inn.len - 1 ? ends[8] : -1].filter((t) => t > 0),
    /** Cruising height, metres. */
    top,
    /** Where the gate stands on each map. */
    gates: { origin: GATE_OUT, dest: gate },
    /** Where the runway is left after landing. */
    exit: off,
    /** Ends of the cruise on the two airports' maps. */
    top0, fix,
  }
}
export type Way = ReturnType<typeof plot>
