// Water physics. Plain arithmetic with no graphics in it, so the tests can check it.
// It is copied into every page and runs on the viewer's processor.
//
//   waves   wind waves, which travel at the speed real water waves of that length do
//   Pool    a height field that follows the wave equation: ripples spread, cross
//           and bounce off the shore
//   Body    a floating object. Water pushes up on every part that is under water, so
//           it bobs, tilts and settles by itself, and it pushes the water back

const GRAVITY = 9.81;

export const BIG_WAVES = 6; // the longest ones move the surface and the boats; the rest only catch the light

/**
 * Wind waves, longest first, as [kx, kz, speed, height, wander] each. `height` is from trough to crest, in metres.
 * A few straight waves that cross each other look like a chessboard. So there are many, most of them
 * run roughly with the wind, and `wander` bends each one differently.
 */
export function makeWaves(height, wind) {
  const out = [], main = Math.atan2(wind[1], wind[0]);
  const longest = Math.min(120, Math.max(2.2, height * 26));
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const length = longest * 0.77 ** i, k = (2 * Math.PI) / length;
    const off = [0, 0.38, -0.27, 0.71, -0.62, 0.16, -0.98, 0.52, -0.43, 0.9][i]; // away from the wind, in radians
    const a = main + off, size = length * Math.cos(off) ** 2;
    sum += size;
    out.push([Math.cos(a) * k, Math.sin(a) * k, Math.sqrt(GRAVITY * k), size, [1, -1.3, 1.7, -0.8, 2.1, -1.9, 1.4, -2.3, 2.6, -1.6][i]]);
  }
  for (const w of out) w[3] *= (height * 0.62) / sum;
  return out;
}
/** Slow bends in the wave crests, several wavelengths apart. The water shader has the same formula. */
const wander = (k, x, z) => Math.sin(k * (0.13 * x + 0.07 * z)) + Math.sin(k * (0.11 * z - 0.06 * x) + 1.7);
// Crests are sharper than troughs, as in real water. The average height is zero.
export function waveHeight(waves, x, z, t) {
  let h = 0;
  const bend = wander(Math.hypot(waves[0][0], waves[0][1]), x, z);
  for (let i = 0; i < BIG_WAVES; i++) { const w = waves[i]; h += w[3] * 2.31 * (Math.exp(Math.sin(w[0] * x + w[1] * z - w[2] * t + w[4] * bend) - 1) - 0.4658); }
  return h;
}

export class Pool {
  /** land: n*n bytes, 0 where the water is blocked. The pool covers cx-half..cx+half. */
  constructor({ n, half, cx, cz, land }) {
    Object.assign(this, { n, half, cx, cz, cell: (2 * half) / n });
    this.h = new Float32Array(n * n);
    this.v = new Float32Array(n * n);
    this.open = Float32Array.from(land, (d) => (d > 0 ? 1 : 0));
    this.damp = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const edge = Math.min(i, j, n - 1 - i, n - 1 - j);
      this.damp[j * n + i] = edge < 10 ? 0.86 + 0.013 * edge : 0.9965; // the rim swallows waves instead of reflecting them
    }
  }
  step(dt) {
    const { n, h, v, open, damp, cell } = this;
    const k = Math.min(0.24, ((2.6 * dt) / cell) ** 2) / dt;
    for (let j = 1; j < n - 1; j++) for (let q = j * n + 1, end = j * n + n - 1; q < end; q++) {
      if (!open[q]) continue;
      const c = h[q];
      v[q] = (v[q] + k * (open[q - 1] * (h[q - 1] - c) + open[q + 1] * (h[q + 1] - c) + open[q - n] * (h[q - n] - c) + open[q + n] * (h[q + n] - c))) * damp[q];
    }
    for (let q = 0; q < h.length; q++) h[q] += v[q] * dt;
  }
  index(x, z) {
    const i = Math.floor((x - this.cx + this.half) / this.cell), j = Math.floor((z - this.cz + this.half) / this.cell);
    return i > 0 && j > 0 && i < this.n - 1 && j < this.n - 1 ? j * this.n + i : -1;
  }
  height(x, z) {
    const u = (x - this.cx + this.half) / this.cell - 0.5, w = (z - this.cz + this.half) / this.cell - 0.5;
    const i = Math.floor(u), j = Math.floor(w), n = this.n;
    if (i < 0 || j < 0 || i >= n - 1 || j >= n - 1) return 0;
    const f = u - i, g = w - j, q = j * n + i, h = this.h;
    return (h[q] * (1 - f) + h[q + 1] * f) * (1 - g) + (h[q + n] * (1 - f) + h[q + n + 1] * f) * g;
  }
  /** Raises a square patch, size metres wide, by `rise`; negative lowers it. */
  lift(x, z, size, rise) {
    const r = Math.max(1, Math.ceil(size / this.cell / 2)), w = 2 * r + 1; // always wider than the patch, so nothing piles up in one cell
    const each = (rise * size * size) / (w * w * this.cell * this.cell);
    const q = this.index(x, z), n = this.n;
    if (q < 0) return;
    const i = q % n, j = (q - i) / n;
    if (i <= r || j <= r || i >= n - 1 - r || j >= n - 1 - r) return;
    for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const c = q + b * n + a; if (this.open[c]) this.h[c] += each; }
  }
  /** Hits the water: a dent with the pushed-out water around it. */
  poke(x, z, radius, depth) {
    const r = Math.ceil((radius * 2.5) / this.cell);
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      const q = this.index(x + i * this.cell, z + j * this.cell);
      if (q < 0 || !this.open[q]) continue;
      const d2 = ((i * i + j * j) * this.cell * this.cell) / (radius * radius);
      this.h[q] -= depth * (1 - d2) * Math.exp(-d2); // adds up to zero, so no water is lost
    }
  }
}

/** Turns v by the quaternion q = [x, y, z, w]. */
export function turnBy(q, v) {
  const [x, y, z, w] = q;
  const a = y * v[2] - z * v[1] + w * v[0], b = z * v[0] - x * v[2] + w * v[1], c = x * v[1] - y * v[0] + w * v[2];
  return [v[0] + 2 * (y * c - z * b), v[1] + 2 * (z * a - x * c), v[2] + 2 * (x * b - y * a)];
}

export class Body {
  /**
   * columns  flat list x, z, bottom, top: the object cut into upright sticks, hollows filled
   * area     footprint of one stick
   * density  0.3 means that it floats with about 30% of its volume under water
   */
  constructor({ columns, area, density, pos, turn }) {
    Object.assign(this, { columns, area, density });
    let volume = 0, mx = 0, mz = 0, lo = Infinity, hi = -Infinity;
    for (let i = 0; i < columns.length; i += 4) {
      const v = (columns[i + 3] - columns[i + 2]) * area;
      volume += v; mx += columns[i] * v; mz += columns[i + 1] * v;
      lo = Math.min(lo, columns[i + 2]); hi = Math.max(hi, columns[i + 3]);
    }
    this.volume = volume;
    this.mass = volume * density; // in tonnes: a cubic metre of water weighs one
    this.center = [mx / volume, lo + (hi - lo) * 0.38, mz / volume];
    let ix = 0, iy = 0, iz = 0;
    for (let i = 0; i < columns.length; i += 4) {
      const m = (columns[i + 3] - columns[i + 2]) * area * density;
      const x = columns[i] - this.center[0], z = columns[i + 1] - this.center[2], h = columns[i + 3] - columns[i + 2], y = (columns[i + 3] + columns[i + 2]) / 2 - this.center[1];
      const yy = y * y + (h * h) / 12;
      ix += m * (yy + z * z); iy += m * (x * x + z * z); iz += m * (yy + x * x);
    }
    this.inertia = [ix, iy, iz].map((v) => v * 1.6 + 1e-6); // moving water has to be carried along
    this.home = [pos[0], pos[2]];
    this.turn = turn;
    this.rot = [0, Math.sin(turn / 2), 0, Math.cos(turn / 2)];
    const c = turnBy(this.rot, this.center);
    this.at = [pos[0] + c[0], pos[1] + this.center[1], pos[2] + c[2]]; // centre of mass
    this.vel = [0, 0, 0];
    this.spin = [0, 0, 0];
    this.under = new Float32Array(columns.length / 4);
    this.fresh = true;
  }
  /** Where the object's own origin is now. */
  origin() {
    const c = turnBy(this.rot, this.center);
    return [this.at[0] - c[0], this.at[1] - c[1], this.at[2] - c[2]];
  }
  /** surface(x, z) gives the water height. With a pool, the object also makes ripples. */
  step(dt, surface, pool) {
    const { columns, area, mass, at, rot, vel, spin, center } = this;
    const up = turnBy(rot, [0, 1, 0]);
    const f = [0, -mass * GRAVITY, 0], q = [0, 0, 0];
    let wet = 0;
    for (let i = 0, n = 0; i < columns.length; i += 4, n++) {
      const r = turnBy(rot, [columns[i] - center[0], columns[i + 2] - center[1], columns[i + 1] - center[2]]);
      const x = at[0] + r[0], z = at[2] + r[2];
      const depth = surface(x, z) - (at[1] + r[1]);
      const s = Math.min(Math.max(depth, 0), columns[i + 3] - columns[i + 2]);
      if (pool) {
        // Only part of the push goes back into the water. With all of it, the object would
        // ride on the bump it makes itself and climb without end.
        if (!this.fresh) pool.lift(x, z, Math.sqrt(area), (s - this.under[n]) * 0.3);
        this.under[n] = s;
      }
      if (s <= 0) continue;
      wet += s * area;
      // The push acts in the middle of the part that is under water.
      const m = [r[0] + (up[0] * s) / 2, r[1] + (up[1] * s) / 2, r[2] + (up[2] * s) / 2];
      const v = [vel[0] + spin[1] * m[2] - spin[2] * m[1], vel[1] + spin[2] * m[0] - spin[0] * m[2], vel[2] + spin[0] * m[1] - spin[1] * m[0]];
      const drag = area * (0.35 + s) * 1.5;
      const p = [-v[0] * drag * 0.4, GRAVITY * s * area - v[1] * drag, -v[2] * drag * 0.4];
      f[0] += p[0]; f[1] += p[1]; f[2] += p[2];
      q[0] += m[1] * p[2] - m[2] * p[1]; q[1] += m[2] * p[0] - m[0] * p[2]; q[2] += m[0] * p[1] - m[1] * p[0];
    }
    this.fresh = false;
    this.wet = wet;
    // Slides down the slope of the waves, and a slack rope pulls it back to where it was placed.
    const e = 0.4, gx = (surface(at[0] + e, at[2]) - surface(at[0] - e, at[2])) / (2 * e), gz = (surface(at[0], at[2] + e) - surface(at[0], at[2] - e)) / (2 * e);
    const o = this.origin();
    f[0] -= GRAVITY * wet * gx + mass * 0.5 * (o[0] - this.home[0]);
    f[2] -= GRAVITY * wet * gz + mass * 0.5 * (o[2] - this.home[1]);
    const face = turnBy(rot, [0, 0, 1]);
    let off = this.turn - Math.atan2(face[0], face[2]);
    off -= 2 * Math.PI * Math.round(off / (2 * Math.PI));
    q[1] += this.inertia[1] * 0.6 * off;

    for (let k = 0; k < 3; k++) { vel[k] += (f[k] / (mass * 1.4)) * dt; at[k] += vel[k] * dt; }
    // Turning is worked out along the object's own axes, where its inertia is simple.
    const inv = [-rot[0], -rot[1], -rot[2], rot[3]];
    const local = turnBy(inv, q).map((v, k) => v / this.inertia[k]);
    const change = turnBy(rot, local);
    const calm = Math.exp(-0.25 * dt);
    for (let k = 0; k < 3; k++) spin[k] = (spin[k] + change[k] * dt) * calm;
    const [x, y, z, w] = rot, [a, b, c] = spin.map((v) => v * dt * 0.5);
    const r = [x + a * w + b * z - c * y, y + b * w + c * x - a * z, z + c * w + a * y - b * x, w - a * x - b * y - c * z];
    const l = Math.hypot(...r);
    this.rot = r.map((v) => v / l);
  }
}
