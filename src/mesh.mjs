// Solid -> triangles, in two steps.
//
//   extract   finds the surface on a grid (dual contouring, so sharp edges stay sharp)
//   simplify  merges triangles for as long as the result stays within a given
//             distance of the exact solid. The solid itself is the judge.

import { gradient } from './solid.mjs';

/** Solves the symmetric 3x3 system m*x = r. m = [xx, xy, xz, yy, yz, zz]. */
function solve3(m, r) {
  const [a, b, c, d, e, f] = m;
  const A = d * f - e * e, B = c * e - b * f, C = b * e - c * d;
  const det = a * A + b * B + c * C;
  const scale = Math.max(a, d, f);
  if (!(Math.abs(det) > 1e-7 * scale * scale * scale)) return null;
  return [
    (A * r[0] + B * r[1] + C * r[2]) / det,
    (B * r[0] + (a * f - c * c) * r[1] + (b * c - a * e) * r[2]) / det,
    (C * r[0] + (b * c - a * e) * r[1] + (a * d - b * b) * r[2]) / det,
  ];
}

const BLOCK = 8;
const EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

export function extract(dist, box, cell) {
  // An irrational-looking offset keeps grid points off exactly flat faces.
  const o = [box[0] - cell * 1.6180339, box[1] - cell * 1.7320508, box[2] - cell * 1.4142135];
  const dim = [0, 1, 2].map((i) => Math.ceil((box[i + 3] - o[i]) / cell) + 2);
  const NX = dim[0] + BLOCK, NY = dim[1] + BLOCK;
  const id = (i, j, k) => i + NX * (j + NY * k);
  const pos = [];
  const cellVertex = new Map();
  const quads = []; // i, j, k, axis, flip
  const S = BLOCK + 1;
  const grid = new Float64Array(S * S * S);
  const at = (i, j, k) => i + S * (j + S * k);

  function leaf(bi, bj, bk) {
    let neg = false, posi = false;
    for (let k = 0; k < S; k++) for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const v = dist(o[0] + (bi + i) * cell, o[1] + (bj + j) * cell, o[2] + (bk + k) * cell);
      grid[at(i, j, k)] = v;
      if (v < 0) neg = true; else posi = true;
    }
    if (!neg || !posi) return;
    const c = new Float64Array(8);
    for (let k = 0; k < BLOCK; k++) for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      let mask = 0;
      for (let q = 0; q < 8; q++) {
        c[q] = grid[at(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2))];
        if (c[q] < 0) mask |= 1 << q;
      }
      if (mask === 0 || mask === 255) continue;
      const x0 = o[0] + (bi + i) * cell, y0 = o[1] + (bj + j) * cell, z0 = o[2] + (bk + k) * cell;
      const pts = [];
      let mx = 0, my = 0, mz = 0;
      for (const [a, b] of EDGES) {
        if ((c[a] < 0) === (c[b] < 0)) continue;
        const ax = a & 1, ay = (a >> 1) & 1, az = a >> 2, bx = (b & 1) - ax, by = ((b >> 1) & 1) - ay, bz = (b >> 2) - az;
        let lo = 0, hi = 1, dl = c[a], dh = c[b], t = 0.5;
        for (let it = 0; it < 4; it++) {
          t = it < 3 ? lo + ((hi - lo) * dl) / (dl - dh) : (lo + hi) / 2;
          t = Math.min(hi - 1e-4, Math.max(lo + 1e-4, t));
          const d = dist(x0 + (ax + bx * t) * cell, y0 + (ay + by * t) * cell, z0 + (az + bz * t) * cell);
          if (Math.abs(d) < cell * 1e-4) break;
          if ((d < 0) === (dl < 0)) { lo = t; dl = d; } else { hi = t; dh = d; }
        }
        const px = x0 + (ax + bx * t) * cell, py = y0 + (ay + by * t) * cell, pz = z0 + (az + bz * t) * cell;
        pts.push([px, py, pz, ...gradient(dist, px, py, pz, cell * 0.01)]);
        mx += px; my += py; mz += pz;
      }
      const n = pts.length;
      mx /= n; my /= n; mz /= n;
      const L = 0.02 * n;
      const m = [L, 0, 0, L, 0, L], r = [0, 0, 0];
      for (const [px, py, pz, nx, ny, nz] of pts) {
        const w = (px - mx) * nx + (py - my) * ny + (pz - mz) * nz;
        m[0] += nx * nx; m[1] += nx * ny; m[2] += nx * nz; m[3] += ny * ny; m[4] += ny * nz; m[5] += nz * nz;
        r[0] += nx * w; r[1] += ny * w; r[2] += nz * w;
      }
      const s = solve3(m, r) ?? [0, 0, 0];
      const clamp = (v, lo) => Math.min(lo + cell, Math.max(lo, v));
      cellVertex.set(id(bi + i, bj + j, bk + k), pos.length / 3);
      pos.push(clamp(mx + s[0], x0), clamp(my + s[1], y0), clamp(mz + s[2], z0));
      const inside = c[0] < 0;
      if (inside !== c[1] < 0) quads.push(bi + i, bj + j, bk + k, 0, inside ? 0 : 1);
      if (inside !== c[2] < 0) quads.push(bi + i, bj + j, bk + k, 1, inside ? 0 : 1);
      if (inside !== c[4] < 0) quads.push(bi + i, bj + j, bk + k, 2, inside ? 0 : 1);
    }
  }
  // Skip whole regions that are provably far from the surface.
  function visit(i, j, k, size) {
    if (i >= dim[0] || j >= dim[1] || k >= dim[2]) return;
    const h = (size / 2) * cell;
    const d = dist(o[0] + i * cell + h, o[1] + j * cell + h, o[2] + k * cell + h);
    if (Math.abs(d) > h * 1.7321 + cell) return;
    if (size === BLOCK) return leaf(i, j, k);
    const s = size / 2;
    for (let q = 0; q < 8; q++) visit(i + (q & 1) * s, j + ((q >> 1) & 1) * s, k + (q >> 2) * s, s);
  }
  let top = BLOCK;
  while (top < Math.max(...dim)) top *= 2;
  visit(0, 0, 0, top);

  const tri = [];
  for (let q = 0; q < quads.length; q += 5) {
    const c = [quads[q], quads[q + 1], quads[q + 2]], axis = quads[q + 3];
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const vert = (du, dv) => {
      const n = c.slice();
      n[u] -= du; n[v] -= dv;
      return cellVertex.get(id(n[0], n[1], n[2]));
    };
    const a = vert(1, 1), b = vert(0, 1), d = vert(0, 0), e = vert(1, 0);
    if (a === undefined || b === undefined || d === undefined || e === undefined) continue;
    if (quads[q + 4]) tri.push(a, d, b, a, e, d);
    else tri.push(a, b, d, a, d, e);
  }
  return { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
}

/** Separate pieces, as { min, max, volume, triangles }. Hollow interiors have negative volume. */
export function pieces({ pos, tri }) {
  const parent = new Int32Array(pos.length / 3).map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let t = 0; t < tri.length; t += 3) {
    parent[find(tri[t])] = find(tri[t + 1]);
    parent[find(tri[t + 1])] = find(tri[t + 2]);
  }
  const out = new Map();
  for (let t = 0; t < tri.length; t += 3) {
    const r = find(tri[t]);
    if (!out.has(r)) out.set(r, { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9], volume: 0, triangles: 0 });
    const g = out.get(r);
    const P = [0, 1, 2].map((i) => [pos[tri[t + i] * 3], pos[tri[t + i] * 3 + 1], pos[tri[t + i] * 3 + 2]]);
    const [a, b, c] = P;
    g.volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    g.triangles++;
    for (const p of P) for (let i = 0; i < 3; i++) {
      g.min[i] = Math.min(g.min[i], p[i]);
      g.max[i] = Math.max(g.max[i], p[i]);
    }
  }
  return [...out.values()];
}

class Heap {
  constructor() { this.a = []; }
  push(e) {
    const a = this.a;
    let i = a.length;
    a.push(e);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].cost <= e.cost) break;
      a[i] = a[p]; i = p;
    }
    a[i] = e;
  }
  pop() {
    const a = this.a, top = a[0], e = a.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1].cost < a[c].cost) c++;
        if (a[c].cost >= e.cost) break;
        a[i] = a[c]; i = c;
      }
      a[i] = e;
    }
    return top;
  }
}

/**
 * Edge-collapse simplification.
 *   tolerance  largest allowed distance between the triangles and the solid
 *   maxEdge    longest edge to create, so baked shading stays smooth
 *   mats       material per triangle; borders between materials are preserved
 */
export function simplify({ pos, tri, mats }, { dist, tolerance, maxEdge }) {
  const P = Float64Array.from(pos), T = Uint32Array.from(tri);
  const nv = P.length / 3, nt = T.length / 3;
  const alive = new Uint8Array(nt).fill(1);
  const faces = Array.from({ length: nv }, () => []);
  const Q = new Float64Array(nv * 10); // xx xy xz yy yz zz | x y z | 1
  const W = new Float64Array(nv);
  const version = new Uint32Array(nv);

  const normal = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.hypot(n[0], n[1], n[2]);
    return l > 1e-18 ? [n[0] / l, n[1] / l, n[2] / l, l / 2] : null;
  };
  const vtx = (i) => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  function plane(i, n, d, w) {
    const q = i * 10;
    Q[q] += w * n[0] * n[0]; Q[q + 1] += w * n[0] * n[1]; Q[q + 2] += w * n[0] * n[2];
    Q[q + 3] += w * n[1] * n[1]; Q[q + 4] += w * n[1] * n[2]; Q[q + 5] += w * n[2] * n[2];
    Q[q + 6] += w * n[0] * d; Q[q + 7] += w * n[1] * d; Q[q + 8] += w * n[2] * d;
    Q[q + 9] += w * d * d;
    W[i] += w;
  }
  const edgeMat = new Map();
  const ekey = (a, b) => (a < b ? a * nv + b : b * nv + a);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
    faces[a].push(t); faces[b].push(t); faces[c].push(t);
    const n = normal(vtx(a), vtx(b), vtx(c));
    if (n) {
      const d = -(n[0] * P[a * 3] + n[1] * P[a * 3 + 1] + n[2] * P[a * 3 + 2]);
      for (const i of [a, b, c]) plane(i, n, d, n[3]);
    }
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = ekey(u, v), prev = edgeMat.get(k);
      if (prev === undefined) edgeMat.set(k, mats[t]);
      else if (prev !== mats[t] && n) {
        // A fence along the border between two materials.
        const pu = vtx(u), pv = vtx(v);
        const e = [pv[0] - pu[0], pv[1] - pu[1], pv[2] - pu[2]];
        const f = [e[1] * n[2] - e[2] * n[1], e[2] * n[0] - e[0] * n[2], e[0] * n[1] - e[1] * n[0]];
        const l = Math.hypot(...f);
        if (l > 0) {
          for (let i = 0; i < 3; i++) f[i] /= l;
          const d = -(f[0] * pu[0] + f[1] * pu[1] + f[2] * pu[2]);
          plane(u, f, d, l * l); plane(v, f, d, l * l);
        }
      }
    }
  }

  const heap = new Heap();
  const tol2 = tolerance * tolerance;
  function consider(u, v) {
    const m = new Array(10);
    for (let i = 0; i < 10; i++) m[i] = Q[u * 10 + i] + Q[v * 10 + i];
    const w = W[u] + W[v] || 1;
    const evalQ = (p) =>
      (m[0] * p[0] * p[0] + 2 * m[1] * p[0] * p[1] + 2 * m[2] * p[0] * p[2] + m[3] * p[1] * p[1] + 2 * m[4] * p[1] * p[2] + m[5] * p[2] * p[2] +
        2 * (m[6] * p[0] + m[7] * p[1] + m[8] * p[2]) + m[9]) / w;
    const a = vtx(u), b = vtx(v), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const len = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // Solved around the midpoint and pulled slightly towards it, which keeps flat areas stable.
    const L = 1e-3 * (m[0] + m[3] + m[5]);
    const r = [
      -(m[6] + m[0] * mid[0] + m[1] * mid[1] + m[2] * mid[2]),
      -(m[7] + m[1] * mid[0] + m[3] * mid[1] + m[4] * mid[2]),
      -(m[8] + m[2] * mid[0] + m[4] * mid[1] + m[5] * mid[2]),
    ];
    const s = solve3([m[0] + L, m[1], m[2], m[3] + L, m[4], m[5] + L], r);
    let best = mid, cost = evalQ(mid);
    const options = [a, b];
    if (s && Math.hypot(...s) < len * 1.5) options.push([mid[0] + s[0], mid[1] + s[1], mid[2] + s[2]]);
    for (const p of options) {
      const c = evalQ(p);
      if (c < cost) { cost = c; best = p; }
    }
    if (cost > tol2) return;
    heap.push({ cost: Math.max(cost, 0) + len * len * 1e-5, u, v, p: best, stamp: version[u] + version[v] });
  }
  const seen = new Set();
  for (let t = 0; t < nt; t++) for (let i = 0; i < 3; i++) {
    const a = T[t * 3 + i], b = T[t * 3 + ((i + 1) % 3)], k = ekey(a, b);
    if (!seen.has(k)) { seen.add(k); consider(a, b); }
  }

  const ring = (v) => {
    const s = new Set();
    for (const t of faces[v]) for (let i = 0; i < 3; i++) if (T[t * 3 + i] !== v) s.add(T[t * 3 + i]);
    return s;
  };
  function allowed(u, v, p) {
    if (Math.abs(dist(p[0], p[1], p[2])) > tolerance) return false;
    const ru = ring(u), rv = ring(v);
    let shared = 0;
    for (const x of ru) if (rv.has(x)) shared++;
    if (shared !== 2) return false;
    for (const x of [u, v]) for (const t of faces[x]) {
      const c = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
      if (c.includes(u) && c.includes(v)) continue;
      const before = normal(vtx(c[0]), vtx(c[1]), vtx(c[2]));
      const q = c.map((i) => (i === x ? p : vtx(i)));
      const after = normal(q[0], q[1], q[2]);
      if (!after) return false;
      if (before && before[0] * after[0] + before[1] * after[1] + before[2] * after[2] < 0.3) return false;
      let longest = 0;
      for (let i = 0; i < 3; i++) {
        const e = q[i], f = q[(i + 1) % 3];
        longest = Math.max(longest, Math.hypot(e[0] - f[0], e[1] - f[1], e[2] - f[2]));
      }
      if (longest > maxEdge) return false;
      // Never make a needle-thin triangle out of a better one: needles catch the light as spikes.
      const quality = after[3] / (longest * longest);
      if (quality < 0.03) {
        const s = c.map(vtx);
        const was = Math.max(...s.map((e, i) => Math.hypot(...e.map((v, j) => v - s[(i + 1) % 3][j]))));
        if (!before || quality < before[3] / (was * was)) return false;
      }
      // Compare the middle of the new triangle and of its moved edges with the exact solid.
      const [a, b, d] = q;
      const m = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
      if (Math.abs(dist(m[0], m[1], m[2])) > tolerance) return false;
      const g = gradient(dist, m[0], m[1], m[2], tolerance * 0.1);
      if (g[0] * after[0] + g[1] * after[1] + g[2] * after[2] < 0.35) return false; // must face the way the solid does
      const o = c.indexOf(x);
      const e = q[(o + 1) % 3];
      if (Math.abs(dist((p[0] + e[0]) / 2, (p[1] + e[1]) / 2, (p[2] + e[2]) / 2)) > tolerance) return false;
    }
    return true;
  }

  while (heap.a.length) {
    const e = heap.pop();
    const { u, v, p } = e;
    if (version[u] === 0xffffffff || version[v] === 0xffffffff || version[u] + version[v] !== e.stamp) continue;
    if (!allowed(u, v, p)) continue;
    P[u * 3] = p[0]; P[u * 3 + 1] = p[1]; P[u * 3 + 2] = p[2];
    const kept = [];
    for (const t of faces[u]) {
      if (T[t * 3] === v || T[t * 3 + 1] === v || T[t * 3 + 2] === v) {
        alive[t] = 0;
        for (let i = 0; i < 3; i++) {
          const x = T[t * 3 + i];
          if (x !== u && x !== v) faces[x] = faces[x].filter((f) => f !== t);
        }
      } else kept.push(t);
    }
    for (const t of faces[v]) {
      if (!alive[t]) continue;
      for (let i = 0; i < 3; i++) if (T[t * 3 + i] === v) T[t * 3 + i] = u;
      kept.push(t);
    }
    faces[u] = kept;
    faces[v] = [];
    for (let i = 0; i < 10; i++) Q[u * 10 + i] += Q[v * 10 + i];
    W[u] += W[v];
    version[u]++;
    version[v] = 0xffffffff;
    for (const x of ring(u)) consider(u, x);
  }

  const map = new Int32Array(nv).fill(-1);
  const outPos = [], outTri = [], outMat = [];
  for (let t = 0; t < nt; t++) {
    if (!alive[t]) continue;
    for (let i = 0; i < 3; i++) {
      const v = T[t * 3 + i];
      if (map[v] < 0) { map[v] = outPos.length / 3; outPos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); }
      outTri.push(map[v]);
    }
    outMat.push(mats[t]);
  }
  return { pos: Float64Array.from(outPos), tri: Uint32Array.from(outTri), mats: Int16Array.from(outMat) };
}

/** Material of each triangle, read from the solid at the triangle's middle. */
export function triangleMaterials({ pos, tri }, material) {
  const out = new Int16Array(tri.length / 3);
  for (let t = 0; t < out.length; t++) {
    const c = [0, 0, 0];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[j] += pos[tri[t * 3 + i] * 3 + j] / 3;
    out[t] = material(c[0], c[1], c[2]);
  }
  return out;
}

/**
 * Splits vertices where the surface has a hard edge or changes material, and
 * gives every corner the exact normal of the solid on its own side of the edge.
 */
export function shadeCorners({ pos, tri, mats }, dist, cell) {
  const out = { pos: [], normal: [], mat: [], tri: [] };
  const index = new Map();
  for (let t = 0; t < tri.length; t += 3) {
    const v = [0, 1, 2].map((i) => [pos[tri[t + i] * 3], pos[tri[t + i] * 3 + 1], pos[tri[t + i] * 3 + 2]]);
    const [a, b, c] = v;
    const m = [0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let f = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(...f);
    if (l < 1e-14) continue;
    f = f.map((x) => x / l);
    const inner = gradient(dist, ...m, cell * 0.05);
    for (let i = 0; i < 3; i++) {
      const p = v[i];
      const d = [m[0] - p[0], m[1] - p[1], m[2] - p[2]];
      const s = Math.min(0.3, (cell * 0.35) / (Math.hypot(...d) || 1));
      const half = gradient(dist, p[0] + d[0] * 0.5, p[1] + d[1] * 0.5, p[2] + d[2] * 0.5, cell * 0.05);
      // Where the solid is flat, that direction holds right up to the edge. Measuring at the
      // edge itself would mix in the face around the corner.
      const flat = half[0] * inner[0] + half[1] * inner[1] + half[2] * inner[2] > 0.9998;
      let n = flat ? inner : gradient(dist, p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s, cell * 0.05);
      // A needle has no reliable direction of its own, so there the solid is always right.
      if (l > cell * cell * 0.05 && n[0] * f[0] + n[1] * f[1] + n[2] * f[2] < 0.5) n = f;
      const q = n.map((x) => Math.round(x * 24));
      const key = `${tri[t + i]},${mats[t / 3]},${q}`;
      let k = index.get(key);
      if (k === undefined) {
        k = out.pos.length / 3;
        index.set(key, k);
        out.pos.push(...p); out.normal.push(...n); out.mat.push(mats[t / 3]);
      }
      out.tri.push(k);
    }
  }
  return out;
}
