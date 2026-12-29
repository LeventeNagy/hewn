// The part that runs on the viewer's machine. Plain WebGL2, no libraries.
// Receives S (scene data) and BLOB (deflated bytes, base64); the shader, surface
// and water files are pasted in above this one.

(async () => {
  const query = new URLSearchParams(location.search);
  const canvas = document.querySelector('canvas'), hud = document.querySelector('#hud');
  const gl = canvas.getContext('webgl2', {
    antialias: false, alpha: false, stencil: false, depth: false,
    powerPreference: query.get('gpu') === 'low' ? 'low-power' : 'high-performance',
  });
  if (!gl) { hud.textContent = 'This browser has no WebGL2, which is needed to show the scene.'; return; }
  const deepColor = !!(gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float'));
  const HDR = gl.getExtension('EXT_color_buffer_float') ? gl.R11F_G11F_B10F : deepColor ? gl.RGBA16F : gl.RGBA8;
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');

  hud.textContent = `${S.title}  |  preparing...`;
  await new Promise((done) => setTimeout(done, 30)); // lets the message appear

  // ----- data -----
  const packed = Uint8Array.from(atob(BLOB), (c) => c.charCodeAt(0));
  const raw = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  const part = (n) => raw.slice(S.parts[n][0], S.parts[n][0] + S.parts[n][1]);
  const STRIDE = 32; // per copy: place 3, scale 1, rotation 4
  const vbo = gl.createBuffer(), ibo = gl.createBuffer(), instanceBuffer = gl.createBuffer(), vao = gl.createVertexArray(), emptyVao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part('index'), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, part('vertex'), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 3, gl.UNSIGNED_SHORT, true, 12, 0);
  gl.vertexAttribPointer(1, 2, gl.UNSIGNED_BYTE, true, 12, 6);
  gl.vertexAttribPointer(2, 3, gl.BYTE, true, 12, 8);
  for (const l of [0, 1, 2, 3, 4]) gl.enableVertexAttribArray(l);
  for (const l of [3, 4]) gl.vertexAttribDivisor(l, 1);

  // ----- small maths -----
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
  const times = (c, k) => c.map((v) => v * k);
  const mul = (a, b) => {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
  };
  const lookAt = (e, t, up = [0, 1, 0]) => {
    const z = norm(sub(e, t)), x = norm(cross(up, z)), y = cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, e), -dot(y, e), -dot(z, e), 1]);
  };
  const perspective = (t, aspect, n, f) => new Float32Array([1 / (t * aspect), 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, (2 * f * n) / (n - f), 0]);
  const flat = (r, view) => mul(new Float32Array([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -1 / r, 0, 0, 0, -2, 1]), view);

  // The six sides of a cube map: which way each looks, and which way is up in it.
  const CUBE = [[[1, 0, 0], [0, -1, 0]], [[-1, 0, 0], [0, -1, 0]], [[0, 1, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, -1]], [[0, 0, 1], [0, -1, 0]], [[0, 0, -1], [0, -1, 0]]];

  // ----- textures and targets -----
  function texture(target, params, fill) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(target, t);
    fill();
    for (const [k, v] of Object.entries({ MIN_FILTER: gl.LINEAR, MAG_FILTER: gl.LINEAR, WRAP_S: gl.CLAMP_TO_EDGE, WRAP_T: gl.CLAMP_TO_EDGE, ...params })) gl.texParameteri(target, gl[`TEXTURE_${k}`], v);
    return t;
  }
  const target = (tex, kind = gl.TEXTURE_2D, attach = gl.COLOR_ATTACHMENT0) => {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attach, kind, tex, 0);
    return f;
  };
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const REPEAT = { WRAP_S: gl.REPEAT, WRAP_T: gl.REPEAT };
  const MIPS = { MIN_FILTER: gl.LINEAR_MIPMAP_LINEAR };
  const noiseTex = texture(gl.TEXTURE_3D, { ...REPEAT, WRAP_R: gl.REPEAT, ...MIPS }, () => {
    const n = 32, d = new Uint8Array(n ** 3);
    let h = 12345;
    for (let i = 0; i < d.length; i++) { h = (Math.imul(h, 1664525) + 1013904223) | 0; d[i] = (h >>> 16) & 255; }
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, n, n, n, 0, gl.RED, gl.UNSIGNED_BYTE, d);
    gl.generateMipmap(gl.TEXTURE_3D);
  });
  const skyTex = texture(gl.TEXTURE_2D, { WRAP_S: gl.REPEAT }, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB9_E5, S.skySize[0], S.skySize[1], 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, new Uint32Array(part('sky'))));
  const [gx, gy, gz] = S.gi.dim;
  const giColor = texture(gl.TEXTURE_3D, { WRAP_R: gl.CLAMP_TO_EDGE }, () => gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB9_E5, gx, gy, gz, 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, new Uint32Array(part('giColor'))));
  const giWay = texture(gl.TEXTURE_3D, { WRAP_R: gl.CLAMP_TO_EDGE }, () => gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, gx, gy, gz, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(part('giWay'))));

  // ----- programs -----
  const center = [0, 1, 2].map((i) => (S.bounds[i] + S.bounds[i + 3]) / 2);
  const sceneRadius = Math.hypot(S.bounds[3] - S.bounds[0], S.bounds[4] - S.bounds[1], S.bounds[5] - S.bounds[2]) / 2;
  const SHADOW = Math.min(sceneRadius > 9 ? 4096 : 2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const L = S.lights.length, W = S.water, B = S.bodies.length;
  const used = [...new Set(S.materials.flatMap((m) => (m.top ? [m.surface, m.top_surface] : [m.surface])))];
  const waves = W ? makeWaves(W.waves, W.wind) : [];
  const F = {
    materials: S.materials.length, lights: L, lampSizes: S.lights.map((l) => l.size), bodies: B, water: !!W, level: (W?.level ?? 0).toFixed(4), tops: S.materials.some((m) => m.top),
    edge: [S.bounds[0], S.bounds[2], S.bounds[3], S.bounds[5], Math.min(S.bounds[3] - S.bounds[0], S.bounds[5] - S.bounds[2]) * 0.2].map((v) => v.toFixed(3)),
    fog: S.fog.density, stars: S.sky.stars, clouds: S.sky.clouds, exposure: S.camera.exposure, gi: S.gi, waves, bigWaves: BIG_WAVES, smear: (0.012 * Math.min(1.5, 0.3 + (W?.waves ?? 0) * 8)).toFixed(4), ring: 128, rings: 110,
    shadowBias: (((sceneRadius * 2) / SHADOW) * 1.5).toFixed(5), shadowBlur: Math.max(1.2 / SHADOW, 0.02 / sceneRadius).toFixed(6),
    poolSize: S.shore?.n ?? 1, rippleLayer: used.length, ripple: (0.1 + Math.min(0.5, W?.waves ?? 0) * 0.35).toFixed(4), murk: (2.2 / (W?.clarity ?? 1)).toFixed(4),
  };
  const UNITS = ['uNoise', 'uSky', 'uShadow', 'uShadow2', 'uGiColor', 'uGiWay', 'uEnv', 'uRelief', 'uDetail', 'uLamp0', 'uLamp1', 'uLamp2', 'uLamp3', 'uShore', 'uPool', 'uHull', 'uScene', 'uDepth', 'uMirror', 'uFrom', 'uGlow', 'uMeter'];
  const programs = [];
  const begin = (sources) => {
    const p = gl.createProgram();
    [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((type, i) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, sources[i]);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    return { p, sources };
  };
  // Each program gets its own compact numbering of texture units, so none runs out of them.
  const finishUp = (o) => {
    if (!gl.getProgramParameter(o.p, gl.LINK_STATUS)) throw new Error(gl.getAttachedShaders(o.p).map((s) => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(o.p));
    o.u = {}; o.tex = [];
    gl.useProgram(o.p);
    for (let i = 0; i < gl.getProgramParameter(o.p, gl.ACTIVE_UNIFORMS); i++) {
      const n = gl.getActiveUniform(o.p, i).name.replace('[0]', '');
      o.u[n] = gl.getUniformLocation(o.p, n);
      if (UNITS.includes(n)) { gl.uniform1i(o.u[n], o.tex.length); o.tex.push(n); }
    }
    programs.push(o);
    return o;
  };
  // All are handed to the driver first and collected afterwards, so it can build them side by side.
  const halos = S.lights.filter((l) => l.halo > 0);
  const jobs = {
    solid: solidProgram(F, false), lite: solidProgram(F, true), depth: depthProgram(), sky: skyProgram(F), water: W && waterProgram(F),
    halo: halos.length ? haloProgram(halos.length) : null, blur: blurCubeProgram(), down: downProgram(), up: upProgram(), relief: reliefProgram(), finish: finishProgram(F),
  };
  const P = {};
  for (const [k, s] of Object.entries(jobs)) if (s) P[k] = begin(s);
  const tilePrograms = [...used.map((n) => ({ code: SURFACES[n].code, deep: SURFACES[n].relief / SURFACES[n].size })), ...(W ? [{ code: RIPPLES, deep: 0.16 }] : [])].map((t) => ({ ...t, ...begin(tileProgram(SURFACE_HELPERS, t.code)) }));
  for (const k in P) finishUp(P[k]);
  tilePrograms.forEach(finishUp);

  const T = { uNoise: [gl.TEXTURE_3D, noiseTex], uSky: [gl.TEXTURE_2D, skyTex], uGiColor: [gl.TEXTURE_3D, giColor], uGiWay: [gl.TEXTURE_3D, giWay] };
  let current = null;
  function use(prog) {
    if (current !== prog) { gl.useProgram(prog.p); current = prog; }
    prog.tex.forEach((n, i) => {
      if (!T[n]) return;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(T[n][0], T[n][1]);
    });
    return prog.u;
  }
  const screen = () => { gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); };

  // ----- surface tiles, drawn once -----
  {
    const n = 512, levels = 10, layers = tilePrograms.length;
    const make = () => texture(gl.TEXTURE_2D_ARRAY, { ...REPEAT, ...MIPS }, () => {
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, n, n, layers);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    });
    T.uRelief = [gl.TEXTURE_2D_ARRAY, make()];
    T.uDetail = [gl.TEXTURE_2D_ARRAY, make()];
    const pattern = texture(gl.TEXTURE_2D, REPEAT, () => gl.texStorage2D(gl.TEXTURE_2D, 1, deepColor ? gl.RGBA16F : gl.RGBA8, n * 2, n * 2)), first = target(pattern);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    tilePrograms.forEach((t, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, first);
      gl.viewport(0, 0, n * 2, n * 2);
      use(t);
      screen();
      T.uFrom = [gl.TEXTURE_2D, pattern];
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.viewport(0, 0, n, n);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, T.uRelief[1], 0, i);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, T.uDetail[1], 0, i);
      gl.uniform1f(use(P.relief).uDeep, t.deep);
      screen();
    });
    gl.deleteFramebuffer(f);
    gl.deleteFramebuffer(first);
    delete T.uFrom;
    gl.deleteTexture(pattern);
    gl.activeTexture(gl.TEXTURE0);
    for (const k of ['uRelief', 'uDetail']) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, T[k][1]); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
  }

  // ----- choosing what to draw -----
  // Bodies are the only things that move; `live` holds their place and rotation.
  const live = S.bodies.map((b) => new Float32Array([...b.pos, -b.scale, 0, Math.sin(b.turn / 2), 0, Math.cos(b.turn / 2)]));
  const isLive = new Set(S.bodies.map((b) => b.geometry));
  function select(eye, planes, pixelsPerUnit, { still = true, moving = true, coarser = 1 } = {}) {
    const draws = [], data = [];
    S.geometries.forEach((g, gi) => {
      const buckets = g.lods.map(() => []);
      let near = Infinity;
      const consider = (I, i) => {
        const s = Math.abs(I[i + 3]), r = g.radius * s;
        const c = turnBy([I[i + 4], I[i + 5], I[i + 6], I[i + 7]], g.center);
        const x = I[i] + c[0] * s, y = I[i + 1] + c[1] * s, z = I[i + 2] + c[2] * s;
        if (planes && planes.some((p) => p[0] * x + p[1] * y + p[2] * z + p[3] < -r)) return;
        const d = Math.max(0.1, Math.hypot(x - eye[0], y - eye[1], z - eye[2]) - r);
        if ((r * pixelsPerUnit) / d < 0.7) return;
        let l = 0;
        while (l + 1 < g.lods.length && (g.lods[l + 1].error * s * pixelsPerUnit) / d < S.lodPixels * coarser) l++;
        buckets[l].push(I, i);
        near = Math.min(near, d);
      };
      if (still) for (let i = 0; i < g.instances.length; i += 8) consider(g.instances, i);
      if (moving && isLive.has(gi)) S.bodies.forEach((b, n) => { if (b.geometry === gi) consider(live[n], 0); });
      buckets.forEach((b, l) => {
        if (!b.length) return;
        draws.push({ g, lod: g.lods[l], offset: data.length * 4, n: b.length / 2, near });
        for (let i = 0; i < b.length; i += 2) for (let k = 0; k < 8; k++) data.push(b[i][b[i + 1] + k]);
      });
    });
    draws.sort((a, b) => a.near - b.near); // near first: hidden pixels are then skipped by the GPU
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    return draws;
  }
  function drawAll(u, draws) {
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    for (const d of draws) {
      gl.uniform3fv(u.uMin, d.g.min);
      gl.uniform3fv(u.uExt, d.g.ext);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, STRIDE, d.offset);
      gl.vertexAttribPointer(4, 4, gl.FLOAT, false, STRIDE, d.offset + 16);
      gl.drawElementsInstanced(gl.TRIANGLES, d.lod.count, gl.UNSIGNED_INT, d.lod.first * 4, d.n);
    }
  }

  // ----- shadows of everything that stands still: drawn once -----
  const sun = norm(S.sun.direction), sunUp = Math.abs(sun[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0];
  const compare = { COMPARE_MODE: gl.COMPARE_REF_TO_TEXTURE };
  const shadowMap = (n) => texture(gl.TEXTURE_2D, compare, () => gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, n, n));
  const depthPass = (fbo, n, matrix, draws) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, n, n);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const u = use(P.depth);
    gl.uniformMatrix4fv(u.uView, false, matrix);
    // Only the sides facing away from the light are drawn. Every solid is closed, so the
    // shadow is the same, and lit surfaces can never wrongly shade themselves.
    gl.cullFace(gl.FRONT);
    drawAll(u, draws);
    gl.cullFace(gl.BACK);
  };
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  const sunMatrix = flat(sceneRadius, lookAt(center.map((v, i) => v + sun[i] * sceneRadius * 2), center, sunUp));
  T.uShadow = [gl.TEXTURE_2D, shadowMap(SHADOW)];
  depthPass(target(T.uShadow[1], gl.TEXTURE_2D, gl.DEPTH_ATTACHMENT), SHADOW, sunMatrix, select(center, null, 1e9, { moving: false }));
  const LAMP = 512;
  S.lights.forEach((l, i) => {
    const t = texture(gl.TEXTURE_CUBE_MAP, compare, () => gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, gl.DEPTH_COMPONENT16, LAMP, LAMP));
    T[`uLamp${i}`] = [gl.TEXTURE_CUBE_MAP, t];
    // Starts at the edge of the lamp itself, so its own glass does not block it.
    const p = perspective(1, 1, l.size, l.radius), draws = select(l.at, null, 1e9, { moving: false });
    CUBE.forEach(([dir, up], f) => depthPass(target(t, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, gl.DEPTH_ATTACHMENT), LAMP, mul(p, lookAt(l.at, l.at.map((v, k) => v + dir[k]), up)), draws));
  });
  // Moving things get a small shadow map of their own, redrawn every frame.
  const live2 = B ? { n: 1024, map: shadowMap(1024) } : null;
  if (live2) { live2.fbo = target(live2.map, gl.TEXTURE_2D, gl.DEPTH_ATTACHMENT); T.uShadow2 = [gl.TEXTURE_2D, live2.map]; }

  // ----- values that never change -----
  const table = (f) => new Float32Array(S.materials.flatMap(f));
  const uFloats = { x: 0, y: 1, z: 2 };
  for (const o of programs) {
    const { u } = o;
    gl.useProgram(o.p);
    gl.uniformMatrix4fv(u.uSunMatrix, false, sunMatrix);
    gl.uniform3fv(u.uSun, sun);
    gl.uniform3fv(u.uSunColor, S.sunColor);
    gl.uniform3fv(u.uGround, S.ground);
    if (u.uLight) {
      gl.uniform4fv(u.uLight, S.lights.flatMap((l) => [...l.at, l.radius]));
      gl.uniform3fv(u.uLightColor, S.lights.flatMap((l) => times(l.color, l.power)));
    }
    if (u.uA) {
      const layer = (n) => used.indexOf(n);
      gl.uniform4fv(u.uA, table((m) => [...m.color, m.rough]));
      gl.uniform4fv(u.uB, table((m) => [...(m.vary ?? m.color), m.emit]));
      gl.uniform4fv(u.uC, table((m) => [...m.grain, m.top ? Math.cos((m.top_from * Math.PI) / 180) : 9]));
      if (u.uD) gl.uniform4fv(u.uD, table((m) => [layer(m.surface), m.size, m.relief, m.metal]));
      gl.uniform4fv(u.uE, table((m) => [m.wet, uFloats[m.along], m.dirt, m.top ? layer(m.top_surface) : 0]));
      gl.uniform4fv(u.uG, table((m) => [...m.joint, SURFACES[m.top_surface].size]));
      gl.uniform4fv(u.uT, table((m) => [...(m.top ?? m.color), m.bands]));
    }
    if (u.uFloor && W) gl.uniform1f(u.uFloor, W.level - 0.03);
    if (u.uBox) gl.uniform4f(u.uBox, S.shore.cx, S.shore.cz, S.shore.half, S.shore.reach);
    if (u.uColor) gl.uniform3fv(u.uColor, W.color);
    if (u.uBodyBox) gl.uniform4fv(u.uBodyBox, S.bodies.flatMap((b) => b.box));
    if (u.uAt) {
      gl.uniform4fv(u.uAt, halos.flatMap((l) => [...l.at, l.halo]));
      gl.uniform3fv(u.uShine, halos.flatMap((l) => times(l.color, Math.sqrt(l.power))));
    }
  }
  current = null;

  // ----- water -----
  let pool = null, bodies = [], clock = 0;
  if (W) {
    const { n, half, cx, cz } = S.shore, shore = new Uint8Array(part('shore'));
    pool = new Pool({ n, half, cx, cz, land: shore });
    T.uShore = [gl.TEXTURE_2D, texture(gl.TEXTURE_2D, {}, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, n, n, 0, gl.RED, gl.UNSIGNED_BYTE, shore))];
    T.uPool = [gl.TEXTURE_2D, texture(gl.TEXTURE_2D, {}, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, n, n, 0, gl.RED, gl.FLOAT, pool.h))];
    if (B) {
      T.uHull = [gl.TEXTURE_2D_ARRAY, texture(gl.TEXTURE_2D_ARRAY, {}, () => gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, S.hullSize, S.hullSize, B, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(part('hull'))))];
      bodies = S.bodies.map((b) => new Body(b));
    }
    // The same calming near the shore as in the water shader.
    const calm = (x, z) => {
      const i = Math.floor(((x - cx + half) / (2 * half)) * n), j = Math.floor(((z - cz + half) / (2 * half)) * n);
      const d = i < 0 || j < 0 || i >= n || j >= n ? 1 : Math.min(1, ((shore[j * n + i] / 255) * S.shore.reach) / 3);
      return 0.3 + 0.7 * d * d * (3 - 2 * d);
    };
    pool.surface = (x, z) => W.level + waveHeight(waves, x, z, clock) * calm(x, z) + pool.height(x, z);
  }
  const TICK = 1 / 60;
  function physics() {
    clock += TICK;
    pool.step(TICK);
    for (const b of bodies) b.step(TICK, pool.surface, pool);
  }
  function publish() {
    bodies.forEach((b, i) => { live[i].set(b.origin(), 0); live[i].set(b.rot, 4); });
  }
  if (W) { for (let i = 0; i < 240; i++) physics(); publish(); } // let everything find its place before it is seen

  // ----- picture of the surroundings, for reflections -----
  const stats = { triangles: 0, draws: 0, scale: 1, frameMs: 0, gpu: '' };
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  stats.gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const setView = (u, m, eye, time) => {
    gl.uniformMatrix4fv(u.uView, false, m);
    gl.uniform3fv(u.uEye, eye);
    gl.uniform1f(u.uTime, time);
    if (live2 && u.uSunMatrix2) gl.uniformMatrix4fv(u.uSunMatrix2, false, live2.matrix);
  };
  const drawSky = (eye, time, right, up, fwd) => {
    const u = use(P.sky);
    setView(u, sunMatrix, eye, time);
    gl.uniform3fv(u.uRight, right); gl.uniform3fv(u.uUp, up); gl.uniform3fv(u.uForward, fwd);
    gl.depthFunc(gl.LEQUAL);
    screen();
    gl.depthFunc(gl.LESS);
  };
  function moveShadows() {
    if (!live2) return;
    const c = [0, 1, 2].map((k) => live.reduce((s, l) => s + l[k], 0) / B);
    const r = Math.max(...S.bodies.map((b, i) => Math.hypot(...[0, 1, 2].map((k) => live[i][k] - c[k])) + S.geometries[b.geometry].radius * b.scale * 1.6)) + 1;
    live2.matrix = flat(r, lookAt(c.map((v, i) => v + sun[i] * r * 2), c, sunUp));
    depthPass(live2.fbo, live2.n, live2.matrix, select(c, null, 1e9, { still: false }));
  }
  moveShadows();
  {
    const n = 128, levels = 6, format = deepColor ? gl.RGBA16F : gl.RGBA8;
    const make = () => texture(gl.TEXTURE_CUBE_MAP, { ...MIPS }, () => gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, format, n, n));
    const sharp = make(), soft = make(), fbo = gl.createFramebuffer(), depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, n, n);
    const face = (tex, f, level, z) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, tex, level);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
      gl.viewport(0, 0, n >> level, n >> level);
      gl.clear(gl.DEPTH_BUFFER_BIT);
    };
    const eye = S.probe;
    // First only the sky, then again with the scene in it.
    for (const withScene of [false, true]) {
      CUBE.forEach(([dir, up], f) => {
        face(sharp, f, 0, depth);
        const right = cross(dir, up);
        if (withScene) {
          const m = mul(perspective(1, 1, 0.05, 2000), lookAt(eye, eye.map((v, k) => v + dir[k]), up)), draws = select(eye, null, 64, { coarser: 2 }), u = use(P.lite);
          setView(u, m, eye, 0);
          gl.uniform1f(u.uFloor, -1e9);
          drawAll(u, draws);
        }
        drawSky(eye, 0, right, up, dir);
      });
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, sharp);
      gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
      gl.disable(gl.DEPTH_TEST);
      T.uEnv = [gl.TEXTURE_CUBE_MAP, sharp];
      for (let level = 0; level < levels; level++) CUBE.forEach(([dir, up], f) => {
        face(soft, f, level, null);
        const u = use(P.blur), right = cross(dir, up);
        gl.uniformMatrix3fv(u.uFace, false, [...right, ...up, ...dir]);
        gl.uniform1f(u.uSharp, Math.max(0, level - 0.5));
        gl.uniform1f(u.uWide, [0.004, 0.1, 0.25, 0.5, 0.9, 1.6][level]);
        screen();
      });
      gl.enable(gl.DEPTH_TEST);
      T.uEnv = [gl.TEXTURE_CUBE_MAP, soft];
    }
    if (W) gl.uniform1f(use(P.lite).uFloor, W.level - 0.03);
  }

  // ----- buffers that follow the window size -----
  let R = null;
  function buffers(w, h) {
    if (R?.w === w && R.h === h) return;
    if (R) { R.textures.forEach((t) => gl.deleteTexture(t)); R.fbos.forEach((f) => gl.deleteFramebuffer(f)); R.rbs.forEach((r) => gl.deleteRenderbuffer(r)); }
    R = { w, h, textures: [], fbos: [], rbs: [] };
    const color = (cw, ch, levels = 1) => {
      const t = texture(gl.TEXTURE_2D, levels > 1 ? MIPS : {}, () => gl.texStorage2D(gl.TEXTURE_2D, levels, HDR, cw, ch)), f = target(t);
      R.textures.push(t); R.fbos.push(f);
      return { t, f, w: cw, h: ch };
    };
    const samples = query.get('aa') === '0' ? 0 : Math.min(4, Math.max(0, ...gl.getInternalformatParameter(gl.RENDERBUFFER, HDR, gl.SAMPLES)));
    const buffer = (format, bw, bh, s, attach) => {
      const r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s, format, bw, bh);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attach, gl.RENDERBUFFER, r);
      R.rbs.push(r);
    };
    R.main = gl.createFramebuffer();
    R.fbos.push(R.main);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.main);
    buffer(HDR, w, h, samples, gl.COLOR_ATTACHMENT0);
    buffer(gl.DEPTH_COMPONENT24, w, h, samples, gl.DEPTH_ATTACHMENT);
    R.scene = color(w, h);
    R.depth = texture(gl.TEXTURE_2D, { MIN_FILTER: gl.NEAREST, MAG_FILTER: gl.NEAREST }, () => gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h));
    R.textures.push(R.depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.scene.f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, R.depth, 0);
    if (W) {
      R.mirror = color(Math.max(8, w >> 1), Math.max(8, h >> 1), 4);
      buffer(gl.DEPTH_COMPONENT24, R.mirror.w, R.mirror.h, 0, gl.DEPTH_ATTACHMENT);
    }
    R.glow = [];
    for (let i = 1, gw = w, gh = h; i <= 6 && Math.min(gw, gh) > 12; i++) { gw = Math.max(1, gw >> 1); gh = Math.max(1, gh >> 1); R.glow.push(color(gw, gh)); }
  }

  // ----- one frame -----
  const view = { eye: S.camera.eye.slice(), target: S.camera.target.slice() };
  const lens = (aspect) => Math.tan((S.camera.fov * Math.PI) / 360) * (aspect < 1.2 ? 1.2 / aspect : 1); // wider on phones, to keep the subject in frame
  const planesOf = (m) => {
    const row = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
    return [0, 1].flatMap((i) => [1, -1].map((s) => { const p = row(3).map((v, k) => v + s * row(i)[k]), l = Math.hypot(p[0], p[1], p[2]); return p.map((v) => v / l); }));
  };
  const copy = (bits) => {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, R.main);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, R.scene.f);
    gl.blitFramebuffer(0, 0, R.w, R.h, 0, 0, R.w, R.h, bits, gl.NEAREST);
  };
  function frame() {
    const w = canvas.width, h = canvas.height, aspect = w / h, t = lens(aspect), time = clock, { eye, target: to } = view;
    buffers(w, h);
    const near = 0.08, far = Math.max(1600, sceneRadius * 6), proj = perspective(t, aspect, near, far), m = mul(proj, lookAt(eye, to));
    const fwd = norm(sub(to, eye)), right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd), ppu = h / (2 * t);
    moveShadows();
    if (W) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, T.uPool[1]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pool.n, pool.n, gl.RED, gl.FLOAT, pool.h);
      // The same scene seen from below the surface, at half size, for the water to mirror.
      const flip = (p) => [p[0], 2 * W.level - p[1], p[2]], e2 = flip(eye), f2 = [fwd[0], -fwd[1], fwd[2]], u2 = [-up[0], up[1], -up[2]];
      // Upside-down camera, then turned back by flipping the picture: its winding stays normal.
      const look = lookAt(e2, e2.map((v, k) => v + f2[k]), u2), m2 = mul(proj, look);
      const draws = select(e2, planesOf(m2), ppu / 2, { coarser: 2 });
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.mirror.f);
      gl.viewport(0, 0, R.mirror.w, R.mirror.h);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      const u = use(P.lite);
      setView(u, m2, e2, time);
      drawAll(u, draws);
      const r2 = norm(cross(f2, u2));
      drawSky(e2, time, times(r2, t * aspect), times(cross(r2, f2), t), f2);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, R.mirror.t);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.main);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    const draws = select(eye, planesOf(m), ppu);
    // Depth first, then colour: the costly shading then runs only for what is really seen.
    let u = use(P.depth);
    gl.uniformMatrix4fv(u.uView, false, m);
    gl.colorMask(false, false, false, false);
    drawAll(u, draws);
    gl.colorMask(true, true, true, true);
    gl.depthFunc(gl.LEQUAL);
    u = use(P.solid);
    setView(u, m, eye, time);
    drawAll(u, draws);
    gl.depthFunc(gl.LESS);
    drawSky(eye, time, times(right, t * aspect), times(up, t), fwd);
    if (W) {
      copy(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.main);
      Object.assign(T, { uScene: [gl.TEXTURE_2D, R.scene.t], uDepth: [gl.TEXTURE_2D, R.depth], uMirror: [gl.TEXTURE_2D, R.mirror.t] });
      u = use(P.water);
      setView(u, m, eye, time);
      gl.uniform2f(u.uClip, near, far);
      if (B) {
        gl.uniform4fv(u.uBodyAt, live.flatMap((l) => [l[0], l[1], l[2], 1]));
        gl.uniform4fv(u.uBodyTurn, live.flatMap((l) => [l[4], l[5], l[6], l[7]]));
      }
      gl.bindVertexArray(waterVao);
      gl.disable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, waterCount, gl.UNSIGNED_INT, 0);
      gl.enable(gl.CULL_FACE);
    }
    gl.bindVertexArray(emptyVao);
    if (P.halo) {
      u = use(P.halo);
      setView(u, m, eye, time);
      gl.uniform3fv(u.uRight, right); gl.uniform3fv(u.uUp, up);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, halos.length);
      gl.disable(gl.BLEND); gl.depthMask(true);
    }
    copy(gl.COLOR_BUFFER_BIT);
    // Glow: shrink the picture step by step, then add the sizes back together.
    gl.disable(gl.DEPTH_TEST);
    const G = R.glow, pass = (prog, from, into) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, into?.f ?? null);
      gl.viewport(0, 0, into?.w ?? w, into?.h ?? h);
      T.uFrom = [gl.TEXTURE_2D, from.t];
      return use(prog);
    };
    G.forEach((g, i) => { gl.uniform1f(pass(P.down, i ? G[i - 1] : R.scene, g).uFirst, i ? 0 : 1); screen(); });
    T.uMeter = [gl.TEXTURE_2D, G[G.length - 1].t];
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    // The smallest one is only read, never added to: the exposure is measured from it.
    for (let i = G.length - 2; i >= 0; i--) { pass(P.up, G[i + 1], G[i]); screen(); }
    gl.disable(gl.BLEND);
    T.uGlow = [gl.TEXTURE_2D, G[0].t];
    pass(P.finish, R.scene, null);
    screen();
    gl.enable(gl.DEPTH_TEST);
    stats.triangles = draws.reduce((s, d) => s + (d.lod.count / 3) * d.n, 0);
    stats.draws = draws.length;
  }
  let waterVao = null, waterCount = 0;
  if (W) {
    const a = F.ring + 1, idx = [];
    for (let j = 0; j < F.rings; j++) for (let i = 0; i < F.ring; i++) { const q = j * a + i; idx.push(q, q + 1, q + a, q + 1, q + a + 1, q + a); }
    waterVao = gl.createVertexArray();
    gl.bindVertexArray(waterVao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    waterCount = idx.length;
  }

  // ----- looking around, and touching the water -----
  let manual = false, dirty = true;
  const keepUp = () => { if (W) view.eye[1] = Math.max(view.eye[1], W.level + W.waves * 0.8 + 0.25); dirty = true; };
  const orbit = (dx, dy) => {
    const d = sub(view.eye, view.target), r = Math.hypot(...d);
    const a = Math.atan2(d[0], d[2]) - dx, e = Math.min(1.5, Math.max(-0.05, Math.asin(d[1] / r) + dy));
    view.eye = [view.target[0] + r * Math.sin(a) * Math.cos(e), view.target[1] + r * Math.sin(e), view.target[2] + r * Math.cos(a) * Math.cos(e)];
    keepUp();
  };
  const zoom = (k) => {
    const d = sub(view.eye, view.target), r = Math.hypot(...d), n = Math.min(sceneRadius * 5, Math.max(sceneRadius * 0.06, r * k));
    view.eye = view.target.map((v, i) => v + (d[i] / r) * n);
    keepUp();
  };
  function touch(px, py) {
    if (!W) return;
    const aspect = innerWidth / innerHeight, t = lens(aspect), fwd = norm(sub(view.target, view.eye)), right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd);
    const a = ((px / innerWidth) * 2 - 1) * t * aspect, b = (1 - (py / innerHeight) * 2) * t;
    const d = fwd.map((v, k) => v + right[k] * a + up[k] * b);
    if (d[1] >= 0) return;
    const s = (W.level - view.eye[1]) / d[1], x = view.eye[0] + d[0] * s, z = view.eye[2] + d[2] * s;
    pool.poke(x, z, 0.35, 0.16);
    bodies.forEach((o, i) => {
      const g = S.geometries[S.bodies[i].geometry], away = [o.at[0] - x, o.at[2] - z], l = Math.hypot(...away);
      if (l < g.radius * S.bodies[i].scale) { o.vel[1] -= 0.5; o.spin[0] -= away[1] * 0.5; o.spin[2] += away[0] * 0.5; }
    });
  }
  const touches = new Map();
  let pinch = 0, moved = 0;
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); touches.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; moved = 0; });
  canvas.addEventListener('pointerup', (e) => { if (moved < 5 && touches.size === 1) touch(e.clientX, e.clientY); });
  for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, (e) => { touches.delete(e.pointerId); pinch = 0; });
  canvas.addEventListener('pointermove', (e) => {
    const p = touches.get(e.pointerId);
    if (!p) return;
    moved += Math.abs(e.clientX - p[0]) + Math.abs(e.clientY - p[1]);
    if (touches.size === 1) orbit((e.clientX - p[0]) * 0.005, (e.clientY - p[1]) * 0.005);
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) zoom(pinch / d);
      pinch = d;
    }
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false });
  addEventListener('keydown', (e) => {
    if (e.key === 'h') hud.hidden ^= true;
    if (e.key === 'r') { view.eye = S.camera.eye.slice(); view.target = S.camera.target.slice(); dirty = true; }
    const k = { ArrowLeft: [-0.08, 0], ArrowRight: [0.08, 0], ArrowUp: [0, 0.06], ArrowDown: [0, -0.06] }[e.key];
    if (k) { e.preventDefault(); orbit(...k); }
    if (e.key === '+' || e.key === '=') zoom(0.9);
    if (e.key === '-') zoom(1.1);
  });

  // ----- loop, with resolution that follows the GPU's speed -----
  function resize() {
    const r = Math.min(devicePixelRatio || 1, 1.5) * stats.scale;
    const w = Math.max(1, Math.round(innerWidth * r)), h = Math.max(1, Math.round(innerHeight * r));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; }
  }
  addEventListener('resize', resize);
  resize();
  const animated = !!W || S.sky.clouds > 0;
  let last = 0, sum = 0, n = 0, slow = 0, owed = 0;
  function loop(now) {
    if (manual) return;
    requestAnimationFrame(loop);
    const dt = now - last;
    last = now;
    if (dt < 250) { sum += dt; n++; }
    if (n >= 30) {
      stats.frameMs = sum / n;
      sum = n = 0;
      if (stats.frameMs > 22 && stats.scale > 0.45 && slow++ > 0) { stats.scale *= 0.85; slow = 0; resize(); }
      hud.textContent = `${S.title}  |  ${Math.round(1000 / stats.frameMs)} fps  |  ${stats.triangles.toLocaleString('en')} triangles  |  ${canvas.width}x${canvas.height}${W ? '  |  click the water' : ''}`;
    }
    owed = Math.min(owed + dt / 1000, 0.05);
    for (; owed >= TICK; owed -= TICK) { if (W) physics(); else clock += TICK; }
    if (W) publish();
    if (dirty || animated) { frame(); dirty = false; }
  }

  // ----- used by "hewn look" and "hewn bench" -----
  window.hewn = {
    stats, view, bodies, pool, touch, home: S.camera, bounds: S.bounds,
    shot(eye, to) { manual = true; stats.scale = 1; resize(); if (eye) { view.eye = eye; view.target = to; } frame(); gl.finish(); return { ...stats, glError: gl.getError() }; },
    run(seconds) { manual = true; for (let i = 0; i < seconds * 60; i++) physics(); publish(); },
    bench(w, h, frames) {
      manual = true;
      canvas.width = w; canvas.height = h;
      const px = new Uint8Array(4), times = [], cpu = [];
      const sync = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }; // waits until the GPU is really done
      for (let i = 0; i < 5; i++) { frame(); sync(); }
      for (let i = 0; i < frames; i++) {
        orbit((Math.PI * 2) / frames, 0);
        const t = performance.now();
        if (W) { physics(); publish(); }
        cpu.push(performance.now() - t);
        frame(); sync();
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b); cpu.sort((a, b) => a - b);
      const q = (l, p) => +l[Math.min(l.length - 1, Math.floor(l.length * p))].toFixed(2);
      return { gpu: stats.gpu, width: w, height: h, frames, medianMs: q(times, 0.5), p95Ms: q(times, 0.95), worstMs: q(times, 1), physicsMs: q(cpu, 0.5), glError: gl.getError() };
    },
  };
  requestAnimationFrame(loop);
})().catch((e) => {
  window.hewnError = String(e?.stack ?? e);
  document.querySelector('#hud').textContent = `Could not show the scene: ${e?.message ?? e}`;
});
