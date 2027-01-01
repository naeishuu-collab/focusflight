// The flight seen from inside it and from close by: sky, land, clouds, the
// airport and the aircraft, drawn back to front into one picture.
//
// Nothing here keeps time or progress. Each frame is drawn from the focus time
// it is given, so the views can be changed, dropped and rebuilt at any moment.
import {
  AddEquation, AdditiveBlending, BufferAttribute, Color, CustomBlending, CustomToneMapping, Data3DTexture, DataTexture, DirectionalLight, FogExp2, HalfFloatType,
  HemisphereLight, LinearFilter, LinearMipmapLinearFilter, LinearSRGBColorSpace, Matrix4, Mesh, type MeshStandardMaterial, NoColorSpace, Object3D, OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Points, Quaternion, RedFormat, RepeatWrapping, RGBAFormat, Scene, ShaderChunk, ShaderMaterial, ShadowMaterial,
  SphereGeometry, SrcAlphaFactor, Texture, UnsignedByteType, UVMapping, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, BackSide, DoubleSide,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Runway } from '../ipc'
import { type Pose, turnTo, type Way } from '../flight/path'
import { type Weather, weatherAt } from '../flight/weather'
import { AIR, ambient, EARTH, farVert, noiseTile, skyVert, sunlight, tableFrag, TONE } from './air'
import { BASE, blendFrag, cloudFrag, layFrag, TOP } from './cloud'
import { Craft, drop } from './craft'
import { cityShaders, Field, type Kit, lightFrag, lightVert, points } from './field'
import { landFrag } from './land'
import { type LatLon, sunDirection, toVector } from './math'
import { NOSE, route, type Route, whereabouts } from '../flight/where'
import { clipGlsl, PHOTO } from './clip'
import { meshVert, Terrain, type Ground } from './terrain'
import { type Tile, toMap } from '../flight/tiles'

export type Side = 'left' | 'right'
export type Seat = 'window' | 'chase' | 'exterior' | 'cinema' | 'gate'
export type Assets = (name: string) => Promise<ArrayBuffer>
export interface Trip { from: LatLon & { iata: string }; to: LatLon & { iata: string }; aircraft: string; ends: number[]; runways: [Runway | null, Runway | null] }
export interface Shot {
  ms: number; seat: Seat; time: number; dt: number; width: number; height: number; quality: Quality
  yaw: number; pitch: number; dist: number; calm: boolean
  /** Fetches a real tile, when there may be any. */
  tiles?: (t: Tile) => Promise<ArrayBuffer>
  /** Chosen height of the sun, or the real one. */
  sunHeight?: number; weather?: Weather
  textures: Record<'day' | 'night', Texture>
  /** The side of the cabin the traveller sits on. */
  side: Side
  /** Where the head is, in metres to the right and up of the middle of the seat. */
  head: { x: number; y: number }
  /** How far the cabin lamps are turned up; undefined leaves it to the crew. */
  lamp?: number
}
export interface Readout extends Pose, LatLon {
  ms: number; seat: Seat; side: Side
  /** The share of the ground near the aircraft drawn from satellite pictures; the rest is the built-in Earth. */
  photo: number
  /** True bearing of the nose. */
  track: number
  /** Metres the eye is up. */
  height: number
  /** Bearing the camera looks along, and the lens as the projection matrix has it. */
  gaze: number; lens: number[]
}
export interface Quality { steps: number; cloud: number; detail: number; shadow: number; rich: boolean; ground: Ground }

const PLATE = { w: 1600, h: 900 }
const SPAN = 262_144
const RAD = Math.PI / 180
const mod = (v: number, n: number) => ((v % n) + n) % n
const ease = (v: number) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t) }

// three's own materials get the same exposure and film curve as the shaders.
ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  'vec3 threeFilm( vec3 c ) { return saturate( ( c * ( 2.51 * c + 0.03 ) ) / ( c * ( 2.43 * c + 0.59 ) + 0.14 ) ); } vec3 CustomToneMapping( vec3 c ) { c *= toneMappingExposure * 0.62; float m = max( max( c.r, c.g ), max( c.b, 1e-5 ) ); return mix( threeFilm( c ), c / m * threeFilm( vec3( m ) ), 0.55 ); }',
)

export class World {
  private scene = new Scene()
  private flat = new Scene()
  private quad = new Mesh(new PlaneGeometry(2, 2))
  private ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1)
  readonly camera = new PerspectiveCamera(50, 1, 1, 60_000)
  private table = new WebGLRenderTarget(96, 160, { type: HalfFloatType, depthBuffer: false, wrapS: undefined })
  private small: WebGLRenderTarget[] = []
  private blend: ShaderMaterial
  /** Where the last frame's clouds were seen from. */
  private last = { ms: -1, east: 0, north: 0, up: 0, view: new Matrix4(), seat: '' }
  private noise: DataTexture
  private shared: Record<string, { value: any }>
  private skyTable: ShaderMaterial
  private land: ShaderMaterial
  private cloud: ShaderMaterial | null = null
  private lay: ShaderMaterial
  private cabin: ShaderMaterial | null = null
  private room = new Scene()
  private rain: ShaderMaterial
  private city: ShaderMaterial
  private lampMat: ShaderMaterial
  private glowMat: ShaderMaterial
  private sunLamp = new DirectionalLight(0xffffff, 1)
  private skyLamp = new HemisphereLight(0xffffff, 0x888888, 1)
  private flood = new DirectionalLight(0xffdcae, 0)
  private catcher = new Mesh(new PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new ShadowMaterial({ opacity: 0.5, depthWrite: false }))
  private envScene = new Scene()
  private envMat: ShaderMaterial
  private pmrem: PMREMGenerator
  private env: WebGLRenderTarget | null = null
  private envKey = ''
  private craft: Craft | null = null
  private craftKind = ''
  private glow: Points | null = null
  private kit: Kit | null = null
  private kitRoots: Object3D[] = []
  private fields: Partial<Record<'origin' | 'dest', { field: Field; lamps: Points; rich: boolean }>> = {}
  private way: Way | null = null
  private wayKey = ''
  private tug: Object3D | null = null
  private path!: Route
  private relief: Texture | null = null
  private gone = false
  private frame = 0
  /** The real Earth, while there are tiles of it. */
  terrain: Terrain | null = null
  private real: { flat: ShaderMaterial; mesh: ShaderMaterial; cloud: ShaderMaterial; homes: ShaderMaterial } | null = null
  /** True once everything the trip needs has arrived. */
  ready = false
  /** What the last picture was drawn from, for the overlay and the checks. */
  readout: Readout | null = null

  constructor(private gl: WebGLRenderer, private assets: Assets, private loadRelief: () => Promise<Texture>, private changed: () => void) {
    if (import.meta.env.DEV) Object.assign(globalThis, { __world: this })
    this.quad.frustumCulled = false
    this.flat.add(this.quad)
    this.noise = new DataTexture(noiseTile(), 256, 256, RGBAFormat, UnsignedByteType, UVMapping, RepeatWrapping, RepeatWrapping, LinearFilter, LinearMipmapLinearFilter, 8)
    this.noise.generateMipmaps = true
    this.noise.needsUpdate = true
    this.pmrem = new PMREMGenerator(gl)

    const u = (value: unknown) => ({ value: value as any })
    this.shared = {
      unproject: u(new Matrix4()), eye: u(new Vector3()), sun: u(new Vector3(0, 1, 0)), key: u(new Vector3(0, 1, 0)), sunCol: u(new Vector3()), skyCol: u(new Vector3()), moon: u(new Vector3(0, 1, 0)),
      height: u(1), dip: u(0), time: u(0), pixel: u(0.001), exposure: u(1), night: u(0), cover: u(0.5), wet: u(0), fog: u(0), table: u(this.table.texture), noise: u(this.noise),
      cloudAt: u(new Vector2()), turn: u(new Vector4()), haze: u(new Vector3()), thick: u(0), deck: u(0),
    }
    const s = this.shared
    this.skyTable = new ShaderMaterial({ vertexShader: skyVert, fragmentShader: tableFrag, depthTest: false, depthWrite: false, uniforms: { height: s.height, dip: s.dip, sunUp: u(0), night: u(new Vector3()) } })
    this.land = new ShaderMaterial({
      vertexShader: skyVert, fragmentShader: landFrag(), depthTest: false, depthWrite: false,
      uniforms: { ...s, detail: u(1), floods: u(0), day: u(null), towns: u(null), relief: u(null), writing: u(null), tile: u(new Vector2()), place: u(new Vector2()), strip: u(new Vector4()), stands: u(new Vector2()), port: u(0), beam: u(new Vector4()), shine: u(0), paint: u(1), cloudBase: u((BASE + TOP) / 2) },
    })
    const over = { transparent: true, depthTest: false, depthWrite: false, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor } as const
    this.lay = new ShaderMaterial({ vertexShader: skyVert, fragmentShader: layFrag, uniforms: { map: u(null), texel: u(new Vector2()) }, ...over })
    this.blend = new ShaderMaterial({ vertexShader: skyVert, fragmentShader: blendFrag, depthTest: false, depthWrite: false, uniforms: { now: u(null), before: u(null), texel: u(new Vector2()), unproject: s.unproject, back: u(new Matrix4()), step_: u(new Vector3()), height: s.height, keep: u(0) } })
    this.rain = new ShaderMaterial({ vertexShader: skyVert, fragmentShader: rainFrag, uniforms: { time: s.time, amount: u(0), aspect: u(1), slant: u(0), light: u(new Vector3()), veil: u(0) }, ...over })
    const city = cityShaders(TONE)
    this.city = new ShaderMaterial({ ...city, uniforms: { sun: s.key, sunCol: s.sunCol, skyCol: s.skyCol, haze: s.haze, exposure: s.exposure, night: s.night, thick: s.thick } })
    const lights = () => new ShaderMaterial({ vertexShader: lightVert, fragmentShader: lightFrag, uniforms: { pixel: s.pixel, night: s.night, power: u(1), tall: u(1) }, transparent: true, depthWrite: false, blending: AdditiveBlending })
    this.lampMat = lights()
    this.glowMat = lights()

    this.envMat = new ShaderMaterial({
      side: BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vP; void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 vP; uniform sampler2D table; uniform vec3 sun, skyCol, sunCol, key; uniform float dip; ${AIR}
        void main() { vec3 d = normalize(vP); vec3 c = texture2D(table, skyAt(d, sun, dip)).rgb; if (d.y < -dip) c += (sunCol * max(key.y, 0.0) + skyCol) * 0.055; gl_FragColor = vec4(min(c, vec3(30.0)), 1.0); }`,
      uniforms: { table: s.table, sun: s.sun, key: s.key, dip: s.dip, skyCol: s.skyCol, sunCol: s.sunCol },
    })
    this.envScene.add(new Mesh(new SphereGeometry(10, 48, 24), this.envMat))

    const l = this.sunLamp
    l.castShadow = true
    const c = l.shadow.camera
    c.left = c.bottom = -48; c.right = c.top = 48; c.near = 10; c.far = 420
    l.shadow.bias = -0.0004; l.shadow.normalBias = 0.05
    this.catcher.receiveShadow = true
    this.catcher.renderOrder = -1
    this.scene.fog = new FogExp2(0x000000, 0)
    this.scene.add(l, l.target, this.skyLamp, this.flood, this.flood.target, this.catcher)
  }

  // --- What a trip needs ---------------------------------------------------------------

  private model = async (name: string) => new GLTFLoader().parseAsync(await this.assets(name), '').then((g) => g.scene)
  private image = async (name: string) => {
    const bmp = await createImageBitmap(new Blob([await this.assets(name)], { type: 'image/webp' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' })
    const t = new Texture(bmp as unknown as HTMLImageElement)
    t.flipY = false; t.colorSpace = NoColorSpace; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter; t.anisotropy = 2; t.needsUpdate = true
    this.gl.initTexture(t)
    bmp.close()
    return t
  }

  /** Fetches what is missing for a trip. Cheap when nothing is. */
  async prepare(trip: Trip, seat: Seat) {
    const jobs: Promise<void>[] = []
    if (this.craftKind !== trip.aircraft) {
      this.craftKind = trip.aircraft
      this.ready = false
      jobs.push(this.model(`${trip.aircraft}.glb`).then((m) => {
        if (this.gone || this.craftKind !== trip.aircraft) return drop(m)
        if (this.craft) { this.scene.remove(this.craft.group); drop(this.craft.group); this.glow?.geometry.dispose(); this.scene.remove(this.glow!) }
        this.craft = new Craft(m)
        const g = this.craft.glows
        this.glow = new Points(points(g.flatMap((x) => x.at.toArray()), g.flatMap((x) => x.color), g.flatMap((x) => [0, 0, 0, x.size])), this.glowMat)
        this.glow.frustumCulled = false
        this.scene.add(this.craft.group, this.glow)
        this.wayKey = ''
      }))
    }
    if (!this.kit) {
      this.kit = new Map()
      jobs.push(Promise.all([this.model('airport.glb'), this.model('parked.glb')]).then(([kit, parked]) => {
        if (this.gone) { drop(kit); drop(parked); return }
        this.kitRoots = [kit, parked]
        for (const o of [...kit.children]) this.kit!.set(o.name, o)
        // Each pane carries its own brightness, so rooms differ after dark.
        kit.traverse((o) => {
          const m = (o as Mesh).material as MeshStandardMaterial | undefined
          if (m?.name === 'glazing') m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb * vColor.rgb;') }
        })
        parked.updateMatrixWorld(true)
        this.kit!.set('parked', parked)
        const tug = kit.getObjectByName('tug')
        if (tug) { this.tug = tug.clone(); this.tug.traverse((o) => { o.castShadow = true }); this.scene.add(this.tug) }
      }))
    }
    if (!this.cloud) {
      this.cloud = new ShaderMaterial({ vertexShader: skyVert, fragmentShader: cloudFrag(), depthTest: false, depthWrite: false, uniforms: { ...this.shared, puff: { value: null }, steps: { value: 24 }, frame: { value: 0 }, near: { value: 1 } } })
      jobs.push(this.assets('cloud-noise.bin').then((b) => {
        const t = new Data3DTexture(new Uint8Array(b), 64, 64, 64)
        t.format = RedFormat; t.type = UnsignedByteType; t.minFilter = t.magFilter = LinearFilter
        t.wrapS = t.wrapT = t.wrapR = RepeatWrapping; t.unpackAlignment = 1; t.needsUpdate = true
        this.cloud!.uniforms.puff.value = t
      }))
      jobs.push(this.loadRelief().then((t) => { this.relief = t }))
    }
    if (!this.cabin && seat === 'window') {
      const s = this.shared
      this.cabin = new ShaderMaterial({
        vertexShader: cabinVert, fragmentShader: cabinFrag, transparent: true, side: DoubleSide, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: SrcAlphaFactor,
        // The canvas stays opaque: a wall of colour with no alpha is black to WebKit.
        blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor,
        uniforms: { plate: { value: null }, mask: { value: null }, head: { value: new Vector3() }, hand: { value: 1 }, skyIn: { value: new Vector3() }, lampIn: { value: new Vector3() }, sunIn: { value: new Vector3() }, exposure: s.exposure, time: s.time, wet: { value: 0 }, wind: { value: 0 }, aspect: { value: 1.78 } },
      })
      jobs.push(Promise.all([this.image('cabin.webp'), this.image('cabin-mask.webp'), this.assets('cabin-depth.bin')]).then(([p, m, far]) => {
        if (this.gone) { p.dispose(); m.dispose(); return }
        const wall = new Mesh(hung(new Uint16Array(far)), this.cabin!)
        wall.frustumCulled = false
        this.room.add(wall)
        this.cabin!.uniforms.plate.value = p; this.cabin!.uniforms.mask.value = m
      }))
    }
    if (jobs.length) { await Promise.all(jobs); if (!this.gone) { this.ready = true; this.changed() } }
  }

  /** Whether everything a seat shows is here. */
  can(seat: Seat) { return this.ready && (seat !== 'window' || !!this.cabin?.uniforms.plate.value) }

  private plan(trip: Trip) {
    const key = JSON.stringify([trip.from.iata, trip.to.iata, trip.ends, trip.aircraft, trip.runways])
    if (key === this.wayKey || !this.craft) return
    this.wayKey = key
    // The same sum as the instruments read, so that both always tell the same flight.
    this.path = route(trip, NOSE); this.way = this.path.way
    this.dropFields()
  }

  private dropFields(but?: string) {
    for (const k of ['origin', 'dest'] as const) {
      const f = this.fields[k]
      if (!f || k === but) continue
      this.scene.remove(f.field.group, f.lamps)
      f.field.dispose()
      f.lamps.geometry.dispose()
      delete this.fields[k]
    }
  }

  private field(place: 'origin' | 'dest', trip: Trip, rich: boolean) {
    const have = this.fields[place]
    if (have && have.rich === rich) return have.field
    this.dropFields()
    const i = place === 'origin' ? 0 : 1, run = this.path.strips[i], w = this.way!
    const field = new Field(this.kit!, run.length, run.half, w.gates[place], i ? w.exit : run.length * 0.38, run.names, (i ? trip.to : trip.from).iata, this.city, rich)
    const lamps = new Points(field.lights, this.lampMat)
    lamps.frustumCulled = false
    this.scene.add(field.group, lamps)
    this.fields[place] = { field, lamps, rich }
    return field
  }

  // --- One picture ---------------------------------------------------------------------

  private full(material: ShaderMaterial, target: WebGLRenderTarget | null) {
    this.quad.material = material
    this.gl.setRenderTarget(target)
    this.gl.render(this.flat, this.ortho)
  }

  where(ms: number) { return whereabouts(this.path, this.way!.at(ms)) }

  draw(trip: Trip, shot: Shot) {
    this.plan(trip)
    const { way, craft } = this
    if (!way || !craft || !this.ready) return
    const { gl, shared: s } = this, q = shot.quality
    const last = trip.ends[9]
    const ms = shot.seat === 'gate' ? (shot.ms > 0 ? last : 0) : shot.ms
    const p = way.at(ms)
    this.frame++

    // Where on Earth.
    const here = whereabouts(this.path, p)
    const sf = Math.sin(p.frame), cf = Math.cos(p.frame)
    const local = (v: Vector3) => {
      // A direction on the globe, as seen on the map underneath.
      const la = here.lat * RAD, lo = here.lon * RAD
      const up = toVector(here), east = new Vector3(-Math.sin(lo), 0, -Math.cos(lo)), north = new Vector3(-Math.sin(la) * Math.cos(lo), Math.cos(la), Math.sin(la) * Math.sin(lo))
      const e = v.dot(east), n = v.dot(north)
      return new Vector3(e * sf + n * cf, v.dot(up), e * cf - n * sf)
    }
    const sun = s.sun.value as Vector3, hand = shot.side === 'left' ? -1 : 1
    if (shot.sunHeight === undefined) sun.copy(local(sunDirection(Date.now())))
    else {
      // A chosen hour stays on the side the window looks out of, a little ahead of the wing.
      const lead = p.place === 'air' ? p.frame : this.path.strips[p.place === 'dest' ? 1 : 0].heading, az = lead - p.frame + hand
      const c = Math.sqrt(1 - shot.sunHeight ** 2)
      sun.set(Math.cos(az) * c, shot.sunHeight, Math.sin(az) * c)
    }
    const a0 = weatherAt(trip.from.iata), b0 = weatherAt(trip.to.iata), k = p.place === 'origin' ? 0 : p.place === 'dest' ? 1 : p.u
    const w = shot.weather ?? { cover: a0.cover + (b0.cover - a0.cover) * k, wet: a0.wet + (b0.wet - a0.wet) * k, fog: a0.fog + (b0.fog - a0.fog) * k }
    // Rain and fog stay below the clouds.
    const below = 1 - ease((p.y - BASE) / 900)
    const wet = w.wet * below, fog = w.fog * (1 - ease(p.y / 700))

    // Camera.
    const shake = shot.calm ? 0 : 1
    const gust = shot.calm ? 0 : Math.sin(shot.time * 0.83) * 0.6 + Math.sin(shot.time * 2.17 + 1) * 0.4
    const inCloud = p.y > BASE && p.y < TOP ? 1 : 0
    const bump = shake * (p.shake * 0.016 + (p.y > 1 ? 0.004 + 0.012 * inCloud : 0))
    const jolt = (f: number) => Math.sin(shot.time * f) * Math.sin(shot.time * f * 0.37 + 2) * bump
    craft.pose(p, p.y > 1 ? gust : 0, shot.time, 0)
    craft.group.position.set(p.x, p.y, p.z)
    if (p.y > 5 && !shot.calm) craft.group.rotation.z += gust * 0.006
    craft.group.updateMatrixWorld(true)
    this.aim(p, shot, craft, jolt, ms)
    const eye = this.camera.position
    const height = Math.max(0.6, eye.y)
    const gaze = this.camera.getWorldDirection(new Vector3()), m = this.camera.projectionMatrix.elements
    this.readout = { ...p, lat: here.lat, lon: here.lon, ms, seat: shot.seat, side: shot.side, photo: this.terrain?.photo.share ?? 0, track: p.frame + p.heading, height, gaze: Math.atan2(gaze.x * sf + gaze.z * cf, gaze.x * cf - gaze.z * sf), lens: [m[0], m[5], m[8], m[9]] }

    // Light.
    const dip = Math.acos(EARTH / (EARTH + height))
    s.height.value = height; s.dip.value = dip; s.time.value = shot.time % 3600
    const day = sunlight(height, sun.y, new Vector3())
    const sky = ambient(Math.min(height, 9000), sun, s.skyCol.value)
    const dark = ease((0.04 - sun.y) / 0.16)
    const moon = (s.moon.value as Vector3).set(-sun.x + 0.35, 0.95, -sun.z + 0.2).normalize()
    if (shot.sunHeight !== undefined) moon.set(0.42, 0.40, 0.81 * hand).normalize()
    const byMoon = sun.y < -0.09
    ;(s.key.value as Vector3).copy(byMoon ? moon : sun)
    if (byMoon) day.set(0.026, 0.032, 0.044).multiplyScalar(ease((-0.09 - sun.y) / 0.08))
    // Under a full deck the sun does not get through.
    const under = height < BASE ? ease((w.cover - 0.5) / 0.4) : 0
    ;(s.sunCol.value as Vector3).copy(day)
    s.deck.value = under
    if (under) sky.lerp(new Vector3(1, 1.02, 1.06).multiplyScalar((sky.x + sky.y + sky.z) / 3 + 0.05 * day.y), under * 0.8)
    const lum = (v: Vector3) => v.x * 0.21 + v.y * 0.72 + v.z * 0.07
    // Wings and cloud tops face a low sun even when the ground does not.
    const lit = lum(day) * (0.34 + 0.66 * Math.max(0, (s.key.value as Vector3).y)) * (1 - under * 0.7) + lum(sky)
    const exposure = (4.4 - 1.1 * Math.exp(-(((sun.y - 0.04) / 0.12) ** 2))) / Math.pow(lit + 0.10, 0.86)
    s.exposure.value = exposure
    s.night.value = dark / exposure
    s.cover.value = w.cover; s.wet.value = wet; s.fog.value = fog
    gl.toneMapping = CustomToneMapping
    gl.toneMappingExposure = exposure

    this.skyTable.uniforms.sunUp.value = sun.y
    ;(this.skyTable.uniforms.night.value as Vector3).set(0.0009, 0.0014, 0.0027)
    this.full(this.skyTable, this.table)

    // Rays and places.
    const cam = this.camera
    ;(s.unproject.value as Matrix4).copy(cam.matrixWorld).setPosition(0, 0, 0).multiply(cam.projectionMatrixInverse)
    ;(s.eye.value as Vector3).copy(eye)
    s.pixel.value = (2 * Math.tan((cam.fov * RAD) / 2)) / (shot.height * (cam.view ? cam.view.fullHeight / cam.view.height : 1))
    const off = { x: eye.x - p.x, z: eye.z - p.z }
    const oe = off.x * sf + off.z * cf, on = off.x * cf - off.z * sf
    ;(s.cloudAt.value as Vector2).set(mod(p.east + oe, SPAN), mod(p.north + on, SPAN))
    const cl = Math.cos(here.lat * RAD)
    ;(s.turn.value as Vector4).set(sf, cf, 0, 1 / cl)
    const u = this.land.uniforms
    // Counted on from the departure, or the painted ground would jump at the date line.
    ;(u.tile.value as Vector2).set(mod(EARTH * (trip.from.lon * RAD + turnTo(trip.from.lon * RAD, here.lon * RAD)) + oe / cl, 1_048_576), mod(EARTH * Math.log(Math.tan(Math.PI / 4 + (here.lat * RAD) / 2)) + on / cl, 1_048_576))
    const lat = here.lat + on / EARTH / RAD, lon = here.lon + oe / (EARTH * cl) / RAD
    ;(u.place.value as Vector2).set((lon + 180) / 360, (90 - lat) / 180)
    u.day.value = shot.textures.day; u.towns.value = shot.textures.night; u.relief.value = this.relief
    u.detail.value = q.detail

    this.earth(shot, p, lat, lon, eye, sf, cf, cl)
    const place = p.place === 'air' ? null : p.place
    const reach = place && p.y < 7000
    if (reach) {
      const f = this.field(place, trip, q.rich)
      ;(u.strip.value as Vector4).set(f.length, f.half, f.gate, f.exit)
      ;(u.stands.value as Vector2).set(...f.stands)
      u.writing.value = f.writing
    } else if (p.place === 'air') this.dropFields()
    u.port.value = reach ? 1 : 0
    // From higher up the survey's own picture of the airport takes over from the painted one.
    const seen = !!this.terrain?.ready
    u.paint.value = seen ? 1 - ease((eye.y - 260) / 700) : 1
    if (reach) this.fields[place]!.field.invented = !seen
    u.floods.value = dark / exposure
    // The landing lights on the ground ahead.
    ;(u.beam.value as Vector4).set(p.x, p.z, Math.cos(p.heading), Math.sin(p.heading))
    u.shine.value = p.leg === 'pushback' ? 0 : (dark / exposure) * (1 - ease(p.y / 90)) * (p.leg === 'taxi' || p.leg === 'arrival' ? 0.45 : 1)
    const night = Math.max(dark, 0.55 * w.wet * below, 0.8 * fog, under * 0.25)
    this.lampMat.uniforms.power.value = 0.35 + 0.9 * night
    this.lampMat.uniforms.tall.value = 1

    // The clouds, small.
    const cw = Math.max(1, Math.round(shot.width * q.cloud)), ch = Math.max(1, Math.round(shot.height * q.cloud))
    if (this.small[0]?.width !== cw || this.small[0].height !== ch) {
      for (const t of this.small) t.dispose()
      this.small = [0, 1, 2].map(() => new WebGLRenderTarget(cw, ch, { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter }))
      this.last.ms = -1
      ;(this.lay.uniforms.texel.value as Vector2).set(1 / cw, 1 / ch)
      ;(this.blend.uniforms.texel.value as Vector2).set(1 / cw, 1 / ch)
    }
    const clear = new Color()
    gl.getClearColor(clear)
    const cu = this.cloud!.uniforms
    cu.steps.value = q.steps; cu.near.value = q.detail > 0 ? 1 : 0
    gl.autoClear = false
    const [rough, before, next] = this.small
    cu.frame.value = this.frame % 64
    gl.setRenderTarget(rough); gl.setClearColor(0, 0); gl.clear()
    this.full(this.real && this.terrain!.ready && this.terrain!.peak > BASE ? this.real.cloud : this.cloud!, rough)
    // Clouds are kept in step with the compass, so a turn of the map does not smear them.
    const l = this.last, seen_ = shot.seat + shot.side, e = p.east + oe, nn = p.north + on, bu = this.blend.uniforms
    const de = e - l.east, dn = nn - l.north
    bu.keep.value = l.ms >= 0 && l.seat === seen_ && Math.abs(ms - l.ms) < 1500 && Math.hypot(de, dn) < 600 ? (eye.y > BASE - 900 && eye.y < TOP + 700 ? 0.6 : 0.90) : 0
    ;(bu.step_.value as Vector3).set(de * sf + dn * cf, eye.y - l.up, de * cf - dn * sf)
    ;(bu.back.value as Matrix4).copy(l.view)
    bu.now.value = rough.texture; bu.before.value = before.texture
    this.full(this.blend, next)
    this.small = [rough, next, before]
    this.lay.uniforms.map.value = next.texture
    this.last = { ms, east: e, north: nn, up: eye.y, seat: seen_, view: l.view.copy(cam.matrixWorldInverse).setPosition(0, 0, 0).premultiply(cam.projectionMatrix) }

    // Back to front.
    gl.setRenderTarget(null)
    gl.clear()
    if (this.real && this.terrain?.ready) {
      this.terrain.draw(this.real.mesh, cam, toMap(lat, lon), Math.max(eye.y, 30))
      this.full(this.real.flat, null)
    } else this.full(this.land, null)
    const above = height > (BASE + TOP) / 2
    if (!above) this.full(this.lay, null)
    this.dress(p, shot, craft, w, wet, fog, dark, exposure, height, dip)
    const fields = this.fields[place ?? 'origin']
    const airport = !!reach && !!fields && u.paint.value > 0
    if (fields) fields.field.group.visible = fields.lamps.visible = airport
    this.lampMat.visible = airport
    craft.group.visible = this.glow!.visible = !above
    gl.setRenderTarget(null)
    if (this.terrain) this.terrain.homes.group.visible = seen
    if (airport || !above) gl.render(this.scene, cam)
    if (above) {
      this.full(this.lay, null)
      if (fields) fields.field.group.visible = fields.lamps.visible = false
      craft.group.visible = this.glow!.visible = true
      if (this.tug) this.tug.visible = false
      this.catcher.visible = false
      if (this.terrain) this.terrain.homes.group.visible = false
      gl.render(this.scene, cam)
    }

    // The cabin, or rain over the lens.
    const veil = Math.max(0, ...way.cuts.map((t) => 1 - Math.abs(ms - t) / 420))
    if (shot.seat === 'window') this.paintCabin(shot, p, sun, sky, day, wet, dark, exposure)
    const r = this.rain.uniforms
    r.amount.value = shot.seat === 'window' ? 0 : wet * (height < 1200 ? 1 : 0)
    r.aspect.value = shot.width / shot.height; r.slant.value = Math.min(0.9, p.speed / 90); r.veil.value = ease(veil)
    ;(r.light.value as Vector3).copy(sky).multiplyScalar(0.10 * exposure)
    // Under the floodlights falling water shines; it is never darker than the night behind it.
    ;(r.light.value as Vector3).addScaledVector(FLOODLIT, dark * (airport ? 1 : 0.25))
    if (r.amount.value > 0.01 || veil > 0) this.full(this.rain, null)
    gl.setClearColor(clear, 0)
    gl.autoClear = true
  }

  private dropReal() { if (this.real) for (const m of Object.values(this.real)) m.dispose(); this.real = null }

  /** Keeps the tiles of the real Earth under the flight. */
  private earth(shot: Shot, p: Pose, lat: number, lon: number, eye: Vector3, sf: number, cf: number, cl: number) {
    const size = shot.quality.ground
    if (this.terrain && (!shot.tiles || this.terrain.size !== size)) {
      this.scene.remove(this.terrain.homes.group)
      this.terrain.dispose(); this.dropReal()
      this.terrain = null
    }
    if (!shot.tiles) return
    if (!this.terrain) {
      const t = this.terrain = new Terrain(this.gl, size, shot.tiles, this.changed), uniforms = { ...this.land.uniforms, ...t.uniforms }
      const homes = new ShaderMaterial({ ...cityShaders(TONE, PHOTO + '#define TAPS 1\n' + clipGlsl('photo', 'vec3', 'rgb', 'v')), uniforms: { ...this.city.uniforms, ...t.uniforms, eye: this.shared.eye, turn: this.shared.turn, pixel: this.shared.pixel } })
      t.homes.material = homes
      this.real = {
        homes,
        flat: new ShaderMaterial({ vertexShader: farVert, fragmentShader: landFrag(true, false, size.taps), depthWrite: false, uniforms }),
        mesh: new ShaderMaterial({ vertexShader: meshVert, fragmentShader: landFrag(true, true, size.taps), uniforms }),
        cloud: new ShaderMaterial({ vertexShader: skyVert, fragmentShader: cloudFrag(true), depthTest: false, depthWrite: false, uniforms: { ...this.cloud!.uniforms, ...t.uniforms } }),
      }
      this.scene.add(t.homes.group)
    }
    const [a, b] = this.path.strips, up = p.place === 'origin' ? a.elevation : p.place === 'dest' ? b.elevation : a.elevation + (b.elevation - a.elevation) * p.far
    // Heights are above the airport near it and above the sea in the cruise.
    const datum = up * (1 - ease(p.y / Math.min(6000, this.way!.top)))
    this.terrain.uniforms.datum.value = datum
    const f = this.camera.getWorldDirection(new Vector3())
    this.terrain.follow(lat, lon, eye.y, p.over, this.shared.pixel.value, performance.now() / 1000, shot.dt, { x: f.x * sf + f.z * cf, y: f.z * sf - f.x * cf }, (this.land.uniforms.night.value as number) > 0)
    this.terrain.homes.place(toMap(lat, lon), eye, { x: sf, y: cf }, cl, datum)
  }

  /** Lights, reflections, haze, shadow and lamps for the models. */
  private dress(p: Pose, shot: Shot, craft: Craft, w: Weather, wet: number, fog: number, dark: number, exposure: number, height: number, dip: number) {
    const s = this.shared, key = s.key.value as Vector3, sunCol = s.sunCol.value as Vector3, sky = s.skyCol.value as Vector3
    const at = craft.group.position
    const cloudy = height < BASE ? 1 - 0.85 * ease((w.cover - 0.45) / 0.4) : 1
    const inside = p.y > BASE - 100 && p.y < TOP ? 0.35 : 1
    this.sunLamp.color.setRGB(sunCol.x, sunCol.y, sunCol.z)
    this.sunLamp.intensity = cloudy * inside * ease((key.y + 0.02) / 0.05)
    this.sunLamp.position.copy(at).addScaledVector(key, 200)
    this.sunLamp.target.position.copy(at)
    const near = p.y < 60 && shot.quality.shadow > 0
    this.sunLamp.castShadow = shot.quality.shadow > 0
    if (this.sunLamp.shadow.mapSize.x !== shot.quality.shadow && shot.quality.shadow) {
      this.sunLamp.shadow.mapSize.setScalar(shot.quality.shadow)
      this.sunLamp.shadow.map?.dispose()
      this.sunLamp.shadow.map = null as never
    }
    this.catcher.visible = near && key.y > 0.02
    this.catcher.position.set(p.x, 0.03, p.z)
    ;(this.catcher.material as ShadowMaterial).opacity = 0.62 * cloudy * (dark > 0.9 ? 0.4 : 1)
    this.skyLamp.color.setRGB(sky.x, sky.y, sky.z)
    const back = p.y < 200 ? 0.22 : 0.4
    this.skyLamp.groundColor.setRGB((sky.x + sunCol.x * key.y * cloudy * 0.8) * back, (sky.y + sunCol.y * key.y * cloudy * 0.8) * back, (sky.z + sunCol.z * key.y * cloudy * 0.8) * back)
    this.skyLamp.intensity = 0.5
    // Floodlight from the terminal, only near the stands.
    const apron = p.y < 1 && p.z > 280 ? ease((p.z - 280) / 90) : 0
    this.flood.intensity = (dark / exposure) * 5 * apron
    this.flood.position.set(at.x - 60, 46, at.z - 6); this.flood.target.position.copy(at)
    this.flood.updateMatrixWorld(); this.flood.target.updateMatrixWorld(); this.sunLamp.target.updateMatrixWorld()

    // Reflections are refreshed when the light has moved enough to tell.
    const envKey = [Math.round((s.sun.value as Vector3).y * 60), Math.round(Math.atan2(key.z, key.x) * 12), Math.round(Math.sqrt(height) / 8), Math.round(w.cover * 6)].join()
    if (envKey !== this.envKey) {
      this.envKey = envKey
      const keep = this.gl.toneMapping
      this.gl.toneMapping = 0
      const next = this.pmrem.fromScene(this.envScene, 0, 0.1, 100)
      this.gl.toneMapping = keep
      this.env?.dispose()
      this.env = next
      this.scene.environment = next.texture
    }
    this.scene.environmentIntensity = 0.8

    // Haze over the models, already developed because three lays it on last.
    const horizon = sky.clone().multiplyScalar(0.9 / Math.PI).addScaledVector(sunCol, 0.012 * cloudy).multiplyScalar(exposure * 0.62)
    const dev = (c: number) => { const f = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14); return f < 0.0031308 ? f * 12.92 : 1.055 * f ** (1 / 2.4) - 0.055 }
    const f = this.scene.fog as FogExp2
    f.color.setRGB(dev(horizon.x), dev(horizon.y), dev(horizon.z), LinearSRGBColorSpace)
    const damp = p.y > BASE && p.y < TOP && w.cover > 0.4 ? 0.010 * Math.sin(((p.y - BASE) / (TOP - BASE)) * Math.PI) * Math.min(1, (w.cover - 0.4) * 4) : 0
    f.density = Math.max(0.00005 + fog * 0.0016 + wet * 0.00025, damp)
    ;(s.haze.value as Vector3).set(f.color.r, f.color.g, f.color.b)
    s.thick.value = f.density * 0.8
    void dip

    // Room light in the buildings and cabins after dark.
    const glowing = Math.max(dark, 0.3 * fog, 0.25 * wet) / exposure
    for (const root of this.kitRoots) root.traverse((o) => {
      const m = (o as Mesh).material as MeshStandardMaterial | undefined
      if (!m) return
      if (m.name === 'glazing' || m.name === 'window') { m.emissive.set(1, 0.77, 0.50); m.emissiveIntensity = glowing * 0.62 }
      if (m.name === 'lightface') { m.emissive.set(1, 0.93, 0.8); m.emissiveIntensity = glowing * 3 }
      if (m.name === 'lamp') { m.emissive.set(1, 0.55, 0.1); m.emissiveIntensity = glowing * 0.7 }
      if (/leaf|bark/.test(m.name)) m.envMapIntensity = 0.4
    })
    craft.pose(p, p.y > 1 && !shot.calm ? Math.sin(shot.time * 0.83) * 0.6 + Math.sin(shot.time * 2.17 + 1) * 0.4 : 0, shot.time, glowing * 0.75)

    // Lamps on the aircraft.
    const g = this.glow!, t = shot.time
    const tint = g.geometry.attributes.tint as BufferAttribute, pos = g.geometry.attributes.position as BufferAttribute
    const v = new Vector3()
    craft.glows.forEach((x, i) => {
      const beat = x.kind === 'beacon' ? Math.max(0, 1 - Math.abs(((t * 0.9) % 1) - 0.1) * 12) : x.kind === 'strobe' ? ((t * 0.8) % 1 < 0.05 || ((t * 0.8) % 1 > 0.12 && (t * 0.8) % 1 < 0.16) ? 1 : 0) : 1
      const on = x.kind === 'strobe' ? +(p.leg !== 'pushback' && p.leg !== 'taxi' && p.leg !== 'arrival') : x.kind === 'landing' ? +(['roll', 'liftoff', 'approach', 'landing'].includes(p.leg) || (p.leg === 'climb' && p.u < 0.5) || (p.leg === 'descent' && p.u > 0.6)) : x.kind === 'taxi' ? +(p.gear > 0.5 && p.leg !== 'pushback') : 1
      const b = beat * on * (0.45 + 0.9 * dark)
      tint.setXYZ(i, x.color[0] * b, x.color[1] * b, x.color[2] * b)
      v.copy(x.at); v.y += craft.lift(x.at.x); v.applyMatrix4(craft.group.matrixWorld)
      pos.setXYZ(i, v.x, v.y, v.z)
    })
    tint.needsUpdate = pos.needsUpdate = true

    if (this.tug) {
      this.tug.visible = p.leg === 'pushback' && shot.seat !== 'window'
      // The tug's hitch is at its front; it backs away with the nose wheel.
      v.set(0, 0, -(craft.nose + 3.4)).applyMatrix4(craft.group.matrixWorld)
      this.tug.position.set(v.x, 0, v.z); this.tug.rotation.y = craft.group.rotation.y
    }
  }

  private aim(p: Pose, shot: Shot, craft: Craft, jolt: (f: number) => number, ms: number) {
    const c = this.camera, aspect = shot.width / shot.height
    c.up.set(0, 1, 0); c.near = 1.5; c.far = 600_000
    const at = craft.group.position, len = craft.nose * 2
    const ahead = new Vector3(Math.cos(p.heading), 0, Math.sin(p.heading)), right = new Vector3(-ahead.z, 0, ahead.x)
    const look = (from: Vector3, to: Vector3, fov: number) => {
      from.y = Math.max(1.6, from.y)
      c.position.copy(from); c.position.y += jolt(31) * 2
      c.clearViewOffset(); c.fov = fov; c.aspect = aspect; c.lookAt(to)
    }
    const orbit = (yaw: number, pitch: number, d: number, fov: number, lift = 3) => {
      const y = Math.max(-0.5, Math.min(1.3, pitch))
      const from = at.clone().addScaledVector(ahead, Math.cos(yaw) * Math.cos(y) * d).addScaledVector(right, Math.sin(yaw) * Math.cos(y) * d)
      from.y += Math.sin(y) * d + lift
      look(from, at.clone().add(new Vector3(0, lift, 0)), fov)
    }
    if (shot.seat === 'window') {
      const hand = shot.side === 'left' ? -1 : 1
      const spot = craft.spots[hand < 0 ? 'window_L' : 'window_R'] ?? new Vector3(2 * hand, 4.4, 7)
      const head = new Vector3(shot.head.x, shot.head.y + jolt(29) * 0.25, 0)
      // Looking straight out, eight degrees towards the nose, as the plate was rendered.
      const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), hand * (-Math.PI / 2 + 8 * RAD))
      c.quaternion.copy(craft.group.quaternion).multiply(turn)
      const eye = new Vector3(spot.x - 0.47 * hand + jolt(13) * 0.4, spot.y + 0.06 + jolt(29) * 0.6, spot.z + 0.083)
      c.position.copy(eye.add(head.clone().applyQuaternion(turn)).applyMatrix4(craft.group.matrixWorld))
      const plate = PLATE.w / PLATE.h, zoom = 1 / Math.max(0.55, Math.min(1, shot.dist))
      const w = (aspect > plate ? PLATE.w : PLATE.h * aspect) / zoom, h = (aspect > plate ? PLATE.w / aspect : PLATE.h) / zoom
      c.fov = 50; c.aspect = plate; c.near = 0.8
      c.setViewOffset(PLATE.w, PLATE.h, (PLATE.w - w) / 2 + 0.0039 * PLATE.w * hand, (PLATE.h - h) / 2 + 0.105 * PLATE.h, w, h)
      if (this.cabin) { (this.cabin.uniforms.head.value as Vector3).copy(head); this.cabin.uniforms.hand.value = hand; this.cabin.uniforms.aspect.value = plate }
    } else if (shot.seat === 'chase') {
      // No camera here turns by itself: far clouds would slide sideways, and not the way the aircraft flies.
      orbit(Math.PI + 0.34 + shot.yaw, 0.15 + shot.pitch, len * 1.75 * shot.dist, 42)
    } else if (shot.seat === 'exterior') {
      orbit(0.72 + shot.yaw, 0.10 + shot.pitch, len * 1.45 * shot.dist, 38)
    } else if (shot.seat === 'gate') {
      // The aircraft at its stand, seen from the apron in front of the wing.
      const drift = shot.calm ? 0 : Math.sin(shot.time * 0.05) * 0.03
      orbit(2.02 + drift + shot.yaw, 0.075 + shot.pitch, len * 1.86 * shot.dist, 34, -len * 0.155)
    } else this.direct(p, shot, at, ahead, right, len, look, orbit, ms)
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
  }

  /** The cinematic camera: a shot for each part of the flight, cut like a film. */
  private direct(p: Pose, shot: Shot, at: Vector3, ahead: Vector3, right: Vector3, len: number, look: (a: Vector3, b: Vector3, fov: number) => void, orbit: (yaw: number, pitch: number, d: number, fov: number, lift?: number) => void, ms: number) {
    const mid = at.clone().add(new Vector3(0, 3.5, 0))
    const on = (x: number, y: number, z: number) => new Vector3(x, y, z)
    const zoomTo = (from: Vector3, fill: number) => Math.max(13, Math.min(52, (2 * Math.atan((len * fill) / from.distanceTo(mid) / 2)) / RAD))
    switch (p.leg) {
      case 'pushback': return look(on(at.x - 58, 7 + p.u * 4, 372 - p.u * 20), mid, 40)
      case 'taxi': return p.u < 0.5 ? orbit(0.55, 0.06, len * 1.25, 44) : orbit(2.5, 0.2, len * 1.6, 40)
      case 'roll': {
        if (p.u < 0.42) return orbit(Math.PI - 0.5, 0.10, len * 1.3, 46)
        const from = on(this.way!.at(ms - (p.u - 1) * 1).x + 0, 2.2, -62); from.x = 100 + 1000 * Math.min(1, this.way!.top0.x / 8000)
        return look(from, mid, zoomTo(from, 1.7))
      }
      case 'liftoff': return look(at.clone().addScaledVector(ahead, 70).addScaledVector(right, -52).setY(Math.max(2.4, at.y * 0.6 + 2.4)), mid, 40)
      case 'climb': return p.u < 0.12 ? orbit(Math.PI - 0.7, -0.05, len * 1.7, 42) : p.u < 0.5 ? orbit(0.9, 0.12, len * 1.5, 40) : orbit(2.3, 0.22, len * 1.8, 40)
      case 'cruise': {
        const n = Math.floor(shot.ms / 45_000) % 4
        return n === 0 ? orbit(2.6, 0.16, len * 1.8, 40) : n === 1 ? orbit(0.62, 0.05, len * 1.35, 36) : n === 2 ? orbit(1.5, 0.75, len * 2.2, 42) : orbit(-1.0, 0.0, len * 1.5, 40)
      }
      case 'descent': return p.u < 0.5 ? orbit(-2.4, 0.18, len * 1.7, 42) : orbit(0.7, 0.08, len * 1.5, 40)
      case 'approach': {
        if (p.u < 0.5) return orbit(Math.PI + 0.12, 0.16, len * 1.9, 40)
        const from = on(-120, 3, 46)
        return look(from, mid, zoomTo(from, 2.2))
      }
      case 'landing': {
        const from = on(p.u < 0.55 ? 560 : 1250, 2.4, p.u < 0.55 ? 74 : 60)
        return look(from, mid, zoomTo(from, p.u < 0.55 ? 1.9 : 1.6))
      }
      default: return p.u < 0.5 ? orbit(0.6, 0.12, len * 1.4, 42) : look(on(this.way!.gates.dest - 62, 8, 366), mid, 40)
    }
  }

  private paintCabin(shot: Shot, p: Pose, sun: Vector3, sky: Vector3, day: Vector3, wet: number, dark: number, exposure: number) {
    const c = this.cabin!, u = c.uniforms
    if (!u.plate.value) return
    // Which way the sun stands from the window: only from ahead of the wing does it reach the sill.
    const key = this.shared.key.value as Vector3
    const out = (-Math.sin(p.heading) * key.x + Math.cos(p.heading) * key.z) * (shot.side === 'left' ? -1 : 1)
    const straight = Math.exp(-(((Math.atan2(Math.cos(p.heading) * key.x + Math.sin(p.heading) * key.z, out) - 48 * RAD) / 0.75) ** 2)) * Math.max(0, out)
    const cloudy = p.y < BASE ? 1 - 0.9 * ease((this.shared.cover.value - 0.45) / 0.4) : p.y < TOP ? 0.2 : 1
    ;(u.skyIn.value as Vector3)
      // What comes in is as much ground and cloud as sky, so it is far less blue.
      .copy(sky).multiplyScalar(0.45).addScalar((sky.x + sky.y + sky.z) * 0.2).multiplyScalar(0.62).addScaledVector(day, 0.10 * Math.max(0, key.y) * cloudy)
    // Cabin lamps are full at the gate and dimmed for take-off, landing and the night.
    const low = p.leg === 'roll' || p.leg === 'liftoff' || p.leg === 'approach' || p.leg === 'landing' ? 0.45 : p.leg === 'cruise' || p.leg === 'climb' || p.leg === 'descent' ? 0.55 : 1
    ;(u.lampIn.value as Vector3).set(1, 0.80, 0.60).multiplyScalar(((0.10 + 0.20 * dark) * (shot.lamp ?? low)) / exposure)
    ;(u.sunIn.value as Vector3).copy(day).multiplyScalar(0.30 * straight * cloudy * ease((sun.y + 0.02) / 0.05))
    u.wet.value = wet
    u.wind.value = Math.min(1, p.speed / 75)
    // It has a depth of its own, nearer than anything outside.
    this.gl.setRenderTarget(null)
    this.gl.clearDepth()
    this.gl.render(this.room, this.camera)
  }

  dispose() {
    this.gone = true
    this.dropFields()
    this.terrain?.dispose(); this.dropReal()
    if (this.craft) drop(this.craft.group)
    for (const k of this.kitRoots) drop(k)
    this.glow?.geometry.dispose()
    for (const m of [this.skyTable, this.land, this.lay, this.blend, this.rain, this.city, this.lampMat, this.glowMat, this.envMat, this.cloud, this.cabin]) m?.dispose()
    for (const t of [this.noise, this.relief, this.cloud?.uniforms.puff.value, this.cabin?.uniforms.plate.value, this.cabin?.uniforms.mask.value]) t?.dispose()
    for (const t of [this.table, ...this.small, this.env]) t?.dispose()
    this.sunLamp.dispose()
    this.pmrem.dispose()
    this.quad.geometry.dispose()
    ;(this.room.children[0] as Mesh | undefined)?.geometry.dispose()
    this.catcher.geometry.dispose(); (this.catcher.material as ShadowMaterial).dispose()
    ;(this.envScene.children[0] as Mesh).geometry.dispose()
  }
}

/** The grid of distances from cabin.py: each point of the plate, and how far off it is. */
function hung(far: Uint16Array) {
  const w = 481, h = 273, edge = 0.1, at = new Float32Array(w * h * 3), faces: number[] = []
  far.forEach((d, i) => at.set([-edge + ((1 + 2 * edge) * (i % w)) / (w - 1), -edge + ((1 + 2 * edge) * Math.floor(i / w)) / (h - 1), d / 10_000], i * 3))
  for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) { const a = j * w + i; faces.push(a, a + 1, a + w, a + 1, a + w + 1, a + w) }
  const g = new PlaneGeometry()
  g.setAttribute('position', new BufferAttribute(at, 3)); g.setIndex(faces)
  g.deleteAttribute('normal'); g.deleteAttribute('uv')
  return g
}

/** The plate is hung on the shape it was rendered from, so frame, pane and sill part as the head moves. */
const cabinVert = /* glsl */ `
varying vec2 vUv; uniform vec3 head; uniform float hand;
void main() {
  vUv = position.xy; float d = position.z;
  vec2 n = (2.0 * (position.xy + vec2(0.0039, -0.105)) - 1.0) * tan(radians(25.0)) * vec2(16.0 / 9.0, 1.0);
  vec4 p = projectionMatrix * vec4(vec3(n.x * hand, n.y, -1.0) * d - head, 1.0);
  // The camera's near plane is meant for the world outside.
  gl_Position = vec4(p.xy, (d - 1.0) * 0.9 * p.w, p.w);
}`

/** The plate from Blender: light through the window, from the lamps and from the sun, each tinted live. */
const cabinFrag = /* glsl */ `
varying vec2 vUv; uniform sampler2D plate, mask; uniform vec3 skyIn, lampIn, sunIn; uniform float exposure, time, wet, wind, aspect;
${TONE}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  // A leaning head sees a little past the edge of the plate: more of the same wall, folded back.
  vec2 uv = 1.0 - abs(1.0 - abs(vUv));
  vec3 a = texture2D(plate, uv).rgb; a *= a;
  float open = texture2D(mask, uv).r;
  vec3 c = skyIn * a.r + lampIn * a.g + sunIn * a.b;
  float through = open; vec3 add = vec3(0.0);
  if (wet > 0.01 && open > 0.2) {
    // Drops on the outer pane, driven back along the glass as the speed builds.
    for (int k = 0; k < 2; k++) {
      float n = k == 0 ? 34.0 : 62.0; vec2 g = uv * vec2(aspect, 1.0) * n;
      float run = wind * (k == 0 ? 2.6 : 1.4);
      g.x -= time * run * (0.6 + 0.4 * hash(vec2(floor(g.y), 3.0))); g.y += time * (1.0 - wind) * 0.35 * hash(vec2(floor(g.x), 9.0));
      vec2 id = floor(g), f = g - id - 0.5; float h = hash(id + float(k) * 17.0);
      f += (vec2(hash(id + 5.0), hash(id + 8.0)) - 0.5) * 0.5;
      f.x *= mix(1.0, 0.35, wind);
      float r = length(f) / (0.10 + 0.17 * h), d = step(0.52, h) * smoothstep(1.0, 0.75, r) * wet;
      through *= 1.0 - 0.45 * d * smoothstep(0.2, 1.0, r);
      add += skyIn * d * (0.10 * smoothstep(0.55, 0.0, length(f - vec2(-0.03, 0.05)) / (0.08 + 0.1 * h)) + 0.035);
    }
  }
  vec3 col = develop((c + add * open) * exposure);
  gl_FragColor = vec4(col + (hash(gl_FragCoord.xy) - 0.5) / 255.0, through);
}`

const FLOODLIT = new Vector3(0.92, 0.88, 0.80)

/** Falling rain across the view, and the dip to black that covers a cut. */
const rainFrag = /* glsl */ `
varying vec2 vUv; uniform float time, amount, aspect, slant, veil; uniform vec3 light;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float a = 0.0;
  if (amount > 0.0) for (int k = 0; k < 3; k++) {
    float z = 1.0 + float(k) * 0.8; vec2 p = vec2(vUv.x * aspect, vUv.y) * z * vec2(46.0, 3.2);
    p.x += p.y * slant * 5.0; p.y += time * (5.5 + float(k)) ;
    vec2 id = floor(p); p.y += hash(vec2(id.x, float(k))) * 9.0; id = floor(p); vec2 f = p - id;
    a += step(0.55, hash(id)) * smoothstep(0.5, 0.0, abs(f.x - 0.5) * (3.0 + z)) * smoothstep(0.0, 0.3, f.y) * smoothstep(1.0, 0.6, f.y) * 0.16 / z;
  }
  a *= amount;
  vec3 c = clamp(light, 0.0, 1.0) * a;
  gl_FragColor = vec4(c * (1.0 - veil), mix(a, 1.0, veil));
}`
