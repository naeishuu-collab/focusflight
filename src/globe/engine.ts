import {
  BackSide, BufferAttribute, BufferGeometry, Color, CompressedTexture, CustomBlending, DataTexture, DirectionalLight,
  HemisphereLight, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NoColorSpace, OneFactor, OneMinusSrcAlphaFactor,
  PerspectiveCamera, PlaneGeometry, Points, PointsMaterial, Quaternion, RedFormat, RepeatWrapping, RGB_S3TC_DXT1_Format,
  Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace, UnsignedByteType, UVMapping, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { climb } from '../format'
import { slerp, sunDirection, toVector, type LatLon } from './math'
import { buildPlane } from './plane'
import { airFrag, airVert, earthFrag, earthVert, skyFrag, skyVert } from './shaders'

export type Mode = 'still' | 'globe' | 'follow' | 'window'
export interface Place extends LatLon { iata: string }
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
  /** Sun height for the window view, -1 to 1. Undefined follows the real sun. */
  sunHeight?: number
  fps: number
  quality: string
}

const STEPS = 256
const LAMP = 0xffb02e

export type LoadTexture = (name: 'day' | 'night' | 'clouds', skip: number) => Promise<ArrayBuffer>

export class Globe {
  readonly canvas = document.createElement('canvas')
  private renderer: WebGLRenderer
  private camera = new PerspectiveCamera(32, 1, 0.01, 40)
  private scene = new Scene()
  private skyScene = new Scene()
  private earth: ShaderMaterial
  private air: ShaderMaterial
  private sky: ShaderMaterial | null = null
  private stars: Points
  private sunLight = new DirectionalLight(0xffffff, 3)
  private fill = new HemisphereLight(0xcfe2ff, 0x5a6470, 1.1)
  private path: Line2
  private flown: Line2
  private dots: Points
  private plane: ReturnType<typeof buildPlane> | null = null
  private planeKind = ''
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
  private scale = 1
  private slow = 0
  private seen = 0
  private skip = -1
  private resize = new ResizeObserver(() => this.fit())
  private reduce = matchMedia('(prefers-reduced-motion: reduce)')
  private off = new AbortController()

  constructor(private load: LoadTexture) {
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
    host.append(this.canvas, ...this.labels)
    host.classList.toggle('ready', this.view.mode === 'window' || !!this.earth.uniforms.ready.value)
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
    this.host = null
  }

  dispose() {
    this.detach()
    this.off.abort()
    this.plane?.dispose()
    for (const s of [this.scene, this.skyScene])
      s.traverse((o) => { if (o instanceof Mesh || o instanceof Points) { o.geometry.dispose(); (o.material as ShaderMaterial).dispose() } })
    for (const u of ['day', 'night', 'clouds']) this.earth.uniforms[u].value?.dispose()
    this.sky?.uniforms.noise.value.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }

  set(view: View) {
    const old = this.view
    this.view = view
    if (view.mode !== old.mode) { this.yaw = this.pitch = 0; this.dist = 1; this.scale = 1 }
    if (view.route && (view.route.from.iata !== old.route?.from.iata || view.route.to.iata !== old.route?.to.iata)) this.setRoute(view.route)
    this.path.visible = this.flown.visible = this.dots.visible = !!view.route
    const flying = view.mode === 'globe' || view.mode === 'follow'
    if (flying && view.aircraft && this.planeKind !== view.aircraft) {
      if (this.plane) { this.scene.remove(this.plane.group); this.plane.dispose() }
      this.plane = buildPlane(view.aircraft)
      this.planeKind = view.aircraft
      this.scene.add(this.plane.group)
    }
    if (this.plane) this.plane.group.visible = flying
    this.stars.visible = !!view.space
    this.air.uniforms.glow.value = view.space ? 1 : 0
    if (view.mode === 'window') { this.buildSky(); this.host?.classList.add('ready') }
    else this.textures()
    this.fit()
  }

  /** Draw at full rate for a moment, then fall back to idle. */
  poke(ms = 1500) {
    this.busyUntil = Math.max(this.busyUntil, performance.now() + ms)
    if (!this.frame && this.host) this.frame = requestAnimationFrame(this.tick)
  }

  // --- Setup -----------------------------------------------------------------

  private async textures() {
    const skip = this.view.quality === 'low' ? 1 : 0
    if (this.skip === skip) return
    this.skip = skip
    const gl = this.renderer
    await Promise.all((['day', 'night', 'clouds'] as const).map(async (name) => {
      const buf = await this.load(name, name === 'day' ? skip : 0)
      const [w, h] = new Uint32Array(buf, 0, 2)
      const mips = []
      for (let at = 8, x = w, y = h; at < buf.byteLength; x /= 2, y /= 2) {
        const n = Math.ceil(x / 4) * Math.ceil(y / 4) * 8
        mips.push({ data: new Uint8Array(buf, at, n), width: x, height: y })
        at += n
      }
      const t = new CompressedTexture(mips, w, h, RGB_S3TC_DXT1_Format, UnsignedByteType, UVMapping, RepeatWrapping, undefined, LinearFilter, LinearMipmapLinearFilter, 8, name === 'day' ? SRGBColorSpace : NoColorSpace)
      t.needsUpdate = true
      gl.initTexture(t)
      t.mipmaps = [] // On the GPU now; let the 20 MB copy go.
      this.earth.uniforms[name].value?.dispose()
      this.earth.uniforms[name].value = t
    })).catch((e) => { this.skip = -1; throw e })
    this.earth.uniforms.ready.value = this.air.uniforms.ready.value = 1
    this.host?.classList.add('ready')
    this.poke()
  }

  private setRoute({ from, to }: { from: Place; to: Place }) {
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
    this.labels[0].textContent = from.iata
    this.labels[1].textContent = to.iata
  }

  private at(t: number, out: Vector3) {
    const height = 0.0035 + (0.006 + 0.01 * Math.min(1, this.arc)) * climb(t)
    return slerp(this.a, this.b, t, out).multiplyScalar(1 + height)
  }

  private buildSky() {
    if (this.sky) return
    // Tileable value noise, four octaves, so the shader needs only lookups.
    const n = 256, data = new Uint8Array(n * n)
    const grid = Float32Array.from({ length: n * n }, () => Math.random())
    const ease = (t: number) => t * t * (3 - 2 * t)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        let v = 0, g = 0.53
        for (const cells of [8, 16, 32, 64]) {
          const u = (x / n) * cells, w = (y / n) * cells
          const i = Math.floor(u), j = Math.floor(w), fu = ease(u - i), fw = ease(w - j)
          const c = (a: number, b: number) => grid[((b % cells) * n + (a % cells) + cells * 977) % (n * n)]
          v += g * ((c(i, j) * (1 - fu) + c(i + 1, j) * fu) * (1 - fw) + (c(i, j + 1) * (1 - fu) + c(i + 1, j + 1) * fu) * fw)
          g *= 0.5
        }
        data[y * n + x] = v * 255
      }
    const noise = new DataTexture(data, n, n, RedFormat, UnsignedByteType, UVMapping, RepeatWrapping, RepeatWrapping, LinearFilter, LinearMipmapLinearFilter, 4)
    noise.generateMipmaps = true
    noise.needsUpdate = true
    this.sky = new ShaderMaterial({
      vertexShader: skyVert, fragmentShader: skyFrag, depthTest: false, depthWrite: false,
      uniforms: { noise: { value: noise }, size: { value: new Vector2(1, 1) }, time: { value: 0 }, elev: { value: 0.5 }, alt: { value: 1 }, layers: { value: 12 } },
    })
    const quad = new Mesh(new PlaneGeometry(2, 2), this.sky)
    quad.frustumCulled = false
    this.skyScene.add(quad)
  }

  private controls() {
    let from: [number, number] | null = null
    const on = (name: string, f: (e: any) => void, options = {}) => this.canvas.addEventListener(name, f, { signal: this.off.signal, ...options })
    const free = () => this.view.mode === 'globe' || this.view.mode === 'follow'
    on('pointerdown', (e: PointerEvent) => { if (free()) { from = [e.clientX, e.clientY]; this.canvas.setPointerCapture(e.pointerId) } })
    on('pointerup', () => (from = null))
    on('pointercancel', () => (from = null))
    on('pointermove', (e: PointerEvent) => {
      if (!from) return
      this.turn((from[0] - e.clientX) * 0.005, (e.clientY - from[1]) * 0.005)
      from = [e.clientX, e.clientY]
    })
    on('wheel', (e: WheelEvent) => { if (free()) { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)) } }, { passive: false })
  }

  turn(yaw: number, pitch: number) {
    const [low, high] = this.view.mode === 'follow' ? [-0.3, 1.05] : [-1.35, 1.35]
    this.yaw += yaw
    this.pitch = Math.max(low, Math.min(high, this.pitch + pitch))
    this.poke()
  }

  zoom(by: number) {
    this.dist = Math.max(0.45, Math.min(2.6, this.dist * by))
    this.poke()
  }

  private fit() {
    if (!this.host) return
    const w = this.host.clientWidth, h = this.host.clientHeight
    if (!w || !h) return
    const top = this.view.quality === 'low' ? 1 : this.view.quality === 'high' ? 2 : 1.5
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, top) * this.scale)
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
    // Motion between frames is under a pixel when idle, so 30 is plenty there.
    const fps = this.view.mode === 'window' ? Math.min(24, this.view.fps) : busy ? this.view.fps : Math.min(30, this.view.fps)
    const dt = now - this.last
    if (dt < 1000 / fps - 3) return
    this.last = now
    this.adapt(dt, 1000 / fps)
    this.draw(Math.min(dt, 100) / 1000, now / 1000)
  }

  /** Auto quality: if frames keep arriving late, draw fewer pixels. */
  private adapt(dt: number, want: number) {
    if (this.view.quality !== 'auto' || dt > 500) { this.slow = this.seen = 0; return }
    this.seen++
    if (dt > want * 1.6) this.slow++
    if (this.seen < 90) return
    if (this.slow > 30 && this.scale > 0.5) { this.scale -= 0.2; this.fit() }
    this.slow = this.seen = 0
  }

  private draw(dt: number, time: number) {
    const { mode } = this.view
    const progress = Math.max(0, Math.min(1, this.view.progress?.() ?? 0))
    const here = slerp(this.a, this.b, progress, new Vector3())

    if (mode === 'window' && this.sky) {
      const u = this.sky.uniforms
      sunDirection(Date.now(), this.sun)
      u.elev.value = this.view.sunHeight ?? here.dot(this.sun)
      u.time.value = this.view.live ? (u.time.value + dt) % 7200 : u.time.value
      u.alt.value = climb(progress)
      u.layers.value = this.view.quality === 'low' ? 6 : 12
      this.renderer.getDrawingBufferSize(u.size.value)
      for (const l of this.labels) l.hidden = true
      this.renderer.render(this.skyScene, this.camera)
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
      const size = mode === 'follow' ? 0.034 : 0.085 * Math.max(0.5, Math.min(1, this.arc * 1.6 + 0.35)) * this.dist
      g.scale.setScalar(size / this.plane.length)
      this.plane.blink(time)

      if (mode === 'follow') {
        const yaw = this.yaw + 0.5 + Math.sin(time * 0.05) * 0.05 * sway
        const pitch = 0.36 + this.pitch + Math.sin(time * 0.037) * 0.012 * sway
        const d = 0.165 * this.dist
        eye.copy(pos)
          .addScaledVector(fwd, -Math.cos(yaw) * Math.cos(pitch) * d)
          .addScaledVector(right, Math.sin(yaw) * Math.cos(pitch) * d)
          .addScaledVector(normal, Math.sin(pitch) * d)
        look.copy(pos).addScaledVector(fwd, 0.012).addScaledVector(normal, 0.006)
        up.copy(normal)
      }
    }
    if (mode !== 'follow') {
      const mid = this.view.route ? slerp(this.a, this.b, 0.5, new Vector3()) : toVector({ lat: 24, lon: 138 })
      const lat = Math.asin(Math.max(-1, Math.min(1, mid.y))) + this.pitch
      const lon = Math.atan2(-mid.z, mid.x) + this.yaw
      // Close enough to fill the frame with the route, never closer than reads as a globe.
      const base = mode === 'still' ? (3.7 + 0.9 * Math.min(1, this.arc * 2)) / (this.view.zoom ?? 1) : 2.6 + 2.0 * Math.min(1, this.arc / 1.6)
      const c = Math.max(-1.45, Math.min(1.45, lat * (mode === 'still' ? 0.85 : 0.95)))
      eye.set(Math.cos(c) * Math.cos(lon), Math.sin(c), -Math.cos(c) * Math.sin(lon)).multiplyScalar(1 + (base - 1) * this.dist)
    }

    // Ease the camera towards where it should be; the first frame jumps.
    const k = this.placed && !this.reduce.matches ? 1 - Math.exp(-dt * 4.2) : 1
    this.placed = true
    this.eye.lerp(eye, k)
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
    this.dots.visible = !!this.view.route && mode !== 'follow'
    this.renderer.render(this.scene, this.camera)

    const w = this.host!.clientWidth, h = this.host!.clientHeight
    const p = new Vector3(), array = this.dots.geometry.attributes.position.array as Float32Array
    const other = new Vector3()
    this.labels.forEach((label, i) => {
      p.fromArray(array, i * 3)
      other.fromArray(array, 3 - i * 3).project(this.camera)
      const facing = p.clone().normalize().dot(this.eye) > 1.0
      label.hidden = !this.view.route || mode === 'follow' || !facing
      if (label.hidden) return
      p.project(this.camera)
      label.style.transform = `translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px)`
      // Each label sits on the side facing away from the other end.
      label.dataset.side = p.x > other.x ? 'right' : 'left'
    })
  }
}
