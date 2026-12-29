import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { cutIntoColumns, HULL } from '../src/hull.mjs';
import { bakeLight } from '../src/light.mjs';
import { compileSolid } from '../src/solid.mjs';
import { makeSky, packRgb9e5, skyAt, sunLight } from '../src/sky.mjs';
import { buildTree, makeTracer } from '../src/trace.mjs';
import { evaluate } from '../src/evaluate.mjs';
import { parse } from '../src/parse.mjs';

const cacheDir = mkdtempSync(join(tmpdir(), 'hewn-light-'));
after(() => rmSync(cacheDir, { recursive: true, force: true }));
const unit = (v) => v.map((x) => x / Math.hypot(...v));
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
const lum = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;

test('the sun turns red and dim near the horizon, and the clear sky is blue', () => {
  const high = sunLight([0, 1, 0], 0.2), low = sunLight(unit([1, 0.05, 0]), 0.2);
  assert.ok(lum(low) < lum(high) * 0.5);
  assert.ok(low[0] / low[2] > (high[0] / high[2]) * 2);
  const { scene } = evaluate(parse('camera { eye (1,1,1) target (0,0,0) } sun { direction (1, 1, 0) } sky { haze 0 }'));
  const map = makeSky({ ...scene, sun: { ...scene.sun, direction: unit([1, 1, 0]) } });
  assert.ok(map.every((v) => Number.isFinite(v) && v >= 0));
  const top = skyAt(map, 0, 1, 0, []);
  assert.ok(top[2] > top[0] * 1.5, `zenith ${top}`);
});

test('packed colours survive the trip', () => {
  for (const c of [[0.2, 0.5, 1], [12, 3, 0.4], [0.001, 0.002, 0.0015], [0, 0, 0]]) {
    const w = packRgb9e5(...c), k = 2 ** ((w >>> 27) - 24);
    c.forEach((v, i) => assert.ok(Math.abs(((w >>> (9 * i)) & 511) * k - v) <= Math.max(...c) / 250 + 1e-6));
  }
});

test('the ray tracer agrees with testing every triangle', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const corners = Float32Array.from({ length: 297 }, () => rnd() * 16 - 8);
  const trace = makeTracer(buildTree(corners));
  const slow = (o, d) => {
    let best = Infinity;
    for (let i = 0; i + 9 <= corners.length; i += 9) {
      const [a, b, c] = [0, 3, 6].map((k) => Array.from(corners.subarray(i + k, i + k + 3)));
      const e = b.map((v, k) => v - a[k]), f = c.map((v, k) => v - a[k]), cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      const h = cross(d, f), det = dot(e, h);
      if (Math.abs(det) < 1e-9) continue;
      const s = o.map((v, k) => v - a[k]), u = dot(s, h) / det, q = cross(s, e), v = dot(d, q) / det, t = dot(f, q) / det;
      if (u >= 0 && v >= 0 && u + v <= 1 && t > 1e-4) best = Math.min(best, t);
    }
    return best;
  };
  let hits = 0;
  for (let i = 0; i < 2000; i++) {
    const o = [rnd() * 30 - 15, rnd() * 30 - 15, rnd() * 30 - 15], d = unit([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]);
    const want = slow(o, d), got = trace(...o, ...d, 1000, false);
    assert.equal(!!got, want < 1000);
    if (got) { hits++; assert.ok(Math.abs(trace.hit.t - want) < 1e-3, `ray ${i}: ${trace.hit.t} instead of ${want}`); }
  }
  assert.ok(hits > 100, `only ${hits} hits`);
});

test('light bounces: a red wall tints the air beside it, and corners are darker', async () => {
  const floor = quad([-6, 0, -6], [-6, 0, 6], [6, 0, 6], [6, 0, -6]), wall = quad([-2, 0, -6], [-2, 0, 6], [-2, 5, 6], [-2, 5, -6]);
  const back = []; for (let i = 0; i < wall.length; i += 9) back.push(...wall.slice(i + 6, i + 9), ...wall.slice(i + 3, i + 6), ...wall.slice(i, i + 3)); // both sides
  const corners = Float32Array.from([...floor, ...wall, ...back]);
  const bake = (albedo) => bakeLight({
    corners, triMat: Float32Array.from([0, 0, 1, 1, 1, 1]), materials: [{ albedo: [0.5, 0.5, 0.5], emit: [0, 0, 0] }, { albedo, emit: [0, 0, 0] }],
    points: Float32Array.from([-1.9, 0, 0, 0, 1, 0, 5, 0, 0, 0, 1, 0]), reach: Float32Array.from([1, 1]), lights: [], sun: unit([1, 1, 0]), sunColor: [10, 10, 10],
    skyMap: new Float32Array(128 * 48 * 3).fill(1), ground: [0.2, 0.2, 0.2], water: null, bounds: [-6, 0, -6, 6, 5, 6], cacheDir,
  });
  const red = await bake([0.8, 0.05, 0.05]), grey = await bake([0.4, 0.4, 0.4]);
  assert.ok(red.open[1] > 245, `open ground sees the whole sky: ${red.open[1]}`);
  // Half of the rays hit the wall 0.1 m away; each counts for sqrt(distance / reach), about 0.58.
  assert.ok(Math.abs(red.open[0] / 255 - 0.79) < 0.04, `next to the wall: ${red.open[0]}`);
  const at = ({ grid: { lo, dim, spacing }, color }) => { // the probe nearest to (-1, 1, 0)
    const i = [-1, 1, 0].map((v, k) => Math.min(dim[k] - 1, Math.max(0, Math.round((v - lo[k]) / spacing)))), w = color.readUInt32LE((i[0] + dim[0] * (i[1] + dim[1] * i[2])) * 4), e = 2 ** ((w >>> 27) - 24);
    return [0, 9, 18].map((s) => ((w >>> s) & 511) * e);
  };
  const r = at(red), g = at(grey);
  assert.ok(r[0] / r[2] > 1.15, `beside the red wall ${r}`);
  assert.ok(Math.abs(g[0] / g[2] - 1) < 0.03, `beside the grey wall ${g}`);
});

test('a hull is cut into sticks that float at the right depth and keep the water out', () => {
  const src = (e) => evaluate(parse(`camera { eye (1,1,1) target (0,0,0) } shape s() { return ${e} } place s at (0,0,0)`)).scene.places[0].shape;
  const solid = (e) => { const s = src(e); return { tree: s.tree, dist: compileSolid(s.tree).dist }; };
  const block = cutIntoColumns(solid('box(2, 1, 1)'), 1);
  assert.ok(Math.abs(block.draught(0.3) - 0.3) < 0.01);
  assert.ok(!block.mask.includes(255), 'a solid block has no hollow');
  const tub = cutIntoColumns(solid('cut(box(2, 1, 1), box(1.8, 1, 0.8).move(0, 0.1, 0))'), 1);
  assert.ok(Math.abs(tub.draught(0.3) - 0.3) < 0.02, 'air inside the rim counts as volume');
  const dry = tub.mask.filter((v) => v).length / HULL ** 2;
  assert.ok(Math.abs(dry - 0.72) < 0.05, `hollow share ${dry}`);
});
