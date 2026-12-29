// The sky, worked out from how sunlight scatters in air. The compiler stores it as
// a small picture, so the renderer and the light bake see exactly the same sky.

export const SKY_W = 128;
export const SKY_H = 48;
const SUN_POWER = 20; // light from the sun above the atmosphere

const GROUND = 6360e3, TOP = 6460e3;
const RAYLEIGH = [5.8e-6, 13.5e-6, 33.1e-6];
const OZONE = [0.65e-6, 1.88e-6, 0.085e-6];

/** Distance along a ray from height `r` with upward cosine `mu` to the edge of the air. */
const exit = (r, mu) => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + TOP * TOP));

function density(h) {
  return [Math.exp(-h / 8000), Math.exp(-h / 1200), Math.max(0, 1 - Math.abs(h - 25000) / 15000)];
}
function extinction(sum, mie) {
  return [0, 1, 2].map((i) => Math.exp(-(RAYLEIGH[i] * sum[0] + mie * 1.1 * sum[1] + OZONE[i] * sum[2])));
}
function depth(r, mu, steps) {
  const len = exit(r, mu), ds = len / steps, sum = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * ds;
    const d = density(Math.sqrt(r * r + t * t + 2 * r * t * mu) - GROUND);
    for (let k = 0; k < 3; k++) sum[k] += d[k] * ds;
  }
  return sum;
}

/** Colour and strength of direct sunlight at the ground. */
export function sunLight(direction, haze) {
  const mu = Math.max(direction[1], 0.005);
  return extinction(depth(GROUND + 2, mu, 40), 21e-6 * (0.15 + haze * 2)).map((v) => v * SUN_POWER);
}

function scatter(dir, sun, haze) {
  const mie = 21e-6 * (0.15 + haze * 2);
  const r0 = GROUND + 2, mu = Math.max(dir[1], 0.002), len = exit(r0, mu), steps = 24;
  const cos = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2];
  const g = 0.78;
  const pr = (3 / (16 * Math.PI)) * (1 + cos * cos);
  const pm = ((3 / (8 * Math.PI)) * ((1 - g * g) * (1 + cos * cos))) / ((2 + g * g) * (1 + g * g - 2 * g * cos) ** 1.5);
  const sum = [0, 0, 0], out = [0, 0, 0];
  let prev = 0;
  for (let i = 0; i < steps; i++) {
    const next = len * ((i + 1) / steps) ** 2, ds = next - prev, t = (prev + next) / 2;
    prev = next;
    const r = Math.sqrt(r0 * r0 + t * t + 2 * r0 * t * mu);
    const d = density(r - GROUND);
    for (let k = 0; k < 3; k++) sum[k] += d[k] * ds;
    const up = (r0 * sun[1] + t * cos) / r; // sun height as seen from there
    if (r * Math.sqrt(Math.max(0, 1 - up * up)) < GROUND && up < 0) continue; // in the shadow of the earth
    const light = depth(r, up, 8);
    const e = extinction([0, 1, 2].map((k) => sum[k] + light[k]), mie);
    for (let k = 0; k < 3; k++) out[k] += e[k] * ds * (d[0] * RAYLEIGH[k] * pr * 1.6 + d[1] * mie * pm);
  }
  const night = [0.004, 0.007, 0.016];
  return out.map((v, k) => v * SUN_POWER + night[k]);
}

/** Returns { map: Float32Array of rgb, at(dir) }. Rows run from the horizon up. */
export function makeSky({ sky, sun }) {
  const map = new Float32Array(SKY_W * SKY_H * 3);
  const l = Math.hypot(...sun.direction), s = sun.direction.map((v) => v / l);
  for (let j = 0; j < SKY_H; j++) {
    const e = ((j + 0.5) / SKY_H) ** 2 * (Math.PI / 2);
    for (let i = 0; i < SKY_W; i++) {
      const a = ((i + 0.5) / SKY_W) * 2 * Math.PI;
      const d = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
      let c = sky.zenith && sky.horizon
        ? sky.zenith.map((z, k) => 3 * (sky.horizon[k] + (z - sky.horizon[k]) * (1 - Math.exp(-d[1] * 4))))
        : scatter(d, s, sky.haze);
      for (let k = 0; k < 3; k++) map[(j * SKY_W + i) * 3 + k] = c[k] * sky.strength;
    }
  }
  return map;
}

export function skyAt(map, x, y, z, out) {
  const v = Math.sqrt(Math.asin(Math.min(1, Math.max(0, y))) / (Math.PI / 2)) * SKY_H - 0.5;
  let u = (Math.atan2(x, z) / (2 * Math.PI)) * SKY_W - 0.5;
  u = ((u % SKY_W) + SKY_W) % SKY_W;
  const i = Math.floor(u), fu = u - i, i2 = (i + 1) % SKY_W;
  const w = Math.min(SKY_H - 1, Math.max(0, v)), j = Math.floor(w), fv = w - j, j2 = Math.min(SKY_H - 1, j + 1);
  for (let k = 0; k < 3; k++) {
    const a = map[(j * SKY_W + i) * 3 + k], b = map[(j * SKY_W + i2) * 3 + k];
    const c = map[(j2 * SKY_W + i) * 3 + k], d = map[(j2 * SKY_W + i2) * 3 + k];
    out[k] = (a + (b - a) * fu) * (1 - fv) + (c + (d - c) * fu) * fv;
  }
  return out;
}

/** Packs a colour into 32 bits with a shared exponent (the GPU's RGB9_E5 format). */
export function packRgb9e5(r, g, b) {
  const lim = (v) => Math.min(65408, Math.max(0, v || 0));
  const R = lim(r), G = lim(g), B = lim(b), m = Math.max(R, G, B);
  if (m < 1e-9) return 0;
  let e = Math.max(-16, Math.floor(Math.log2(m))) + 16;
  let s = 2 ** (e - 24);
  if (Math.round(m / s) >= 512) { e++; s *= 2; }
  return ((e << 27) | (Math.round(B / s) << 18) | (Math.round(G / s) << 9) | Math.round(R / s)) >>> 0;
}
