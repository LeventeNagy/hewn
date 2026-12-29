// Solids: the values shapes are made of.
//
// A solid is a small tree. It has no triangles; it can only answer "how far is
// this point from my surface?". `compileSolid` turns a tree into a plain
// JavaScript function for that question, with every constant folded in.
//
// Tree node: { k, ..., box: [x0,y0,z0,x1,y1,z1], thin, at }
//   box   always contains the solid
//   thin  smallest thickness of any part, used to warn about parts that vanish

import { HewnError } from './parse.mjs';

// ---------- noise ----------

function hash3(x, y, z, seed) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

function noise(x, y, z, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let fx = x - ix, fy = y - iy, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash3(ix, iy, iz, seed), b = hash3(ix + 1, iy, iz, seed);
  const c = hash3(ix, iy + 1, iz, seed), d = hash3(ix + 1, iy + 1, iz, seed);
  const e = hash3(ix, iy, iz + 1, seed), f = hash3(ix + 1, iy, iz + 1, seed);
  const g = hash3(ix, iy + 1, iz + 1, seed), h = hash3(ix + 1, iy + 1, iz + 1, seed);
  const ab = a + (b - a) * fx, cd = c + (d - c) * fx, ef = e + (f - e) * fx, gh = g + (h - g) * fx;
  const lo = ab + (cd - ab) * fy, hi = ef + (gh - ef) * fy;
  return lo + (hi - lo) * fz;
}

const fbm = (x, z, seed) =>
  (noise(x, 0.5, z, seed) * 8 + noise(x * 2.1, 1.5, z * 2.1, seed) * 4 + noise(x * 4.3, 2.5, z * 4.3, seed) * 2 + noise(x * 8.7, 3.5, z * 8.7, seed)) / 15;

export const random = (seed, i = 0) => hash3(seed | 0, i | 0, 17, 91);

// ---------- distance functions, all resting on y = 0 ----------

const H = {
  noise,
  box(x, y, z, a, b, c, r) {
    const qx = Math.abs(x) - a + r, qy = Math.abs(y - b) - b + r, qz = Math.abs(z) - c + r;
    const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
    return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(qx, qy, qz), 0) - r;
  },
  cylinder(x, y, z, R, b, r) {
    const qx = Math.sqrt(x * x + z * z) - R + r, qy = Math.abs(y - b) - b + r;
    const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0;
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
  },
  cone(x, y0, z, r1, r2, h) {
    const q = Math.sqrt(x * x + z * z), y = y0 - h;
    const ax = q - Math.min(q, y < 0 ? r1 : r2), ay = Math.abs(y) - h;
    const kx = r2 - r1, ky = 2 * h;
    let t = ((r2 - q) * kx + (h - y) * ky) / (kx * kx + ky * ky);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const bx = q - r2 + kx * t, by = y - h + ky * t;
    return (bx < 0 && ay < 0 ? -1 : 1) * Math.sqrt(Math.min(ax * ax + ay * ay, bx * bx + by * by));
  },
  capsule(x, y, z, r, h) {
    const t = y < r ? r : y > h - r ? h - r : y;
    return Math.sqrt(x * x + (y - t) * (y - t) + z * z) - r;
  },
  torus(x, y, z, R, r) {
    const q = Math.sqrt(x * x + z * z) - R;
    return Math.sqrt(q * q + (y - r) * (y - r)) - r;
  },
  prism(x, y, z, n, r, h) {
    const step = (2 * Math.PI) / n;
    let a = Math.atan2(z, x);
    a -= step * Math.round(a / step);
    const q = Math.sqrt(x * x + z * z);
    const inr = r * Math.cos(step / 2), half = r * Math.sin(step / 2);
    const dx = q * Math.cos(a) - inr, s = Math.abs(q * Math.sin(a)) - half;
    const flat = dx > 0 && s > 0 ? Math.sqrt(dx * dx + s * s) : dx;
    const dy = Math.abs(y - h) - h;
    const ox = flat > 0 ? flat : 0, oy = dy > 0 ? dy : 0;
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(flat, dy), 0);
  },
  gable(x, y, z, a, h, c, nx, ny) {
    return Math.max((Math.abs(x) - a) * nx + y * ny, -y, Math.abs(z) - c);
  },
  island(x, y, z, R, h, rough, seed, base, k) {
    const u = x / R, v = z / R;
    const r = Math.sqrt(u * u + v * v) + (fbm(u * 2.2 + 9, v * 2.2 + 4, seed) - 0.5) * 0.7 * rough;
    let t = (1 - r) / 0.75;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    t = t * t * (3 - 2 * t);
    const lift = 1 + (fbm(u * 5, v * 5, seed + 7) - 0.5) * 1.3 * rough;
    const top = -base * 1.2 + (h + base * 1.2) * t * lift;
    return Math.max((y - top) * k, -(y + base));
  },
  ground(x, y, z, a, h, rough, seed, base, k) {
    const s = 6 / a;
    const top = h * (noise(x * s * 0.5 + 40, 0.5, z * s * 0.5 + 40, seed) * (1 - rough * 0.5) + fbm(x * s, z * s, seed + 3) * rough * 0.5);
    return Math.max((y - top) * k, -(y + base), Math.abs(x) - a, Math.abs(z) - a);
  },
};

// ---------- building trees ----------

const cuboid = (a, h, c) => [-a, 0, -c, a, h, c];
const DEG = Math.PI / 180;

const num = (name, min, max, def) => ({ name, type: 'number', min, max, def });
const solid = (name) => ({ name, type: 'solid' });
const many = (name) => ({ name, type: 'solid', many: true });
const BIG = 10000;
const TINY = 0.001;

/** Primitives: name -> parameters, one-line help, and builder. Also the source of the reference table. */
export const PRIMITIVES = {
  sphere: { params: [num('radius', TINY, BIG)], help: 'Ball.', make: ([r]) => ({ args: [r], box: cuboid(r, 2 * r, r), thin: 2 * r }) },
  box: {
    params: [num('width', TINY, BIG), num('height', TINY, BIG), num('depth', TINY, BIG), num('round', 0, BIG, 0)],
    help: 'Block: width is x, height is y, depth is z.',
    make: ([w, h, d, r]) => ({ args: [w / 2, h / 2, d / 2, Math.min(r, Math.min(w, h, d) / 2)], box: cuboid(w / 2, h, d / 2), thin: Math.min(w, h, d) }),
  },
  cylinder: {
    params: [num('radius', TINY, BIG), num('height', TINY, BIG), num('round', 0, BIG, 0)],
    help: 'Upright cylinder.',
    make: ([r, h, e]) => ({ args: [r, h / 2, Math.min(e, r, h / 2)], box: cuboid(r, h, r), thin: Math.min(2 * r, h) }),
  },
  cone: {
    params: [num('bottom', 0, BIG), num('top', 0, BIG), num('height', TINY, BIG)],
    help: 'Cone or tapered column. bottom and top are radii; use 0 for a point.',
    make: ([a, b, h]) => ({ args: [a, b, h / 2], box: cuboid(Math.max(a, b), h, Math.max(a, b)), thin: Math.min(2 * Math.max(a, b), h) }),
  },
  capsule: {
    params: [num('radius', TINY, BIG), num('height', TINY, BIG)],
    help: 'Upright pill. height is the total height.',
    make: ([r, h]) => ({ args: [r, Math.max(h, 2 * r)], box: cuboid(r, Math.max(h, 2 * r), r), thin: 2 * r }),
  },
  torus: {
    params: [num('ring', TINY, BIG), num('tube', TINY, BIG)],
    help: 'Ring lying flat. ring is the radius to the middle of the tube.',
    make: ([R, r]) => ({ args: [R, r], box: cuboid(R + r, 2 * r, R + r), thin: 2 * r }),
  },
  prism: {
    params: [num('sides', 3, 64), num('radius', TINY, BIG), num('height', TINY, BIG)],
    help: 'Upright column with a regular polygon outline; radius reaches the corners.',
    make: ([n, r, h]) => ({ args: [Math.round(n), r, h / 2], box: cuboid(r, h, r), thin: Math.min(r, h) }),
  },
  gable: {
    params: [num('width', TINY, BIG), num('height', TINY, BIG), num('depth', TINY, BIG)],
    help: 'Pitched roof: a triangle across x, extended along z.',
    make: ([w, h, d]) => {
      const l = Math.hypot(h, w / 2);
      return { args: [w / 2, h, d / 2, h / l, w / 2 / l], box: cuboid(w / 2, h, d / 2), thin: Math.min(w, h, d) };
    },
  },
  island: {
    params: [num('radius', 1, BIG), num('height', 0.1, BIG), num('rough', 0, 1, 0.5), num('seed', 0, 1e6, 1)],
    help: 'Natural hill that falls below y = 0 at its edge. y = 0 is sea level.',
    make: ([R, h, rough, seed]) => {
      const base = Math.max(1, h * 0.4);
      const slope = ((h + base * 1.2) / R) * (2 + 2.5 * rough);
      const e = R * (1 + 0.35 * rough);
      return { args: [R, h, rough, Math.round(seed), base, 1 / Math.hypot(1, slope)], box: [-e, -base, -e, e, h * (1 + 0.65 * rough), e], thin: Math.min(R, h) };
    },
  },
  ground: {
    params: [num('size', 1, BIG), num('height', 0, BIG), num('rough', 0, 1, 0.5), num('seed', 0, 1e6, 1)],
    help: 'Square of rolling land, size wide, with hills up to height.',
    make: ([s, h, rough, seed]) => {
      const base = Math.max(0.5, s * 0.02);
      const slope = (h * 6 * (1 + rough)) / (s / 2);
      return { args: [s / 2, h, rough, Math.round(seed), base, 1 / Math.hypot(1, slope)], box: [-s / 2, -base, -s / 2, s / 2, h, s / 2], thin: base };
    },
  },
};

const merge = (list) => {
  const b = list[0].box.slice();
  for (const n of list) for (let i = 0; i < 3; i++) {
    b[i] = Math.min(b[i], n.box[i]);
    b[i + 3] = Math.max(b[i + 3], n.box[i + 3]);
  }
  return b;
};
const grow = (b, r) => [b[0] - r, b[1] - r, b[2] - r, b[3] + r, b[4] + r, b[5] + r];
const thinnest = (list) => Math.min(...list.map((n) => n.thin));

function rotated(axis) {
  return (a, [deg]) => {
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    const [u, v] = { x: [1, 2], y: [2, 0], z: [0, 1] }[axis];
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 8; i++) {
      const p = [a.box[i & 1 ? 3 : 0], a.box[i & 2 ? 4 : 1], a.box[i & 4 ? 5 : 2]];
      const q = p.slice();
      q[u] = p[u] * c - p[v] * s;
      q[v] = p[u] * s + p[v] * c;
      for (let j = 0; j < 3; j++) {
        box[j] = Math.min(box[j], q[j]);
        box[j + 3] = Math.max(box[j + 3], q[j]);
      }
    }
    return { k: 'rotate', a, axis, deg, u, v, c, s, box, thin: a.thin };
  };
}
const move = (a, x, y, z) => ({
  k: 'move', a, x, y, z, thin: a.thin,
  box: [a.box[0] + x, a.box[1] + y, a.box[2] + z, a.box[3] + x, a.box[4] + y, a.box[5] + z],
});

/** Ways to combine solids: union(a, b, ...) and friends. */
export const COMBINERS = {
  union: { params: [many('parts')], help: 'Everything together.', make: (list) => (list.length === 1 ? list[0] : { k: 'union', list, box: merge(list), thin: thinnest(list) }) },
  cut: {
    params: [solid('base'), many('holes')],
    help: 'base with the others removed. Cut faces keep the paint of base unless the hole is painted.',
    make: ([a, ...list]) => ({ k: 'cut', a, list, box: a.box, thin: a.thin }),
  },
  intersect: {
    params: [solid('a'), many('others')],
    help: 'Only where all of them overlap.',
    make: (list) => {
      const box = list[0].box.slice();
      for (const n of list) for (let i = 0; i < 3; i++) {
        box[i] = Math.max(box[i], n.box[i]);
        box[i + 3] = Math.min(box[i + 3], n.box[i + 3]);
      }
      return { k: 'intersect', list, box, thin: thinnest(list) };
    },
  },
  blend: {
    params: [num('radius', TINY, BIG), many('parts')],
    help: 'Like union, but parts melt into each other over radius.',
    make: ([r, ...list]) => ({ k: 'blend', r, list, box: grow(merge(list), r * 0.25), thin: thinnest(list) }),
  },
};

/** Methods on a solid: s.move(1, 0, 0).paint(stone). */
export const METHODS = {
  move: { params: [num('x', -BIG, BIG), num('y', -BIG, BIG), num('z', -BIG, BIG)], help: 'Shift.', make: (a, [x, y, z]) => move(a, x, y, z) },
  rotate_x: { params: [num('degrees', -BIG, BIG)], help: 'Turn around the x axis through the origin.', make: rotated('x') },
  rotate_y: { params: [num('degrees', -BIG, BIG)], help: 'Turn around the vertical axis through the origin.', make: rotated('y') },
  rotate_z: { params: [num('degrees', -BIG, BIG)], help: 'Turn around the z axis through the origin.', make: rotated('z') },
  scale: { params: [num('factor', TINY, BIG)], help: 'Resize evenly from the origin.', make: (a, [s]) => ({ k: 'stretch', a, s: [s, s, s], box: a.box.map((v) => v * s), thin: a.thin * s }) },
  stretch: {
    params: [num('x', TINY, BIG), num('y', TINY, BIG), num('z', TINY, BIG)],
    help: 'Resize each axis separately from the origin.',
    make: (a, s) => ({ k: 'stretch', a, s, box: a.box.map((v, i) => v * s[i % 3]), thin: a.thin * Math.min(...s) }),
  },
  center: {
    params: [],
    help: 'Put the middle at the origin. Use before rotating around the middle.',
    make: (a) => move(a, -(a.box[0] + a.box[3]) / 2, -(a.box[1] + a.box[4]) / 2, -(a.box[2] + a.box[5]) / 2),
  },
  on: {
    params: [solid('other')],
    help: 'Lift or lower so this rests on the top of other. x and z do not change.',
    make: (a, [o]) => move(a, 0, o.box[4] - a.box[1] - 0.01, 0),
  },
  mirror_x: {
    params: [], help: 'Keep the x > 0 side and copy it to x < 0.',
    make: (a) => { const e = Math.max(0, a.box[3]); return { k: 'mirror', axis: 0, a, box: [-e, a.box[1], a.box[2], e, a.box[4], a.box[5]], thin: a.thin }; },
  },
  mirror_z: {
    params: [], help: 'Keep the z > 0 side and copy it to z < 0.',
    make: (a) => { const e = Math.max(0, a.box[5]); return { k: 'mirror', axis: 2, a, box: [a.box[0], a.box[1], -e, a.box[3], a.box[4], e], thin: a.thin }; },
  },
  inflate: { params: [num('by', TINY, BIG)], help: 'Grow outwards; corners become round.', make: (a, [r]) => ({ k: 'inflate', a, r, box: grow(a.box, r), thin: a.thin + 2 * r }) },
  shell: { params: [num('wall', TINY, BIG)], help: 'Hollow out, leaving a wall this thick.', make: (a, [t]) => ({ k: 'shell', a, t, box: a.box, thin: Math.min(a.thin, t) }) },
  roughen: {
    params: [num('amount', TINY, BIG), num('size', TINY, BIG), num('seed', 0, 1e6, 1)],
    help: 'Natural bumps: amount high, size apart. Good for rocks and bark.',
    make: (a, [m, size, seed]) => ({ k: 'roughen', a, m, size, seed: Math.round(seed), box: grow(a.box, m / 2), thin: a.thin }),
  },
  paint: { params: [{ name: 'material', type: 'material' }], help: 'Set the material of every part that has none yet.', make: (a, [m]) => ({ k: 'paint', a, m: m.index, box: a.box, thin: a.thin }) },
};

for (const [k, d] of Object.entries(PRIMITIVES)) {
  const inner = d.make;
  d.make = (args) => ({ k, ...inner(args) });
}

/**
 * The parts of a solid that are merely side by side. Each gets its own triangles, so a
 * thin bar on a wall is built exactly, instead of being melted into the wall.
 */
export function splitParts(n) {
  const each = (make) => splitParts(n.a).map((p) => ({ ...make(p), at: p.at ?? n.at }));
  switch (n.k) {
    case 'union': return n.list.flatMap(splitParts);
    case 'move': return each((p) => move(p, n.x, n.y, n.z));
    case 'rotate': return each((p) => rotated(n.axis)(p, [n.deg]));
    case 'stretch': return each((p) => METHODS.stretch.make(p, n.s));
    case 'mirror': return each((p) => (n.axis ? METHODS.mirror_z : METHODS.mirror_x).make(p));
    case 'paint': return each((p) => ({ k: 'paint', a: p, m: n.m, box: p.box, thin: p.thin }));
    default: return [n];
  }
}

// ---------- tree -> function ----------

const n2s = (n) => {
  const s = String(+n.toPrecision(10));
  return n < 0 ? `(${s})` : s;
};

function emit(node, x, y, z, st) {
  const { out } = st;
  const v = (p) => p + st.id++;
  const point = (a, b, c) => {
    const n = [v('x'), v('y'), v('z')];
    out.push(`const ${n[0]}=${a},${n[1]}=${b},${n[2]}=${c};`);
    return n;
  };
  if (PRIMITIVES[node.k]) {
    const d = v('d');
    if (node.k === 'sphere') out.push(`const ${d}=Math.sqrt(${x}*${x}+(${y}-${n2s(node.args[0])})**2+${z}*${z})-${n2s(node.args[0])};`);
    else out.push(`const ${d}=H.${node.k}(${x},${y},${z},${node.args.map(n2s).join(',')});`);
    return [d, '-1'];
  }
  switch (node.k) {
    case 'move':
      return emit(node.a, ...point(`${x}-${n2s(node.x)}`, `${y}-${n2s(node.y)}`, `${z}-${n2s(node.z)}`), st);
    case 'rotate': {
      const p = [x, y, z], q = [x, y, z];
      q[node.u] = `${p[node.u]}*${n2s(node.c)}+${p[node.v]}*${n2s(node.s)}`;
      q[node.v] = `${p[node.v]}*${n2s(node.c)}-${p[node.u]}*${n2s(node.s)}`;
      return emit(node.a, ...point(...q), st);
    }
    case 'stretch': {
      const [d, m] = emit(node.a, ...point(`${x}/${n2s(node.s[0])}`, `${y}/${n2s(node.s[1])}`, `${z}/${n2s(node.s[2])}`), st);
      const r = v('d');
      out.push(`const ${r}=${d}*${n2s(Math.min(...node.s))};`);
      return [r, m];
    }
    case 'mirror': {
      const p = [x, y, z];
      p[node.axis] = `Math.abs(${p[node.axis]})`;
      return emit(node.a, ...point(...p), st);
    }
    case 'inflate': case 'shell': case 'roughen': {
      const [d, m] = emit(node.a, x, y, z, st);
      const r = v('d');
      if (node.k === 'inflate') out.push(`const ${r}=${d}-${n2s(node.r)};`);
      else if (node.k === 'shell') out.push(`const ${r}=Math.max(${d},-(${d}+${n2s(node.t)}));`);
      else {
        // Dividing keeps the result a safe (never too large) distance on bumpy surfaces.
        const s = n2s(1 / node.size);
        out.push(`const ${r}=(${d}-(H.noise(${x}*${s},${y}*${s},${z}*${s},${node.seed})-0.5)*${n2s(node.m)})/${n2s(1 + (1.5 * node.m) / node.size)};`);
      }
      return [r, m];
    }
    case 'paint': {
      const [d, m] = emit(node.a, x, y, z, st);
      if (m === '-1') return [d, String(node.m)];
      if (/^\d+$/.test(m)) return [d, m];
      const r = v('m');
      if (st.mat) out.push(`const ${r}=${m}<0?${node.m}:${m};`);
      return [d, r];
    }
    case 'union': {
      const d = v('d'), m = v('m');
      out.push(`let ${d}=1e9${st.mat ? `,${m}=-1` : ''};`);
      for (const c of node.list) {
        // Skip parts whose bounding box is already farther away than the best so far.
        const b = c.box.map(n2s);
        const g = v('g'), h = v('g'), i = v('g');
        out.push(`{const ${g}=Math.max(${b[0]}-${x},0,${x}-${b[3]}),${h}=Math.max(${b[1]}-${y},0,${y}-${b[4]}),${i}=Math.max(${b[2]}-${z},0,${z}-${b[5]});`);
        out.push(`if(${g}*${g}+${h}*${h}+${i}*${i}<${d}*${d}){`);
        const [cd, cm] = emit(c, x, y, z, st);
        out.push(`if(${cd}<${d}){${d}=${cd};${st.mat ? `${m}=${cm};` : ''}}}}`);
      }
      return [d, m];
    }
    case 'cut': case 'intersect': {
      const all = node.k === 'cut' ? [node.a, ...node.list] : node.list;
      const [d0, m0] = emit(all[0], x, y, z, st);
      const d = v('d'), m = v('m');
      out.push(`let ${d}=${d0}${st.mat ? `,${m}=${m0}` : ''};`);
      for (const c of all.slice(1)) {
        const [e, em] = emit(c, x, y, z, st);
        const s = node.k === 'cut' ? `-${e}` : e;
        out.push(`if(${s}>${d}){${d}=${s};${st.mat && em !== '-1' ? `if(${em}>=0)${m}=${em};` : ''}}`);
      }
      return [d, m];
    }
    case 'blend': {
      const [d0, m0] = emit(node.list[0], x, y, z, st);
      const d = v('d'), m = v('m'), r = n2s(node.r);
      out.push(`let ${d}=${d0}${st.mat ? `,${m}=${m0}` : ''};`);
      for (const c of node.list.slice(1)) {
        const [e, em] = emit(c, x, y, z, st);
        const h = v('h');
        if (st.mat) out.push(`if(${e}<${d})${m}=${em};`);
        out.push(`const ${h}=Math.max(${r}-Math.abs(${d}-${e}),0);${d}=Math.min(${d},${e})-${h}*${h}/${n2s(4 * node.r)};`);
      }
      return [d, m];
    }
  }
  throw new HewnError('E900', node.at ?? 0, `Internal: cannot compile ${node.k}`);
}

/** Returns { dist(x,y,z), material(x,y,z) }. material is -1 where a part was never painted. */
export function compileSolid(tree) {
  const build = (mat) => {
    const st = { out: [], id: 0, mat };
    const [d, m] = emit(tree, 'x', 'y', 'z', st);
    return new Function('H', `return function(x,y,z){${st.out.join('\n')}\nreturn ${mat ? m : d};}`)(H);
  };
  return { dist: build(false), material: build(true) };
}

export function gradient(dist, x, y, z, e) {
  const a = dist(x + e, y - e, z - e), b = dist(x - e, y - e, z + e);
  const c = dist(x - e, y + e, z - e), d = dist(x + e, y + e, z + e);
  let gx = a - b - c + d, gy = -a - b + c + d, gz = -a + b - c + d;
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
  return [gx / l, gy / l, gz / l];
}
