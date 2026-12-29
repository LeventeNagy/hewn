// Surfaces: what a material looks like up close. Each is a formula that the
// viewer's GPU draws once, at start-up, into a tile that repeats without seams.
//
// Every formula returns vec4(height, tint, roughness change, joint), each 0..1:
//   tint    mixes the material's color (0) with vary (1)
//   rough   0.5 leaves the material's roughness as it is
//   joint   1 where another substance shows: mortar, dirt between stones, rust
// size is how many metres one tile covers; relief how deep it is, in metres.

export const SURFACES = {
  smooth: { size: 1, relief: 0.0004, help: 'Paint, plastic, glazed things. Almost flat.', code: 'float a = fb(p, vec2(24.0), 3); return vec4(a, fb(p, vec2(3.0), 3), 0.42 + 0.16 * fb(p, vec2(5.0), 4), 0.0);' },
  stone: {
    size: 2, relief: 0.07, help: 'Natural rock with cracks.',
    code: `vec2 w = p + 0.05 * (vec2(fb(p, vec2(5.0), 4), fb(p + 0.37, vec2(5.0), 4)) - 0.5);
  float a = fb(p, vec2(4.0), 7), r = 1.0 - abs(2.0 * fb(w + 0.21, vec2(3.0), 6) - 1.0);
  vec4 c = cells(w, vec2(4.0)); float k = smoothstep(0.0, 0.05, c.y - c.x);
  float h = 0.55 * a + 0.35 * r * r + 0.1 * c.z;
  return vec4(h * mix(0.72, 1.0, k), clamp(fb(p + 0.6, vec2(6.0), 6) * 1.5 - 0.35 + 0.2 * (c.z - 0.5), 0.0, 1.0), 0.4 + 0.25 * a, 0.35 * (1.0 - k));`,
  },
  brick: {
    size: 1, relief: 0.011, joint: '#8f877c', help: 'Rows of bricks with mortar.',
    code: `vec4 b = courses(p, vec2(4.0, 13.0), vec2(0.25, 0.077), 0.006); float n = fb(p, vec2(30.0), 4), g = fb(p, vec2(9.0), 4);
  return vec4(b.x * (0.75 + 0.2 * b.z) + 0.22 * n, clamp(b.z * 0.75 + 0.5 * (g - 0.25), 0.0, 1.0), 0.45 + 0.2 * n, 1.0 - b.x);`,
  },
  block: {
    size: 2, relief: 0.022, joint: '#6f6a61', help: 'Large cut stones, as in quays, towers and castles.',
    code: `vec4 b = courses(p, vec2(3.0, 6.0), vec2(0.66, 0.333), 0.013); float n = fb(p, vec2(18.0), 6), g = fb(p + 0.4, vec2(5.0), 5);
  float chip = smoothstep(0.62, 0.8, fb(p, vec2(14.0), 3));
  return vec4(b.x * (0.6 + 0.25 * b.z) + 0.4 * n - 0.25 * chip * b.x, clamp(b.z * 0.6 + g * 0.8 - 0.3, 0.0, 1.0), 0.4 + 0.25 * n, 1.0 - b.x);`,
  },
  cobble: {
    size: 1.2, relief: 0.035, joint: '#3a342c', help: 'Rounded paving stones with earth between them.',
    code: `vec2 w = p + 0.012 * (vec2(fb(p, vec2(9.0), 3), fb(p + 0.5, vec2(9.0), 3)) - 0.5);
  vec4 c = cells(w, vec2(9.0)); float e = c.y - c.x, m = smoothstep(0.03, 0.2, e), n = fb(p, vec2(26.0), 5);
  float dome = sqrt(clamp(e * 1.7, 0.0, 1.0));
  return vec4(m * (0.3 + 0.5 * dome + 0.12 * c.z) + 0.12 * n, clamp(c.z * 0.8 + 0.4 * (n - 0.3), 0.0, 1.0), 0.35 + 0.3 * n, 1.0 - m);`,
  },
  tiles: {
    size: 1.2, relief: 0.004, joint: '#77736c', help: 'Square floor tiles.',
    code: `vec2 q = p * 4.0, i = floor(q), f = abs(fract(q) - 0.5); float m = smoothstep(0.488, 0.476, max(f.x, f.y)), r = rnd(i, vec2(4.0));
  return vec4(m * 0.85 + 0.1 * fb(p, vec2(30.0), 3), clamp(r * 0.5 + fb(p, vec2(6.0), 5) * 0.7 - 0.2, 0.0, 1.0), 0.4 + 0.3 * (1.0 - m), 1.0 - m);`,
  },
  shingle: {
    size: 1.6, relief: 0.03, joint: '#2a2622', help: 'Overlapping roof tiles or wooden shingles. Rows run along the slope.',
    code: `float row = floor(p.y * 9.0), fy = fract(p.y * 9.0); float x = p.x * 8.0 + 0.5 * mod(row, 2.0); vec2 id = vec2(floor(x), row); float fx = abs(fract(x) - 0.5);
  float r = rnd(vec2(mod(id.x, 8.0), id.y), vec2(8.0, 9.0)), gap = smoothstep(0.49, 0.465, fx), n = fb(p, vec2(8.0, 40.0), 4);
  float h = (1.0 - fy) * 0.7 + 0.2 * r + 0.1 * n;
  return vec4(h * mix(0.35, 1.0, gap), clamp(r * 0.8 + 0.5 * (n - 0.3), 0.0, 1.0), 0.4 + 0.25 * n, (1.0 - gap) * 0.8 + 0.5 * smoothstep(0.9, 1.0, fy));`,
  },
  wood: {
    size: 0.8, relief: 0.0035, help: 'One solid piece of timber. Grain runs along the "along" axis.',
    code: `float w = fb(p, vec2(3.0, 1.0), 3); float r = 0.5 + 0.5 * sin((p.x * 9.0 + w * 3.2) * 6.2831853);
  float g = fb(p, vec2(70.0, 3.0), 4), c = smoothstep(0.66, 0.74, fb(p + 0.3, vec2(46.0, 2.0), 3));
  return vec4(0.55 * g + 0.25 * r + 0.2 - 0.45 * c, clamp(0.55 * r + 0.75 * g - 0.2, 0.0, 1.0), 0.45 + 0.2 * g, c * 0.55);`,
  },
  planks: {
    size: 1, relief: 0.012, joint: '#17120d', help: 'Boards side by side, with nails. Boards run along the "along" axis.',
    code: `float x = p.x * 6.0, i = floor(x), f = abs(fract(x) - 0.5), r = rnd(vec2(i, 3.0), vec2(6.0)); vec2 q = p + vec2(0.0, r);
  float w = fb(q, vec2(6.0, 1.0), 3), ring = 0.5 + 0.5 * sin((p.x * 24.0 + w * 3.0 + r * 9.0) * 6.2831853), g = fb(q, vec2(90.0, 3.0), 4);
  float m = smoothstep(0.492, 0.468, f), k = smoothstep(0.68, 0.76, fb(q + 0.3, vec2(48.0, 2.0), 3));
  vec2 nail = vec2(f - 0.27, abs(fract(p.y + 0.5) - 0.5)) * vec2(1.0 / 6.0, 1.0); float d = smoothstep(0.0075, 0.005, length(nail));
  return vec4(m * (0.62 + 0.14 * r + 0.18 * g + 0.06 * ring - 0.2 * k) - 0.12 * d, clamp(0.5 * r + 0.3 * ring + 0.5 * g - 0.2, 0.0, 1.0), 0.45 + 0.2 * g - 0.2 * d, max(max(1.0 - m, k * 0.5), d * 0.8));`,
  },
  bark: {
    size: 0.7, relief: 0.03, help: 'Tree bark, with deep upright ridges.',
    code: `float w = fb(p, vec2(4.0, 3.0), 3); vec2 q = vec2(p.x + 0.06 * (w - 0.5), p.y); float r = 1.0 - abs(2.0 * fb(q, vec2(11.0, 2.0), 4) - 1.0);
  float n = fb(p, vec2(30.0, 14.0), 4), h = pow(r, 1.5) * 0.8 + 0.25 * n;
  return vec4(h, clamp(1.2 * h - 0.1, 0.0, 1.0), 0.55, 0.0);`,
  },
  plaster: {
    size: 1.6, relief: 0.005, help: 'Rendered walls: slightly uneven, with stains.',
    code: `float a = fb(p, vec2(5.0), 4), n = fb(p, vec2(60.0), 3), s = fb(p + 0.2, vec2(9.0, 2.0), 5); vec4 c = cells(p + 0.05 * a, vec2(3.0)); float k = smoothstep(0.012, 0.0, c.y - c.x) * smoothstep(0.5, 0.62, a);
  return vec4(0.6 * a + 0.35 * n - 0.5 * k, clamp(1.7 * s - 0.5, 0.0, 1.0), 0.45 + 0.2 * n, 0.6 * k);`,
  },
  concrete: {
    size: 2, relief: 0.006, help: 'Cast concrete with small holes and stains.',
    code: `float a = fb(p, vec2(6.0), 6), n = fb(p, vec2(80.0), 3); vec4 c = cells(p, vec2(26.0)); float pit = smoothstep(0.2, 0.1, c.x) * step(0.72, c.z);
  return vec4(0.5 * a + 0.35 * n - 0.6 * pit + 0.2, clamp(1.6 * a - 0.35, 0.0, 1.0), 0.4 + 0.25 * n, 0.5 * pit);`,
  },
  metal: {
    size: 0.8, relief: 0.0006, help: 'Bare metal with fine scratches and smudges. Set metal 1.',
    code: `float s = fb(p, vec2(4.0, 190.0), 3), a = fb(p, vec2(5.0), 5), n = fb(p, vec2(160.0, 7.0), 2);
  return vec4(0.6 * s + 0.4 * n, a, 0.25 + 0.5 * a, 0.0);`,
  },
  rust: {
    size: 1, relief: 0.006, joint: '#58311f', help: 'Metal or painted metal that is rusting through. joint is the rust colour.',
    code: `float a = fb(p, vec2(4.0), 7), n = fb(p, vec2(50.0), 4), m = smoothstep(0.47, 0.6, a + 0.12 * (n - 0.5));
  return vec4(0.5 + m * (0.5 * n + 0.1) - 0.2 * smoothstep(0.46, 0.5, a) * (1.0 - m), n, mix(0.45, 1.0, m), m);`,
  },
  fabric: {
    size: 0.25, relief: 0.0012, help: 'Woven cloth or canvas.',
    code: `vec2 q = p * 44.0; vec2 i = floor(q), f = fract(q) - 0.5; float o = mod(i.x + i.y, 2.0), t = mix(f.x, f.y, o), l = mix(f.y, f.x, o);
  float h = sqrt(max(0.0, 1.0 - 3.6 * t * t)) * (0.7 + 0.3 * cos(l * 3.14159));
  return vec4(h, clamp(0.5 * fb(p, vec2(6.0), 4) + 0.5 * rnd(i, vec2(44.0)), 0.0, 1.0), 0.6, 0.35 * (1.0 - h));`,
  },
  rope: {
    size: 0.2, relief: 0.012, help: 'Twisted rope or cable. The twist runs along the "along" axis.',
    code: `float s = p.x * 5.0 + p.y * 6.0, f = abs(fract(s) - 0.5) * 2.0, n = fb(p, vec2(30.0), 3); float h = sqrt(max(0.0, 1.0 - f * f));
  return vec4(h * 0.9 + 0.1 * n, clamp(0.4 * n + 0.6 * h, 0.0, 1.0), 0.6, 0.5 * (1.0 - h));`,
  },
  sand: {
    size: 2, relief: 0.03, help: 'Sand with wind ripples.',
    code: `float w = fb(p, vec2(4.0), 4), n = fb(p, vec2(150.0), 2); float r = 0.5 + 0.5 * sin((p.y * 13.0 + 1.6 * w) * 6.2831853);
  return vec4(0.35 * r * r + 0.5 * w + 0.12 * n, clamp(0.6 * w + 0.6 * n - 0.1, 0.0, 1.0), 0.5, 0.0);`,
  },
  gravel: {
    size: 1, relief: 0.03, joint: '#3b342b', help: 'Small loose stones and earth.',
    code: `vec4 a = cells(p, vec2(15.0)), b = cells(p + 0.31, vec2(37.0)); float s = smoothstep(0.06, 0.4, a.y - a.x) * step(0.35, a.z), t = smoothstep(0.05, 0.4, b.y - b.x);
  float h = max(s * (0.6 + 0.4 * a.z), t * 0.45 * (0.5 + 0.5 * b.z));
  return vec4(h + 0.1 * fb(p, vec2(60.0), 2), mix(b.z, a.z, s), 0.5, 1.0 - max(s, t));`,
  },
  grass: {
    size: 1.2, relief: 0.05, joint: '#2a2415', help: 'Short grass seen from standing height.',
    code: `float h = 0.0, t = 0.0; for (int l = 0; l < 3; l++) { float o = float(l) * 0.29; vec2 q = p + 0.05 * (vec2(fb(p + o, vec2(7.0), 3), fb(p - o, vec2(7.0), 3)) - 0.5);
    vec4 c = cells(q + o, l == 1 ? vec2(20.0, 62.0) : l == 2 ? vec2(48.0, 48.0) : vec2(66.0, 18.0)); float b = smoothstep(0.62, 0.05, c.x) * (0.45 + 0.55 * c.z); if (b > h) { h = b; t = c.w; } }
  return vec4(h, clamp(0.6 * t + 0.8 * fb(p, vec2(4.0), 4) - 0.25, 0.0, 1.0), 0.5, 0.8 * smoothstep(0.3, 0.05, h));`,
  },
  leaves: {
    size: 0.9, relief: 0.05, joint: '#0d140a', help: 'Dense foliage, for hedges and tree crowns.',
    code: `float h = 0.0, t = 0.0; for (int l = 0; l < 3; l++) { float o = float(l) * 0.37; vec4 c = cells(p + o, vec2(13.0 + 6.0 * float(l))); float b = smoothstep(0.55, 0.1, c.x) * (0.4 + 0.6 * c.z); if (b > h) { h = b; t = c.w; } }
  return vec4(h, clamp(t * 0.8 + 0.3 * h, 0.0, 1.0), 0.42, smoothstep(0.35, 0.05, h));`,
  },
};

/** The small wind ripples on water; used by the renderer, not by materials. */
export const RIPPLES = 'return vec4(fb(p, vec2(6.0), 5), 0.0, 0.5, 0.0);';

export const SURFACE_HELPERS = `
float rnd(vec2 i, vec2 per) {
  uvec2 q = uvec2(ivec2(mod(i, per) + 0.5)); uint h = q.x * 374761393u + q.y * 668265263u + 1274126177u;
  h = (h ^ (h >> 13)) * 1274126177u; h = (h ^ (h >> 16)) * 2246822519u; return float((h ^ (h >> 13)) >> 8) / 16777216.0;
}
float vn(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(rnd(i, per), rnd(i + vec2(1, 0), per), f.x), mix(rnd(i + vec2(0, 1), per), rnd(i + 1.0, per), f.x), f.y);
}
float fb(vec2 p, vec2 per, int n) {
  float s = 0.0, a = 0.5, t = 0.0; for (int i = 0; i < n; i++) { s += a * vn(p * per + float(i) * 7.0, per); t += a; a *= 0.5; per *= 2.0; } return s / t;
}
// Distance to the nearest and second nearest point, and two random numbers for the nearest.
vec4 cells(vec2 p, vec2 per) {
  p *= per; vec2 i = floor(p), f = fract(p); float a = 9.0, b = 9.0; vec2 id = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), c = i + g;
    vec2 m = mod(c, per), d = g + 0.12 + 0.76 * vec2(rnd(m + 29.0, vec2(4096.0)), rnd(m + 131.0, vec2(4096.0))) - f;
    float l = length(d); if (l < a) { b = a; a = l; id = c; } else if (l < b) b = l; }
  id = mod(id, per); return vec4(a, b, rnd(id + 57.0, vec2(4096.0)), rnd(id + 211.0, vec2(4096.0)));
}
// Staggered courses of blocks: (1 on the block, 0 in the joint; -, random per block, -).
vec4 courses(vec2 p, vec2 n, vec2 metres, float joint) {
  float row = floor(p.y * n.y), x = p.x * n.x + mod(row, 2.0) * 0.5; float col = floor(x);
  vec2 f = vec2(fract(x), fract(p.y * n.y)), e = min(f, 1.0 - f) * metres;
  float w = joint * (0.5 + 0.7 * fb(p, vec2(28.0), 3)); vec2 c = smoothstep(vec2(w), vec2(w) + joint * 0.9, e);
  return vec4(c.x * c.y, 0.0, rnd(vec2(mod(col, n.x), row) + 17.0, vec2(4096.0)), 0.0);
}`;
