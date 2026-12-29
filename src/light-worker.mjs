// One lane of the light bake; see light.mjs.

import { parentPort, workerData as W } from 'node:worker_threads';
import { makeTracer } from './trace.mjs';
import { skyAt } from './sky.mjs';

const RAYS = 96;
const trace = makeTracer(W.tree);
const { tri } = W.tree;
const { lo, dim, spacing } = W.grid;
const total = dim[0] * dim[1] * dim[2];
const mine = [];
for (let i = W.lane; i < total; i += W.lanes) mine.push(i);

// Evenly spread directions, turned differently at every point so patterns do not line up.
const DIRS = Array.from({ length: RAYS }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / RAYS, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  return [r * Math.cos(a), y, r * Math.sin(a)];
});
const dirs = (i) => {
  const a = (i * 0.754877666) % 1 * 6.2831853, c = Math.cos(a), s = Math.sin(a);
  return (d) => [d[0] * c + d[2] * s, d[1], d[2] * c - d[0] * s];
};

// Per ray: light seen directly (3), then colour (3), place (3) and normal (3) of what it hit.
const N = 12;
const seen = new Float32Array(mine.length * RAYS * N);
const hidden = new Uint8Array(mine.length);
const tmp = [0, 0, 0];

function surface(id, back) {
  const q = id * 9;
  let nx = tri[q + 4] * tri[q + 8] - tri[q + 5] * tri[q + 7], ny = tri[q + 5] * tri[q + 6] - tri[q + 3] * tri[q + 8], nz = tri[q + 3] * tri[q + 7] - tri[q + 4] * tri[q + 6];
  const l = Math.hypot(nx, ny, nz) * (back ? -1 : 1) || 1;
  return [nx / l, ny / l, nz / l];
}
/** Sun and lamp light arriving at a point, already divided by pi. */
function direct(x, y, z, n) {
  const out = [0, 0, 0];
  const nl = n[0] * W.sun[0] + n[1] * W.sun[1] + n[2] * W.sun[2];
  if (nl > 0 && !trace(x, y, z, W.sun[0], W.sun[1], W.sun[2], 1e6, true)) {
    const wet = W.water && y < W.water.level ? Math.exp(-(W.water.level - y) * 0.5) : 1;
    for (let k = 0; k < 3; k++) out[k] += (W.sunColor[k] * nl * wet) / Math.PI;
  }
  for (const L of W.lights) {
    const dx = L.at[0] - x, dy = L.at[1] - y, dz = L.at[2] - z, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > L.radius * L.radius) continue;
    const d = Math.sqrt(d2), c = (n[0] * dx + n[1] * dy + n[2] * dz) / d;
    if (c <= 0) continue;
    // Stop a little before the lamp, so the glass around it does not block it.
    if (trace(x, y, z, dx / d, dy / d, dz / d, Math.max(0, d - L.size), true)) continue;
    const w = (1 - d2 / (L.radius * L.radius)) ** 2 / (d2 + 0.05);
    for (let k = 0; k < 3; k++) out[k] += L.color[k] * L.power * c * w;
  }
  return out;
}

function traceAll() {
  mine.forEach((probe, m) => {
    const i = probe % dim[0], j = Math.floor(probe / dim[0]) % dim[1], k = Math.floor(probe / (dim[0] * dim[1]));
    const x = lo[0] + i * spacing, y = lo[1] + j * spacing, z = lo[2] + k * spacing;
    const turn = dirs(probe);
    let backs = 0;
    for (let r = 0; r < RAYS; r++) {
      const d = turn(DIRS[r]), o = (m * RAYS + r) * N;
      const hit = trace(x, y, z, d[0], d[1], d[2], 1e6, false);
      const t = hit ? trace.hit.t : Infinity;
      if (W.water && y > W.water.level && d[1] < 0 && (y - W.water.level) / -d[1] < t) {
        // The water: a little of its own colour, and a mirror at flat angles.
        const f = 0.02 + 0.98 * (1 + d[1]) ** 5;
        skyAt(W.skyMap, d[0], -d[1], d[2], tmp);
        for (let c = 0; c < 3; c++) seen[o + c] = tmp[c] * f + W.water.glow[c];
        continue;
      }
      if (!hit) {
        if (d[1] > 0) skyAt(W.skyMap, d[0], d[1], d[2], tmp);
        for (let c = 0; c < 3; c++) seen[o + c] = d[1] > 0 ? tmp[c] : W.ground[c];
        continue;
      }
      const { id, back } = trace.hit;
      if (back) backs++;
      const mat = W.materials[W.mats[id]], n = surface(id, back);
      const px = x + d[0] * t + n[0] * 0.01, py = y + d[1] * t + n[1] * 0.01, pz = z + d[2] * t + n[2] * 0.01;
      const albedo = mat.top && n[1] > mat.topFrom ? mat.top : mat.albedo;
      const light = back ? [0, 0, 0] : direct(px, py, pz, n);
      for (let c = 0; c < 3; c++) {
        seen[o + c] = back ? 0 : light[c] * albedo[c] + mat.emit[c];
        seen[o + 3 + c] = back ? 0 : albedo[c];
      }
      seen.set([px, py, pz, n[0], n[1], n[2]], o + 6);
    }
    hidden[m] = backs > RAYS * 0.2 ? 1 : 0;
  });
  for (let i = W.lane; i < W.open.length; i += W.lanes) W.open[i] = Math.round(openness(i) * 255);
}

const HEMI = Array.from({ length: 40 }, (_, i) => {
  const h = Math.sqrt((i + 0.5) / 40), r = Math.sqrt(1 - h * h), a = i * 2.399963;
  return [r * Math.cos(a), h, r * Math.sin(a)];
});
function openness(i) {
  const [x, y, z, nx, ny, nz] = W.points.subarray(i * 6, i * 6 + 6), reach = W.reach[i];
  const t = Math.abs(ny) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u = [t[1] * nz - t[2] * ny, t[2] * nx - t[0] * nz, t[0] * ny - t[1] * nx];
  const l = Math.hypot(...u);
  u = u.map((v) => v / l);
  const v = [ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]];
  const e = Math.min(0.02, reach * 0.03);
  let sum = 0;
  for (const d of HEMI) {
    const dx = u[0] * d[0] + nx * d[1] + v[0] * d[2], dy = u[1] * d[0] + ny * d[1] + v[1] * d[2], dz = u[2] * d[0] + nz * d[1] + v[2] * d[2];
    sum += trace(x + nx * e, y + ny * e, z + nz * e, dx, dy, dz, reach, false) ? Math.sqrt(trace.hit.t / reach) : 1;
  }
  return sum / HEMI.length;
}

/** Light from the previous bounce at a point, for a surface facing n. */
function lookup(p, x, y, z, n, out) {
  const g = [(x + n[0] * spacing * 0.5 - lo[0]) / spacing, (y + n[1] * spacing * 0.5 - lo[1]) / spacing, (z + n[2] * spacing * 0.5 - lo[2]) / spacing];
  const b = [0, 0, 0], f = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const v = Math.min(dim[k] - 1.001, Math.max(0, g[k]));
    b[k] = Math.floor(v); f[k] = v - b[k];
  }
  const s = [0, 0, 0, 0, 0, 0];
  for (let c = 0; c < 8; c++) {
    const w = (c & 1 ? f[0] : 1 - f[0]) * (c & 2 ? f[1] : 1 - f[1]) * (c & 4 ? f[2] : 1 - f[2]);
    const q = (b[0] + (c & 1) + dim[0] * (b[1] + ((c >> 1) & 1) + dim[1] * (b[2] + (c >> 2)))) * 7;
    for (let k = 0; k < 6; k++) s[k] += p[q + k] * w;
  }
  const e = Math.max(0, 1 + 2 * (s[3] * n[0] + s[4] * n[1] + s[5] * n[2]));
  for (let k = 0; k < 3; k++) out[k] = s[k] * e;
}

function gather({ from, to, first }) {
  const prev = W.probes[from], next = W.probes[to], extra = [0, 0, 0];
  mine.forEach((probe, m) => {
    const turn = dirs(probe), sum = [0, 0, 0], way = [0, 0, 0];
    let bright = 0;
    for (let r = 0; r < RAYS; r++) {
      const o = (m * RAYS + r) * N, d = turn(DIRS[r]);
      const c = [seen[o], seen[o + 1], seen[o + 2]];
      if (!first && seen[o + 3] + seen[o + 4] + seen[o + 5] > 0) {
        lookup(prev, seen[o + 6], seen[o + 7], seen[o + 8], [seen[o + 9], seen[o + 10], seen[o + 11]], extra);
        for (let k = 0; k < 3; k++) c[k] += extra[k] * seen[o + 3 + k];
      }
      const lum = c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1;
      bright += lum;
      for (let k = 0; k < 3; k++) { sum[k] += c[k]; way[k] += lum * d[k]; }
    }
    const q = probe * 7;
    for (let k = 0; k < 3; k++) {
      next[q + k] = sum[k] / RAYS;
      next[q + 3 + k] = bright > 0 ? way[k] / bright : 0;
    }
    next[q + 6] = hidden[m] ? 0 : 1;
  });
}

parentPort.on('message', (m) => {
  if (m.job === 'trace') traceAll();
  else gather(m);
  parentPort.postMessage('done');
});
