// Bounced light. A grid of points fills the scene; for each point the compiler
// follows rays in all directions and notes how much light arrives, and mostly
// from where. The renderer then only looks the answer up.
//
// Also works out how open each corner of a surface is (soft contact shadows).

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildTree } from './trace.mjs';
import { packRgb9e5 } from './sky.mjs';

const ENGINE = 'light-1'; // change when this file, light-worker.mjs or trace.mjs change their output
const PROBES = 34000;
const BOUNCES = 3;
const shared = (n) => new Float32Array(new SharedArrayBuffer(Math.max(4, n * 4)));

/**
 * corners   world triangles, 9 numbers each; triMat their materials
 * points    x y z nx ny nz per surface point that needs an openness value; reach per point
 */
export async function bakeLight({ corners, triMat, materials, points, reach, lights, sun, sunColor, skyMap, ground, water, bounds, cacheDir }) {
  const pad = 1.5;
  const lo = [bounds[0] - pad, Math.max(bounds[1] - 0.2, water ? water.level - 3 : -Infinity), bounds[2] - pad];
  const hi = [bounds[3] + pad, bounds[4] + pad, bounds[5] + pad];
  const size = hi.map((v, i) => v - lo[i]);
  const spacing = Math.max(0.2, Math.cbrt((size[0] * size[1] * size[2]) / PROBES));
  const dim = size.map((s) => Math.max(2, Math.min(160, Math.ceil(s / spacing) + 1)));
  const count = dim[0] * dim[1] * dim[2];
  const grid = { lo, dim, spacing };

  const hash = createHash('sha256').update(ENGINE).update(JSON.stringify([grid, materials, lights, sun, sunColor, ground, water]));
  for (const a of [corners, triMat, points, reach, skyMap]) hash.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  const file = join(cacheDir, `${hash.digest('hex').slice(0, 24)}.light`);
  const probeBytes = count * 8, nPoints = points.length / 6;
  if (existsSync(file)) {
    const b = readFileSync(file);
    if (b.length === probeBytes + nPoints) return { grid, color: b.subarray(0, count * 4), direction: b.subarray(count * 4, probeBytes), open: b.subarray(probeBytes) };
  }

  const tree = buildTree(corners);
  const mats = shared(tree.count);
  tree.order.forEach((t, i) => { mats[i] = triMat[t]; });
  const share = (a) => { const s = shared(a.length); s.set(a); return s; };
  const probes = [shared(count * 7), shared(count * 7)];
  const open = new Uint8Array(new SharedArrayBuffer(Math.max(1, nPoints)));
  const lanes = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
  const data = {
    tree: { box: tree.box, link: tree.link, tri: tree.tri, count: tree.count }, mats, materials, points: share(points), reach: share(reach), open,
    probes, grid, lights, sun, sunColor, skyMap: share(skyMap), ground, water, lanes,
  };
  const workers = Array.from({ length: lanes }, (_, lane) => new Worker(new URL('./light-worker.mjs', import.meta.url), { workerData: { ...data, lane } }));
  const all = (msg) => Promise.all(workers.map((w) => new Promise((ok, no) => {
    const done = () => { w.off('error', no); ok(); };
    w.once('message', done);
    w.once('error', no);
    w.postMessage(msg);
  })));
  try {
    await all({ job: 'trace' });
    for (let b = 0; b < BOUNCES; b++) {
      await all({ job: 'gather', from: b % 2, to: (b + 1) % 2, first: b === 0 });
      fillHidden(probes[(b + 1) % 2], dim);
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }

  const p = probes[BOUNCES % 2];
  const color = Buffer.alloc(count * 4), direction = Buffer.alloc(count * 4);
  for (let i = 0; i < count; i++) {
    color.writeUInt32LE(packRgb9e5(p[i * 7], p[i * 7 + 1], p[i * 7 + 2]), i * 4);
    for (let k = 0; k < 3; k++) direction[i * 4 + k] = Math.round((Math.max(-1, Math.min(1, p[i * 7 + 3 + k])) * 0.5 + 0.5) * 255);
    direction[i * 4 + 3] = 255;
  }
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, Buffer.concat([color, direction, open]));
  return { grid, color, direction, open: Buffer.from(open) };
}

/** Points inside solid objects see nothing. Give them the light of their neighbours, so it never bleeds dark. */
function fillHidden(p, dim) {
  const [X, Y, Z] = dim, step = [1, X, X * Y];
  for (let pass = 0; pass < 4; pass++) {
    const add = [];
    for (let k = 0; k < Z; k++) for (let j = 0; j < Y; j++) for (let i = 0; i < X; i++) {
      const c = i + X * (j + Y * k);
      if (p[c * 7 + 6]) continue;
      const s = [0, 0, 0, 0, 0, 0];
      let n = 0;
      [[i, X], [j, Y], [k, Z]].forEach(([v, m], a) => {
        for (const d of [-1, 1]) {
          if (v + d < 0 || v + d >= m) continue;
          const q = (c + d * step[a]) * 7;
          if (!p[q + 6]) continue;
          n++;
          for (let e = 0; e < 6; e++) s[e] += p[q + e];
        }
      });
      if (n) add.push([c, s.map((v) => v / n)]);
    }
    if (!add.length) break;
    for (const [c, s] of add) { p.set(s, c * 7); p[c * 7 + 6] = 1; }
  }
}
