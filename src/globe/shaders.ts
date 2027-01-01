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
