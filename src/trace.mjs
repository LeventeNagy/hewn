// Ray tracing against the finished triangles, on the processor. Used only while
// compiling, to work out how light bounces through the scene.

/** Bounding-volume tree over triangles. T holds 9 numbers per triangle: corner, edge, edge. */
export function buildTree(corners) {
  const n = corners.length / 9;
  const mid = new Float32Array(n * 3), lo = new Float32Array(n * 3), hi = new Float32Array(n * 3);
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
    const a = corners[t * 9 + k], b = corners[t * 9 + 3 + k], c = corners[t * 9 + 6 + k];
    lo[t * 3 + k] = Math.min(a, b, c);
    hi[t * 3 + k] = Math.max(a, b, c);
    mid[t * 3 + k] = (lo[t * 3 + k] + hi[t * 3 + k]) / 2;
  }
  const order = Uint32Array.from({ length: n }, (_, i) => i);
  const box = new Float32Array(new SharedArrayBuffer(Math.max(1, 2 * n) * 24));
  const link = new Int32Array(new SharedArrayBuffer(Math.max(1, 2 * n) * 8)); // leaf: start, count. inner: right child, 0
  let used = 0;
  const BINS = 12;
  function build(start, end) {
    const me = used++;
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], c = b.slice();
    for (let i = start; i < end; i++) for (let k = 0, t = order[i] * 3; k < 3; k++) {
      b[k] = Math.min(b[k], lo[t + k]); b[k + 3] = Math.max(b[k + 3], hi[t + k]);
      c[k] = Math.min(c[k], mid[t + k]); c[k + 3] = Math.max(c[k + 3], mid[t + k]);
    }
    box.set(b, me * 6);
    const leaf = () => { link[me * 2] = start; link[me * 2 + 1] = end - start; return me; };
    if (end - start <= 4) return leaf();
    const d = [c[3] - c[0], c[4] - c[1], c[5] - c[2]], k = d.indexOf(Math.max(...d));
    if (d[k] < 1e-9) return leaf();
    const bins = Array.from({ length: BINS }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0]);
    const which = (t) => Math.min(BINS - 1, Math.floor(((mid[t * 3 + k] - c[k]) / d[k]) * BINS));
    const add = (p, q) => { for (let j = 0; j < 3; j++) { p[j] = Math.min(p[j], q[j]); p[j + 3] = Math.max(p[j + 3], q[j + 3]); } p[6] += q[6]; };
    for (let i = start; i < end; i++) {
      const t = order[i];
      add(bins[which(t)], [lo[t * 3], lo[t * 3 + 1], lo[t * 3 + 2], hi[t * 3], hi[t * 3 + 1], hi[t * 3 + 2], 1]);
    }
    const cost = (p) => (p[6] ? p[6] * ((p[3] - p[0]) * (p[4] - p[1]) + (p[4] - p[1]) * (p[5] - p[2]) + (p[5] - p[2]) * (p[3] - p[0])) : 0);
    const empty = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0];
    const left = [], right = [];
    for (let i = 0, a = empty(), z = empty(); i < BINS; i++) {
      add(a, bins[i]); left[i] = cost(a);
      add(z, bins[BINS - 1 - i]); right[BINS - 1 - i] = cost(z);
    }
    let best = 0, at = Infinity;
    for (let i = 0; i < BINS - 1; i++) if (left[i] + right[i + 1] < at) { at = left[i] + right[i + 1]; best = i; }
    let i = start, j = end - 1;
    while (i <= j) {
      if (which(order[i]) <= best) i++;
      else { const t = order[i]; order[i] = order[j]; order[j--] = t; }
    }
    if (i === start || i === end) {
      i = (start + end) >> 1;
      order.subarray(start, end).sort((p, q) => mid[p * 3 + k] - mid[q * 3 + k]);
    }
    build(start, i);
    link[me * 2] = build(i, end);
    link[me * 2 + 1] = 0;
    return me;
  }
  if (n) build(0, n);
  const tri = new Float32Array(new SharedArrayBuffer(Math.max(1, n) * 36));
  order.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      tri[i * 9 + k] = corners[t * 9 + k];
      tri[i * 9 + 3 + k] = corners[t * 9 + 3 + k] - corners[t * 9 + k];
      tri[i * 9 + 6 + k] = corners[t * 9 + 6 + k] - corners[t * 9 + k];
    }
  });
  return { box, link, tri, order, count: n };
}

/** hit.t and hit.id describe the nearest triangle; with `any`, the first one found is enough. */
export function makeTracer({ box, link, tri, count }) {
  const stack = new Int32Array(128);
  const hit = { t: 0, id: -1, back: false };
  return function trace(ox, oy, oz, dx, dy, dz, far, any) {
    hit.id = -1;
    hit.t = far;
    if (!count) return false;
    const ix = 1 / (dx || 1e-12), iy = 1 / (dy || 1e-12), iz = 1 / (dz || 1e-12);
    let sp = 0, node = 0;
    for (;;) {
      const b = node * 6;
      const x0 = (box[b] - ox) * ix, x1 = (box[b + 3] - ox) * ix, y0 = (box[b + 1] - oy) * iy, y1 = (box[b + 4] - oy) * iy, z0 = (box[b + 2] - oz) * iz, z1 = (box[b + 5] - oz) * iz;
      const near = Math.max(x0 < x1 ? x0 : x1, y0 < y1 ? y0 : y1, z0 < z1 ? z0 : z1, 0);
      const farther = Math.min(x0 > x1 ? x0 : x1, y0 > y1 ? y0 : y1, z0 > z1 ? z0 : z1, hit.t);
      if (near <= farther) {
        const n = link[node * 2 + 1];
        if (n === 0) {
          stack[sp++] = link[node * 2];
          node++;
          continue;
        }
        for (let i = link[node * 2], end = i + n; i < end; i++) {
          const q = i * 9;
          const ax = tri[q + 3], ay = tri[q + 4], az = tri[q + 5], bx = tri[q + 6], by = tri[q + 7], bz = tri[q + 8];
          const px = dy * bz - dz * by, py = dz * bx - dx * bz, pz = dx * by - dy * bx;
          const det = ax * px + ay * py + az * pz;
          if (det > -1e-12 && det < 1e-12) continue;
          const inv = 1 / det, sx = ox - tri[q], sy = oy - tri[q + 1], sz = oz - tri[q + 2];
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (u < 0 || u > 1) continue;
          const rx = sy * az - sz * ay, ry = sz * ax - sx * az, rz = sx * ay - sy * ax;
          const v = (dx * rx + dy * ry + dz * rz) * inv;
          if (v < 0 || u + v > 1) continue;
          const t = (bx * rx + by * ry + bz * rz) * inv;
          if (t > 1e-4 && t < hit.t) {
            hit.t = t; hit.id = i; hit.back = det < 0;
            if (any) return true;
          }
        }
      }
      if (sp === 0) break;
      node = stack[--sp];
    }
    trace.hit = hit;
    return hit.id >= 0;
  };
}
