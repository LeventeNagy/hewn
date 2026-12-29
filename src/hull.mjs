// Cuts a solid into upright sticks. The water physics pushes on each stick, and
// the water surface is left out wherever it would show inside a hollow hull.

export const HULL = 64; // sticks per side; the physics uses every fourth
const STEP = 4;

export function cutIntoColumns({ tree, dist }, scale) {
  const [x0, y0, z0, x1, y1, z1] = tree.box, w = x1 - x0, d = z1 - z0, n = HULL;
  const low = new Float64Array(n * n).fill(NaN), top = new Float64Array(n * n).fill(-Infinity);
  const walk = (x, z, from, dir) => {
    let y = from;
    for (let i = 0; i < 200 && y >= y0 - 0.1 && y <= y1 + 0.1; i++) {
      const s = dist(x, y, z);
      if (s < 0.002) return y;
      y += dir * Math.max(s, 0.001);
    }
    return null;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = x0 + ((i + 0.5) / n) * w, z = z0 + ((j + 0.5) / n) * d;
    const a = walk(x, z, y0 - 0.05, 1);
    if (a === null) continue;
    low[j * n + i] = a;
    top[j * n + i] = walk(x, z, y1 + 0.05, -1) ?? a;
  }
  // Fill hollows up to the lowest point of their rim: water can only get in over that.
  const rim = top.map((v, q) => (q % n === 0 || q % n === n - 1 || q < n || q >= n * n - n ? v : Infinity));
  for (let changed = true; changed;) {
    changed = false;
    for (const back of [false, true]) for (let k = 0; k < n * n; k++) {
      const q = back ? n * n - 1 - k : k, i = q % n;
      if (rim[q] === top[q] || i === 0 || i === n - 1 || q < n || q >= n * n - n) continue;
      const v = Math.max(top[q], Math.min(rim[q - 1], rim[q + 1], rim[q - n], rim[q + n]));
      if (v < rim[q]) { rim[q] = v; changed = true; }
    }
  }
  const mask = Buffer.alloc(n * n);
  for (let q = 0; q < n * n; q++) if (!Number.isNaN(low[q]) && rim[q] - top[q] > 0.03) mask[q] = 255;
  const columns = [], area = ((w * STEP) / n) * ((d * STEP) / n) * scale * scale;
  for (let j = STEP / 2; j < n; j += STEP) for (let i = STEP / 2; i < n; i += STEP) {
    const q = j * n + i;
    if (Number.isNaN(low[q]) || rim[q] - low[q] < 0.01) continue;
    columns.push(...[x0 + ((i + 0.5) / n) * w, z0 + ((j + 0.5) / n) * d, low[q], rim[q]].map((v) => +(v * scale).toFixed(4)));
  }
  /** How deep the origin must sit below the water so that `density` of the volume is under it. */
  const draught = (density) => {
    let volume = 0;
    for (let i = 0; i < columns.length; i += 4) volume += columns[i + 3] - columns[i + 2];
    let lo = y0 * scale, hi = y1 * scale;
    for (let k = 0; k < 40; k++) {
      const m = (lo + hi) / 2;
      let wet = 0;
      for (let i = 0; i < columns.length; i += 4) wet += Math.min(Math.max(m - columns[i + 2], 0), columns[i + 3] - columns[i + 2]);
      if (wet < volume * density) lo = m; else hi = m;
    }
    return lo;
  };
  return { mask, columns, area, draught, box: [x0, z0, w, d].map((v) => +(v * scale).toFixed(4)) };
}
