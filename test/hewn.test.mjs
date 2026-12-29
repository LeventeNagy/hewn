import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { compile } from '../src/compile.mjs';
import { compileSolid } from '../src/solid.mjs';
import { extract, pieces, simplify, triangleMaterials } from '../src/mesh.mjs';
import { parse } from '../src/parse.mjs';
import { evaluate } from '../src/evaluate.mjs';

const cacheDir = mkdtempSync(join(tmpdir(), 'hewn-test-'));
after(() => rmSync(cacheDir, { recursive: true, force: true }));

const HEAD = 'camera { eye (6, 4, 6) target (0, 1, 0) }\nmaterial m { color #888 }\n';
const run = (body) => compile(HEAD + body, { cacheDir });
const codes = (r) => r.problems.map((p) => p.code);
function solidOf(expression, detail) {
  const { scene, problems } = evaluate(parse(`${HEAD}shape s() { detail ${detail} return ${expression} }\nplace s at (0, 0, 0)`));
  assert.deepEqual(problems, []);
  return scene.places[0].shape;
}
function meshOf(expression, detail, k = 0.12) {
  const s = solidOf(expression, detail);
  const f = compileSolid(s.tree);
  const raw = extract(f.dist, s.tree.box, s.detail);
  const mats = triangleMaterials(raw, f.material);
  return { f, raw, mesh: simplify({ ...raw, mats }, { dist: f.dist, tolerance: detail * k, maxEdge: 100 }) };
}
const volume = (m) => pieces(m).reduce((s, p) => s + p.volume, 0);
/** Every edge must be used by exactly two triangles, in opposite directions. */
function openEdges({ tri }) {
  const seen = new Map();
  for (let t = 0; t < tri.length; t += 3) for (let i = 0; i < 3; i++) {
    const a = tri[t + i], b = tri[t + ((i + 1) % 3)];
    seen.set(`${a},${b}`, (seen.get(`${a},${b}`) ?? 0) + 1);
  }
  return [...seen].filter(([k, n]) => seen.get(k.split(',').reverse().join(',')) !== n).length;
}
const near = (a, b, part) => assert.ok(Math.abs(a - b) <= Math.abs(b) * part, `${a} is not within ${part * 100}% of ${b}`);

test('volumes match the formulas, before and after simplifying', () => {
  for (const [e, detail, want] of [
    ['box(2, 1, 3)', 0.1, 6],
    ['sphere(1)', 0.08, (4 / 3) * Math.PI],
    ['cylinder(1, 2)', 0.08, 2 * Math.PI],
    ['cone(1, 0.5, 2)', 0.08, (Math.PI * 2 * (1 + 0.5 + 0.25)) / 3],
    ['torus(1, 0.3)', 0.05, 2 * Math.PI ** 2 * 0.09],
    ['prism(6, 1, 1)', 0.06, 1.5 * Math.sqrt(3)],
    ['gable(2, 1, 3)', 0.08, 3],
    ['cut(box(2, 2, 2), box(1, 3, 1).move(0, -0.5, 0))', 0.08, 6],
    ['box(1, 1, 1).rotate_y(30).move(3, 0, 0).mirror_x()', 0.05, 2],
  ]) {
    const { raw, mesh } = meshOf(e, detail);
    near(volume(raw), want, 0.02);
    near(volume(mesh), want, 0.02);
    assert.equal(openEdges(raw), 0, `${e} has holes`);
    assert.equal(openEdges(mesh), 0, `${e} has holes after simplifying`);
  }
});

test('a plain box ends up with very few triangles', () => {
  assert.ok(meshOf('box(2, 1, 3)', 0.1).mesh.tri.length / 3 <= 40);
});

test('simplified triangles stay close to the exact solid at random points', () => {
  const detail = 0.08;
  const { f, raw, mesh } = meshOf('blend(0.3, sphere(1), box(0.8, 2.4, 0.8, 0.1)).roughen(0.1, 0.6, 3)', detail);
  assert.ok(mesh.tri.length < raw.tri.length * 0.5);
  let worst = 0, seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < mesh.tri.length; t += 3) for (let n = 0; n < 6; n++) {
    let u = rnd(), v = rnd();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const p = [0, 1, 2].map((j) => mesh.pos[mesh.tri[t] * 3 + j] * (1 - u - v) + mesh.pos[mesh.tri[t + 1] * 3 + j] * u + mesh.pos[mesh.tri[t + 2] * 3 + j] * v);
    worst = Math.max(worst, Math.abs(f.dist(...p)));
  }
  assert.ok(worst < detail * 0.4, `strays ${worst}`);
});

test('paint: the innermost wins, and holes keep the paint of what they cut', () => {
  const src = 'camera { eye (1,1,1) target (0,0,0) } material a { color #f00 } material b { color #0f0 }';
  const mat = (e, ...p) => compileSolid(evaluate(parse(`${src} shape s() { return ${e} } place s at (0,0,0)`)).scene.places[0].shape.tree).material(...p);
  assert.equal(mat('union(box(1,1,1).paint(b), box(1,1,1).move(3,0,0)).paint(a)', 0, 0.5, 0), 1);
  assert.equal(mat('union(box(1,1,1).paint(b), box(1,1,1).move(3,0,0)).paint(a)', 3, 0.5, 0), 0);
  assert.equal(mat('cut(box(2,1,2).paint(a), box(1,3,1).move(0,-1,0))', 0.51, 0.5, 0), 0);
  assert.equal(mat('cut(box(2,1,2).paint(a), box(1,3,1).move(0,-1,0).paint(b))', 0.51, 0.5, 0), 1);
});

test('mistakes are reported with a code, a place and a way to fix them', async () => {
  const cases = [
    ['shape s() { return spere(1) } place s at (0,0,0)', 'E101', /sphere/],
    ['shape s() { return box(1, 1) } place s at (0,0,0)', 'E106', /box\(width, height, depth/],
    ['shape s() { return sphere(-1) } place s at (0,0,0)', 'E104'],
    ['shape s(h: 1..3 = 2) { return sphere(h) } place s(h = 9) at (0,0,0)', 'E104'],
    ['shape s() { return sphere(1).paint(2) } place s at (0,0,0)', 'E102'],
    ['shape s() { return s() } place s at (0,0,0)', 'E107'],
    ['shape s() { return sphere(1 / 0) } place s at (0,0,0)', 'E105'],
    ['shape s() { let a = 1 }', 'E004'],
    ['shape s() { return sphere(1) } place s on t at (0,0)', 'E101'],
    ['plce s', 'E003', /place/],
    ['material q { color #888 surface brik }', 'E101', /brick/],
    ['shape s() { return sphere(1) } place s at (0,0) afloat', 'E106', /water/],
    ['shape s() { return sphere(1) } place s at (0,0,0) @', 'E001'],
    ['budget { triangles 100 } shape s() { return sphere(1).paint(m) } place s at (0,0,0)', 'E301', /detail/],
  ];
  for (const [src, code, fix] of cases) {
    const r = await run(src);
    assert.equal(r.ok, false, src);
    const p = r.problems.find((q) => q.code === code);
    assert.ok(p, `${src}: wanted ${code}, got ${codes(r)}`);
    assert.ok(p.line >= 1 && p.column >= 1);
    if (fix) assert.match(p.fix, fix);
  }
});

test('layout mistakes are warned about', async () => {
  const ball = 'shape s() { return sphere(1).paint(m) }\n';
  assert.deepEqual(codes(await run(`${ball}place s at (0, 5, 0)`)), ['W205']);
  assert.deepEqual(codes(await run(`${ball}place s at (0, 5, 0) floating`)), []);
  assert.deepEqual(codes(await run('shape s() { return union(sphere(1), sphere(1).move(4, 0, 0)).paint(m) }\nplace s at (0, 0, 0)')), ['W202']);
  const wall = (w) => run(`shape s() { detail 0.2 return union(box(4, 1, 4), box(${w}, 3, 1)).paint(m) }\nplace s at (0, 0, 0)`);
  // A thin part gets the detail it needs by itself, and must really be there in full height...
  const thin = await wall(0.05);
  assert.deepEqual(codes(thin), []);
  near(thin.data.bounds[4], 3, 0.01);
  // ...up to a limit, and past that there is a warning.
  assert.ok(codes(await wall(0.004)).includes('W201'));
  assert.deepEqual(codes(await run('shape s() { return sphere(1) }\nplace s at (0, 0, 0)')), ['W203']);
});

test('"on" drops a shape onto the surface below it', async () => {
  const r = await run('shape slab() { return box(6, 1, 6).paint(m) }\nshape s() { return sphere(0.5).paint(m) }\nplace slab at (0, 0, 0)\nplace s on slab at (1, 1)');
  assert.deepEqual(codes(r), []);
  near(r.data.geometries[1].instances[1], 1, 0.01);
});

test('the demo scene compiles cleanly and gives the same bytes every time', async () => {
  const src = readFileSync(new URL('../scenes/lighthouse.hewn', import.meta.url), 'utf8');
  const dir = new URL('../.hewn-cache', import.meta.url);
  const { fileURLToPath } = await import('node:url');
  const a = await compile(src, { cacheDir: fileURLToPath(dir) });
  assert.deepEqual(a.problems, []);
  const b = await compile(src, { cacheDir: fileURLToPath(dir) });
  assert.ok(a.blob.equals(b.blob));
});

test('the guide is up to date and its example compiles without warnings', async () => {
  const { reference } = await import('../src/reference.mjs');
  const guide = readFileSync(new URL('../GUIDE.md', import.meta.url), 'utf8').replaceAll('\r', '');
  assert.ok(guide.includes(reference().trim()), 'run: node hewn.mjs reference, and paste it into GUIDE.md');
  const r = await compile(/```hewn\n([\s\S]*?)```/.exec(guide)[1], { cacheDir });
  assert.deepEqual(r.problems, []);
});
