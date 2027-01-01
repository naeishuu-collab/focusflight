export const earthVert = /* glsl */ `
varying vec2 vUv; varying vec3 vN; varying vec3 vP;
void main() {
  vUv = vec2(uv.x, 1.0 - uv.y);
  vN = normalize(position); vP = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`

export const earthFrag = /* glsl */ `
uniform sampler2D day, night, clouds;
uniform vec3 sun; uniform float drift, close, ready;
varying vec2 vUv; varying vec3 vN; varying vec3 vP;

float cover(vec2 uv) {
  float c = texture2D(clouds, uv).r;
  // Up close the cloud map runs out of detail, so break its edges with itself.
  float d = texture2D(clouds, uv * vec2(9.0, 7.0) + 0.37).r * 0.6 + texture2D(clouds, uv * vec2(31.0, 23.0) + 0.11).r * 0.4;
  return clamp(c + (d - 0.42) * 0.75 * close * smoothstep(0.02, 0.3, c) * (1.15 - c), 0.0, 1.0);
}

void main() {
  vec3 n = normalize(vN), v = normalize(cameraPosition - vP);
  float s = dot(n, sun);
  float lit = smoothstep(-0.12, 0.22, s);
  vec3 ground = texture2D(day, vUv).rgb;
  float sea = smoothstep(0.0, 0.10, ground.b - ground.r * 1.15);
  // The source map is graded dark. Lift it, and warm the land a little.
  ground = pow(ground, vec3(0.86)) * mix(vec3(1.5, 1.42, 1.3), vec3(1.15, 1.35, 1.5), sea);

  vec2 cuv = vUv + vec2(drift, 0.0);
  float c = cover(cuv) * 0.86;
  float shade = cover(cuv + vec2(0.0012, 0.0010)) * 0.4;

  vec3 light = mix(vec3(1.0, 0.52, 0.28), vec3(1.0, 0.98, 0.95), smoothstep(0.0, 0.4, s));
  float sunlit = max(s, 0.0) * 1.05 + 0.10 * lit;
  vec3 col = ground * light * sunlit * (1.0 - shade);
  vec3 h = normalize(sun + v);
  col += sea * light * pow(max(dot(n, h), 0.0), 70.0) * 0.26 * lit * (1.0 - c);
  col = mix(col, light * sunlit * 0.92, c);

  float dark = 1.0 - smoothstep(-0.16, 0.06, s);
  float town = texture2D(night, vUv).r;
  col += dark * (vec3(1.0, 0.68, 0.36) * pow(town, 1.5) * 2.4 * (1.0 - c * 0.75) + ground * vec3(0.018, 0.026, 0.045) * (1.0 - c) + c * vec3(0.012, 0.018, 0.034));

  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.2);
  col += vec3(0.22, 0.48, 1.0) * rim * (0.08 + 0.75 * lit);
  col = 1.0 - exp(-col * 1.55);
  gl_FragColor = vec4(col * ready, ready);
  #include <colorspace_fragment>
}`

export const airVert = /* glsl */ `
varying vec3 vP;
void main() { vP = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0); }`

/** The shell around the planet: density along the ray where it grazes the limb. */
export const airFrag = /* glsl */ `
uniform vec3 sun; uniform float glow, ready; varying vec3 vP;
void main() {
  vec3 d = normalize(vP - cameraPosition);
  float t = -dot(cameraPosition, d);
  vec3 p = cameraPosition + d * t;
  float height = (length(p) - 1.0) / 0.028;
  float a = exp(-max(height, 0.0) * 3.6) * smoothstep(1.35, 0.7, height);
  float s = dot(normalize(p), sun);
  vec3 col = mix(vec3(1.0, 0.45, 0.2), vec3(0.32, 0.62, 1.0), smoothstep(-0.05, 0.28, s));
  a *= smoothstep(-0.28, 0.16, s) * ready;
  // glow 1 adds light over space; glow 0 paints haze over a white page.
  gl_FragColor = vec4(col * a, a * (1.0 - glow));
}`

export const skyVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`

/** A row of cabin windows, with the sky, a cloud deck and the wing outside. */
export const skyFrag = /* glsl */ `
uniform sampler2D noise; uniform vec2 size; uniform float time, elev, alt; uniform int layers;
varying vec2 vUv;

float fbm(vec2 p) {
  return texture2D(noise, p).r * 0.55 + texture2D(noise, p * 2.7 + 0.31).r * 0.29 + texture2D(noise, p * 7.1 + 0.77).r * 0.16;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float cross2(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }

vec3 sky(vec3 d, vec3 sunDir, float day, float dusk) {
  float up = max(d.y, 0.0);
  vec3 col = mix(vec3(0.50, 0.70, 0.92), vec3(0.035, 0.15, 0.46), pow(clamp(up * 2.5, 0.0, 1.0), 0.62)) * day;
  float toward = 0.5 + 0.5 * dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z)));
  vec3 band = mix(vec3(1.0, 0.42, 0.14), vec3(0.72, 0.30, 0.42), clamp(up * 5.0, 0.0, 1.0));
  col = mix(col, band * (0.35 + 0.9 * toward), dusk * exp(-up * 6.5) * 0.92);
  col += vec3(0.10, 0.09, 0.20) * dusk * exp(-up * 2.0);
  col += vec3(0.005, 0.010, 0.026) * (1.0 + 1.5 * exp(-up * 5.0));
  float g = max(dot(d, sunDir), 0.0);
  vec3 tint = mix(vec3(1.0, 0.95, 0.85), vec3(1.0, 0.62, 0.28), dusk);
  col += tint * (pow(g, 2200.0) * 8.0 + pow(g, 90.0) * 0.34 + pow(g, 9.0) * (0.04 + 0.12 * dusk)) * smoothstep(-0.10, 0.02, elev);
  return col;
}

void main() {
  vec2 p = (vUv - 0.5) * vec2(size.x / size.y, 1.0);
  p.y -= 0.045;
  float gap = 0.80;
  float cell = floor(p.x / gap + 0.5);
  vec2 w = vec2(p.x - cell * gap, p.y);
  float px = 1.5 / size.y;
  vec2 half_ = vec2(0.255, 0.365);
  float pane = box(w, half_, 0.20);

  float day = smoothstep(-0.12, 0.22, elev);
  float dusk = exp(-pow((elev - 0.02) / 0.13, 2.0));
  vec3 sunDir = normalize(vec3(0.13, elev * 0.75 + 0.045, 1.0));
  vec3 sunCol = mix(vec3(1.0, 0.97, 0.92), vec3(1.0, 0.55, 0.26), dusk) * smoothstep(-0.16, 0.12, elev);
  vec3 amb = vec3(0.42, 0.56, 0.80) * day + vec3(0.36, 0.20, 0.30) * dusk * 0.6 + vec3(0.012, 0.018, 0.038);

  vec3 col = vec3(0.0);
  if (pane < px) {
    vec3 d = normalize(vec3(p.x * 0.95, p.y * 0.95 + 0.035, 1.0));
    col = sky(d, sunDir, day, dusk);
    float night = (1.0 - day) * (1.0 - dusk * 0.8);
    if (d.y > 0.0 && night > 0.01) {
      vec2 g = d.xy * 150.0; vec2 id = floor(g); float r = hash(id);
      vec2 at = vec2(hash(id + 7.0), hash(id + 13.0)) * 0.7 + 0.15;
      float tw = 0.75 + 0.25 * sin(time * (0.6 + r) + r * 60.0);
      col += night * step(0.90, r) * smoothstep(0.11, 0.0, length(fract(g) - at)) * (r - 0.88) * 9.0 * tw * smoothstep(0.0, 0.12, d.y) * vec3(0.9, 0.95, 1.0);
    }
    // Cloud deck: thin slabs from top to bottom, each a higher cut through one
    // height field, so the tops read as rounded.
    vec3 haze = sky(normalize(vec3(d.x, 0.0, d.z)), sunDir, day, dusk);
    float below = mix(0.35, 1.7, alt);
    vec4 acc = vec4(0.0);
    if (d.y < -0.002) {
      for (int i = 0; i < layers; i++) {
        float k = 1.0 - (float(i) + 0.5) / float(layers);
        float t = (below - k * 0.42) / -d.y;
        if (t > 60.0) continue;
        vec2 q = vec2(d.x * t + time * 0.030, d.z * t) * 0.052;
        float f = fbm(q);
        float a = smoothstep(0.0, 0.055, f - (0.45 + k * 0.20));
        if (a > 0.003) {
          float toSun = fbm(q + sunDir.xz * 0.010);
          float lit = clamp(0.62 + (f - toSun) * 5.0 + k * 0.30, 0.0, 1.35);
          vec3 c = amb * (0.50 + 0.5 * k) + sunCol * lit * (0.30 + 0.62 * k);
          c = mix(c, haze, 1.0 - exp(-t * 0.040));
          acc += vec4(c, 1.0) * a * (1.0 - acc.a);
        }
        if (acc.a > 0.98) break;
      }
      float far = below / -d.y;
      vec3 sea = mix(vec3(0.020, 0.075, 0.16) * (day + 0.05) + haze * 0.10, haze, 1.0 - exp(-far * 0.050));
      col = acc.rgb + sea * (1.0 - acc.a);
    }

    // The wing, only from the centre seat.
    if (cell == 0.0) {
      vec2 a0 = vec2(0.30, -0.300), a1 = vec2(-0.105, -0.108), b1 = vec2(-0.062, -0.110), b0 = vec2(0.30, -0.186);
      float e = max(max(cross2(a1 - a0, p - a0), cross2(b0 - b1, p - b1)), -(p.x - a1.x) );
      float wing = smoothstep(px, -px, max(e * 2.4, a1.x - p.x));
      vec2 t = p - a1;
      float fin = smoothstep(px, -px, max(max(-(t.x + t.y * 0.30), t.x + t.y * 0.62 - 0.046), max(t.y - 0.070, -t.y - 0.002)));
      float along = clamp((p.x - a1.x) / 0.4, 0.0, 1.0);
      vec3 metal = (amb * 0.55 + sunCol * (0.30 + 0.25 * along)) * vec3(0.90, 0.92, 0.95);
      float seam = smoothstep(px * 1.2, 0.0, abs(cross2(normalize(b0 - a1 + vec2(0.0, -0.05)), p - a1 - vec2(0.0, -0.004))));
      col = mix(col, metal * (1.0 - 0.22 * seam), wing);
      vec3 paint = vec3(0.030, 0.075, 0.15) * (0.25 + 1.2 * day + 0.5 * dusk) + sunCol * 0.03;
      col = mix(col, mix(metal * 0.86, paint, smoothstep(0.004, 0.022, t.y)), fin);
      float beat = step(0.94, fract(time * 0.72));
      col += vec3(1.0, 0.25, 0.18) * exp(-length(p - a1 - vec2(-0.012, 0.004)) * 130.0) * (0.35 + 2.0 * beat) * (1.0 - day * 0.8);
    }
    // Two panes of acrylic: darker near the edge, a faint sheen.
    col *= 1.0 - 0.38 * smoothstep(-0.060, 0.0, pane);
    col += (amb + sunCol * 0.4) * 0.030 * smoothstep(0.1, 0.0, abs(w.x + w.y * 0.55 + 0.05));
  }

  // Cabin wall, lit only by what comes through the windows.
  vec3 spill = amb * 0.42 + sunCol * 0.24;
  float near = exp(-max(pane, 0.0) * 6.5);
  vec3 wall = vec3(0.80, 0.80, 0.79) * spill * (0.10 + 0.42 * near) + vec3(0.0065, 0.0068, 0.0078);
  float rim = box(w, half_ + 0.038, 0.235);
  float bevel = smoothstep(px, -px, rim);
  float topLight = 0.5 + 0.5 * clamp(-w.y / half_.y, -1.0, 1.0);
  vec3 lip = vec3(0.86, 0.86, 0.85) * spill * (0.20 + 0.75 * topLight * smoothstep(0.040, 0.0, pane)) + 0.007;
  wall = mix(wall, lip, bevel);
  wall *= 1.0 - 0.35 * smoothstep(0.012, 0.0, abs(rim)) * (1.0 - topLight * 0.5);
  wall += (hash(gl_FragCoord.xy) - 0.5) * 0.0035;
  col = mix(wall, col, smoothstep(px, -px, pane));

  col = 1.0 - exp(-col * 1.5);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`
