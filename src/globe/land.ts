// Everything behind the models: sky, sun, stars, sea, land and the airport's
// paint, found per pixel from the ray, so the horizon curves and nothing pops.
import { AIR, TONE } from './air'
import { clipGlsl, PHOTO } from './clip'
import { HOLE } from './terrain'

/** `real` lays satellite pictures over it where they have arrived; `mesh` is for the part with measured heights. */
export const landFrag = (real = false, mesh = false, taps = 1) => /* glsl */ `
precision highp float; precision highp sampler2DArray;
${real ? '#define REAL\n#define SEEN seen' : '#define SEEN 0.0'}
${mesh ? '#define MESH\nvarying vec3 vRel; varying vec2 vM; varying float vH; uniform vec4 inner;' : 'varying vec2 vUv;'}
#define PHOTO_TAPS ${taps}
uniform mat4 unproject; uniform vec3 eye, sun, key, sunCol, skyCol, moon; uniform float height, dip, time, pixel, exposure, detail, night, cover, wet, fog, floods, deck;
uniform sampler2D table, noise, day, towns, relief, writing;
uniform vec2 tile, place; uniform vec4 turn; // tile: where the eye is on the repeating ground; turn: map to compass, stretch, 1/cos(lat)
uniform vec4 strip; // runway length, half width, gate x, exit x
uniform vec2 stands; // span of the terminal along x
uniform float port; // 1 with an airport below
uniform vec2 cloudAt; uniform float cloudBase, shine, paint; uniform vec4 beam;
${AIR}
${TONE}
${real ? `${PHOTO}uniform vec2 globe; uniform float datum;
#define TAPS ${taps}
${clipGlsl('photo', 'vec3', 'rgb', 'v')}
#undef TAPS
#define TAPS 1
${clipGlsl('height', 'float', 'r', 'v, 0.0, 0.0')}
${clipGlsl('night', 'float', 'r', 'v, 0.0, 0.0')}` : ''}

float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13); }
/** A stripe of half width h seen through a pixel w wide. */
float stripe(float x, float h, float w) { w = max(w, 1e-4); return clamp((min(x + w * 0.5, h) - max(x - w * 0.5, -h)) / w, 0.0, 1.0); }
float span(float x, float a, float b, float w) { return stripe(x - (a + b) * 0.5, (b - a) * 0.5, w); }
float comb(float x, float period, float on) { float i = floor(x / period); return i * on + min(x - i * period, on); }
float dashes(float x, float period, float on, float w) { w = max(w, 1e-3); return clamp((comb(x + w * 0.5, period, on) - comb(x - w * 0.5, period, on)) / w, 0.0, 1.0); }
float line(vec2 p, vec2 a, vec2 b, float h, float w) { vec2 d = b - a; float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0); return stripe(length(p - a - d * t), h, w); }
float arc(vec2 p, vec2 c, vec2 q, float r, float h, float w) { vec2 d = p - c; return dot(d, vec2(q.x, 0.0)) >= 0.0 && dot(d, vec2(0.0, q.y)) >= 0.0 ? stripe(length(d) - r, h, w) : 0.0; }

/** Mountains, in metres, at a place on the tile. */
float hills(vec2 m, float base) {
  float amp = smoothstep(150.0, 1500.0, base);
  if (amp < 0.01) return 0.0;
  float r = texture2D(noise, m / 65536.0).g * 0.62 + texture2D(noise, m / 16384.0 + 0.3).g * 0.28 + texture2D(noise, m / 4096.0).g * 0.10;
  return amp * smoothstep(0.28, 0.95, r) * (500.0 + base * 0.75);
}

/** A step on the map as metres east and north. */
vec2 enu(vec2 v) { return vec2(v.x * turn.x + v.y * turn.y, v.x * turn.y - v.y * turn.x); }
/** How much of the sky is taken here, in patches some 30 km wide. */
float weather(vec2 p) {
  return texture2D(noise, p / 32768.0).r * 0.62 + texture2D(noise, p / 6553.6 + 0.4).r * 0.30 + (texture2D(noise, p / 87381.333).a - 0.5) * 0.36 + 0.04;
}
float shadeOf(vec2 p) {
  return smoothstep(0.62 - cover * 0.42, 0.78 - cover * 0.36, weather(cloudAt + enu(p + key.xz / max(key.y, 0.12) * cloudBase)));
}

/** The painted ground of the airport: colour in rgb, how much of it covers the land in a. */
vec4 airfield(vec2 p, vec2 w, out float shine) {
  float L = strip.x, H = strip.y, gate = strip.z, off = strip.w;
  float wm = max(w.x, w.y);
  shine = 0.0;
  float grain = texture2D(noise, p / 9.0).b * 0.5 + texture2D(noise, p / 61.0).r * 0.5;
  float slabs = max(dashes(p.x, 7.5, 0.05, w.x), dashes(p.y, 7.5, 0.05, w.y));
  vec3 tar = mix(vec3(0.060, 0.062, 0.066), vec3(0.092, 0.094, 0.098), grain), stone = mix(vec3(0.255, 0.252, 0.240), vec3(0.330, 0.326, 0.312), grain) * (1.0 - 0.28 * slabs);
  vec3 white = vec3(0.78), yellow = vec3(0.80, 0.52, 0.05);
  vec4 c = vec4(0.0);
  #define LAY(col, a) c = mix(c, vec4(col, 1.0), a)

  // Taxiways: parallel, across at each end and where landings leave, and the lane past the stands.
  float ways = span(p.y, 178.0, 202.0, w.y) * span(p.x, 30.0, L - 30.0, w.x);
  for (int i = 0; i < 4; i++) {
    float x = i == 0 ? 60.0 : i == 1 ? 100.0 + (off - 100.0) * step(500.0, off) : i == 2 ? L - 60.0 : L * 0.62;
    ways = max(ways, span(p.x, x - 12.0, x + 12.0, w.x) * span(p.y, 0.0, i == 2 || i == 3 ? 200.0 : 332.0, w.y));
    // Rounded corners where they meet.
    for (int j = 0; j < 3; j++) {
      float edge = j == 0 ? 178.0 - p.y : j == 1 ? p.y - 202.0 : p.y - H - 7.5;
      vec2 k = vec2(abs(p.x - x) - 12.0, edge);
      if (j != 1 || i < 2) ways = max(ways, step(0.0, min(k.x, k.y)) * step(max(k.x, k.y), 28.0) * smoothstep(-wm, wm, length(28.0 - k) - 28.0));
    }
  }
  LAY(tar * 1.12, ways);
  // The apron.
  float apron = span(p.y, 306.0, 470.0, w.y) * span(p.x, stands.x - 90.0, stands.y + 90.0, w.x);
  LAY(stone, apron);
  float lead = span(p.y, 312.0, 348.0, w.y) * span(p.x, min(40.0, off - 30.0), max(gate + 60.0, off + 200.0), w.x);
  LAY(tar * 1.2, lead * (1.0 - apron));

  // Yellow lines, on a dark edge over the pale apron.
  float yl = 0.0;
  for (int j = 0; j < 2; j++) {
    float h = j == 0 ? 0.34 : 0.15;
    float l = stripe(p.y - 190.0, h, w.y) * span(p.x, 60.0, L - 60.0, w.x);
    l = max(l, stripe(p.x - 60.0, h, w.x) * span(p.y, 40.0, 290.0, w.y));
    l = max(l, arc(p, vec2(100.0, 290.0), vec2(-1.0, 1.0), 40.0, h, wm));
    l = max(l, arc(p, vec2(100.0, 40.0), vec2(-1.0, -1.0), 40.0, h, wm));
    l = max(l, stripe(p.y - 330.0, h, w.y) * span(p.x, 100.0, stands.y + 60.0, w.x));
    l = max(l, stripe(p.x - off, h, w.x) * span(p.y, 40.0, 290.0, w.y));
    l = max(l, arc(p, vec2(off - 40.0, 40.0), vec2(1.0, -1.0), 40.0, h, wm));
    l = max(l, arc(p, vec2(off + 40.0, 290.0), vec2(-1.0, 1.0), 40.0, h, wm));
    // Stands every sixty metres from the gate, each with its curve off the lane.
    float s = p.x - gate - 60.0 * floor((p.x - gate) / 60.0 + 0.5);
    float in_ = span(p.x, stands.x, stands.y, w.x);
    l = max(l, in_ * stripe(s, h, w.x) * span(p.y, 366.0, 420.0, w.y));
    l = max(l, in_ * arc(vec2(s, p.y), vec2(-36.0, 366.0), vec2(1.0, -1.0), 36.0, h, wm));
    if (j == 0) LAY(vec3(0.03), l * max(apron, lead) * 0.85); else yl = l;
  }
  float s = p.x - gate - 60.0 * floor((p.x - gate) / 60.0 + 0.5);
  float here = span(p.x, stands.x - 6.0, stands.y + 6.0, w.x);
  // Stand edges and stop bars, the red line of the clearance zone, and the road by the terminal.
  LAY(vec3(0.62, 0.06, 0.05), here * max(stripe(abs(s) - 25.0, 0.10, w.x) * span(p.y, 372.0, 424.0, w.y), stripe(p.y - 372.0, 0.10, w.y) * step(abs(s), 25.0)));
  LAY(yellow, here * stripe(p.y - 402.5, 0.2, w.y) * step(abs(s), 2.4));
  LAY(white, here * (stripe(p.y - 424.0, 0.08, w.y) + stripe(p.y - 432.0, 0.08, w.y) + stripe(p.y - 428.0, 0.07, w.y) * dashes(p.x, 6.0, 3.0, w.x)));
  LAY(yellow, yl);
  // Hold lines before the runway.
  for (int i = 0; i < 2; i++) {
    float x = i == 0 ? 60.0 : off, z = p.y - 92.0, in_ = step(abs(p.x - x), 11.0);
    LAY(yellow, in_ * max(max(stripe(z, 0.15, w.y), stripe(z - 0.6, 0.15, w.y)), max(stripe(z + 0.6, 0.15, w.y), stripe(z + 1.2, 0.15, w.y)) * dashes(p.x, 1.8, 0.9, w.x)));
  }

  // The runway, with shoulders, grooves worn dark by tyres, and its paint.
  float run = span(p.x, -60.0, L + 60.0, w.x) * span(p.y, -H - 7.5, H + 7.5, w.y);
  LAY(tar * 0.86, run);
  float on = span(p.x, 0.0, L, w.x) * span(p.y, -H, H, w.y);
  LAY(tar * 1.05, on);
  float e = min(p.x, L - p.x);
  float rubber = exp(-pow(abs(abs(p.y) - 3.6) / 2.6, 2.0)) * smoothstep(120.0, 300.0, e) * smoothstep(1000.0, 520.0, e) * (0.55 + 0.45 * texture2D(noise, p * vec2(0.002, 0.09)).r);
  c.rgb = mix(c.rgb, vec3(0.018), rubber * 0.72 * on);
  float n = floor(H / 3.75);
  float bars = step(1.6, abs(p.y)) * step(abs(p.y), H - 2.6) * dashes(abs(p.y) - 1.6, 3.6, 1.8, w.y);
  float paint = span(e, 6.0, 36.0, w.x) * bars;
  paint = max(paint, stripe(abs(p.y) - H + 0.9, 0.45, w.y));
  paint = max(paint, stripe(p.y, 0.45, w.y) * dashes(p.x - L * 0.5 + 5000.0, 50.0, 30.0, w.x) * step(78.0, e));
  paint = max(paint, span(e, 400.0, 450.0, w.x) * stripe(abs(p.y) - 7.6, 3.4, w.y));
  for (int i = 1; i <= 5; i++) {
    float d = 150.0 * float(i), k = i == 1 ? 3.0 : i <= 3 ? 2.0 : 1.0;
    if (i != 3 || true) paint = max(paint, (d == 450.0 ? 0.0 : 1.0) * span(e, d, d + 22.5, w.x) * step(abs(abs(p.y) - 9.0), k * 1.5) * dashes(abs(p.y) - 9.0 + k * 1.5, 3.0, 1.8, w.y));
  }
  // The numbers, from the table of drawn ones: left half this end, right half the other.
  if (e > 48.0 && e < 66.0 && abs(p.y) < 9.0) {
    bool far = p.x > L * 0.5;
    vec2 q = vec2((far ? -p.y : p.y) / 18.0 + 0.5, (e - 48.0) / 18.0);
    paint = max(paint, texture2D(writing, vec2(q.x * 0.5 + (far ? 0.5 : 0.0), q.y)).r);
  }
  LAY(white * (0.82 + 0.18 * grain), paint * on * (1.0 - rubber * 0.55));
  shine = c.a;
  return c;
}

vec3 stars(vec3 d) {
  float turnY = 0.6, s = sin(turnY), k = cos(turnY);
  d = vec3(d.x, d.y * k - d.z * s, d.y * s + d.z * k);
  vec3 a = abs(d); vec2 g; float face;
  if (a.x > a.y && a.x > a.z) { g = d.yz / a.x; face = 1.0; } else if (a.y > a.z) { g = d.xz / a.y; face = 2.0; } else { g = d.xy / a.z; face = 3.0; }
  vec3 c = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    float n = i == 0 ? 42.0 : 120.0; vec2 q = g * n + face * 57.0, id = floor(q); float r = hash(id + float(i) * 91.0);
    vec2 at = vec2(hash(id + 7.0), hash(id + 13.0)) * 0.6 + 0.2;
    float size = max(pixel * n * 0.75, 0.018), l = length(q - id - at) / size;
    float mag = i == 0 ? pow(r, 9.0) * 1.8 : step(0.55, r) * r * 0.22;
    c += mix(vec3(1.0, 0.82, 0.66), vec3(0.72, 0.84, 1.0), hash(id + 3.0)) * mag * exp(-l * l) * (0.85 + 0.15 * sin(time * (1.0 + r * 3.0) + r * 60.0));
  }
  float band = exp(-pow(dot(d, normalize(vec3(0.42, 0.55, 0.72))) / 0.16, 2.0));
  return c + vec3(0.020, 0.023, 0.032) * band * (0.3 + texture2D(noise, d.xz * 0.7).r * texture2D(noise, d.xy * 1.9).r * 2.6);
}

void main() {
  #ifdef MESH
  ${mesh ? HOLE : ''}
  vec3 d = normalize(vRel);
  #else
  vec4 v = unproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 d = normalize(v.xyz);
  #endif
  vec3 sky = texture2D(table, skyAt(d, sun, dip)).rgb;
  // Under a full deck the air is lit by the grey above it, not by the sun.
  sky = mix(sky, skyCol * 0.29, deck * 0.85);
  float a = (1.0 - d.y * d.y) / (2.0 * EARTH), q = d.y * d.y - 4.0 * a * height;
  float s = dot(d, sun);
  vec3 col;
  #ifdef MESH
  bool above = false;
  #else
  bool above = d.y >= 0.0 || q <= 0.0;
  #endif
  if (above) {
    col = sky;
    if (night > 0.0) {
      float low = smoothstep(-dip, 0.22 - dip, d.y);
      col += stars(d) * night * 0.9 * low * (1.0 - fog);
      float m = dot(d, moon);
      float disc = smoothstep(cos(0.0062), cos(0.0054), m);
      vec2 f = vec2(dot(d, normalize(cross(moon, vec3(0.0, 1.0, 0.0)))), d.y - moon.y) * 60.0;
      col += night * (disc * vec3(0.72, 0.74, 0.76) * (0.62 + 0.55 * texture2D(noise, f * 0.6).r) + vec3(0.10, 0.12, 0.16) * (0.10 * exp((m - 1.0) * 900.0) + 0.012 * exp((m - 1.0) * 40.0)));
    }
    // High thin cloud, lit from below at dusk.
    if (d.y > 0.0) {
      float ice = max(300.0, 12600.0 - height), t = ice / (d.y + 0.035);
      vec2 p = (cloudAt + enu(d.xz * t)) / 65536.0;
      float f = texture2D(noise, vec2(p.x * 1.3 + p.y * 0.4, p.y * 5.0)).r * 0.55 + texture2D(noise, vec2(p.x * 3.1 + p.y * 1.4, p.y * 9.0) + 0.3).a * 0.45;
      float veil = smoothstep(0.50, 0.78, f) * 0.42 * exp(-t / 160000.0) * smoothstep(0.0, 0.05, d.y);
      vec3 lit = sunlight(12000.0, sun.y) * (0.05 + 0.16 * pow(max(s, 0.0), 12.0)) + skyCol * 0.3;
      col = mix(col, lit, veil * (1.0 - 0.4 * wet));
    }
    vec3 disc = sunlight(height, d.y + dip * step(d.y, 0.0));
    col += disc * (smoothstep(cos(0.0062), cos(0.0050), s) * 40.0 + 0.10 * exp((s - 1.0) * 2600.0) + 0.012 * exp((s - 1.0) * 160.0)) * (1.0 - wet) * (1.0 - fog);
  } else {
    #ifdef MESH
    float t = length(vRel);
    #else
    float t = 2.0 * height / (-d.y + sqrt(q));
    #endif
    vec2 p = eye.xz + d.xz * t;
    float down = max(0.0008, -d.y + t / EARTH);
    // The ground a pixel covers: long along the view, short across it.
    float across = t * pixel; vec2 along = normalize(d.xz + 1e-6);
    vec2 w = across * sqrt(along * along / (down * down) + 1.0 - along * along);
    float wide = across / down, soft = sqrt(across * wide);

    vec2 far_ = enu(d.xz * t);
    vec2 mm = far_ * turn.w;
    #ifdef REAL
      #ifdef MESH
      mm = vM;
      #else
      // The map's scale grows towards the poles, and going straight east drifts south.
      float slant = globe.x / globe.y / EARTH, no = far_.y - far_.x * far_.x * slant * 0.5;
      mm = vec2(far_.x * (1.0 + no * slant), no * (1.0 + no * slant * 0.5)) * turn.w;
      #endif
    #endif
    vec2 uv = place + vec2(mm.x, -mm.y / turn.w * 2.0) / (2.0 * 3.14159265 * EARTH);
    vec2 m = tile + mm;
    vec3 near = texture2D(day, uv).rgb;
    float base = texture2D(relief, uv).r; base = base * base * 6000.0;

    float rise = 0.0, seen = 0.0; vec3 view = vec3(0.0);
    #ifdef REAL
    vec2 run = enu(along) * turn.w;
    float grainM = photoClip.w / 256.0, foot = max(across, wide / float(PHOTO_TAPS)) * turn.w;
    vec4 ph = photoRead(mm, log2(max(foot / grainM, 1.0)) - 0.35 * step(1.5, foot / grainM), run * min(wide, across * float(PHOTO_TAPS) * 1.5));
    view = ph.rgb / max(ph.a, 1e-3);
    // Where a survey ends its pictures are black.
    seen = ph.a * smoothstep(0.0012, 0.0035, view.r + view.g + view.b);
    if (seen > 0.5) base = 0.0;
    #endif
    if (detail > 0.5 && base > 200.0 && soft < 900.0) {
      // Walk the last of the ray down through the mountains.
      float top = 500.0 + base * 0.75 + 200.0, n = detail > 1.5 ? 22.0 : 10.0, back = min(top / down, t * 0.5);
      vec2 step_ = far_ / t * turn.w;
      for (float i = 0.0; i < n; i++) {
        float b = back * (1.0 - (i + 1.0) / n), h = b * down;
        vec2 at = m - step_ * b; float r = hills(at, base);
        if (r >= h) { m = at; t -= b; rise = r; uv -= vec2(step_.x, -step_.y * 2.0 / turn.w) * b / (2.0 * 3.14159265 * EARTH); break; }
      }
      near = texture2D(day, uv).rgb;
    }

    // Coast: the photograph's blur is broken up into bays.
    float wet_ = near.b - near.r * 1.15;
    float bays = (texture2D(noise, m / 32768.0).r - 0.5) * 0.07 + (texture2D(noise, m / 4096.0).r - 0.5) * 0.025;
    float sea = smoothstep(0.030, 0.042, wet_ + bays);
    // The open ocean is too dark for that, but nothing on land is so much bluer than green.
    sea = max(sea, smoothstep(1.25, 1.55, near.b / (near.g + 0.0004)) * smoothstep(0.10, 0.06, near.g));
    vec3 c = pow(near, vec3(0.86)) * vec3(1.5, 1.42, 1.3);
    // Reclaimed land under and around the airport, with a coast of its own.
    float dry = 0.0;
    if (port > 0.5) {
      vec2 k = max(vec2(-1400.0, -900.0) - p, p - vec2(strip.x + 1400.0, 2600.0));
      float far = length(max(k, 0.0)) + (texture2D(noise, m / 8192.0).a - 0.5) * 900.0;
      dry = smoothstep(30.0 + soft, -30.0 - soft, far) * (1.0 - seen);
      sea *= 1.0 - dry;
    }
    vec3 dryland = mix(vec3(0.115, 0.135, 0.060), vec3(0.21, 0.18, 0.115), smoothstep(0.35, 0.65, texture2D(noise, m / 21845.333).a));
    // A pixel on the coast is mostly blue; use plain land there instead.
    c = mix(c, dryland, smoothstep(0.0, 0.03, wet_ + 0.01) * (1.0 - sea) + dry * 0.35);

    vec3 n = vec3(0.0, 1.0, 0.0);
    float town = pow(texture2D(towns, uv).r, 1.4);
    #ifdef REAL
    if (night > 0.01) { vec4 lit_ = nightRead(mm, 0.0, vec2(0.0)); town = mix(town, pow(lit_.r / max(lit_.a, 1e-3), 1.5) * 1.15, lit_.a); }
    #endif
    if (port > 0.5) town = max(town, (1.0 - seen) * 0.42 * smoothstep(16000.0, 2500.0, length(p - vec2(strip.x * 0.5, 2500.0))) * smoothstep(700.0, 1100.0, p.y));
    float glow = 0.0; vec3 lamps = vec3(0.0);
    float rough = 1.0;
    if (sea < 0.99 && (seen < 0.99 || night > 0.01) || seen > 0.0 && night > 0.01) {
      float g = texture2D(noise, m / 1310.72).r, f = texture2D(noise, m / 163.84).a;
      float flat_ = 1.0 - smoothstep(60.0, 500.0, rise);
      // Fields: tilted plots, each its own crop, fading to their mean as they shrink.
      vec2 fm = mat2(0.94, 0.34, -0.34, 0.94) * m + (texture2D(noise, m / 16384.0).ra - 0.5) * 900.0;
      vec2 cell = vec2(330.0, 210.0), id = floor(fm / cell), at = fm - id * cell;
      if (hash(id) > 0.5) { cell.y *= 0.5; id.y = id.y * 2.0 + step(cell.y, at.y); at.y = mod(at.y, cell.y); }
      float h1 = hash(id + 3.0), h2 = hash(id + 17.0), clearly = 1.0 - smoothstep(90.0, 420.0, soft);
      vec3 crop = h1 < 0.36 ? vec3(0.085, 0.135, 0.040) : h1 < 0.6 ? vec3(0.150, 0.175, 0.060) : h1 < 0.8 ? vec3(0.250, 0.205, 0.105) : vec3(0.060, 0.090, 0.034);
      float dryish = smoothstep(0.02, 0.10, c.r - c.g * 0.98);
      crop = mix(crop, c * (0.75 + 0.5 * h2), 0.35 + 0.6 * dryish);
      vec2 edge = min(at, cell - at);
      float hedge = max(stripe(edge.x, 3.5, soft), stripe(edge.y, 3.5, soft)) * step(0.3, h2);
      crop = mix(crop, vec3(0.034, 0.050, 0.022), hedge * 0.8);
      float woods = smoothstep(0.50, 0.58, texture2D(noise, m / 5461.333 + 0.2).r + (f - 0.5) * 0.12);
      crop = mix(crop, vec3(0.036, 0.062, 0.024) * (0.7 + 0.8 * f), woods * (1.0 - dryish));
      float farmed = smoothstep(0.42, 0.60, texture2D(noise, m / 43690.667).a + 0.06) * flat_ * clearly * (1.0 - dry * 0.6);
      vec3 wild = c * (0.62 + 0.76 * mix(0.5, g * 0.6 + f * 0.4, clearly));
      vec3 land = mix(wild, crop, farmed * 0.85);

      // Streets and roofs, and at night their windows.
      vec2 um = mat2(0.88, -0.48, 0.48, 0.88) * m;
      float parks = texture2D(noise, m / 5461.333 + 0.55).a, dense = smoothstep(0.16, 0.50, town * 0.8 + (texture2D(noise, m / 10922.667).r - 0.5) * 0.9 + (parks - 0.5) * 0.5);
      vec2 bk = vec2(118.0, 74.0), bi = floor(um / bk), ba = um - bi * bk, lot = vec2(26.0, 24.0), li = floor(um / lot), la = um - li * lot;
      float close = 1.0 - smoothstep(7.0, 34.0, soft), hr = hash(li), street = max(stripe(min(ba.x, bk.x - ba.x), 5.0, soft), stripe(min(ba.y, bk.y - ba.y), 5.0, soft));
      float roof = step(0.22, hr) * smoothstep(1.5, 3.5, min(min(la.x, lot.x - la.x), min(la.y, lot.y - la.y)));
      vec3 tile_ = hr < 0.45 ? vec3(0.230, 0.222, 0.212) : hr < 0.60 ? vec3(0.185, 0.130, 0.105) : hr < 0.86 ? vec3(0.125, 0.138, 0.152) : vec3(0.36, 0.355, 0.34);
      // The sunny edge of a roof is bright and the yard behind it dark, which is all that height amounts to from here.
      tile_ *= 0.80 + 0.40 * step(la.x + la.y, 25.0);
      float avenue = max(stripe(mod(um.x, 944.0) - 472.0, 11.0, soft), stripe(mod(um.y, 1036.0) - 518.0, 11.0, soft));
      vec3 built = mix(vec3(0.085, 0.100, 0.058) * (0.7 + 0.6 * f), tile_, roof * smoothstep(0.30, 0.42, hash(bi + 41.0) + dense * 0.2)); built = mix(built, vec3(0.120, 0.122, 0.125), street);
      built = mix(mix(vec3(0.150, 0.150, 0.136), vec3(0.090, 0.108, 0.070), smoothstep(0.45, 0.62, parks)) * (0.72 + 0.56 * g), built, close);
      built = mix(built, vec3(0.115, 0.117, 0.120), avenue * 0.8);
      land = mix(land, built, dense * flat_ * 0.9 * (1.0 - dry * (1.0 - smoothstep(760.0, 900.0, p.y))));
      // Two sizes of light: street lamps close by, and glittering quarters from high up.
      if (night > 0.01) {
        float live = dense * flat_ * (1.0 - dry * (1.0 - smoothstep(760.0, 900.0, p.y)));
        vec2 s1 = um / vec2(29.5, 37.0), i1 = floor(s1); float r1 = hash(i1 + 5.0); s1 += (vec2(hash(i1 + 2.0), hash(i1 + 21.0)) - 0.5) * 0.55; float k1 = max(0.05, soft / 30.0 * 0.6);
        float p1 = exp(-dot(s1 - i1 - 0.5, s1 - i1 - 0.5) / (k1 * k1)) * step(0.35, r1) * min(1.6, 0.02 / (k1 * k1)) * (1.0 - smoothstep(14.0, 40.0, soft));
        vec2 s2 = um / 340.0, i2 = floor(s2); vec2 o2 = vec2(hash(i2 + 1.0), hash(i2 + 9.0)) * 0.6 + 0.2; float r2 = hash(i2 + 5.0), k2 = max(0.05, soft / 340.0 * 0.7);
        float p2 = exp(-dot(s2 - i2 - o2, s2 - i2 - o2) / (k2 * k2)) * r2 * min(1.0, 0.010 / (k2 * k2)) * smoothstep(3.0, 16.0, soft);
        vec2 road = abs(fract(um / vec2(1960.0, 2380.0) + (texture2D(noise, m / 32768.0).ra - 0.5) * 0.5) - 0.5) * vec2(1960.0, 2380.0);
        float route = max(stripe(road.x, 14.0, soft), stripe(road.y, 14.0, soft)) * (0.4 + 0.6 * smoothstep(0.35, 0.7, texture2D(noise, m / 700.0).b));
        vec3 warm = mix(vec3(1.0, 0.60, 0.26), vec3(1.0, 0.86, 0.66), step(0.72, r1));
        lamps = (warm * (p1 * 0.9 + p2 * 1.6) + vec3(1.0, 0.62, 0.30) * (0.030 + route * 0.22)) * live * live;
        lamps += vec3(1.0, 0.64, 0.32) * step(0.93, r2) * p2 * 0.35 * flat_ * (1.0 - dry);
      }
      if (base > 120.0) {
        float e = max(60.0, soft * 1.5), h0 = hills(m, base);
        n = normalize(vec3(h0 - hills(m + vec2(e, 0.0), base), e / turn.w, h0 - hills(m + vec2(0.0, e), base)));
        // The slope was found on the compass; turn it back onto the map.
        n = vec3(n.x * turn.x + n.z * turn.y, n.y, n.x * turn.y - n.z * turn.x);
        float steep = 1.0 - n.y, high = base * 0.6 + rise;
        land = mix(land, vec3(0.16, 0.145, 0.125) * (0.7 + 0.6 * g), smoothstep(0.10, 0.28, steep) * 0.8);
        float line_ = mix(4700.0, 900.0, smoothstep(0.35, 1.05, abs(0.5 - uv.y) * 3.14159)) + (g - 0.5) * 700.0;
        land = mix(land, vec3(0.80, 0.84, 0.90), smoothstep(line_, line_ + 350.0, high) * smoothstep(0.55, 0.30, steep));
      }
      c = mix(land, c, sea);
    }
    #ifdef REAL
    if (seen > 0.0) {
      float e = max(heightClip.w / 256.0, soft * turn.w * 0.8), hl = log2(max(e * 256.0 / heightClip.w, 1.0));
      vec4 h0 = heightRead(mm, hl, vec2(0.0));
      float hx = heightRead(mm + vec2(e, 0.0), hl, vec2(0.0)).r - heightRead(mm - vec2(e, 0.0), hl, vec2(0.0)).r;
      float hy = heightRead(mm + vec2(0.0, e), hl, vec2(0.0)).r - heightRead(mm - vec2(0.0, e), hl, vec2(0.0)).r;
      vec2 slope = vec2(hx, hy) / (2.0 * e / turn.w) * step(0.5, h0.a);
      float flat_ = 1.0;
      if (port > 0.5) { vec2 k = max(vec2(-500.0, -320.0) - p, p - vec2(strip.x + 500.0, 760.0)); flat_ = smoothstep(0.0, 1600.0, length(max(k, 0.0))); }
      vec3 sn = normalize(vec3(-slope.x * flat_, 1.0, -slope.y * flat_));
      n = normalize(mix(n, vec3(sn.x * turn.x + sn.z * turn.y, sn.y, sn.x * turn.y - sn.z * turn.x), seen));
      float bright = dot(view, vec3(0.25, 0.65, 0.10));
      // Water is level with the sea, dark, and not warm. Where the map has sea floor it may also glitter.
      float level_ = h0.r / max(h0.a, 1e-3), glitter = 0.17 * smoothstep(0.25, 0.0, level_);
      float water = (1.0 - smoothstep(0.4, 3.0, level_)) * smoothstep(0.14 + glitter, 0.09 + glitter, bright) * smoothstep(0.88 + glitter * 0.3, 0.72 + glitter * 0.5, view.r / max(view.g, 1e-3)) * smoothstep(0.62, 0.80, view.b / max(view.g, 1e-3));
      // Lakes lie higher, so there only what is darkest and bluest counts.
      water = max(water, smoothstep(0.035, 0.020, bright) * smoothstep(0.90, 1.10, view.b / max(view.g, 1e-3)) * smoothstep(0.90, 0.75, view.r / max(view.g, 1e-3)) * smoothstep(0.10, 0.03, length(slope)));
      vec3 shown = PHOTO(view);
      if (soft < 14.0) {
        // Sentinel sees nothing under ten metres. Crowns and tussocks are made up, only where no finer picture lies.
        float made_ = (1.0 - smoothstep(2.0, 14.0, soft)) * (1.0 - max(photoTap(0, mm, vec2(0.0)).a, photoTap(1, mm, vec2(0.0)).a)) * (1.0 - water);
        float leaf = smoothstep(1.02, 1.30, view.g / max(view.r, 1e-3)) * smoothstep(0.10, 0.03, bright);
        float patchy = texture2D(noise, m / 1310.72).r, crowns = smoothstep(0.30, 0.72, texture2D(noise, m / 83.0 + patchy).a), tufts = smoothstep(0.25, 0.75, texture2D(noise, m / 310.0 + patchy).r * 0.5 + texture2D(noise, m / 47.0).a * 0.5);
        shown *= mix(1.0, mix(0.84 + 0.32 * tufts, 0.72 + 0.56 * crowns, leaf * smoothstep(0.25, 0.6, patchy)), made_);
      }
      c = mix(c, shown, seen);
      sea = mix(sea, water, seen);
      // The sea takes its tint from a picture taken in one go, not from a quilt of flights.
      if (water > 0.0) { vec4 calm = photoRead(mm, 6.0, vec2(0.0)); view = mix(view, calm.rgb / max(calm.a, 1e-3), water * step(0.5, calm.a)); }
      near = mix(near, view, seen);
      // Streets and yards are pale in the picture, and at night they are what is lit.
      lamps *= mix(1.0, 0.25 + 2.6 * smoothstep(0.03, 0.16, bright), seen) * (1.0 - water * seen);
    }
    #endif

    float gloss = 0.0;
    if (port > 0.5 && abs(p.y) < 700.0 && p.x > -1200.0 && p.x < strip.x + 1200.0) {
      float in_ = smoothstep(560.0, 500.0, p.y) * smoothstep(-260.0, -200.0, p.y) * smoothstep(-420.0, -360.0, p.x) * smoothstep(strip.x + 420.0, strip.x + 360.0, p.x) * paint;
      float mown = 0.5 + 0.5 * sin(p.y * 0.35 + sin(p.x * 0.004) * 2.0);
      float blade = texture2D(noise, p / 23.0).b * (1.0 - smoothstep(0.02, 0.4, soft)) + 0.5 * smoothstep(0.02, 0.4, soft);
      vec3 grass = mix(vec3(0.070, 0.112, 0.030), vec3(0.120, 0.150, 0.050), texture2D(noise, p / 170.0).r * 0.7 + 0.14 * mown * (1.0 - smoothstep(1.0, 4.0, soft))) * (0.72 + 0.56 * blade);
      #ifdef REAL
      // Next to the picture the painted turf is duller, and frays at its edge.
      grass = mix(grass, mix(vec3(dot(grass, vec3(0.33))), PHOTO(view), 0.35), 0.45 * seen);
      in_ = clamp(in_ * 1.5 - (texture2D(noise, m / 900.0).a - 0.3) * 1.2 * (1.0 - in_), 0.0, 1.0);
      #endif
      c = mix(c, grass, in_);
      sea *= 1.0 - in_;
      vec4 made = airfield(p, w, gloss); made.a *= paint; gloss *= paint;
      c = mix(c, made.rgb, made.a);
    }

    float shade = 1.0 - 0.72 * shadeOf(d.xz * t) * smoothstep(0.0, 0.1, key.y);
    vec3 white = clear(height, 0.0, t);
    float lit = max(dot(n, key), 0.0) * smoothstep(-0.02, 0.02, key.y);
    c *= mix(1.0, 0.55, wet * (1.0 - sea));
    col = c * (sunCol * lit * shade * (1.0 - wet * 0.85) / 3.14159 + skyCol / 3.14159 * (0.55 + 0.45 * n.y)) + lamps * night;
    // Floodlight on the apron.
    if (floods > 0.0 && port > 0.5) {
      float s_ = p.x - strip.z - 30.0 - 60.0 * floor((p.x - strip.z - 30.0) / 60.0 + 0.5);
      float pool = 0.55 * exp(-(s_ * s_ + pow(p.y - 398.0, 2.0) * 0.7) / 2600.0) + 0.42 * exp(-pow(p.y - 398.0, 2.0) / 5200.0);
      col += c * vec3(1.0, 0.86, 0.66) * pool * 0.7 * floods * span(p.x, stands.x - 60.0, stands.y + 60.0, 60.0);
    }
    if (shine > 0.0) {
      vec2 b = p - beam.xy; float along_ = dot(b, beam.zw) - 14.0, side_ = abs(dot(b, vec2(-beam.w, beam.z)));
      col += (c + 0.02) * vec3(1.0, 0.95, 0.86) * shine * 2.2 * smoothstep(0.0, 26.0, along_) * exp(-max(along_, 0.0) / 70.0) * exp(-pow(side_ / (7.0 + along_ * 0.16), 2.0));
    }
    if (sea > 0.01 || wet * gloss > 0.01) {
      // Water: the sky in it, broken up by waves too small to see from up here.
      vec2 k = m / 97.0;
      vec2 wave = (texture2D(noise, k + time * 0.010).ra + texture2D(noise, k * 0.37 - time * 0.006).ar - 1.0) * (1.0 - smoothstep(0.5, 5.0, soft));
      vec2 swell = (texture2D(noise, m / 6990.5067 + time * 0.0006).ra - 0.5) * 0.10;
      vec3 wn = normalize(vec3(wave.x * 0.30 + swell.x, 1.0, wave.y * 0.30 + swell.y));
      if (sea < 0.01) wn = normalize(vec3(wave.x * 0.05, 1.0, wave.y * 0.05));
      vec3 r = reflect(d, wn); r.y = abs(r.y);
      float f = 0.02 + 0.98 * pow(1.0 - clamp(dot(-d, wn), 0.0, 1.0), 5.0) * (sea > 0.01 ? 0.55 : 0.20);
      vec3 mirror = texture2D(table, skyAt(r, sun, dip)).rgb;
      vec3 deep = vec3(0.0045, 0.020, 0.034) * (sunCol * max(key.y, 0.0) * shade + skyCol) / 3.14159 * 1.6 + near * (0.05 + (sea > 0.01 ? 0.45 : 0.0) * SEEN) * (skyCol + sunCol * max(key.y, 0.0)) / 3.14159;
      // Slicks and currents, fixed to the water: from high up they are all that shows it going by.
      float slick = texture2D(noise, m / 26214.4 + texture2D(noise, m / 104857.6).ra * 0.35).r * 0.6 + texture2D(noise, m / 6553.6).a * 0.4;
      deep *= 0.62 + 0.76 * slick; mirror *= 0.90 + 0.20 * slick;
      vec3 water = mix(deep, mirror, f);
      vec3 hv = normalize(key - d); float nh = max(dot(normalize(wn * vec3(0.6, 1.0, 0.6)), hv), 0.0), al = 0.055;
      float D = al / pow(nh * nh * (al - 1.0) + 1.0, 2.0) / 3.14159;
      water += sunCol * D * 0.022 * shade * smoothstep(-0.01, 0.05, key.y) * (1.0 - wet);
      col = mix(col, water, sea);
      col += mirror * f * wet * gloss * (1.0 - sea);
    }
    col = col * white + sky * (1.0 - fog);
    float mist = 1.0 - exp(-t * fog * 0.0016 * min(1.0, 220.0 / max(height, 1.0)));
    col = mix(col, skyCol / 3.14159 * 0.9, mist);
    if (night > 0.0) col += lamps * mist * 0.1;
  }
  if (fog > 0.0 && d.y > -0.01) col = mix(col, skyCol / 3.14159 * 0.9, fog * exp(-max(d.y, 0.0) * 2.4) * exp(-height / 260.0));
  // Half a step of noise hides the bands an 8-bit screen would show at dusk.
  float dither = (hash(gl_FragCoord.xy + fract(time) * 61.0) - 0.5) / 255.0;
  gl_FragColor = vec4(develop(col * exposure) + dither, 1.0);
}`
