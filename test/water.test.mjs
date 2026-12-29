import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Body, Pool, makeWaves, turnBy, waveHeight } from '../src/water.js';

const TICK = 1 / 60;
const pool = (n = 96, half = 6, land) => new Pool({ n, half, cx: 0, cz: 0, land: land ?? new Uint8Array(n * n).fill(255) });
/** A solid block w x h x d, cut into sticks. */
function block(w, h, d, density, y = 0) {
  const columns = [], n = 8;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) columns.push(((i + 0.5) / n - 0.5) * w, ((j + 0.5) / n - 0.5) * d, 0, h);
  return new Body({ columns, area: (w * d) / (n * n), density, pos: [0, y, 0], turn: 0 });
}
const run = (body, seconds, surface, p) => { for (let i = 0; i < seconds * 60; i++) { p?.step(TICK); body.step(TICK, surface, p); } };

test('a floating block settles with exactly its density under water (Archimedes)', () => {
  for (const density of [0.2, 0.5, 0.8]) {
    const b = block(1.4, 0.6, 1, density, 0.2);
    run(b, 20, () => 0);
    assert.ok(Math.abs(b.wet / b.volume - density) < 0.01, `${density}: ${b.wet / b.volume}`);
    assert.ok(Math.hypot(...b.vel) < 0.002);
  }
});

test('a tilted boat rights itself', () => {
  const b = block(1.4, 0.5, 3, 0.3, -0.15);
  b.rot = [0, 0, Math.sin(0.25), Math.cos(0.25)];
  run(b, 20, () => 0);
  assert.ok(turnBy(b.rot, [0, 1, 0])[1] > 0.999);
});

test('objects and ripples together stay calm, for every pool resolution', () => {
  for (const [n, half] of [[96, 3], [192, 6], [192, 30]]) {
    const p = pool(n, half), b = block(0.9, 0.9, 0.9, 0.5, -0.3);
    run(b, 15, (x, z) => p.height(x, z), p);
    const worst = p.h.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(worst < 0.03, `${n}/${half}: water still ${worst} m high`);
    assert.ok(Math.abs(b.wet / b.volume - 0.5) < 0.05);
  }
});

test('waves move a boat, and it does not fly or sink', () => {
  const waves = makeWaves(0.4, [1, 0.3]), p = pool(), b = block(1.4, 0.6, 3, 0.35, -0.2);
  let t = 0, lo = 9, hi = -9;
  for (let i = 0; i < 60 * 60; i++) {
    t += TICK;
    p.step(TICK);
    b.step(TICK, (x, z) => waveHeight(waves, x, z, t) + p.height(x, z), p);
    lo = Math.min(lo, b.origin()[1]); hi = Math.max(hi, b.origin()[1]);
  }
  assert.ok(hi - lo > 0.05 && hi - lo < 0.9, `moved ${hi - lo}`);
  assert.ok(turnBy(b.rot, [0, 1, 0])[1] > 0.8);
  assert.ok(Math.hypot(b.origin()[0], b.origin()[2]) < 2.5, 'the rope holds it');
});

test('ripples travel at the set speed, keep their volume and bounce off walls', () => {
  const n = 192, half = 12, p = pool(n, half);
  p.poke(0, 0, 0.5, 0.2);
  const sum = () => p.h.reduce((s, v) => s + v, 0) * p.cell ** 2;
  assert.ok(Math.abs(sum()) < 1e-3);
  let arrived = 0;
  for (let i = 1; i < 60 * 3 && !arrived; i++) { p.step(TICK); if (Math.abs(p.height(5, 0)) > 0.004) arrived = i * TICK; }
  assert.ok(arrived > 1.2 && arrived < 2.1, `5 m in ${arrived} s`); // 2.6 m/s, less the width of the ring
  assert.ok(Math.abs(sum()) < 2e-3);
  const land = new Uint8Array(n * n).fill(255);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (i > n * 0.625) land[j * n + i] = 0; // wall at x = 3
  const echo = (l) => { const q = pool(n, half, l); q.poke(0, 0, 0.5, 0.2); for (let i = 0; i < 60 * 2.2; i++) q.step(TICK); return Math.abs(q.height(1.2, 0)) + Math.abs(q.height(0.6, 0)); };
  assert.ok(echo(land) > echo() * 2, 'the wall sends the ripple back');
});

test('wind waves have the asked height and an even level', () => {
  const w = makeWaves(0.5, [0, 1]);
  let lo = 9, hi = -9, sum = 0, n = 0;
  for (let x = 0; x < 400; x += 0.7) for (let z = 0; z < 400; z += 7) { const h = waveHeight(w, x, z, 0); lo = Math.min(lo, h); hi = Math.max(hi, h); sum += h; n++; }
  assert.ok(hi - lo > 0.3 && hi - lo < 0.55, `${hi - lo}`);
  assert.ok(Math.abs(sum / n) < 0.01);
});

test('wind waves do not repeat like a chessboard', () => {
  // Compares the water with itself, shifted by up to 14 m each way. 1 means a perfect repeat;
  // six straight waves crossing each other, as it once was, scored 0.99.
  for (const wind of [[0.6, -1], [1, 0]]) {
    const w = makeWaves(0.09, wind), at = (x, z) => waveHeight(w, x, z, 3);
    const spots = Array.from({ length: 700 }, (_, i) => [(i * 7.13) % 60, (i * 3.77 + i * i * 0.013) % 60]), here = spots.map((p) => at(...p));
    const whole = here.reduce((s, v) => s + v * v, 0);
    let worst = 0;
    for (let dx = 0; dx <= 14; dx += 0.2) for (let dz = -14; dz <= 14; dz += 0.2) {
      if (Math.hypot(dx, dz) < 3.2) continue;
      worst = Math.max(worst, spots.reduce((s, [x, z], i) => s + here[i] * at(x + dx, z + dz), 0) / whole);
    }
    assert.ok(worst < 0.95, `wind ${wind}: repeats with strength ${worst}`);
  }
});
