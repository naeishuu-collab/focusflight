import { hinge, type Tear } from './tear'

export interface Fall { ms: number; x: number; y: number; vx: number; vy: number; angle: number; spin: number }
export type Point = [number, number, number]

/** Where a point of the stub is, in pixels from its top left; z comes towards the eye. Lengths along the paper are kept. */
export function shape(t: Tear | null, fall: Fall | null, w: number, h: number, x: number, y: number): Point {
  if (!t) return [x, y, 0]
  if (fall) {
    // Loose in the air: it turns over, and its own stiffness bows it.
    const cx = w / 2, cy = h / 2, tip = fall.ms / 190, z0 = Math.cos((y - cy) / h * 2.4) * 16
    const px = x - cx, py = (y - cy) * Math.cos(tip) - z0 * Math.sin(tip), z = (y - cy) * Math.sin(tip) + z0 * Math.cos(tip)
    const s = Math.sin(fall.angle), c = Math.cos(fall.angle)
    return [fall.x + Math.sin(fall.ms / 130) * 7 + cx + px * c - py * s, fall.y + cy + px * s + py * c, z]
  }
  if (!t.front && !t.angle) return [x, y, 0]
  const up = t.from < 0, y0 = hinge(t)
  // The freed corner rolls up about a line from the tear to the far edge.
  const ax = w * (0.3 + 0.8 * t.front), ay = up ? h - y0 : y0, l = Math.hypot(ax, ay) || 1
  const nx = -ay / l, ny = (up ? 1 : -1) * (ax / l), s = x * nx + (y - y0) * ny
  let z = 0
  if (s > 0) {
    const most = t.curl * Math.min(1, t.front * 3), R = 40 + h * 0.24, a = Math.min(most, s / R), past = s - a * R
    const along = R * Math.sin(a) + past * Math.cos(a)
    z = R * (1 - Math.cos(a)) + past * Math.sin(a)
    x += nx * (along - s); y += ny * (along - s)
  }
  // Rows above the tear swing with the hand, rows below are still held, and it bends in between.
  const d = up ? y0 - y : y - y0, k = Math.max(0, 1 - Math.max(0, d) / Math.min(h * 0.7, 60 + h * 0.6 * t.front)), a = t.angle * k * k * (3 - 2 * k)
  const ox = d > 0 ? 0 : 1.5 * Math.min(1, -d / h * 3), dy = d > 0 ? 0 : y - y0, sn = Math.sin(a), cs = Math.cos(a)
  return [ox + x * cs - dy * sn, (d > 0 ? y : y0) + x * sn + dy * cs, z]
}

const VERT = `#version 300 es
in vec3 at; in vec3 face; in vec2 uv; uniform vec2 size; uniform float dark; out vec2 u; out vec3 n;
void main() { u = uv; n = face; vec3 p = at;
  if (dark > 0.0) p = vec3(p.xy + vec2(1.0 + p.z * .22, 5.0 + p.z * .42), 0.0);
  float w = 1.0 - p.z / 1500.0;
  gl_Position = vec4((p.xy / size * 2.0 - 1.0) * vec2(1, -1), -p.z / 1500.0 * w, w); }`
const FRAG = `#version 300 es
precision highp float; in vec2 u; in vec3 n; uniform sampler2D ink; uniform float dark; out vec4 c;
void main() {
  if (dark > 0.0) { float a = 0.0; for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) a += textureLod(ink, u + vec2(i, j) * .018, 4.0).a; c = vec4(0, 0, 0, a / 9.0 * dark); return; }
  vec4 t = texture(ink, u, -.8); vec3 m = normalize(n); if (!gl_FrontFacing) { m = -m; t.rgb = vec3(.93, .935, .92) * t.a; }
  // A lamp above and to the left; a sheet lying flat is exactly the colour it was printed.
  float l = dot(m, vec3(-.38, -.46, .8)) / .8;
  c = vec4(t.rgb * clamp(mix(1.0, l, .8), .45, 1.08), t.a); }`

const NX = 18, NY = 40
/** Draws the stub as a sheet that bends. Null where there is no WebGL: the flat picture below stays in sight. */
export function paper(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' })
  if (!gl) return null
  const program = gl.createProgram()!
  for (const [kind, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) { const s = gl.createShader(kind)!; gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s) }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { if (!gl.isContextLost()) console.error(gl.getProgramInfoLog(program)); return null }
  gl.useProgram(program)
  const data = new Float32Array((NX + 1) * (NY + 1) * 8), index: number[] = []
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i, b = a + NX + 1; index.push(a, b, a + 1, a + 1, b, b + 1) }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  for (const [name, n, from] of [['at', 3, 0], ['face', 3, 3], ['uv', 2, 6]] as const) { const a = gl.getAttribLocation(program, name); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, n, gl.FLOAT, false, 32, from * 4) }
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL)
  const size = gl.getUniformLocation(program, 'size'), dark = gl.getUniformLocation(program, 'dark')
  return {
    print(c: HTMLCanvasElement) { gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D) },
    /** The stub's picture is `pw` wide and begins `seam` before its box; the box lies at `ox`, `oy` of a canvas `cw` by `ch`. */
    draw(t: Tear | null, fall: Fall | null, w: number, h: number, seam: number, ox: number, oy: number, cw: number, ch: number) {
      const at = (i: number, j: number) => shape(t, fall, w, h, (i / NX) * (w + seam) - seam, (j / NY) * h)
      for (let j = 0, k = 0; j <= NY; j++) for (let i = 0; i <= NX; i++, k += 8) {
        const p = at(i, j), a = at(i + 0.1, j), b = at(i, j + 0.1)
        const ux = a[0] - p[0], uy = a[1] - p[1], uz = a[2] - p[2], vx = b[0] - p[0], vy = b[1] - p[1], vz = b[2] - p[2]
        data.set([p[0] + ox, p[1] + oy, p[2], uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx, i / NX, j / NY], k)
      }
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
      gl.uniform2f(size, cw, ch)
      // In the air it is too far from anything to shade it.
      if (!fall) { gl.depthMask(false); gl.uniform1f(dark, 0.34); gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0) }
      gl.depthMask(true); gl.uniform1f(dark, 0); gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0)
    },
    clear() { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) },
  }
}
