import {
  BackSide, BufferAttribute, BufferGeometry, Color, CompressedTexture, CustomBlending, DirectionalLight,
  HemisphereLight, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NoColorSpace, NoToneMapping, OneFactor, OneMinusSrcAlphaFactor,
  PerspectiveCamera, Points, PointsMaterial, Quaternion, RepeatWrapping, RGB_S3TC_DXT1_Format,
  Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace, type Texture, UnsignedByteType, UVMapping, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { climb } from '../format'
import { slerp, sunDirection, toVector, type LatLon } from './math'
import { buildPlane } from './plane'
import { airFrag, airVert, earthFrag, earthVert } from './shaders'
import { Pace, type Level } from './pace'
import type { Runway } from '../ipc'
import type { Weather } from '../flight/weather'
import type { Tile } from '../flight/tiles'
import type { Assets, Seat, Side, World } from './world'

export type Mode = 'still' | 'globe' | Seat
export interface Place extends LatLon { iata: string }
/** A place on the planet that can be chosen by hand. */
export interface Pin extends Place { name: string; visited?: boolean; chosen?: boolean }
export interface View {
  mode: Mode
  route?: { from: Place; to: Place }
  aircraft?: string
  /** 0 to 1 along the route, read once per frame. */
  progress?: () => number
  /** Keep drawing. False draws only when something changes. */
  live?: boolean
  /** Moves the planet off centre, as a fraction of the canvas. */
  shift?: [number, number]
  /** Planet size on a `still` view; larger is closer. */
  zoom?: number
  /** True over black, false over a light page. */
  space?: boolean
  /** Focus time and the ends of the legs, for the views of the flight itself. */
  focus?: () => number
  legs?: number[]
  /** Sine of the sun's height. Undefined follows the real sun. */
  sunHeight?: number
  /** Undefined gives each city its own weather. */
  weather?: Weather
  calm?: boolean
  /** The side of the cabin the window is on. */
  side?: Side
  /** How far the cabin lamps are turned up; undefined leaves it to the crew. */
  lamp?: number
  /** Places to choose from. With them a `still` planet can be turned by hand. */
  pins?: Pin[]
  /** The user lets the app fetch the real Earth. */
  online?: boolean
  fps: number
  quality: Level | 'auto'
}

const STEPS = 256
const LAMP = 0xffb02e

export interface Source { texture: (name: string, skip: number) => Promise<ArrayBuffer>; asset: Assets; runway: (iata: string) => Promise<Runway | null>; tile: (t: Tile) => Promise<ArrayBuffer>; tilesInfo: () => Promise<{ bytes: number }> }

export class Globe {
  readonly canvas = document.createElement('canvas')
  private renderer: WebGLRenderer
  private camera = new PerspectiveCamera(32, 1, 0.01, 40)
  private scene = new Scene()
  private earth: ShaderMaterial
  private air: ShaderMaterial
  private stars: Points
  private sunLight = new DirectionalLight(0xffffff, 3)
  private fill = new HemisphereLight(0xcfe2ff, 0x5a6470, 1.1)
  private path: Line2
  private flown: Line2
  private dots: Points
  private plane: ReturnType<typeof buildPlane> | null = null
  private planeKind = ''
  private pins: { el: HTMLButtonElement; at: Vector3 }[] = []
  /** Told when a place on the planet is chosen. */
  pick: ((iata: string) => void) | null = null
  /** The head in the window seat: where it is, and where the hand asks it to be, -1 to 1. */
  private head = new Vector2()
  private lean = new Vector2()
  private labels = [document.createElement('span'), document.createElement('span')]
  private host: HTMLElement | null = null
  private view: View = { mode: 'still', fps: 30, quality: 'auto' }
  private a = new Vector3(1, 0, 0)
  private b = new Vector3(0, 0, 1)
  private arc = 0
  private sun = new Vector3(1, 0, 0)
  private yaw = 0
  private pitch = 0
  private dist = 1
  private eye = new Vector3(0, 0, 4)
  private look = new Vector3()
  private up = new Vector3(0, 1, 0)
  private placed = false
  private frame = 0
  private last = 0
  private busyUntil = 0
  private size = new Vector2()
  /** Runs only while the flight does, so a pause holds the clouds, the fans and the lamps too. */
  private flown_ = 0
  private pace = new Pace()
  private skip = -1
  private nap = 0
  private world: World | null = null
  private making: Promise<World> | null = null
  /** There are, or may be, tiles of the real Earth. */
  private earthly = false
  private runways: [Runway | null, Runway | null] | null = null
  private resize = new ResizeObserver(() => this.fit())
  private reduce = matchMedia('(prefers-reduced-motion: reduce)')
  private off = new AbortController()

  constructor(private from: Source) {
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'low-power' })
    this.renderer.setClearColor(0x000000, 0)

    const uniforms = { sun: { value: this.sun }, ready: { value: 0 } }
    this.earth = new ShaderMaterial({
      vertexShader: earthVert, fragmentShader: earthFrag,
      uniforms: { ...uniforms, day: { value: null }, night: { value: null }, clouds: { value: null }, drift: { value: 0 }, close: { value: 0 } },
    })
    this.air = new ShaderMaterial({
      vertexShader: airVert, fragmentShader: airFrag, side: BackSide, transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...uniforms, glow: { value: 1 } },
    })
    const ball = new Mesh(new SphereGeometry(1, 256, 128), this.earth)
    const shell = new Mesh(new SphereGeometry(1.04, 96, 48), this.air)

    const star = new Float32Array(1400 * 3)
    const v = new Vector3()
    for (let i = 0; i < star.length; i += 3) v.randomDirection().multiplyScalar(30).toArray(star, i)
    const sg = new BufferGeometry()
    sg.setAttribute('position', new BufferAttribute(star, 3))
    this.stars = new Points(sg, new PointsMaterial({ color: 0xffffff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.55, depthWrite: false }))

    const line = (color: number, opacity: number, width: number) =>
      new Line2(new LineGeometry(), new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthWrite: false }))
    this.path = line(0x8d959e, 1, 1.6)
    this.flown = line(LAMP, 1, 3)
    this.path.renderOrder = 1
    this.flown.renderOrder = 2
    const dg = new BufferGeometry()
    dg.setAttribute('position', new BufferAttribute(new Float32Array(6), 3))
    this.dots = new Points(dg, new ShaderMaterial({
      vertexShader: 'uniform float s; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = s; }',
      fragmentShader: 'void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.86, r); if (a < 0.01) discard; gl_FragColor = vec4(mix(vec3(1.0), vec3(0.09, 0.1, 0.11), smoothstep(0.62, 0.72, r)), a); }',
      uniforms: { s: { value: 11 } }, transparent: true, depthWrite: false,
    }))
    this.dots.renderOrder = 3
    this.scene.add(ball, shell, this.stars, this.path, this.flown, this.dots, this.sunLight, this.sunLight.target, this.fill)
    this.path.visible = this.flown.visible = this.dots.visible = false
    for (const l of this.labels) { l.className = 'place'; l.translate = false }
    this.controls()
  }

  // --- Lifecycle -----------------------------------------------------------

  attach(host: HTMLElement) {
    this.host = host
    host.append(this.canvas, ...this.labels, ...this.pins.map((p) => p.el))
    host.classList.toggle('ready', this.close ? !!this.world?.ready : !!this.earth.uniforms.ready.value)
    this.resize.observe(host)
    this.placed = false
    this.fit()
  }

  detach() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.resize.disconnect()
    this.canvas.remove()
    for (const l of this.labels) l.remove()
    for (const p of this.pins) p.el.remove()
    this.host = null
  }

  dispose() {
    this.detach()
    clearTimeout(this.nap)
    this.off.abort()
    this.plane?.dispose()
    this.scene.traverse((o) => { if (o instanceof Mesh || o instanceof Points) { o.geometry.dispose(); (o.material as ShaderMaterial).dispose() } })
    this.world?.dispose()
    for (const u of ['day', 'night', 'clouds']) this.earth.uniforms[u].value?.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }

  set(view: View) {
    const old = this.view
    this.view = view
    if (view.pins !== old.pins && JSON.stringify(view.pins) !== JSON.stringify(old.pins)) this.setPins(view.pins ?? [])
    if (view.mode !== old.mode) { this.yaw = this.pitch = 0; this.dist = 1; this.lean.set(0, 0) }
    if (view.quality !== old.quality) this.pace.reset(view.quality)
    if (view.online !== old.online) this.world?.terrain?.retry()
    if (view.route && (view.route.from.iata !== old.route?.from.iata || view.route.to.iata !== old.route?.to.iata)) this.setRoute(view.route)
    this.path.visible = this.flown.visible = this.dots.visible = !!view.route
    const flying = view.mode === 'globe'
    if (flying && view.aircraft && this.planeKind !== view.aircraft) {
      if (this.plane) { this.scene.remove(this.plane.group); this.plane.dispose() }
      this.plane = buildPlane(view.aircraft)
      this.planeKind = view.aircraft
      this.scene.add(this.plane.group)
    }
    if (this.plane) this.plane.group.visible = flying
    this.stars.visible = !!view.space
    this.air.uniforms.glow.value = view.space ? 1 : 0
    this.textures()
    clearTimeout(this.nap)
    if (this.close) this.enter()
    else {
      // The planet needs none of the world; someone who comes back soon still finds it.
      if (this.world) this.nap = window.setTimeout(() => this.rest(), 20_000)
      if (this.earth.uniforms.ready.value) this.host?.classList.add('ready')
    }
    this.fit()
  }

  /** Out of sight for a while: hands back the models, clouds and terrain. */
  rest() {
    clearTimeout(this.nap)
    this.world?.dispose()
    this.world = this.making = null
  }

  /** In sight again: draws what is there, and fetches back what was let go. */
  wake() {
    if (this.close && !this.world) this.enter()
    this.poke()
  }

  /** Draw at full rate for a moment, then fall back to idle. */
  poke(ms = 1500) {
    this.busyUntil = Math.max(this.busyUntil, performance.now() + ms)
    if (!this.frame && this.host) this.frame = requestAnimationFrame(this.tick)
  }

  // --- Setup -----------------------------------------------------------------

  private async textures() {
    const skip = this.view.quality === 'eco' ? 1 : 0
    if (this.skip === skip) return
    this.skip = skip
    await Promise.all((['day', 'night', 'clouds'] as const).map(async (name) => {
      const t = await this.texture(name, name === 'day' ? skip : 0)
      this.earth.uniforms[name].value?.dispose()
      this.earth.uniforms[name].value = t
    })).catch((e) => { this.skip = -1; throw e })
    this.earth.uniforms.ready.value = this.air.uniforms.ready.value = 1
    if (!this.close) this.host?.classList.add('ready')
    this.poke()
  }

  private async texture(name: string, skip: number) {
    const buf = await this.from.texture(name, skip)
    {
      const [w, h] = new Uint32Array(buf, 0, 2)
      const mips = []
      for (let at = 8, x = w, y = h; at < buf.byteLength; x /= 2, y /= 2) {
        const n = Math.ceil(x / 4) * Math.ceil(y / 4) * 8
        mips.push({ data: new Uint8Array(buf, at, n), width: x, height: y })
        at += n
      }
      const t = new CompressedTexture(mips, w, h, RGB_S3TC_DXT1_Format, UnsignedByteType, UVMapping, RepeatWrapping, undefined, LinearFilter, LinearMipmapLinearFilter, 8, name === 'day' ? SRGBColorSpace : NoColorSpace)
      t.needsUpdate = true
      this.renderer.initTexture(t)
      t.mipmaps = [] // On the GPU now; let the 20 MB copy go.
      return t
    }
  }

  /** True for the views from inside the flight, false for the planet. */
  private get close() { return this.view.mode !== 'still' && this.view.mode !== 'globe' }

  /** The world is a separate file, fetched the first time a view needs it. */
  private async enter() {
    const { route, aircraft } = this.view
    if (!route || !aircraft) return
    try {
      const world = this.world ??= await (this.making ??= import('./world').then(({ World }) => new World(this.renderer, this.from.asset, () => this.texture('height', 0), () => this.poke())))
      if (this.off.signal.aborted) return world.dispose()
      if (!this.runways) {
        const pair = await Promise.all([this.from.runway(route.from.iata), this.from.runway(route.to.iata)])
        if (this.view.route?.from.iata !== route.from.iata || this.view.route.to.iata !== route.to.iata) return
        this.runways = pair
      }
      const able = ['WEBGL_compressed_texture_s3tc_srgb', 'EXT_texture_norm16'].every((e) => this.renderer.extensions.has(e))
      this.earthly = able && (!!this.view.online || (await this.from.tilesInfo()).bytes > 1_000_000)
      await world.prepare(this.trip()!, this.view.mode as Seat)
      if (world.ready) this.host?.classList.add('ready')
      this.poke()
    } catch (e) { console.error(e); this.host?.classList.add('failed') }
  }

  private trip() {
    const { route, aircraft, legs } = this.view
    return route && aircraft && legs?.length === 10 && this.runways ? { from: route.from, to: route.to, aircraft, ends: legs, runways: this.runways } : null
  }

  /** What the last picture of the flight was drawn from. */
  get readout() { return this.world?.readout && { ...this.world.readout, pixels: this.pace.pixels(devicePixelRatio, true) } }

  private setPins(pins: Pin[]) {
    for (const p of this.pins) p.el.remove()
    this.pins = pins.map((p) => {
      const el = document.createElement('button'), name = document.createElement('span')
      // The same places are in a list beside the planet, which is what the keyboard and screen readers use.
      el.type = 'button'; el.className = 'pin'; el.tabIndex = -1; el.ariaHidden = 'true'; el.hidden = true
      el.toggleAttribute('data-visited', !!p.visited); el.toggleAttribute('data-chosen', !!p.chosen)
      name.textContent = p.name
      el.append(name)
      el.onclick = () => this.pick?.(p.iata)
      return { el, at: toVector(p, 1.002) }
    })
    this.host?.append(...this.pins.map((p) => p.el))
  }

  private setRoute({ from, to }: { from: Place; to: Place }) {
    // The planet turns to a new route by itself, whichever way it was left.
    if (!this.close) this.yaw = this.pitch = 0
    toVector(from, 1, this.a)
    toVector(to, 1, this.b)
    this.arc = this.a.angleTo(this.b)
    const pts: number[] = []
    const p = new Vector3()
    for (let i = 0; i <= STEPS; i++) pts.push(...this.at(i / STEPS, p))
    for (const l of [this.path, this.flown]) {
      l.geometry.dispose()
      l.geometry = new LineGeometry().setPositions(pts)
    }
    const d = this.dots.geometry.attributes.position as BufferAttribute
    this.at(0, p).toArray(d.array, 0)
    this.at(1, p).toArray(d.array, 3)
    d.needsUpdate = true
    this.dots.geometry.computeBoundingSphere()
    this.runways = null
    this.labels[0].textContent = from.iata
    this.labels[1].textContent = to.iata
  }

  private at(t: number, out: Vector3) {
    const height = 0.0035 + (0.006 + 0.01 * Math.min(1, this.arc)) * climb(t)
    return slerp(this.a, this.b, t, out).multiplyScalar(1 + height)
  }

  private controls() {
    let from: [number, number] | null = null
    const on = (name: string, f: (e: any) => void, options = {}) => this.canvas.addEventListener(name, f, { signal: this.off.signal, ...options })
    const free = () => (this.view.mode === 'still' && !!this.view.pins) || this.view.mode === 'globe' || this.view.mode === 'chase' || this.view.mode === 'exterior'
    on('pointerdown', (e: PointerEvent) => { if (free()) { from = [e.clientX, e.clientY]; this.canvas.setPointerCapture(e.pointerId) } })
    on('pointerup', () => (from = null))
    on('pointercancel', () => (from = null))
    on('pointermove', (e: PointerEvent) => {
      if (this.view.mode === 'window') this.lean.set((e.offsetX / this.canvas.clientWidth) * 2 - 1, 1 - (e.offsetY / this.canvas.clientHeight) * 2)
      if (!from) return
      this.turn((from[0] - e.clientX) * 0.005, (e.clientY - from[1]) * 0.005)
      from = [e.clientX, e.clientY]
    })
    on('wheel', (e: WheelEvent) => { if (free()) { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)) } }, { passive: false })
  }

  turn(yaw: number, pitch: number) {
    if (this.view.mode === 'window') { this.lean.set(Math.max(-1, Math.min(1, this.lean.x + yaw * 2)), Math.max(-1, Math.min(1, this.lean.y + pitch * 2))); this.poke(); return }
    const [low, high] = this.close ? [-0.35, 1.0] : [-1.35, 1.35]
    this.yaw += yaw
    this.pitch = Math.max(low, Math.min(high, this.pitch + pitch))
    this.poke()
  }

  zoom(by: number) {
    this.dist = Math.max(0.55, Math.min(2.6, this.dist * by))
    this.poke()
  }

  private fit() {
    if (!this.host) return
    const w = this.host.clientWidth, h = this.host.clientHeight
    if (!w || !h) return
    this.renderer.setPixelRatio(this.pace.pixels(devicePixelRatio, this.close))
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    const [sx, sy] = this.view.shift ?? (this.view.mode === 'globe' ? [0, -0.06] : [0, 0])
    this.camera.setViewOffset(w, h, -sx * w, -sy * h, w, h)
    this.camera.updateProjectionMatrix()
    this.poke(400)
  }

  // --- Drawing ----------------------------------------------------------------

  private tick = (now: number) => {
    this.frame = 0
    if (!this.host || document.hidden) return // visibilitychange pokes us back.
    const busy = now < this.busyUntil
    if (!busy && !this.view.live) return
    this.frame = requestAnimationFrame(this.tick)
    // On the globe an idle frame moves under a pixel, so 30 is plenty there.
    const fps = this.pace.fps(this.view.fps, this.close, busy)
    const dt = now - this.last
    if (dt < 1000 / fps - 3) return
    this.last = now
    if (this.pace.late(dt, 1000 / fps)) this.fit()
    this.draw(Math.min(dt, 100) / 1000, now / 1000)
  }

  private draw(dt: number, time: number) {
    const { mode } = this.view
    const progress = Math.max(0, Math.min(1, this.view.progress?.() ?? 0))
    const here = slerp(this.a, this.b, progress, new Vector3())

    if (this.close) {
      const trip = this.trip(), u = this.earth.uniforms
      for (const l of this.labels) l.hidden = true
      for (const p of this.pins) p.el.hidden = true
      if (!trip || !this.world?.can(mode as Seat) || !u.ready.value) return
      this.renderer.getDrawingBufferSize(this.size)
      if (this.view.live) this.flown_ += dt
      const calm = !!this.view.calm || this.reduce.matches
      // A head follows the eye slowly and never quite rests.
      if (calm) this.head.set(0, 0)
      else this.head.lerp(this.lean, 1 - Math.exp(-dt * 2.2))
      const breath = calm ? 0 : Math.sin(this.flown_ * 0.9) * 0.0012
      this.world.draw(trip, {
        ms: this.view.focus?.() ?? 0, seat: mode as Seat, time: this.flown_, dt, width: this.size.x, height: this.size.y, quality: this.pace.world,
        yaw: this.yaw, pitch: this.pitch, dist: this.dist, calm, sunHeight: this.view.sunHeight, weather: this.view.weather, side: this.view.side ?? 'right', lamp: this.view.lamp, head: { x: this.head.x * 0.030, y: this.head.y * 0.003 + breath },
        tiles: this.earthly ? this.from.tile : undefined,
        textures: { day: u.day.value as Texture, night: u.night.value as Texture },
      })
      return
    }

    const eye = new Vector3(), look = new Vector3(), up = new Vector3(0, 1, 0)
    const sway = this.view.live && !this.reduce.matches ? 1 : 0
    if (this.plane && mode !== 'still') {
      const pos = this.at(progress, new Vector3())
      const ahead = this.at(Math.min(1, progress + 0.002), new Vector3())
      const back = this.at(Math.max(0, progress - 0.002), new Vector3())
      const fwd = ahead.sub(back).normalize()
      const normal = here.clone().normalize()
      const right = new Vector3().crossVectors(fwd, normal).normalize()
      const top = new Vector3().crossVectors(right, fwd)
      const g = this.plane.group
      g.position.copy(pos)
      g.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, top, fwd.clone().negate()))
      g.rotateZ(Math.sin(time * 0.31) * 0.022 * sway)
      // The plane is drawn far larger than life, or it could not be seen.
      const size = 0.085 * Math.max(0.5, Math.min(1, this.arc * 1.6 + 0.35)) * this.dist
      g.scale.setScalar(size / this.plane.length)
      this.plane.blink(time)

    }
    {
      const mid = this.view.route ? slerp(this.a, this.b, 0.5, new Vector3()) : toVector({ lat: 24, lon: 138 })
      const lat = Math.asin(Math.max(-1, Math.min(1, mid.y))) + this.pitch
      const lon = Math.atan2(-mid.z, mid.x) + this.yaw
      // Close enough to fill the frame with the route, never closer than reads as a globe.
      const base = mode === 'still' ? (3.7 + 0.9 * Math.min(1, this.arc * 2)) / (this.view.zoom ?? 1) : 2.6 + 2.0 * Math.min(1, this.arc / 1.6)
      const c = Math.max(-1.45, Math.min(1.45, lat * (mode === 'still' ? 0.85 : 0.95)))
      eye.set(Math.cos(c) * Math.cos(lon), Math.sin(c), -Math.cos(c) * Math.sin(lon)).multiplyScalar(1 + (base - 1) * this.dist)
    }

    // Ease the camera towards where it should be; the first frame jumps.
    const k = this.placed && !this.reduce.matches ? 1 - Math.exp(-dt * (mode === 'still' ? 2.6 : 4.2)) : 1
    this.placed = true
    // Round the planet, never through it.
    const far = this.eye.length() + (eye.length() - this.eye.length()) * k
    this.eye.lerp(eye, k).setLength(far)
    if (this.eye.length() < 1.03) this.eye.setLength(1.03)
    this.look.lerp(look, k)
    this.up.lerp(up, k).normalize()
    if (this.eye.distanceTo(eye) > 0.0004) this.busyUntil = Math.max(this.busyUntil, performance.now() + 100)
    this.camera.position.copy(this.eye)
    this.camera.up.copy(this.up)
    this.camera.lookAt(this.look)
    this.camera.updateMatrixWorld()

    if (this.view.space && mode !== 'still') sunDirection(Date.now(), this.sun)
    else this.sun.set(-0.55, 0.42, 0.72).applyQuaternion(this.camera.quaternion as Quaternion).normalize()
    this.sunLight.position.copy(this.sun).multiplyScalar(5)
    const day = Math.max(0, Math.min(1, here.dot(this.sun) * 4 + 0.5))
    this.sunLight.intensity = 0.5 + 2.9 * day
    this.fill.intensity = 1.1 + 0.45 * day
    this.fill.color.set(day > 0.4 ? new Color(0xcfe2ff) : new Color(0x9db4dc))

    const u = this.earth.uniforms
    if (this.view.live && sway) u.drift.value = (u.drift.value + dt * 0.000035) % 1
    u.close.value = Math.max(0, Math.min(1, (2.0 - this.eye.length()) / 0.7))
    this.flown.geometry.instanceCount = Math.max(0, Math.round(progress * STEPS))
    this.flown.visible = !!this.view.route && progress > 0.5 / STEPS

    ;(this.path.material as LineMaterial).color.set(mode === 'still' ? LAMP : 0x8d959e)
    ;(this.path.material as LineMaterial).linewidth = mode === 'still' ? 2.6 : 1.6
    ;(this.dots.material as ShaderMaterial).uniforms.s.value = 11 * this.renderer.getPixelRatio()
    this.dots.visible = !!this.view.route
    this.renderer.toneMapping = NoToneMapping
    this.renderer.render(this.scene, this.camera)

    const w = this.host!.clientWidth, h = this.host!.clientHeight
    const p = new Vector3(), array = this.dots.geometry.attributes.position.array as Float32Array
    const other = new Vector3()
    this.labels.forEach((label, i) => {
      p.fromArray(array, i * 3)
      other.fromArray(array, 3 - i * 3).project(this.camera)
      const facing = p.clone().normalize().dot(this.eye) > 1.0
      label.hidden = !this.view.route || !facing
      if (label.hidden) return
      p.project(this.camera)
      label.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px)`
      // Each label sits on the side facing away from the other end.
      label.dataset.side = p.x > other.x ? 'right' : 'left'
    })
    for (const { el, at } of this.pins) {
      const away = this.close || at.dot(this.eye) < 1.02
      if (el.hidden !== away) el.hidden = away
      if (away) continue
      p.copy(at).project(this.camera)
      el.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px)`
    }
  }
}
