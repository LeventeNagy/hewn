// One shape -> triangles at several levels of detail, remembered on disk so that
// editing one shape never rebuilds the others.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { Worker } from 'node:worker_threads';
import { buildTree, makeTracer } from './trace.mjs';
import { compileSolid, splitParts } from './solid.mjs';
import { extract, shadeCorners, simplify, triangleMaterials } from './mesh.mjs';

const ENGINE = 'mesh-7'; // change when mesh.mjs or solid.mjs change their output

function cacheFile({ tree, detail }, cacheDir) {
  const key = JSON.stringify([ENGINE, detail, tree], (k, v) => (k === 'at' || k === 'thin' ? undefined : v));
  return join(cacheDir, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.bin`);
}

const DIRS = Array.from({ length: 32 }, (_, i) => {
  const h = Math.sqrt((i + 0.5) / 32), r = Math.sqrt(1 - h * h), a = i * 2.399963;
  return [r * Math.cos(a), h, r * Math.sin(a)];
});
/** How open each corner is, seen from the shape alone. Used by shapes that are placed many times or move. */
function openness(l, size) {
  const { normal, tri } = l, corners = l.pos, pos = inwards(l);
  const trace = makeTracer(buildTree(Float32Array.from(tri.flatMap((v) => [corners[v * 3], corners[v * 3 + 1], corners[v * 3 + 2]]))));
  const reach = Math.min(1, size * 0.25), e = reach * 0.03;
  return Array.from({ length: pos.length / 3 }, (_, i) => {
    const [nx, ny, nz] = normal.slice(i * 3, i * 3 + 3), t = Math.abs(ny) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let u = [t[1] * nz - t[2] * ny, t[2] * nx - t[0] * nz, t[0] * ny - t[1] * nx];
    const len = Math.hypot(...u);
    u = u.map((x) => x / len);
    const v = [ny * u[2] - nz * u[1], nz * u[0] - nx * u[2], nx * u[1] - ny * u[0]];
    let sum = 0;
    for (const d of DIRS) sum += trace(pos[i * 3] + nx * e, pos[i * 3 + 1] + ny * e, pos[i * 3 + 2] + nz * e, u[0] * d[0] + nx * d[1] + v[0] * d[2], u[1] * d[0] + ny * d[1] + v[1] * d[2], u[2] * d[0] + nz * d[1] + v[2] * d[2], reach, false) ? Math.sqrt(trace.hit.t / reach) : 1;
    return Math.round((sum / DIRS.length) * 255);
  });
}

/** Builds every shape that is not cached yet, a few at a time so the computer stays usable. */
export async function prebuild(shapes, cacheDir) {
  const todo = new Map(shapes.map((s) => [cacheFile(s, cacheDir), s]));
  const queue = [...todo].filter(([f]) => !existsSync(f)).map(([, s]) => s);
  if (queue.length < 2) return;
  const run = async () => {
    while (queue.length) {
      const shape = queue.shift();
      await new Promise((ok, no) => {
        const w = new Worker(new URL('./build-worker.mjs', import.meta.url), { workerData: { shape, cacheDir } });
        w.once('error', no);
        w.once('exit', ok);
      });
    }
  };
  const lanes = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)));
  await Promise.all(Array.from({ length: lanes }, run));
}

// How far each level of detail may stray from the exact solid, in multiples of
// `detail`, and how long its edges may get.
const LEVELS = [[0.12, 12], [0.5, 24], [1.6, 60]];
const sizeOf = (b) => Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]);

export function buildGeometry(shape, cacheDir) {
  const { tree, detail } = shape;
  const { dist, material } = compileSolid(tree);
  const file = cacheFile(shape, cacheDir);
  let g;
  if (existsSync(file)) g = deserialize(readFileSync(file));
  else {
    const size = sizeOf(tree.box);
    const lods = LEVELS.map(([k]) => ({ error: detail * k, pos: [], normal: [], mat: [], tri: [], buried: [] }));
    const coarse = [], parts = [];
    let rawTriangles = 0;
    for (const smooth of splitParts(tree)) {
      const whole = sizeOf(smooth.box);
      // A thin part gets as much detail as it needs, whatever the rest of the shape uses.
      const d = Math.min(detail, Math.max(smooth.thin / 1.4, whole / 450));
      const part = sharpen(smooth, d), f = compileSolid(part);
      if (part.thin < d * 1.1) coarse.push({ at: part.at, thin: part.thin, detail: d });
      const raw = extract(f.dist, part.box, d);
      if (!raw.tri.length) continue;
      rawTriangles += raw.tri.length / 3;
      parts.push({ box: part.box, dist: f.dist, pos: raw.pos, detail: d });
      let mesh = { ...raw, mats: triangleMaterials(raw, f.material) }, shaded = null;
      LEVELS.forEach(([k, edge], l) => {
        if (l && whole < detail * k * 1.5) return; // too small to be seen from that far away
        const tolerance = l ? detail * k : d * k;
        const next = simplify(mesh, { dist: f.dist, tolerance, maxEdge: Math.min(detail * edge, Math.max(size / 3, detail * 6)) });
        if (!shaded || next.tri.length < mesh.tri.length) { mesh = next; shaded = shadeCorners(mesh, f.dist, d); }
        append(lods[l], shaded, dist, Math.max(0.006, tolerance));
      });
    }
    // A level that saves little is not worth its download.
    const kept = lods.filter((l, i) => i === 0 || l.tri.length < lods[i - 1].tri.length * 0.8);
    for (const l of kept) l.open = fillBuried(openness(l, size), l.buried, l.tri);
    g = { lods: kept, coarse, loose: loosePieces(parts), rawTriangles };
    mkdirSync(cacheDir, { recursive: true });
    // Written aside and renamed, so an interrupted build never leaves half a file.
    writeFileSync(`${file}.tmp`, serialize(g));
    renameSync(`${file}.tmp`, file);
  }
  return { ...shape, ...g, dist, material };
}

/** Rounding much smaller than the detail cannot be built, only botched. Such edges become sharp. */
function sharpen(n, d) {
  const out = { ...n };
  if (n.a) out.a = sharpen(n.a, d);
  if (n.list) out.list = n.list.map((c) => sharpen(c, d));
  if (n.k === 'box' && n.args[3] < d * 0.6) out.args = [...n.args.slice(0, 3), 0];
  if (n.k === 'cylinder' && n.args[2] < d * 0.6) out.args = [...n.args.slice(0, 2), 0];
  return out;
}

/**
 * Where to measure how open each corner is: a little inwards on its own face. Exactly on an
 * edge the answer flips between neighbours, which shows as zigzag shading.
 */
export function inwards({ pos, tri }) {
  // Adds up all directions that stay on the face. The sum is the same however the face
  // happens to be cut into triangles, and zero in the middle of a face.
  const sum = new Float64Array(pos.length), room = new Float64Array(pos.length / 3).fill(Infinity);
  for (let t = 0; t < tri.length; t += 3) {
    const c = [0, 1, 2].map((i) => pos.slice(tri[t + i] * 3, tri[t + i] * 3 + 3));
    const side = [0, 1, 2].map((i) => Math.hypot(...[0, 1, 2].map((k) => c[(i + 1) % 3][k] - c[i][k])) || 1e-9);
    const [u, v] = [1, 2].map((i) => [0, 1, 2].map((k) => c[i][k] - c[0][k]));
    const area2 = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    for (let i = 0; i < 3; i++) {
      const d = [0, 1, 2].map((k) => (c[(i + 1) % 3][k] - c[i][k]) / side[i] + (c[(i + 2) % 3][k] - c[i][k]) / side[(i + 2) % 3]);
      const l = Math.hypot(...d), q = tri[t + i]; // l = 2 cos(half the angle)
      room[q] = Math.min(room[q], area2 / Math.max(...side));
      if (l > 1e-6) for (let k = 0; k < 3; k++) sum[q * 3 + k] += (d[k] / l) * 2 * Math.sqrt(Math.max(0, 1 - (l * l) / 4));
    }
  }
  return pos.map((p, i) => {
    const q = Math.floor(i / 3), l = Math.hypot(sum[q * 3], sum[q * 3 + 1], sum[q * 3 + 2]);
    return p + (sum[i] / Math.max(l, 0.5)) * Math.min(0.06, room[q] * 0.4);
  });
}

/** Adds one part to a level, leaving out triangles that lie completely inside another part. */
function append(to, { pos, normal, mat, tri }, dist, depth) {
  const n = pos.length / 3, inside = new Uint8Array(n), map = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) inside[i] = dist(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) < -depth ? 1 : 0;
  for (let t = 0; t < tri.length; t += 3) {
    const c = [tri[t], tri[t + 1], tri[t + 2]];
    if (c.every((v) => inside[v])) {
      const m = [0, 1, 2].map((k) => (pos[c[0] * 3 + k] + pos[c[1] * 3 + k] + pos[c[2] * 3 + k]) / 3);
      const half = [0, 1, 2].every((e) => dist(...[0, 1, 2].map((k) => (pos[c[e] * 3 + k] + pos[c[(e + 1) % 3] * 3 + k]) / 2)) < -depth);
      if (half && dist(...m) < -depth) continue;
    }
    for (const v of c) {
      if (map[v] < 0) {
        map[v] = to.pos.length / 3;
        to.pos.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
        to.normal.push(normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]);
        to.mat.push(mat[v]);
        to.buried.push(inside[v]);
      }
      to.tri.push(map[v]);
    }
  }
}

/** Parts that touch nothing: groups of parts that overlap no other group, except the largest one. */
function loosePieces(parts) {
  const group = parts.map((_, i) => i);
  const find = (i) => (group[i] === i ? i : (group[i] = find(group[i])));
  const near = (a, b) => {
    const e = Math.max(0.004, Math.min(a.detail, b.detail) * 0.15);
    if ([0, 1, 2].some((k) => a.box[k] > b.box[k + 3] + e || b.box[k] > a.box[k + 3] + e)) return false;
    for (const [p, q] of [[a, b], [b, a]]) for (let i = 0; i < p.pos.length; i += 3) if (q.dist(p.pos[i], p.pos[i + 1], p.pos[i + 2]) < e) return true;
    return false;
  };
  for (let i = 0; i < parts.length; i++) for (let j = 0; j < i; j++) if (find(i) !== find(j) && near(parts[i], parts[j])) group[find(i)] = find(j);
  const boxes = new Map();
  parts.forEach((p, i) => {
    const r = find(i), b = boxes.get(r) ?? [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], p.box[k]); b[k + 3] = Math.max(b[k + 3], p.box[k + 3]); }
    boxes.set(r, b);
  });
  return [...boxes.values()].sort((a, b) => sizeOf(b) - sizeOf(a));
}

/** Points inside another part see nothing. They take over what their visible neighbours see. */
export function fillBuried(open, buried, tri) {
  const todo = Uint8Array.from(buried, (b, i) => (b || open[i] < 45 ? 1 : 0)); // also those just barely under another part
  for (let pass = 0; pass < 6; pass++) {
    const sum = new Map();
    for (let t = 0; t < tri.length; t += 3) for (let i = 0; i < 3; i++) {
      const v = tri[t + i];
      if (!todo[v]) continue;
      for (const w of [tri[t + ((i + 1) % 3)], tri[t + ((i + 2) % 3)]]) if (!todo[w]) { const s = sum.get(v) ?? [0, 0]; s[0] += open[w]; s[1]++; sum.set(v, s); }
    }
    if (!sum.size) break;
    for (const [v, [s, n]] of sum) { open[v] = Math.round((s / n) * 0.85); todo[v] = 0; }
  }
  return open;
}
