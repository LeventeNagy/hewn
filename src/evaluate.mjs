// Syntax tree -> checked scene description. Collects as many problems as it can
// in one pass, so an AI can fix them all in one edit.

import { HewnError, suggest } from './parse.mjs';
import { PRIMITIVES, COMBINERS, METHODS, random } from './solid.mjs';
import { SURFACES } from './surfaces.js';

const DEG = Math.PI / 180;

const MATH = {
  sin: [1, (a) => Math.sin(a * DEG)],
  cos: [1, (a) => Math.cos(a * DEG)],
  sqrt: [1, Math.sqrt],
  abs: [1, Math.abs],
  floor: [1, Math.floor],
  min: [2, Math.min],
  max: [2, Math.max],
  mod: [2, (a, b) => a - b * Math.floor(a / b)],
  mix: [3, (a, b, t) => a + (b - a) * t],
  random: [1, (s) => random(Math.round(s * 1000))],
};
export const MATH_NAMES = Object.keys(MATH);

// Block settings: key -> [type, default, min, max]. `undefined` default means required.
const N = (def, min, max) => ['number', def, min, max];
const R = (def, min, max) => ['range', def, min, max];
const V = (def) => ['vec3', def];
const C = (def) => ['color', def];
const K = (def, options) => ['choice', def, options];
export const SETTINGS = {
  budget: { triangles: N(200000, 100, 1e8), draws: N(100, 1, 1e5), download: N(4, 0.01, 1000) },
  camera: { eye: V(undefined), target: V(undefined), fov: N(40, 5, 120), exposure: N(0, -5, 5) },
  sun: { direction: V([0.5, 0.8, 0.4]), color: C(null), strength: N(1, 0, 10) },
  sky: { haze: N(0.25, 0, 1), clouds: N(0.3, 0, 1), stars: N(0, 0, 1), strength: N(1, 0, 10), zenith: C(null), horizon: C(null), ground: C('#4a463c') },
  fog: { density: N(0.002, 0, 1) },
  water: { level: N(0, -1000, 1000), color: C('#1d5a5e'), clarity: N(3, 0.1, 100), waves: N(0.12, 0, 4), wind: ['vec2', [1, 0.4]] },
  light: { at: V(undefined), color: C('#ffd9a0'), power: N(5, 0, 100000), radius: N(8, 0.5, 1000), size: N(0.15, 0.05, 5), halo: N(0, 0, 100) },
  material: {
    color: C(undefined), vary: C(null), surface: K('smooth', Object.keys(SURFACES)), size: N(null, 0.02, 100), relief: N(1, 0, 4), joint: C(null), along: K('y', ['x', 'y', 'z']),
    rough: N(0.8, 0.03, 1), metal: N(0, 0, 1), wet: N(0, 0, 1), dirt: N(0.3, 0, 1), emit: N(0, 0, 1000), grain: V([1, 1, 1]),
    top: C(null), top_from: N(35, 0, 90), top_surface: K('grass', Object.keys(SURFACES)), bands: N(0, 0, 1000),
  },
  scatter: {
    count: N(undefined, 1, 20000), seed: N(1, 0, 1e6), center: ['vec2', [0, 0]], radius: N(null, 0.1, 10000),
    height: R([-1e9, 1e9], -1e9, 1e9), slope: R([0, 90], 0, 90), scale: R([1, 1], 0.001, 1000), spacing: N(1, 0, 1000), sink: N(0.05, -10, 100),
  },
};

const MAX_LIGHTS = 4;
const MAX_AFLOAT = 6;
const MAX_MATERIALS = 32;

const typeOf = (v) =>
  typeof v === 'number' ? 'number' : v?.box ? 'solid' : v?.isMaterial ? 'material' : v?.isColor ? 'color' : Array.isArray(v) ? `vec${v.length}` : 'text';

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export function linearColor(hex) {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
  return [0, 2, 4].map((i) => +toLinear(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(5));
}

/** Fills in what the surface decides: tile size, and the colour that shows in its joints. */
function finishMaterial(m) {
  const s = SURFACES[m.surface];
  return { ...m, size: m.size ?? s.size, joint: m.joint ?? (s.joint ? linearColor(s.joint) : m.color.map((v) => v * 0.3)) };
}

export function evaluate(items) {
  const problems = [];
  const guard = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (!(e instanceof HewnError)) throw e;
      problems.push({ severity: 'error', code: e.code, at: e.at, message: e.message, fix: e.fix });
    }
  };
  const warn = (code, at, message, fix) => problems.push({ severity: 'warning', code, at, message, fix });

  const materials = [];
  const materialByName = new Map();
  const shapes = new Map();
  const scene = { title: 'Untitled', lights: [], places: [], materials, water: null };

  // ----- expressions -----

  function value(e, env) {
    switch (e.k) {
      case 'num': return e.v;
      case 'str': return e.v;
      case 'color': return { isColor: true, rgb: linearColor(e.v) };
      case 'vec': return e.items.map((i) => number(i, env));
      case 'neg': return -number(e.a, env);
      case 'bin': {
        const a = number(e.a, env), b = number(e.b, env);
        if (e.op === '/' && b === 0) throw new HewnError('E105', e.at, 'Division by zero');
        return e.op === '+' ? a + b : e.op === '-' ? a - b : e.op === '*' ? a * b : a / b;
      }
      case 'name': {
        if (env.has(e.v)) return env.get(e.v);
        if (materialByName.has(e.v)) return materialByName.get(e.v);
        throw new HewnError('E101', e.at, `Unknown name "${e.v}"`, suggest(e.v, [...env.keys(), ...materialByName.keys()]));
      }
      case 'call': return call(e, env);
      case 'method': {
        const obj = value(e.obj, env);
        if (typeOf(obj) !== 'solid') throw new HewnError('E102', e.at, `.${e.name}() needs a solid, but this is a ${typeOf(obj)}`);
        const def = METHODS[e.name];
        if (!def) throw new HewnError('E101', e.at, `Unknown method .${e.name}()`, suggest(e.name, Object.keys(METHODS)));
        return { ...def.make(obj, check(e.name, def.params, e, env)), at: e.at };
      }
      case 'for': throw new HewnError('E103', e.at, '"for" is only allowed inside union, blend, cut or intersect');
    }
    throw new HewnError('E103', e.at, 'This is not a value');
  }
  function number(e, env) {
    const v = value(e, env);
    if (typeof v !== 'number') throw new HewnError('E102', e.at, `Expected a number, but this is a ${typeOf(v)}`);
    if (!Number.isFinite(v)) throw new HewnError('E105', e.at, 'This calculation has no finite result');
    return v;
  }
  function inRange(v, p, at, owner) {
    if (v < p.min || v > p.max) throw new HewnError('E104', at, `${owner}: ${p.name} is ${+v.toFixed(4)}, allowed ${p.min}..${p.max}`);
    return v;
  }
  /** Checks arguments of a built-in against its parameter list. */
  function check(name, params, e, env) {
    const usage = `${name}(${params.map((p) => (p.many ? `${p.name}...` : p.def !== undefined ? `${p.name} = ${p.def}` : p.name)).join(', ')})`;
    if (e.named.length) throw new HewnError('E106', e.named[0].at, `${name} takes its values in order, without names`, `Use ${usage}`);
    const got = [];
    for (const a of e.args) {
      if (a.k !== 'for') { got.push([value(a, env), a.at]); continue; }
      if (!params.some((p) => p.many)) throw new HewnError('E103', a.at, `"for" cannot be used in ${name}`);
      const from = Math.round(number(a.from, env)), to = Math.round(number(a.to, env));
      if (to - from > 2000) throw new HewnError('E104', a.at, 'A "for" may run at most 2000 times');
      for (let i = from; i <= to; i++) got.push([value(a.body, new Map(env).set(a.v, i)), a.body.at]);
    }
    const out = [];
    params.forEach((p, i) => {
      if (p.many) {
        const rest = got.slice(i);
        if (!rest.length) throw new HewnError('E106', e.at, `${name} needs at least one more solid`, `Use ${usage}`);
        for (const [v, at] of rest) {
          if (typeOf(v) !== 'solid') throw new HewnError('E102', at, `${name}: expected a solid, but this is a ${typeOf(v)}`);
          out.push(v);
        }
        return;
      }
      if (i >= got.length) {
        if (p.def === undefined) throw new HewnError('E106', e.at, `${name}: missing ${p.name}`, `Use ${usage}`);
        out.push(p.def);
        return;
      }
      const [v, at] = got[i];
      if (typeOf(v) !== p.type) throw new HewnError('E102', at, `${name}: ${p.name} must be a ${p.type}, but this is a ${typeOf(v)}`, `Use ${usage}`);
      out.push(p.type === 'number' ? inRange(v, p, at, name) : v);
    });
    if (!params.some((p) => p.many) && got.length > params.length) throw new HewnError('E106', e.at, `${name}: too many values`, `Use ${usage}`);
    return out;
  }
  let depth = 0;
  function call(e, env) {
    const def = PRIMITIVES[e.fn] ?? COMBINERS[e.fn];
    if (def) return { ...def.make(check(e.fn, def.params, e, env)), at: e.at };
    if (MATH[e.fn]) {
      const [n, fn] = MATH[e.fn];
      if (e.args.length !== n) throw new HewnError('E106', e.at, `${e.fn} takes ${n} value${n > 1 ? 's' : ''}`);
      return fn(...e.args.map((a) => number(a, env)));
    }
    if (shapes.has(e.fn)) return instantiate(e, env).tree;
    throw new HewnError('E101', e.at, `Unknown function "${e.fn}"`, suggest(e.fn, [...Object.keys(PRIMITIVES), ...Object.keys(COMBINERS), ...Object.keys(MATH), ...shapes.keys()]));
  }
  function instantiate(e, env) {
    const s = shapes.get(e.fn);
    if (!s) throw new HewnError('E101', e.at, `Unknown shape "${e.fn}"`, suggest(e.fn, shapes.keys()));
    if (e.args.length) throw new HewnError('E106', e.args[0].at, `Values for shape "${e.fn}" need names`, `Use ${e.fn}(${s.params.map((p) => `${p.name} = ...`).join(', ')})`);
    if (depth > 20) throw new HewnError('E107', e.at, `Shape "${e.fn}" uses itself`);
    const inner = new Map();
    const args = {};
    for (const n of e.named) {
      if (!s.params.some((p) => p.name === n.name)) throw new HewnError('E101', n.at, `Shape "${e.fn}" has no parameter "${n.name}"`, suggest(n.name, s.params.map((p) => p.name)));
    }
    for (const p of s.params) {
      const given = e.named.find((n) => n.name === p.name);
      const range = { name: p.name, min: number(p.lo, inner), max: number(p.hi, inner) };
      const v = inRange(number(given?.value ?? p.def, given ? env : inner), range, given?.at ?? p.at, `shape ${e.fn}`);
      inner.set(p.name, v);
      args[p.name] = v;
    }
    depth++;
    try {
      for (const l of s.lets) {
        if (inner.has(l.name)) throw new HewnError('E108', l.at, `"${l.name}" is already defined`, 'Names cannot be reused; pick a new one.');
        inner.set(l.name, value(l.value, inner));
      }
      const tree = value(s.ret, inner);
      if (typeOf(tree) !== 'solid') throw new HewnError('E102', s.ret.at, `Shape "${e.fn}" must return a solid, but this is a ${typeOf(tree)}`);
      const size = Math.max(tree.box[3] - tree.box[0], tree.box[4] - tree.box[1], tree.box[5] - tree.box[2]);
      const detail = s.detail ? inRange(number(s.detail, inner), { name: 'detail', min: size / 600, max: size / 4 }, s.detail.at, `shape ${e.fn}`) : size / 70;
      return { name: e.fn, key: `${e.fn}(${JSON.stringify(args)})`, tree, detail, at: s.at };
    } finally {
      depth--;
    }
  }

  // ----- settings blocks -----

  function settings(kind, props, at) {
    const schema = SETTINGS[kind];
    const out = {};
    for (const [k, [type, def]] of Object.entries(schema)) out[k] = type === 'color' && def ? linearColor(def) : def;
    for (const { key, value: e, at: kat } of props) {
      guard(() => {
        const spec = schema[key];
        if (!spec) throw new HewnError('E101', kat, `${kind} has no setting "${key}"`, suggest(key, Object.keys(schema)));
        const [type, , min, max] = spec;
        const p = { name: key, min, max };
        const env = new Map();
        if (type === 'range') {
          const a = number(e.k === 'range' ? e.a : e, env), b = number(e.k === 'range' ? e.b : e, env);
          if (a > b) throw new HewnError('E104', e.at, `${kind}: ${key} runs backwards`);
          out[key] = [inRange(a, p, e.at, kind), inRange(b, p, e.at, kind)];
          return;
        }
        if (type === 'choice') {
          if (e.k !== 'name' || !min.includes(e.v)) throw new HewnError('E101', e.at, `${kind}: ${key} must be one of its known names`, suggest(String(e.v), min));
          out[key] = e.v;
          return;
        }
        if (e.k === 'range') throw new HewnError('E102', e.at, `${kind}: ${key} takes one value, not a range`);
        const v = value(e, env);
        if (typeOf(v) !== type) throw new HewnError('E102', e.at, `${kind}: ${key} must be a ${type}, but this is a ${typeOf(v)}`);
        out[key] = type === 'color' ? v.rgb : type === 'number' ? inRange(v, p, e.at, kind) : v;
      });
    }
    for (const k of Object.keys(schema)) {
      if (out[k] === undefined && !props.some((p) => p.key === k)) guard(() => { throw new HewnError('E106', at, `${kind} needs "${k}"`); });
    }
    return out;
  }

  // ----- items -----

  for (const it of items) {
    if (it.k === 'material') {
      if (materialByName.has(it.name)) guard(() => { throw new HewnError('E108', it.at, `Material "${it.name}" is already defined`); });
      const m = { isMaterial: true, name: it.name, index: materials.length, at: it.at, ...finishMaterial(settings('material', it.props, it.at)) };
      materials.push(m);
      materialByName.set(it.name, m);
    }
    if (it.k === 'shape') {
      if (shapes.has(it.name) || PRIMITIVES[it.name] || COMBINERS[it.name] || MATH[it.name]) guard(() => { throw new HewnError('E108', it.at, `"${it.name}" is already defined`); });
      shapes.set(it.name, it);
    }
  }
  if (materials.length > MAX_MATERIALS) guard(() => { throw new HewnError('E109', materials[MAX_MATERIALS].at, `At most ${MAX_MATERIALS} materials`); });

  const used = new Set();
  for (const it of items) {
    if (it.k === 'scene') scene.title = it.title;
    else if (it.k === 'block') {
      const s = settings(it.name, it.props, it.at);
      if (it.name === 'light') {
        scene.lights.push(s);
        if (scene.lights.length > MAX_LIGHTS) guard(() => { throw new HewnError('E109', it.at, `At most ${MAX_LIGHTS} lights, to stay fast on weak GPUs`, 'Use materials with emit for small glowing things.'); });
      } else {
        scene[it.name] = s;
        scene[it.name].sourceAt = it.at;
      }
    } else if (it.k === 'place' || it.k === 'scatter') {
      used.add(it.shape.fn);
      guard(() => {
        const env = new Map();
        const shape = instantiate(it.shape, env);
        if (it.on && !shapes.has(it.on.v)) throw new HewnError('E101', it.on.at, `Unknown shape "${it.on.v}"`, suggest(it.on.v, shapes.keys()));
        const base = { kind: it.k, shape, on: it.on?.v, at: it.at };
        if (it.k === 'scatter') return scene.places.push({ ...base, ...settings('scatter', it.props, it.at) });
        const pos = it.pos ? value(it.pos, env) : it.on || it.afloat ? [0, 0] : [0, 0, 0];
        if (it.afloat && !items.some((i) => i.k === 'block' && i.name === 'water')) throw new HewnError('E106', it.at, '"afloat" needs water', 'Add: water { }');
        const flat = it.on || it.afloat, want = flat ? 2 : 3;
        if (!Array.isArray(pos) || pos.length !== want) {
          throw new HewnError('E102', it.pos.at, flat ? 'With "on" or "afloat", "at" takes (x, z); the height is found for you' : '"at" takes (x, y, z)');
        }
        scene.places.push({
          ...base, pos, turn: it.turn ? number(it.turn, env) : 0, floating: !!it.floating, afloat: !!it.afloat,
          density: it.density ? inRange(number(it.density, env), { name: 'density', min: 0.02, max: 0.95 }, it.density.at, 'place') : 0.4,
          scale: it.scale ? inRange(number(it.scale, env), { name: 'scale', min: 0.001, max: 1000 }, it.scale.at, 'place') : 1,
          sink: it.sink ? number(it.sink, env) : 0,
        });
      });
    }
  }
  const floats = scene.places.filter((p) => p.afloat);
  if (floats.length > MAX_AFLOAT) guard(() => { throw new HewnError('E109', floats[MAX_AFLOAT].at, `At most ${MAX_AFLOAT} things may be afloat`); });
  if (!scene.camera) guard(() => { throw new HewnError('E106', 0, 'The scene has no camera', 'Add: camera { eye (8, 5, 10) target (0, 1, 0) }'); });
  if (!scene.places.length && !problems.length) guard(() => { throw new HewnError('E106', 0, 'The scene places nothing', 'Add: place <shape> at (0, 0, 0)'); });
  for (const [name, s] of shapes) {
    if (used.has(name)) continue;
    const src = JSON.stringify(items.filter((i) => i.k === 'shape'), (k, v) => (k === 'at' ? undefined : v));
    if (!src.includes(`"fn":"${name}"`)) warn('W101', s.at, `Shape "${name}" is never used`);
  }
  for (const b of ['budget', 'sun', 'sky', 'fog']) scene[b] ??= settings(b, [], 0);
  return { scene, problems };
}
