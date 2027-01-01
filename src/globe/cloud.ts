// Cumulus and the sea of cloud, marched through a slab that follows the curve
// of the Earth. Drawn small and laid over the ground, or under the airport.
import { AIR, TONE } from './air'
import { HEIGHTS } from './terrain'

/** Heights of the slab, in metres. */
export const BASE = 1450, TOP = 3300

/** `peaks` stops the clouds at mountains that reach up among them. */
export const cloudFrag = (peaks = false) => /* glsl */ `
precision highp float; precision highp sampler3D; precision highp sampler2DArray;
varying vec2 vUv;
uniform mat4 unproject; uniform vec4 turn; uniform vec3 eye, sun, key, sunCol, skyCol; uniform float height, dip, exposure, cover, wet, deck, steps, frame, night, near;
uniform sampler2D table, noise; uniform sampler3D puff; uniform vec2 cloudAt;
${AIR}
${TONE}
const float B = ${BASE}.0, T = ${TOP}.0;

${peaks ? `uniform vec2 globe; uniform float datum;\n${HEIGHTS}` : ''}
/** A step on the map as metres east and north. */
vec2 enu(vec2 v) { return vec2(v.x * turn.x + v.y * turn.y, v.x * turn.y - v.y * turn.x); }
/** How much of the sky is taken here, in patches some 30 km wide. */
float weather(vec2 p) {
  return texture2D(noise, p / 32768.0).r * 0.62 + texture2D(noise, p / 6553.6 + 0.4).r * 0.30 + (texture2D(noise, p / 87381.333).a - 0.5) * 0.36 + 0.04;
}
float density(vec3 p, float h, float fine) {
  float k = (h - B) / (T - B);
  if (k <= 0.0 || k >= 1.0) return 0.0;
  float w = smoothstep(0.62 - cover * 0.42, 0.90 - cover * 0.36, weather(p.xz));
  if (w <= 0.0) return 0.0;
  // Flat bases, round tops, and only the thickest reach the top.
  float shape = smoothstep(0.0, 0.07, k) * smoothstep(0.30 + 0.75 * w, 0.10 + 0.55 * w, k);
  float n = texture(puff, vec3(p.x, h * 1.25, p.z) / 5461.333).r;
  float d = w * shape * 1.25 - (1.0 - n) * 0.92 + 0.10 * wet;
  if (d <= 0.0) return 0.0;
  float e = texture(puff, vec3(p.x, h * 1.1, p.z) / 1170.286).r;
  float g = fine > 0.02 ? mix(0.5, texture(puff, vec3(p.x, h, p.z) / 312.076).r, fine) : 0.5;
  d -= (1.0 - e) * 0.34 * (1.0 - d) + (1.0 - g) * 0.11;
  return clamp(d * 3.0, 0.0, 1.0);
}
float phase(float mu, float g) { return 0.0796 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5); }

/** Where a ray meets a height, near and far. */
vec2 cross_(float dy, float up) {
  float a = (1.0 - dy * dy) / (2.0 * EARTH) + 1e-12, q = dy * dy - 4.0 * a * (height - up);
  if (q < 0.0) return vec2(-1.0);
  q = sqrt(q);
  return vec2((-dy - q) / (2.0 * a), (-dy + q) / (2.0 * a));
}

void main() {
  vec4 v = unproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(v.xyz);
  float from = 0.0, to = 0.0;
  vec2 lo = cross_(d.y, B), hi = cross_(d.y, T), land = cross_(d.y, 0.0);
  if (height > T) { if (hi.x < 0.0) discard; from = hi.x; to = lo.x > 0.0 ? lo.x : hi.y; }
  else if (height > B) { from = 0.0; to = lo.x > 0.0 ? lo.x : hi.y; }
  else { if (land.x > 0.0 || d.y < -0.02) discard; from = lo.y; to = hi.y; }
  float limit = 130000.0;
  if (from > limit) discard;
  to = min(to, limit);

  float seed = fract(52.9829189 * fract(dot(gl_FragCoord.xy + frame * 5.588238, vec2(0.06711056, 0.00583715))));
  float mu = dot(d, key), ph = mix(phase(mu, 0.78), phase(mu, -0.18), 0.42) * 0.85 + 0.028;
  vec3 col = vec3(0.0); float through = 1.0, dist = 0.0, weight = 0.0;
  vec2 e = enu(d.xz), ke = enu(key.xz);
  float n = steps, len = to - from;
  // Steps grow with distance: what is near needs them most.
  float bend = 1.0 + 1.1 * smoothstep(4000.0, 60000.0, len);
  float last = 0.0;
  for (float i = 0.0; i < n; i++) {
    float f = (i + seed) / n, t = from + len * pow(f, bend), end = len * pow((i + 1.0) / n, bend), dt = end - last;
    last = end;
    float h = height + d.y * t + (1.0 - d.y * d.y) * t * t / (2.0 * EARTH);
    ${peaks ? `{
      vec2 g = e * t; float slant = globe.x / globe.y / EARTH, no = g.y - g.x * g.x * slant * 0.5;
      vec2 m = vec2(g.x * (1.0 + no * slant), no * (1.0 + no * slant * 0.5)) * turn.w;
      if (heightRead(m, max(log2(t * 0.004 / (heightClip.w / 256.0)), 0.0), vec2(0.0)).r - datum > h) break;
    }` : ''}
    vec3 p = vec3(cloudAt.x + e.x * t, h, cloudAt.y + e.y * t);
    float fine = clamp(1.6 - t / 9000.0, 0.0, 1.0);
    float a = density(p, h, fine);
    if (a <= 0.002) continue;
    float k = (h - B) / (T - B), depth = 0.0, l = 70.0;
    for (int j = 0; j < 4; j++) {
      vec3 q = p + vec3(ke.x, key.y, ke.y) * l;
      depth += density(q, q.y, 0.0) * l * 0.9; l *= 2.1;
      if (near < 0.5 && j == 2) break;
    }
    float ext = 0.0105;
    float beer = exp(-depth * ext) + 0.42 * exp(-depth * ext * 0.22) * (0.5 + 0.5 * k);
    float powder = 1.0 - 0.55 * exp(-a * 7.0) * (0.5 - 0.5 * mu);
    vec3 lit = sunCol * beer * powder * ph * 1.75 + (mix(skyCol, vec3(dot(skyCol, vec3(0.333))), 0.55) * (0.066 + 0.115 * k) + sunCol * max(key.y, 0.0) * (0.012 + 0.016 * k)) * (1.0 - 0.45 * wet);
    lit += night * vec3(1.0, 0.70, 0.42) * 0.004 * (1.0 - k);
    float b = exp(-a * ext * 1.15 * dt), gone = through * (1.0 - b);
    col += lit * gone; dist += t * gone; weight += gone; through *= b;
    if (through < 0.012) { through = 0.0; break; }
  }
  if (weight < 0.002) discard;
  dist /= weight;
  float alpha = 1.0 - through;
  // Air between here and there, bluer and brighter with distance.
  vec3 white = clear(height, (B + T) * 0.5, dist);
  vec3 haze = texture2D(table, skyAt(vec3(d.x, -dip * sign(height - B) * 0.98 + max(d.y, 0.0) * step(height, B), d.z), sun, dip)).rgb;
  haze = mix(haze, skyCol * 0.29, deck * 0.85);
  col = col * white + haze * (1.0 - white) * alpha * 0.86;
  float edge = smoothstep(limit, limit * 0.62, dist);
  col /= max(alpha, 1e-3); alpha *= edge;
  gl_FragColor = vec4(develop(col * exposure) * alpha, alpha);
}`

/** Mixes this frame's clouds into the last ones, moved to where they are now seen. Many rough frames make a smooth one. */
export const blendFrag = /* glsl */ `
varying vec2 vUv; uniform sampler2D now, before; uniform vec2 texel; uniform mat4 unproject, back; uniform vec3 step_; uniform float height, keep;
void main() {
  vec4 c = texture2D(now, vUv), lo = c, hi = c, sum = c;
  for (int i = 0; i < 8; i++) {
    vec2 o = i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) : i == 2 ? vec2(0.0, 1.0) : i == 3 ? vec2(0.0, -1.0) : i == 4 ? vec2(1.0) : i == 5 ? vec2(-1.0) : i == 6 ? vec2(1.0, -1.0) : vec2(-1.0, 1.0);
    vec4 s = texture2D(now, vUv + o * texel); lo = min(lo, s); hi = max(hi, s); sum += s;
  }
  vec4 v = unproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(v.xyz);
  // How far off the clouds are along this ray, near enough.
  float gap = ${((BASE + TOP) / 2).toFixed(1)} - height, edge = d.y > 0.0 ? ${TOP}.0 - height : height - ${BASE}.0;
  // Among them, about halfway to where the ray leaves the layer.
  float t = abs(gap) < 1000.0 ? clamp(0.5 * edge / max(abs(d.y), 0.004), 900.0, 20000.0) : clamp(gap / (abs(d.y) < 0.02 ? 0.02 * sign(gap) : d.y), 900.0, 60000.0);
  vec4 q = back * vec4(d * t + step_, 1.0);
  vec2 uv = q.xy / q.w * 0.5 + 0.5;
  float ok = keep * step(0.0, q.w) * step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  vec4 pad = (hi - lo) * 0.35 + 0.02;
  gl_FragColor = mix(sum / 9.0, clamp(texture2D(before, uv), lo - pad, hi + pad), ok);
}`

/** Lays the small picture over the big one, with its grain smoothed out. */
export const layFrag = /* glsl */ `
varying vec2 vUv; uniform sampler2D map; uniform vec2 texel;
void main() {
  vec4 c = texture2D(map, vUv) * 0.25;
  c += (texture2D(map, vUv + texel * vec2(1.0, 0.0)) + texture2D(map, vUv - texel * vec2(1.0, 0.0)) + texture2D(map, vUv + texel * vec2(0.0, 1.0)) + texture2D(map, vUv - texel * vec2(0.0, 1.0))) * 0.125;
  c += (texture2D(map, vUv + texel) + texture2D(map, vUv - texel) + texture2D(map, vUv + texel * vec2(1.0, -1.0)) + texture2D(map, vUv + texel * vec2(-1.0, 1.0))) * 0.0625;
  if (c.a < 0.002) discard;
  gl_FragColor = c;
}`
