// Source text -> everything the runtime needs, plus a report.
// All the expensive thinking happens here, once, so the GPU does not have to.

import { deflateRawSync } from 'node:zlib';
import { HewnError, parse } from './parse.mjs';
import { evaluate } from './evaluate.mjs';
import { gradient, random } from './solid.mjs';
import { buildGeometry, fillBuried, inwards, prebuild } from './geometry.mjs';
import { bakeLight } from './light.mjs';
import { cutIntoColumns, HULL } from './hull.mjs';
import { makeSky, packRgb9e5, SKY_H, SKY_W, skyAt, sunLight } from './sky.mjs';

const DEG = Math.PI / 180;
const STRIDE = 12;
const REFERENCE_HEIGHT = 1080;
const DEFAULT_MATERIAL = { name: 'grey', color: [0.4, 0.4, 0.4], vary: null, surface: 'smooth', size: 1, relief: 1, joint: [0.1, 0.1, 0.1], along: 'y', rough: 0.8, metal: 0, wet: 0, dirt: 0.3, emit: 0, grain: [1, 1, 1], top: null, top_from: 35, top_surface: 'grass', bands: 0 };
const LOD_PIXELS = 1; // a coarser version is used once its error is below this many pixels

export function locate(src, at) {
  const before = src.slice(0, at);
  const line = before.split('\n').length;
  return { line, column: at - before.lastIndexOf('\n') };
}

export async function compile(src, { cacheDir }) {
  const started = performance.now();
  let items;
  try {
    items = parse(src);
  } catch (e) {
    if (!(e instanceof HewnError)) throw e;
    return { ok: false, problems: [{ severity: 'error', code: e.code, ...locate(src, e.at), message: e.message, fix: e.fix }] };
  }
  const { scene, problems } = evaluate(items);
  const finish = (extra = {}) => ({
    ok: !problems.some((p) => p.severity === 'error'),
    problems: problems.map(({ at, ...p }) => ({ severity: p.severity, code: p.code, ...locate(src, at), message: p.message, fix: p.fix })),
    ...extra,
  });
  if (problems.some((p) => p.severity === 'error')) return finish();
  const warn = (code, at, message, fix) => problems.push({ severity: 'warning', code, at, message, fix });
  const fail = (code, at, message, fix) => problems.push({ severity: 'error', code, at, message, fix });
  const f2 = (v) => v.map((x) => +x.toFixed(2)).join(', ');

  // ----- shapes -> triangles -----
  const geometries = [];
  const byKey = new Map();
  await prebuild([...new Map(scene.places.map((p) => [p.shape.key, p.shape])).values()], cacheDir);
  for (const p of scene.places) {
    if (!byKey.has(p.shape.key)) {
      const g = buildGeometry(p.shape, cacheDir);
      byKey.set(p.shape.key, geometries.length);
      geometries.push(g);
      if (!g.lods.length || !g.lods[0].tri.length) {
        fail('E201', g.at, `Shape "${g.name}" came out empty`, 'Its parts may be thinner than detail, or cut away completely.');
        continue;
      }
      for (const t of g.coarse) warn('W201', t.at ?? g.at, `This part of "${g.name}" is ${+t.thin.toPrecision(2)} thick, too thin for its size; it may have holes or vanish`, `Make it thicker, or split it into shorter parts`);
      if (g.loose.length > 1) {
        const [main, ...rest] = g.loose;
        const list = rest.slice(0, 4).map((r) => `(${f2([0, 1, 2].map((i) => (r[i] + r[i + 3]) / 2))})`);
        warn('W202', g.at, `Shape "${g.name}" has ${g.loose.length} pieces that do not touch. Loose pieces near ${list.join(', ')}`, `Move them so they overlap the main piece, which spans (${f2(main.slice(0, 3))}) to (${f2(main.slice(3))})`);
      }
      if (g.lods[0].mat.includes(-1)) warn('W203', g.at, `Shape "${g.name}" has parts without a material; they will be grey`, 'Add .paint(<material>)');
    }
    p.geometry = byKey.get(p.shape.key);
  }
  if (problems.some((p) => p.severity === 'error')) return finish();

  // ----- placing things -----
  const placed = []; // { g, pos, scale, c, s, box }
  const CELL = 4;
  const index = new Map();
  function add(gi, pos, yaw, scale, at, extra = {}) {
    const g = geometries[gi], c = Math.cos(yaw * DEG), s = Math.sin(yaw * DEG), b = g.tree.box;
    const box = [Infinity, pos[1] + b[1] * scale, Infinity, -Infinity, pos[1] + b[4] * scale, -Infinity];
    for (const x of [b[0], b[3]]) for (const z of [b[2], b[5]]) {
      const wx = pos[0] + (x * c + z * s) * scale, wz = pos[2] + (z * c - x * s) * scale;
      box[0] = Math.min(box[0], wx); box[3] = Math.max(box[3], wx);
      box[2] = Math.min(box[2], wz); box[5] = Math.max(box[5], wz);
    }
    const o = { id: placed.length, gi, g, pos, scale, c, s, box, at, ...extra };
    placed.push(o);
    if (extra.afloat) return o; // it moves, so nothing may rely on where it is
    for (let i = Math.floor(box[0] / CELL); i <= Math.floor(box[3] / CELL); i++)
      for (let k = Math.floor(box[2] / CELL); k <= Math.floor(box[5] / CELL); k++) {
        const key = i * 100003 + k;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(o);
      }
    return o;
  }
  function distTo(o, x, y, z) {
    const dx = (x - o.pos[0]) / o.scale, dy = (y - o.pos[1]) / o.scale, dz = (z - o.pos[2]) / o.scale;
    return o.g.dist(dx * o.c - dz * o.s, dy, dx * o.s + dz * o.c) * o.scale;
  }
  let query = 0; // marks what this query has already looked at
  /** Distance to the nearest thing, never more than `reach`. */
  function sceneDist(x, y, z, reach, skip) {
    let d = reach;
    query++;
    const i1 = Math.floor((x + reach) / CELL), k0 = Math.floor((z - reach) / CELL), k1 = Math.floor((z + reach) / CELL);
    for (let i = Math.floor((x - reach) / CELL); i <= i1; i++)
      for (let k = k0; k <= k1; k++) {
        const here = index.get(i * 100003 + k);
        if (!here) continue;
        for (const o of here) {
          if (o === skip || o.seen === query) continue;
          o.seen = query;
          const b = o.box;
          const gx = Math.max(b[0] - x, 0, x - b[3]), gy = Math.max(b[1] - y, 0, y - b[4]), gz = Math.max(b[2] - z, 0, z - b[5]);
          if (gx * gx + gy * gy + gz * gz < d * d) d = Math.min(d, distTo(o, x, y, z));
        }
      }
    return d;
  }
  /** Height of the top surface of `o` under (x, z), or null. */
  function drop(o, x, z) {
    let y = o.box[4] + 0.01;
    for (let i = 0; i < 400 && y > o.box[1]; i++) {
      const d = distTo(o, x, y, z);
      if (d < 0.002) return y;
      y -= d;
    }
    return null;
  }
  const target = (p) => {
    const all = placed.filter((o) => o.g.name === p.on);
    if (!all.length) fail('E202', p.at, `"${p.on}" is not placed yet`, `Place ${p.on} earlier in the file`);
    return all[0];
  };

  for (const p of scene.places) {
    if (p.kind === 'place') {
      let [x, y, z] = p.pos;
      if (p.afloat) {
        add(p.geometry, [x, scene.water.level, p.pos[1]], p.turn, p.scale, p.at, { afloat: true, density: p.density, turn: p.turn });
        continue;
      }
      if (p.on) {
        const t = target(p);
        if (!t) continue;
        z = p.pos[1];
        const h = drop(t, x, z);
        if (h === null) { fail('E203', p.at, `(${x}, ${z}) is not above "${p.on}"`, `"${p.on}" spans x ${f2([t.box[0], t.box[3]])} and z ${f2([t.box[2], t.box[5]])}`); continue; }
        y = h - geometries[p.geometry].tree.box[1] * p.scale;
      }
      add(p.geometry, [x, y - p.sink, z], p.turn, p.scale, p.at, { floating: p.floating, on: p.on });
      continue;
    }
    const t = target(p);
    if (!t) continue;
    const b = t.box;
    const cx = p.radius ? p.center[0] : (b[0] + b[3]) / 2, cz = p.radius ? p.center[1] : (b[2] + b[5]) / 2;
    const rx = p.radius ?? (b[3] - b[0]) / 2, rz = p.radius ?? (b[5] - b[2]) / 2;
    const mine = [];
    let made = 0;
    for (let i = 0; made < p.count && i < p.count * 60; i++) {
      const u = random(p.seed, i * 5) * 2 - 1, v = random(p.seed, i * 5 + 1) * 2 - 1;
      if (p.radius && u * u + v * v > 1) continue;
      const x = cx + u * rx, z = cz + v * rz;
      const y = drop(t, x, z);
      if (y === null || y < p.height[0] || y > p.height[1]) continue;
      const n = gradient((a, q, c) => distTo(t, a, q, c), x, y, z, 0.05);
      const slope = Math.acos(Math.min(1, Math.max(-1, n[1]))) / DEG;
      if (slope < p.slope[0] || slope > p.slope[1]) continue;
      if (mine.some((m) => (m[0] - x) ** 2 + (m[1] - z) ** 2 < p.spacing * p.spacing)) continue;
      const clear = Math.max(p.spacing * 0.5, 0.05);
      if (sceneDist(x, y + clear, z, clear, t) < clear) continue;
      const scale = p.scale[0] + (p.scale[1] - p.scale[0]) * random(p.seed, i * 5 + 2);
      mine.push([x, z]);
      add(p.geometry, [x, y - p.sink * scale, z], random(p.seed, i * 5 + 3) * 360, scale, p.at, { scattered: true });
      made++;
    }
    if (made < p.count) warn('W204', p.at, `Only ${made} of ${p.count} "${geometries[p.geometry].name}" found room`, 'Allow more height, slope or radius, or lower spacing or count.');
  }
  if (problems.some((p) => p.severity === 'error')) return finish();

  // ----- sanity checks on the finished layout -----
  for (const o of placed) {
    if (o.scattered || o.floating || o.afloat || o.box[1] <= (scene.water?.level ?? 0) + 0.02) continue;
    const { pos } = o.g.lods[0];
    let gap = Infinity;
    for (let i = 0; i < pos.length && gap > 0.03; i += 3) {
      const x = o.pos[0] + (pos[i] * o.c + pos[i + 2] * o.s) * o.scale, y = o.pos[1] + pos[i + 1] * o.scale, z = o.pos[2] + (pos[i + 2] * o.c - pos[i] * o.s) * o.scale;
      gap = Math.min(gap, sceneDist(x, y, z, 2, o));
    }
    if (gap > 0.03) warn('W205', o.at, `"${o.g.name}" floats: nothing within ${gap >= 2 ? '2 or more' : gap.toFixed(2)} units touches it`, 'Lower it, use "on <shape>", or add "floating" if that is intended.');
  }
  const cam = scene.camera;
  if (sceneDist(...cam.eye, 0.5) < 0) warn('W206', cam.sourceAt, 'The camera is inside an object');
  if (scene.water && cam.eye[1] < scene.water.level) warn('W206', cam.sourceAt, 'The camera is below the water');
  if (scene.sun.direction[1] <= 0.02) warn('W207', scene.sun.sourceAt ?? 0, 'The sun is at or below the horizon, so it lights nothing', 'direction points towards the sun; give it a positive y.');

  // ----- light -----
  const { materials, water } = scene;
  if (!materials.length) materials.push(DEFAULT_MATERIAL);
  const sunDir = scene.sun.direction.map((v) => v / Math.hypot(...scene.sun.direction));
  const sunColor = (scene.sun.color ? scene.sun.color.map((v) => v * 18) : sunLight(sunDir, scene.sky.haze)).map((v) => +(v * scene.sun.strength).toFixed(5));
  const skyMap = makeSky(scene);
  const skyMean = [0, 0, 0];
  for (let i = 0; i < 64; i++) {
    const y = Math.sqrt((i + 0.5) / 64), r = Math.sqrt(1 - y * y);
    skyAt(skyMap, r * Math.cos(i * 2.4), y, r * Math.sin(i * 2.4), []).forEach((v, k) => { skyMean[k] += v / 64; });
  }
  const daylight = skyMean.map((v, k) => v + (sunColor[k] * Math.max(0, sunDir[1])) / Math.PI);
  const glow = water && water.color.map((v, k) => v * daylight[k] * 0.55);
  const ground = water ? glow.map((v, k) => v + skyMean[k] * 0.05) : scene.sky.ground.map((v, k) => v * daylight[k]);

  const still = placed.filter((o) => !o.afloat);
  const count = geometries.map((_, i) => placed.filter((o) => o.gi === i).length);
  const alone = geometries.map((_, i) => count[i] === 1 && !placed.find((o) => o.gi === i).afloat);
  const world = (o, p, n) => {
    const w = [o.pos[0] + (p[0] * o.c + p[2] * o.s) * o.scale, o.pos[1] + p[1] * o.scale, o.pos[2] + (p[2] * o.c - p[0] * o.s) * o.scale];
    return n ? [...w, n[0] * o.c + n[2] * o.s, n[1], n[2] * o.c - n[0] * o.s] : w;
  };
  // Finest version of everything, or a coarser one when there are very many copies.
  let level = 0;
  const lodAt = (g, l) => g.lods[Math.min(l, g.lods.length - 1)];
  while (level < 2 && still.reduce((s, o) => s + lodAt(o.g, level).tri.length / 3, 0) > 400000) level++;
  const corners = [], triMat = [];
  for (const o of still) {
    const { pos, tri, mat } = lodAt(o.g, o.gi !== undefined && alone[o.gi] ? 0 : level);
    for (let t = 0; t < tri.length; t += 3) {
      for (let i = 0; i < 3; i++) corners.push(...world(o, [pos[tri[t + i] * 3], pos[tri[t + i] * 3 + 1], pos[tri[t + i] * 3 + 2]]));
      triMat.push(Math.max(0, mat[tri[t]]));
    }
  }
  const points = [], reach = [], pointStart = new Map();
  geometries.forEach((g, gi) => {
    if (!alone[gi]) return;
    const o = placed.find((q) => q.gi === gi), size = Math.max(g.tree.box[3] - g.tree.box[0], g.tree.box[4] - g.tree.box[1], g.tree.box[5] - g.tree.box[2]) * o.scale;
    for (const l of g.lods) {
      pointStart.set(l, reach.length);
      const at = inwards(l);
      for (let i = 0; i < l.pos.length; i += 3) { points.push(...world(o, at.slice(i, i + 3), l.normal.slice(i, i + 3))); reach.push(Math.min(1, size * 0.25)); }
    }
  });
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const o of placed) for (let i = 0; i < 3; i++) {
    bounds[i] = Math.min(bounds[i], o.box[i]);
    bounds[i + 3] = Math.max(bounds[i + 3], o.box[i + 3]);
  }
  const light = await bakeLight({
    corners: Float32Array.from(corners), triMat: Float32Array.from(triMat), points: Float32Array.from(points), reach: Float32Array.from(reach), skyMap, cacheDir, bounds,
    sun: sunDir, sunColor, ground, water: water && { level: water.level, glow }, lights: scene.lights.map(({ at, color, power, radius, size }) => ({ at, color, power, radius, size })),
    materials: materials.map((m) => ({
      albedo: m.color.map((v, k) => (v + (m.vary ?? m.color)[k]) / 2), top: m.top?.map((v) => v * 0.75), topFrom: Math.cos((m.top_from * Math.PI) / 180), emit: m.color.map((v) => v * m.emit),
    })),
  });

  // ----- pack -----
  const openOf = (l, gi) => (alone[gi] ? fillBuried(Array.from(light.open.subarray(pointStart.get(l), pointStart.get(l) + l.pos.length / 3)), l.buried, l.tri) : l.open);
  const vertexParts = [], indexParts = [];
  let vertexCount = 0, indexCount = 0;
  const packed = geometries.map((g, gi) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const l of g.lods) for (let i = 0; i < l.pos.length; i++) {
      min[i % 3] = Math.min(min[i % 3], l.pos[i]);
      max[i % 3] = Math.max(max[i % 3], l.pos[i]);
    }
    const ext = max.map((v, i) => Math.max(v - min[i], 1e-6));
    const lods = g.lods.map((l) => {
      const n = l.pos.length / 3;
      const buf = Buffer.alloc(n * STRIDE), open = openOf(l, gi);
      for (let i = 0; i < n; i++) {
        const p = l.pos.slice(i * 3, i * 3 + 3), nn = l.normal.slice(i * 3, i * 3 + 3);
        const q = i * STRIDE;
        for (let j = 0; j < 3; j++) {
          buf.writeUInt16LE(Math.round(((p[j] - min[j]) / ext[j]) * 65535), q + j * 2);
          buf.writeInt8(Math.round(Math.max(-1, Math.min(1, nn[j])) * 127), q + 8 + j);
        }
        buf[q + 6] = Math.max(0, l.mat[i]);
        buf[q + 7] = open[i];
      }
      const idx = Uint32Array.from(l.tri, (v) => v + vertexCount);
      const entry = { first: indexCount, count: idx.length, error: +l.error.toPrecision(4) };
      vertexParts.push(buf);
      indexParts.push(Buffer.from(idx.buffer));
      vertexCount += n;
      indexCount += idx.length;
      return entry;
    });
    const instances = still.filter((q) => q.gi === gi).flatMap((q) => { const h = Math.atan2(q.s, q.c) / 2; return [...q.pos, q.scale, 0, Math.sin(h), 0, Math.cos(h)].map((v) => +v.toFixed(5)); });
    const radius = Math.hypot(...ext) / 2;
    return { name: g.name, min, ext, center: min.map((v, i) => v + ext[i] / 2), radius, lods, instances };
  });

  // Distance to the shore, for shallow colour and foam.
  let shore = null;
  if (scene.water) {
    const n = 192, reach = 5;
    const half = Math.max(bounds[3] - bounds[0], bounds[5] - bounds[2]) / 2 + reach;
    const cx = (bounds[0] + bounds[3]) / 2, cz = (bounds[2] + bounds[5]) / 2;
    const step = (2 * half) / n;
    const land = Uint8Array.from({ length: n * n }, (_, q) => (sceneDist(cx - half + ((q % n) + 0.5) * step, scene.water.level, cz - half + (Math.floor(q / n) + 0.5) * step, 0.5) < 0 ? 1 : 0));
    // Terrain only gives a cautious estimate of distance, so measure to the nearest land cell instead.
    const across = new Float64Array(n * n).fill(Infinity);
    for (let j = 0; j < n; j++) for (const dir of [1, -1]) {
      let d = Infinity;
      for (let i = dir > 0 ? 0 : n - 1; i >= 0 && i < n; i += dir) {
        d = land[j * n + i] ? 0 : d + 1;
        across[j * n + i] = Math.min(across[j * n + i], d);
      }
    }
    const data = Buffer.alloc(n * n), span = Math.ceil(reach / step);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      let best = Infinity;
      for (let k = Math.max(0, j - span); k <= Math.min(n - 1, j + span); k++) best = Math.min(best, across[k * n + i] ** 2 + (k - j) ** 2);
      data[j * n + i] = Math.round(Math.min(1, (Math.sqrt(best) * step) / reach) * 255);
    }
    shore = { n, reach, cx, cz, half, data };
  }

  const afloat = placed.filter((o) => o.afloat);
  const hulls = afloat.map((o) => cutIntoColumns(o.g, o.scale));
  const bodies = afloat.map((o, i) => ({ geometry: o.gi, pos: o.pos.map((v, k) => (k === 1 ? v - hulls[i].draught(o.density) : v)), turn: o.turn * DEG, scale: o.scale, density: o.density, columns: hulls[i].columns, area: hulls[i].area, box: hulls[i].box }));
  // Reflections are photographed from one spot: on the way from the subject to the camera, clear of everything.
  let probe = scene.camera.eye;
  for (let t = 0.35; t < 1; t += 0.05) {
    const p = scene.camera.target.map((v, k) => v + (scene.camera.eye[k] - v) * t);
    if (water) p[1] = Math.max(p[1], water.level + 0.6);
    if (sceneDist(...p, 1) > 0.6) { probe = p; break; }
  }

  // ----- cost, as seen from the scene's own camera -----
  const ppu = REFERENCE_HEIGHT / (2 * Math.tan((cam.fov * DEG) / 2));
  let triangles = 0, draws = 0;
  const perShape = packed.map((g, gi) => {
    const levels = new Set();
    let sum = 0;
    for (const o of placed.filter((q) => q.gi === gi)) {
      const d = Math.max(0.1, Math.hypot(...o.pos.map((v, i) => v - cam.eye[i])) - g.radius * o.scale);
      let l = 0;
      while (l + 1 < g.lods.length && (g.lods[l + 1].error * o.scale * ppu) / d < LOD_PIXELS) l++;
      levels.add(l);
      sum += g.lods[l].count / 3;
    }
    triangles += sum;
    draws += levels.size;
    return { shape: g.name, copies: count[gi], triangles: sum, levels: g.lods.map((l) => l.count / 3), beforeSimplify: geometries[gi].rawTriangles, detail: +geometries[gi].detail.toPrecision(3), size: g.ext.map((v) => +v.toFixed(2)) };
  });
  if (scene.water) draws++;
  draws++; // sky
  draws += scene.lights.some((l) => l.halo > 0) ? 1 : 0;

  const skyWords = Buffer.alloc(SKY_W * SKY_H * 4);
  for (let i = 0; i < SKY_W * SKY_H; i++) skyWords.writeUInt32LE(packRgb9e5(skyMap[i * 3], skyMap[i * 3 + 1], skyMap[i * 3 + 2]), i * 4);
  const sections = { index: Buffer.concat(indexParts), sky: skyWords, giColor: light.color, giWay: light.direction, vertex: Buffer.concat(vertexParts), shore: shore?.data ?? Buffer.alloc(0), hull: Buffer.concat(hulls.map((h) => h.mask)) };
  const parts = {};
  let offset = 0;
  for (const [k, b] of Object.entries(sections)) { parts[k] = [offset, b.length]; offset += b.length; }
  const blob = Buffer.concat(Object.values(sections));
  const packedBlob = deflateRawSync(blob, { level: 9 });
  const budget = scene.budget;
  const worst = perShape.slice().sort((a, b) => b.triangles - a.triangles)[0];
  if (triangles > budget.triangles) fail('E301', budget.sourceAt ?? 0, `${triangles} triangles in view, over the budget of ${budget.triangles}. "${worst.shape}" uses ${worst.triangles}`, `Give "${worst.shape}" a larger detail (now ${worst.detail}), or place fewer copies.`);
  if (draws > budget.draws) fail('E302', budget.sourceAt ?? 0, `${draws} draw calls, over the budget of ${budget.draws}`);
  const mb = packedBlob.length / 1048576;
  if (mb > budget.download) fail('E303', budget.sourceAt ?? 0, `${mb.toFixed(2)} MB download, over the budget of ${budget.download} MB`);

  const clean = ({ sourceAt, ...rest }) => rest;
  return finish({
    report: {
      title: scene.title,
      triangles, draws, objects: placed.length, downloadKB: Math.round(packedBlob.length / 1024),
      bounds: bounds.map((v) => +v.toFixed(2)), shapes: perShape, compileMs: Math.round(performance.now() - started),
    },
    data: {
      title: scene.title, camera: clean(cam), sun: { direction: sunDir }, sunColor, ground: ground.map((v) => +v.toFixed(5)), sky: { clouds: scene.sky.clouds, stars: scene.sky.stars }, fog: clean(scene.fog),
      water: water && clean(water), lights: scene.lights, bounds, lodPixels: LOD_PIXELS, probe, bodies, hullSize: HULL, skySize: [SKY_W, SKY_H], gi: light.grid,
      materials: materials.map(({ at, isMaterial, index: _, ...m }) => m), geometries: packed, parts,
      shore: shore && { n: shore.n, reach: shore.reach, cx: shore.cx, cz: shore.cz, half: shore.half },
    },
    blob: packedBlob,
  });
}
