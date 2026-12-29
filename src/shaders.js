// All GPU programs, as text. `F` lists what the scene uses; anything it does not
// use is left out, so simple scenes get simple, fast programs.

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler3D; precision highp sampler2DShadow; precision highp samplerCubeShadow; precision highp sampler2DArray;
#define PI 3.14159265
`;

const SCREEN = `out vec2 vUv;
void main() { vUv = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0); gl_Position = vec4(vUv * 2.0 - 1.0, 1.0, 1.0); }`;

const SKY = `
uniform vec3 uEye, uSun, uSunColor, uGround; uniform float uTime;
uniform sampler2D uSky; uniform sampler3D uNoise;
vec3 skyBase(vec3 d) {
  float e = asin(clamp(d.y, 0.0, 1.0)) / 1.5707963;
  vec3 c = texture(uSky, vec2(atan(d.x, d.z) * 0.15915494, sqrt(e))).rgb;
  return mix(uGround, c, smoothstep(-0.12, 0.0, d.y));
}
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }`;

const GGX = `
// Light mirrored by a rough surface (the usual physically based formula).
vec3 mirror(vec3 n, vec3 v, vec3 l, float a, vec3 f0) {
  vec3 h = normalize(v + l); float nh = max(dot(n, h), 0.0), nv = max(dot(n, v), 1e-3), nl = max(dot(n, l), 0.0), lh = max(dot(l, h), 0.0);
  float a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0;
  float g = nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2);
  return (f0 + (1.0 - f0) * pow(1.0 - lh, 5.0)) * (a2 / (PI * d * d) * 0.5 / max(g, 1e-4));
}`;

const shadowCode = (F) => `
uniform sampler2DShadow uShadow; uniform mat4 uSunMatrix;
${F.bodies ? 'uniform sampler2DShadow uShadow2; uniform mat4 uSunMatrix2;' : ''}
float sunShadow(vec3 p, vec3 n) {
  vec3 q = (uSunMatrix * vec4(p + n * ${F.shadowBias}, 1.0)).xyz * 0.5 + 0.5;
  float s = 1.0;
  if (all(greaterThan(q, vec3(0.0))) && all(lessThan(q, vec3(1.0)))) {
    float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    s = 0.0;
    for (int i = 0; i < 6; i++) {
      float r = sqrt((float(i) + 0.5) / 6.0), t = float(i) * 2.399963 + a;
      s += texture(uShadow, vec3(q.xy + vec2(cos(t), sin(t)) * r * ${F.shadowBlur}, q.z));
    }
    s /= 6.0;
  }
${F.bodies ? `  q = (uSunMatrix2 * vec4(p + n * 0.01, 1.0)).xyz * 0.5 + 0.5;
  if (all(greaterThan(q, vec3(0.0))) && all(lessThan(q, vec3(1.0)))) s = min(s, 0.5 * (texture(uShadow2, vec3(q.xy + 0.0008, q.z)) + texture(uShadow2, vec3(q.xy - 0.0008, q.z))));` : ''}
  return s;
}`;

const giCode = (F) => `
uniform sampler3D uGiColor, uGiWay;
// Bounced light for a surface facing n; prepared by the compiler.
vec3 bounced(vec3 p, vec3 n) {
  vec3 g = ((p + n * ${(F.gi.spacing * 0.5).toFixed(4)} - vec3(${F.gi.lo.map((v) => v.toFixed(4))})) / ${F.gi.spacing.toFixed(5)} + 0.5) / vec3(${F.gi.dim.map((v) => v.toFixed(1))});
  vec3 way = texture(uGiWay, g).xyz * 2.0 - 1.0;
  return texture(uGiColor, g).rgb * max(1.0 + 2.0 * dot(way, n), 0.06);
}`;

const FOG = (F) => `
vec3 fog(vec3 c, vec3 p) {
  vec3 v = p - uEye; float d = length(v);
  return mix(skyBase(normalize(vec3(v.x, abs(v.y) + 0.02 * d, v.z))), c, exp(-d * ${F.fog.toFixed(6)}));
}`;

const PLACE = `
layout(location=0) in vec3 aPos; layout(location=1) in vec2 aMatAo; layout(location=2) in vec3 aNormal;
layout(location=3) in vec4 iPos; layout(location=4) in vec4 iTurn;
uniform vec3 uMin, uExt;
vec3 turn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }`;

/** The main program. lite: a cheaper version for reflections. */
export function solidProgram(F, lite) {
  const L = F.lights;
  const vs = `${PLACE}
uniform mat4 uView; invariant gl_Position; // must match the depth pass exactly
out vec3 vPos, vNormal, vLocal; out float vAo; flat out int fM; flat out vec4 fTurn; flat out vec3 fShift;
void main() {
  vec3 l = (aPos * uExt + uMin) * abs(iPos.w); // a negative scale marks a thing that moves
  vPos = turn(iTurn, l) + iPos.xyz; vNormal = aNormal; vLocal = l; vAo = aMatAo.y; fTurn = iTurn;
  fM = int(aMatAo.x * 255.0 + 0.5);
  // Every copy uses another part of the pattern, so copies do not look alike.
  fShift = iPos.w < 0.0 ? vec3(0.0) : fract(iPos.xyz * 0.713) * 7.0;
  gl_Position = uView * vec4(vPos, 1.0);
}`;
  const lamps = Array.from({ length: L }, (_, i) => `  { vec3 d = uLight[${i}].xyz - vPos; float q = dot(d, d), w = clamp(1.0 - q / (uLight[${i}].w * uLight[${i}].w), 0.0, 1.0);
    if (w > 0.0) { vec3 l = d * inversesqrt(q); float nl = dot(n, l); if (nl > 0.0) {
      vec3 e = uLightColor[${i}] * (w * w / (q + 0.05)) * nl;
      ${lite ? '' : `vec3 k = -(d - n0 * 0.03); float z = max(max(abs(k.x), abs(k.y)), abs(k.z)), f = uLight[${i}].w;
      e *= texture(uLamp${i}, vec4(k, ((f + N) / (f - N) - 2.0 * f * N / ((f - N) * z)) * 0.5 + 0.5 - 0.0006));`.replaceAll('N', F.lampSizes[i].toFixed(4))}
      r += e * (diffuse${lite ? '' : ' + mirror(n, v, l, a, f0) * PI'}); } } }`).join('\n');
  const fs = `${SKY}${GGX}${shadowCode(F)}${giCode(F)}${FOG(F)}
in vec3 vPos, vNormal, vLocal; in float vAo; flat in int fM; flat in vec4 fTurn; flat in vec3 fShift;
// The materials are read here, not handed over from the corners: that is much cheaper on weak GPUs.
uniform vec4 uA[${F.materials}], uB[${F.materials}], uC[${F.materials}], uD[${F.materials}], uE[${F.materials}], uG[${F.materials}], uT[${F.materials}];
uniform samplerCube uEnv;
${lite ? 'uniform float uFloor;' : 'uniform sampler2DArray uRelief, uDetail;'}
${L ? `uniform vec4 uLight[${L}]; uniform vec3 uLightColor[${L}];` : ''}
${lite ? '' : Array.from({ length: L }, (_, i) => `uniform samplerCubeShadow uLamp${i};`).join(' ')}
out vec4 o;
vec3 turn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
${lite ? '' : `
// Lays a surface tile onto the shape from its two main sides and blends them.
vec3 gSlope; vec4 gDetail;
void face(vec3 q, vec3 dx, vec3 dy, int axis, int along, float layer, float w) {
  int u = axis == 0 ? 2 : 0, v = axis == 1 ? 2 : 1;
  if (u == along) { int t = u; u = v; v = t; }
  vec2 p = vec2(q[u], q[v]), a = vec2(dx[u], dx[v]), b = vec2(dy[u], dy[v]);
  vec4 r = textureGrad(uRelief, vec3(p, layer), a, b); vec2 s = (r.xy * 4.0 - 2.0) * w;
  gSlope[u] += s.x; gSlope[v] += s.y; gDetail += vec4(textureGrad(uDetail, vec3(p, layer), a, b).rg, r.zw) * w;
}
void surface(vec3 q, vec3 n, float layer, int along) {
  gSlope = vec3(0.0); gDetail = vec4(0.0);
  vec3 dx = dFdx(q), dy = dFdy(q), w = pow(abs(n), vec3(6.0)); w /= w.x + w.y + w.z; w = max(w - 0.08, 0.0); w /= w.x + w.y + w.z;
  if (w.x > 0.0) face(q, dx, dy, 0, along, layer, w.x);
  if (w.y > 0.0) face(q, dx, dy, 1, along, layer, w.y);
  if (w.z > 0.0) face(q, dx, dy, 2, along, layer, w.z);
}`}
void main() {
  ${lite ? 'if (vPos.y < uFloor) discard;' : ''}
  vec4 fA = uA[fM], fB = uB[fM], fC = uC[fM], fD = uD[fM], fE = uE[fM], fG = uG[fM], fT = uT[fM];
  vec3 nl0 = normalize(vNormal), n0 = turn(fTurn, nl0), v = normalize(uEye - vPos), n = n0;
  vec3 q = vLocal + fShift;
  float big = texture(uNoise, q * fC.xyz * 0.07).r * 0.6 + texture(uNoise, q * fC.xyz * 0.31).r * 0.4;
  big = smoothstep(0.3, 0.7, big);
  // detail: tint, height, roughness change, joint
  float tint = big, high = 0.5, rough = fA.a, joint = 0.0; vec3 slope = vec3(0.0);
${lite ? '' : `  surface(q / fD.y, nl0, fD.x, int(fE.y));
  tint = mix(gDetail.x, big, 0.3); high = gDetail.y; joint = gDetail.w; slope = gSlope * fD.z;
  rough = clamp(rough + (gDetail.z - 0.5) * 0.6, 0.04, 1.0);`}
  if (fT.w > 0.0) {
    float s = vLocal.y / fT.w, w = fwidth(s) + 1e-4, f = abs(fract(s) - 0.5) * 2.0;
    tint = smoothstep(0.5 - w, 0.5 + w, f);
  }
  vec3 c = mix(fA.rgb, fB.rgb, tint) * (0.88 + 0.24 * big); float metal = fD.w * (1.0 - joint);
  c = mix(c, fG.rgb, joint); rough = mix(rough, max(rough, 0.85), joint);
  float ao = vAo * mix(1.0, 0.45 + 0.55 * smoothstep(0.0, 0.7, high), min(1.0, fD.z));
  // Dirt gathers where little light and rain get in.
  float dirt = fE.z * smoothstep(0.85, 0.25, vAo + (big - 0.5) * 0.4); c *= mix(vec3(1.0), vec3(0.34, 0.29, 0.23), dirt); rough = mix(rough, 0.95, dirt);
${F.tops ? `  if (fC.w < 5.0) {
    float k = smoothstep(-0.06, 0.06, n0.y - fC.w + (big - 0.5) * 0.3 + (high - 0.5) * 0.12);
    if (k > 0.0) {
      ${lite ? 'c = mix(c, fT.rgb, k);' : `vec3 s0 = slope; surface(q / fG.a, nl0, fE.w, 1);
      c = mix(c, fT.rgb * (0.45 + 0.9 * gDetail.y) * (0.8 + 0.4 * gDetail.x), k); slope = mix(s0, gSlope, k); ao = mix(ao, vAo * (0.5 + 0.5 * gDetail.y), k);`}
      rough = mix(rough, 0.92, k); metal *= 1.0 - k;
    }
  }` : ''}
  // Water darkens a surface and makes it shine; in hollows it stands as puddles.
  float wet = fE.x, sun = 1.0;
${F.water ? `  float above = vPos.y - ${F.level}; wet = max(wet, smoothstep(0.32, 0.02, above + (big - 0.5) * 0.25));` : ''}
  float puddle = smoothstep(0.0, 0.3, wet * 1.5 - 0.45 - high * 0.42 - big * 0.55) * smoothstep(0.93, 0.985, n0.y) * step(0.01, fE.x);
  float soak = wet * smoothstep(0.25, 0.7, rough) * (1.0 - metal);
  c *= 1.0 - 0.45 * soak; rough = mix(rough, 0.24, wet * 0.75);
  c = mix(c, c * 0.65, puddle); rough = mix(rough, 0.16, puddle); slope *= 1.0 - puddle; ao = mix(ao, vAo, puddle);
  vec3 nl1 = normalize(nl0 - (slope - nl0 * dot(slope, nl0))); n = turn(fTurn, nl1);
  if (dot(n, v) < 0.02) n = normalize(n + v * (0.02 - dot(n, v)));
  // Fine relief that is too small to see becomes roughness instead of sparkle.
  vec3 ddx = dFdx(n), ddy = dFdy(n); float a = max(rough * rough, 0.002); a = sqrt(min(1.0, a * a + min(0.25, 0.4 * (dot(ddx, ddx) + dot(ddy, ddy)))));
  vec3 f0 = mix(vec3(0.04), c, metal), diffuse = c * (1.0 - metal);
${F.water ? `  if (above < 0.0) {
    // Under water: dimmer, with the bright moving lines that waves focus on the bottom.
    vec2 w = vPos.xz * 0.11 + uSun.xz * above * 0.1; float t = uTime * 0.02;
    float k = 1.0 - abs(texture(uNoise, vec3(w, t)).r - texture(uNoise, vec3(w.yx * 1.2 + 0.4, 0.5 - t)).r) * 5.0;
    sun = exp(above * 0.6) * (0.55 + 1.3 * pow(max(k, 0.0), 4.0) * smoothstep(0.0, -0.3, above));
  }` : ''}
  vec3 gi = bounced(vPos, n), r = diffuse * gi * ao;
  float nl = dot(n, uSun);
  if (nl > 0.0 && dot(n0, uSun) > -0.05) {
    float s = sunShadow(vPos, n0) * sun * smoothstep(-0.05, 0.05, dot(n0, uSun));
    if (s > 0.0) r += uSunColor * (s * nl) * (diffuse / PI${lite ? '' : ' + mirror(n, v, uSun, a, f0)'});
  }
${lamps}
  // Reflections of the surroundings, dimmed where the bounced light says it is dark.
  vec3 d = reflect(-v, n); float nv = max(dot(n, v), 0.0), rr = sqrt(a);
  vec4 k0 = rr * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float k1 = min(k0.x * k0.x, exp2(-9.28 * nv)) * k0.x + k0.y; vec2 k2 = vec2(-1.04, 1.04) * k1 + k0.zw;
  vec3 e = textureLod(uEnv, d, rr * 5.0).rgb;
  float seen = clamp(lum(bounced(vPos, d)) / max(lum(textureLod(uEnv, d, 5.0).rgb), 1e-3), 0.0, 1.0);
  r += e * (f0 * k2.x + k2.y) * mix(seen, 1.0, 0.1) * clamp(ao * 1.4, 0.0, 1.0);
  r += fA.rgb * fB.a;
  o = vec4(min(fog(r, vPos), vec3(200.0)), 1.0);
}`;
  return [HEAD + vs, HEAD + fs];
}

export const depthProgram = () => [`${HEAD}${PLACE}
uniform mat4 uView; invariant gl_Position;
void main() { vec3 l = (aPos * uExt + uMin) * abs(iPos.w); vec3 p = turn(iTurn, l) + iPos.xyz; gl_Position = uView * vec4(p, 1.0); }`, `${HEAD}void main() {}`];

export const skyProgram = (F) => [`${HEAD}
uniform vec3 uRight, uUp, uForward; out vec3 vDir;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vDir = uForward + uRight * p.x + uUp * p.y; gl_Position = vec4(p, 1.0, 1.0);
}`, `${HEAD}${SKY}
in vec3 vDir; out vec4 o;
void main() {
  vec3 d = normalize(vDir), c = skyBase(d); float s = dot(d, uSun);
${F.stars > 0 ? `  vec3 g = d * 170.0; float st = texture(uNoise, floor(g) * 0.137 + 0.5 / 32.0).r;
  c += vec3(${F.stars.toFixed(2)} * 0.4) * smoothstep(0.80, 0.9, st) * smoothstep(0.35, 0.0, length(fract(g) - 0.5)) * smoothstep(0.0, 0.25, d.y);` : ''}
  c += uSunColor * smoothstep(0.99993, 0.99997, s) * 60.0;
${F.clouds > 0 ? `  if (d.y > 0.0) {
    // One layer of cloud; a second look towards the sun tells how much light gets through.
    vec2 u = d.xz / (d.y + 0.09) * 0.05 + uTime * 0.0006, l = uSun.xz * 0.012; float k[2];
    for (int i = 0; i < 2; i++) { vec2 w = u + l * float(i);
      float n = texture(uNoise, vec3(w * 0.8, 0.3)).r * 0.5 + texture(uNoise, vec3(w * 1.9 + 0.3, 0.6)).r * 0.26 + texture(uNoise, vec3(w * 4.3, 0.1)).r * 0.14 + texture(uNoise, vec3(w * 9.7, 0.8)).r * 0.07 + texture(uNoise, vec3(w * 21.0, 0.45)).r * 0.03;
      k[i] = smoothstep(${(0.66 - F.clouds * 0.26).toFixed(3)}, ${(0.86 - F.clouds * 0.2).toFixed(3)}, n); }
    vec3 lit = uSunColor * (0.10 + 0.5 * pow(max(s, 0.0), 12.0)) * exp(-k[1] * 2.2) + skyBase(vec3(d.x, 0.35, d.z)) * 0.9;
    c = mix(c, mix(lit, skyBase(vec3(d.x, 0.02, d.z)), 0.25), k[0] * smoothstep(0.0, 0.16, d.y) * 0.92);
  }` : ''}
  o = vec4(min(c, vec3(200.0)), 1.0);
}`];

export function waterProgram(F) {
  const n = F.waves.length;
  const list = `const vec4 WAVE[${n}] = vec4[${n}](${F.waves.map((w) => `vec4(${w.slice(0, 4).map((v) => v.toFixed(6)).join(',')})`).join(', ')});
const float BEND[${n}] = float[${n}](${F.waves.map((w) => w[4].toFixed(2)).join(', ')});
float wander(vec2 p) { p *= ${Math.hypot(F.waves[0][0], F.waves[0][1]).toFixed(6)}; return sin(dot(p, vec2(0.13, 0.07))) + sin(dot(p, vec2(-0.06, 0.11)) + 1.7); }`;
  const shore = `
uniform sampler2D uShore, uPool; uniform vec4 uBox; uniform float uTime;
float shoreAt(vec2 p) { vec2 u = (p - uBox.xy) / uBox.z * 0.5 + 0.5; return all(lessThan(abs(u - 0.5), vec2(0.5))) ? texture(uShore, u).r * uBox.w : uBox.w; }
float poolAt(vec2 p) { vec2 u = (p - uBox.xy) / uBox.z * 0.5 + 0.5; return all(lessThan(abs(u - 0.5), vec2(0.495))) ? texture(uPool, u).r : 0.0; }
float calm(vec2 p) { return mix(0.3, 1.0, smoothstep(0.0, 3.0, shoreAt(p))); }`;
  return [`${HEAD}${list}${shore}
uniform mat4 uView; uniform vec3 uEye; out vec3 vPos;
void main() {
  // Rings around the viewer: fine nearby, coarse far away.
  int id = gl_VertexID; float a = float(id % ${F.ring + 1}) / ${F.ring}.0 * 6.2831853, k = float(id / ${F.ring + 1}) / ${F.rings}.0;
  vec2 p = uEye.xz + vec2(cos(a), sin(a)) * (exp(k * 7.6) - 1.0) * 0.75;
  float h = 0.0, b = wander(p); for (int i = 0; i < ${F.bigWaves}; i++) h += WAVE[i].w * 2.31 * (exp(sin(dot(WAVE[i].xy, p) - WAVE[i].z * uTime + BEND[i] * b) - 1.0) - 0.4658);
  vPos = vec3(p.x, ${F.level} + h * calm(p) + poolAt(p), p.y); gl_Position = uView * vec4(vPos, 1.0);
}`, `${HEAD}${SKY}${GGX}${shadowCode(F)}${giCode(F)}${FOG(F)}
${list}${shore.replace('uniform float uTime;', '')}
in vec3 vPos; out vec4 o; uniform vec3 uColor; uniform sampler2D uScene, uDepth, uMirror; uniform vec2 uClip; uniform samplerCube uEnv; uniform sampler2DArray uRelief;
${F.lights ? `uniform vec4 uLight[${F.lights}]; uniform vec3 uLightColor[${F.lights}];` : ''}
${F.bodies ? `uniform vec4 uBodyAt[${F.bodies}], uBodyTurn[${F.bodies}], uBodyBox[${F.bodies}]; uniform sampler2DArray uHull;` : ''}
float metres(float z) { return uClip.x * uClip.y / (uClip.y - z * (uClip.y - uClip.x)); }
void main() {
  vec2 p = vPos.xz;
${F.bodies ? `  // No water inside a floating hull.
  for (int i = 0; i < ${F.bodies}; i++) { vec3 d = vPos - uBodyAt[i].xyz; vec4 q = vec4(-uBodyTurn[i].xyz, uBodyTurn[i].w); d += 2.0 * cross(q.xyz, cross(q.xyz, d) + q.w * d);
    vec2 u = (d.xz - uBodyBox[i].xy) / uBodyBox[i].zw; if (all(lessThan(abs(u - 0.5), vec2(0.5))) && texture(uHull, vec3(u, float(i))).r > 0.5) discard; }` : ''}
  vec3 v = uEye - vPos; float dist = length(v); v /= dist;
  vec2 s = vec2(0.0), px0 = dFdx(p), py0 = dFdy(p); float crest = 0.0, still = calm(p), bend0 = wander(p), lost = 0.0;
  for (int i = 0; i < ${n}; i++) { vec2 k = WAVE[i].xy;
    // Waves narrower than a few pixels would turn into false patterns, so they fade into a blur.
    float seen = 1.0 - smoothstep(0.7, 2.4, abs(dot(k, px0)) + abs(dot(k, py0))); lost += 1.0 - seen;
    if (seen <= 0.0) continue;
    float t = dot(k, p) - WAVE[i].z * uTime + BEND[i] * bend0, e = exp(sin(t) - 1.0) * 2.31 * WAVE[i].w;
    s += k * (e * cos(t) * seen); crest += e * seen; }
  s *= still;
  float c = uBox.z * 2.0 / ${F.poolSize}.0; s += vec2(poolAt(p + vec2(c, 0.0)) - poolAt(p - vec2(c, 0.0)), poolAt(p + vec2(0.0, c)) - poolAt(p - vec2(0.0, c))) / (2.0 * c);
  // Tiny ripples, from two layers sliding over each other.
  vec2 w = WAVE[0].xy / length(WAVE[0].xy); float t = uTime;
  // Each layer is turned another way, so the pattern of one never lines up with the next.
  const mat2 A = mat2(0.825, 0.565, -0.565, 0.825), B = mat2(0.454, -0.891, 0.891, 0.454), C = mat2(-0.416, 0.909, -0.909, -0.416);
  vec2 f = (texture(uRelief, vec3(A * p * 0.42 - A * w * t * 0.09, ${F.rippleLayer}.0)).xy - 0.5) * A + (texture(uRelief, vec3(B * p * 0.23 + B * w * t * 0.05, ${F.rippleLayer}.0)).xy - 0.5) * B + (texture(uRelief, vec3(C * p * 1.35 - C * w * t * 0.21, ${F.rippleLayer}.0)).xy - 0.5) * C * 0.6;
  s += f * ${F.ripple} / (1.0 + dist * 0.02);
  vec3 n = normalize(vec3(-s.x, 1.0, -s.y));
  if (dot(n, v) < 0.02) n = normalize(n + v * (0.03 - dot(n, v)));

  // What lies under the water, bent by the waves and swallowed by depth.
  vec2 px = vec2(textureSize(uScene, 0)), uv = gl_FragCoord.xy / px; float self = metres(gl_FragCoord.z);
  float under = metres(texture(uDepth, uv).r) - self;
  vec2 bend = -n.xz * 0.35 * clamp(under, 0.0, 1.5) / (1.0 + self * 0.35); float thick = metres(texture(uDepth, uv + bend).r) - self;
  if (thick < 0.02) { bend = vec2(0.0); thick = under; }
  thick = max(thick, 0.0) * dist / self;
  vec3 through = exp(-thick * (1.15 - 0.72 * uColor / max(max(uColor.r, uColor.g), uColor.b)) * ${F.murk});
  // Towards the edge of the modelled sea bed the water turns deep, so the edge never shows.
  vec2 rest = min(p - vec2(${F.edge[0]}, ${F.edge[1]}), vec2(${F.edge[2]}, ${F.edge[3]}) - p); through *= smoothstep(0.0, 1.0, min(rest.x, rest.y) / ${F.edge[4]});
  float sh = sunShadow(vPos, vec3(0.0, 1.0, 0.0));
  vec3 light = bounced(vPos, vec3(0.0, 1.0, 0.0)) + uSunColor * max(uSun.y, 0.0) * sh / PI;
  vec3 body = uColor * light * (0.55 + 0.9 * max(0.0, crest * still) * pow(max(dot(-v, uSun), 0.0), 3.0));
  vec3 col = mix(body, texture(uScene, uv + bend).rgb, through);

  // What the surface mirrors: nearby things from the mirror picture, the sky elsewhere.
  float fr = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0) * (1.0 - 0.35 * smoothstep(5.0, 120.0, dist));
  vec2 mu = uv + vec2(dot(n.xz, vec2(v.z, -v.x)), dot(n.xz, -v.xz) * 0.8) / max(length(v.xz), 0.35) * vec2(0.16, 0.22) / (1.0 + self * 0.03);
  // The mirror picture is upside down. Ripples too small to see smear a reflection up and down.
  vec3 m = vec3(0.0); float smear = ${F.smear} * length(v.xz) / (1.0 + self * 0.04);
  for (int i = 0; i < 4; i++) m += textureLod(uMirror, clamp(vec2(mu.x, 1.0 - mu.y + (float(i) - 1.5) * smear), 0.002, 0.998), 1.4 + lost * 0.15).rgb * 0.25;
  vec3 r = reflect(-v, n); r.y = abs(r.y) + 0.02; r = normalize(r);
  col = mix(col, mix(textureLod(uEnv, r, 0.6 + lost * 0.12).rgb, m, 0.85), fr);
  col += uSunColor * sh * max(dot(n, uSun), 0.0) * mirror(n, v, uSun, 0.006 + min(0.05, dist * 0.0006), vec3(0.02));
${F.lights ? `  for (int i = 0; i < ${F.lights}; i++) { vec3 d = uLight[i].xyz - vPos; float q = dot(d, d), k = clamp(1.0 - q / (uLight[i].w * uLight[i].w), 0.0, 1.0); vec3 l = d * inversesqrt(q);
    col += uLightColor[i] * PI * (k * k / (q + 0.05)) * max(dot(n, l), 0.0) * mirror(n, v, l, 0.012, vec3(0.02)); }` : ''}

  // Foam: a thin broken line where the water meets something, and on steep crests.
  float froth = texture(uNoise, vec3(p * 0.9 + s, t * 0.05)).r * 0.6 + texture(uNoise, vec3(p * 2.7 - w * t * 0.05, 0.4)).r * 0.4;
  float foam = smoothstep(0.10, 0.0, under * dist / self + (froth - 0.45) * 0.35) * 0.4 + smoothstep(0.38, 0.62, length(s) * (0.5 + froth)) * smoothstep(0.42, 0.6, froth) * 0.5;
  col = mix(col, light * 0.75, clamp(foam, 0.0, 0.8));
  o = vec4(min(fog(col, vPos), vec3(200.0)), 1.0);
}`];
}

export const haloProgram = (n) => [`${HEAD}
uniform mat4 uView; uniform vec3 uRight, uUp; uniform vec4 uAt[${n}]; uniform vec3 uShine[${n}];
out vec2 vUv; flat out vec3 fGlow;
void main() {
  vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; fGlow = uShine[gl_InstanceID];
  vec4 a = uAt[gl_InstanceID];
  gl_Position = uView * vec4(a.xyz + (normalize(uRight) * vUv.x + normalize(uUp) * vUv.y) * a.w, 1.0);
}`, `${HEAD}in vec2 vUv; flat in vec3 fGlow; out vec4 o;
void main() { float r = max(1.0 - length(vUv), 0.0); o = vec4(fGlow * (r * r * r * 0.12 + pow(r, 10.0) * 0.6), 0.0); }`];

/**
 * Draws one surface formula: height, tint, roughness, joint. Each formula appears only once
 * in its program; big programs take graphics drivers seconds to prepare.
 */
export const tileProgram = (helpers, code) => [HEAD + SCREEN, `${HEAD}${helpers}
in vec2 vUv; out vec4 o;
vec4 f(vec2 p) { ${code} }
void main() { o = clamp(f(vUv), 0.0, 1.0); }`];

/** Turns such a picture into the two tiles used for shading: slopes, roughness and joint, and tint and height. */
export const reliefProgram = () => [HEAD + SCREEN, `${HEAD}
in vec2 vUv; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; uniform float uDeep; uniform sampler2D uFrom;
void main() {
  const float e = 1.0 / 1024.0; vec4 c = texture(uFrom, vUv);
  vec2 s = vec2(texture(uFrom, vUv + vec2(e, 0.0)).x - texture(uFrom, vUv - vec2(e, 0.0)).x, texture(uFrom, vUv + vec2(0.0, e)).x - texture(uFrom, vUv - vec2(0.0, e)).x) / (2.0 * e) * uDeep;
  o0 = vec4(s / sqrt(1.0 + dot(s, s) * 0.25) * 0.25 + 0.5, c.z, c.w); o1 = vec4(c.y, c.x, 0.0, 1.0);
}`];

/** Blurs the surroundings for rough reflections, one level at a time. */
export const blurCubeProgram = () => [HEAD + SCREEN, `${HEAD}
in vec2 vUv; out vec4 o; uniform samplerCube uEnv; uniform mat3 uFace; uniform float uSharp, uWide;
void main() {
  vec3 n = normalize(uFace * vec3(vUv * 2.0 - 1.0, 1.0)), t = normalize(cross(abs(n.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0), n)), b = cross(n, t); vec3 s = vec3(0.0); float k = 0.0;
  for (int i = 0; i < 32; i++) { float r = sqrt((float(i) + 0.5) / 32.0), a = float(i) * 2.399963, w = 1.0 - r * r * 0.7;
    s += min(textureLod(uEnv, n + (t * cos(a) + b * sin(a)) * r * uWide, uSharp).rgb, vec3(30.0)) * w; k += w; }
  o = vec4(s / k, 1.0);
}`];

export const downProgram = () => [HEAD + SCREEN, `${HEAD}in vec2 vUv; out vec4 o; uniform sampler2D uFrom; uniform float uFirst;
void main() { vec2 e = 1.0 / vec2(textureSize(uFrom, 0)); vec3 a = texture(uFrom, vUv + e * vec2(-1, -1)).rgb, b = texture(uFrom, vUv + e * vec2(1, -1)).rgb, c = texture(uFrom, vUv + e * vec2(-1, 1)).rgb, d = texture(uFrom, vUv + e).rgb;
  if (uFirst > 0.0) { vec4 w = 1.0 / (1.0 + vec4(max(a.r, max(a.g, a.b)), max(b.r, max(b.g, b.b)), max(c.r, max(c.g, c.b)), max(d.r, max(d.g, d.b))) * 0.1); o = vec4((a * w.x + b * w.y + c * w.z + d * w.w) / dot(w, vec4(1.0)), 1.0); }
  else o = vec4((a + b + c + d) * 0.25, 1.0); }`];

export const upProgram = () => [HEAD + SCREEN, `${HEAD}in vec2 vUv; out vec4 o; uniform sampler2D uFrom;
void main() { vec2 e = 1.0 / vec2(textureSize(uFrom, 0)); vec3 s = texture(uFrom, vUv).rgb * 2.0;
  s += texture(uFrom, vUv + e * vec2(-1, 0)).rgb + texture(uFrom, vUv + e * vec2(1, 0)).rgb + texture(uFrom, vUv + e * vec2(0, -1)).rgb + texture(uFrom, vUv + e * vec2(0, 1)).rgb; o = vec4(s / 6.0, 1.0); }`];

/** Exposure, glow and the film-like curve that turns real brightness into screen colours. */
export const finishProgram = (F) => [`${HEAD}uniform sampler2D uMeter; out vec2 vUv; flat out float fExposure;
void main() { vUv = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0); gl_Position = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  // Like an eye: adapts to the brightness of the view, but dark scenes stay a little darker.
  float s = 0.0, k = 0.0; for (int y = 0; y < 6; y++) for (int x = 0; x < 8; x++) { vec2 u = (vec2(x, y) + 0.5) / vec2(8.0, 6.0); float w = 1.2 - length(u - 0.5); s += log2(max(dot(textureLod(uMeter, u, 0.0).rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-4)) * w; k += w; }
  fExposure = ${(0.2 * 2 ** F.exposure).toFixed(5)} * pow(exp2(s / k), -0.86); }`, `${HEAD}
in vec2 vUv; flat in float fExposure; out vec4 o; uniform sampler2D uFrom, uGlow; uniform float uSeed;
vec3 film(vec3 c) {
  c = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104) * c;
  c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0); vec3 a = c * c, b = a * a;
  c = 15.5 * b * a - 40.14 * b * c + 31.96 * b - 6.868 * a * c + 0.4298 * a + 0.1191 * c - 0.00232;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = pow(max(c, 0.0), vec3(1.18)); c = l + (c - l) * 1.12;
  return mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116) * c;
}
void main() {
  vec3 c = mix(texture(uFrom, vUv).rgb, texture(uGlow, vUv).rgb / 6.0, 0.08) * fExposure;
  vec2 d = vUv - 0.5; c *= 1.0 - dot(d, d) * 0.45;
  c = clamp(film(c), 0.0, 1.0);
  o = vec4(c + (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0, 1.0);
}`];
