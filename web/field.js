/* Code city: the repository as a city made only of dots. Each file is a tower (height from lines, glow from how many files use it),
   amber marks where the program starts, coral marks a cycle, hairline arcs are real dependencies, one rim light on the horizon.
   Raw WebGL (three small draw calls), dot-matrix 2D canvas fallback. Used for the home screen, the boot
   screen and, through window.fdCity (alias fdGalaxy), any other canvas. Paused when hidden, offscreen or the tab is
   hidden; one still frame under reduced motion. Prefix: fd. */
(() => {
  const TAU = Math.PI * 2;
  const fdReduced = matchMedia('(prefers-reduced-motion: reduce)');
  const FD_STILL = new URLSearchParams(location.search).has('still');
  if (FD_STILL) document.documentElement.classList.add('fd-still'); // debug: static page, no CSS motion
  // sky, mint, amber, coral, lime, pink
  const FD_PAL = [[79, 179, 255], [62, 230, 193], [255, 181, 71], [255, 122, 107], [155, 225, 93], [255, 143, 184]];
  const fdLight = () => { const t = document.documentElement.dataset.theme; return t === 'light' || (!t && matchMedia('(prefers-color-scheme: light)').matches); };
  const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
  const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

  let cc = null;
  function fdRgb(c) {
    if (Array.isArray(c)) return c;
    if (typeof c !== 'string') return FD_PAL[0];
    cc ||= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    cc.clearRect(0, 0, 1, 1); cc.fillStyle = '#4fb3ff'; cc.fillStyle = c; cc.fillRect(0, 0, 1, 1);
    const d = cc.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]];
  }
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // ---- data: turn any graph into { mods:[{name,rgb}], files:[{m,loc,dep,path}], edges:[[i,j]] } ----
  function fdNorm(graph) {
    const mods = (Array.isArray(graph.modules) ? graph.modules : Object.values(graph.modules || {})).slice(0, 12);
    const col = (m, i) => fdRgb(m.color ?? (typeof modColor === 'function' ? modColor(m.id ?? i) : FD_PAL[i % 6]));
    const byId = new Map(); mods.forEach((m, i) => byId.set(+(m.id ?? i), i));
    const raw = Array.isArray(graph.files) ? graph.files : Object.values(graph.files || {});
    const files = [], idx = new Map(), cyc = new Set();
    try { for (const c of graph.findings?.cycles || []) for (const p of c) cyc.add(p); for (const b of graph.findings?.broken || []) cyc.add(b.file); } catch {}
    for (const f of raw) {
      const m = byId.get(+f.module);
      if (m == null) continue;
      idx.set(f.path, files.length); files.push({ m, loc: Math.max(1, +f.loc || 1), dep: (f.dependents || []).length, out: (f.deps || []).length, entry: !!f.entry, cyc: cyc.has(f.path), path: f.path || '' });
    }
    const edges = [];
    for (const e of graph.edges || []) { const a = idx.get(e.from), b = idx.get(e.to); if (a != null && b != null && a !== b) edges.push([a, b]); }
    return { mods: mods.map((m, i) => ({ name: m.name || '', rgb: col(m, i) })), files, edges, real: true, fn: +(graph.stats && graph.stats.functions) || 0 };
  }
  function fdSynth(arms, total) {
    const R = rng(11), A = (arms && arms.length ? arms : FD_PAL.slice(0, 5).map((c) => ({ color: c, weight: 1 }))).slice(0, 12);
    const tw = A.reduce((s, a) => s + (+a.weight || 1), 0), mods = A.map((a, i) => ({ name: a.name || '', rgb: fdRgb(a.color ?? FD_PAL[i % 6]) }));
    const files = [], dirs = ['core', 'util', 'api', 'ui', 'db', 'cli'];
    A.forEach((a, mi) => {
      const n = Math.max(6, Math.round(total * (+a.weight || 1) / tw));
      for (let k = 0; k < n; k++) {
        const loc = Math.round(Math.exp(2.6 + R() * 5.2 + (R() < 0.08 ? 1 : 0)));
        files.push({ m: mi, loc, dep: Math.floor(Math.pow(R(), 3.2) * 24), out: Math.floor(R() * 6), entry: k === 0 && mi < 3, cyc: false, path: `${mi}/${dirs[Math.floor(R() * dirs.length)]}/${k}` });
      }
    });
    const edges = [], byM = A.map((_, mi) => files.map((f, i) => (f.m === mi ? i : -1)).filter((i) => i >= 0));
    for (let i = 0; i < files.length; i++) {
      if (R() > 0.4) continue;
      const own = byM[files[i].m], cross = R() < 0.28, pool = cross ? byM[Math.floor(R() * byM.length)] : own;
      const j = pool[Math.floor(R() * pool.length)]; if (j !== i) edges.push([i, j]);
    }
    return { mods, files, edges };
  }

  // ---- layout: districts packed in shelves, buildings on a grid with small sub-block streets ----
  function fdBuild(city) {
    const MAXB = 900, SG = 0.38, PAD = 0.45, STREET = 1.3;
    let files = city.files.map((f, i) => ({ ...f, i }));
    if (files.length > MAXB) {
      const per = city.mods.map((_, m) => files.filter((f) => f.m === m).sort((a, b) => b.dep - a.dep || b.loc - a.loc));
      const keep = []; per.forEach((l) => keep.push(...l.slice(0, Math.max(6, Math.round(MAXB * l.length / files.length)))));
      files = keep;
    }
    const D = city.mods.map((m, mi) => {
      const list = files.filter((f) => f.m === mi).sort((a, b) => (a.path < b.path ? -1 : 1));
      const n = list.length, cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.1))), rows = Math.max(1, Math.ceil(n / cols));
      return { mi, list, cols, rows, w: cols + Math.floor((cols - 1) / 3) * SG + PAD * 2, d: rows + Math.floor((rows - 1) / 3) * SG + PAD * 2, x: 0, z: 0 };
    }).filter((d) => d.list.length);
    const order = [...D].sort((a, b) => b.w * b.d - a.w * a.d);
    const area = D.reduce((s, d) => s + (d.w + STREET) * (d.d + STREET), 0), Wt = Math.max(...D.map((d) => d.w), Math.sqrt(area * 1.45));
    const rowsL = []; let cur = [], cw = 0;
    for (const d of order) { if (cur.length && cw + d.w + STREET > Wt) { rowsL.push(cur); cur = []; cw = 0; } cur.push(d); cw += d.w + STREET; }
    if (cur.length) rowsL.push(cur);
    let z = 0; const totalD = rowsL.reduce((s, r) => s + Math.max(...r.map((d) => d.d)) + STREET, 0);
    for (const r of rowsL) {
      const rw = r.reduce((s, d) => s + d.w + STREET, 0) - STREET, rd = Math.max(...r.map((d) => d.d)); let x = -rw / 2;
      for (const d of r) { d.x = x + d.w / 2; d.z = z + rd / 2 - totalD / 2 + STREET / 2; x += d.w + STREET; }
      z += rd + STREET;
    }
    const maxDep = Math.max(1, ...files.map((f) => f.dep)), B = [], at = new Map();
    D.forEach((d, di) => {
      d.order = di;
      d.list.forEach((f, k) => {
        const c = k % d.cols, r = Math.floor(k / d.cols), R = rng(f.i * 7919 + 3);
        const x = d.x - d.w / 2 + PAD + c + Math.floor(c / 3) * SG + 0.5, zz = d.z - d.d / 2 + PAD + r + Math.floor(r / 3) * SG + 0.5;
        const size = f.loc < 40 ? 0.42 : f.loc < 160 ? 0.56 : f.loc < 500 ? 0.7 : 0.84, s = size * (0.92 + R() * 0.1);
        const h = 0.12 + 3.2 * Math.pow(Math.log1p(f.loc) / Math.log1p(2500), 1.35);
        at.set(f.i, B.length);
        B.push({ name: (f.path || '').split('/').pop(), loc: f.loc, path: f.path, entry: f.entry, cyc: f.cyc, out: f.out || 0, x, z: zz, hw: s / 2, hd: s / 2 * (0.85 + R() * 0.3), h, g: Math.min(1, Math.log1p(f.dep) / Math.log1p(Math.max(6, maxDep))), m: d.mi, di, rnd: R() });
      });
    });
    let R2 = 1; for (const b of B) R2 = Math.max(R2, Math.hypot(Math.abs(b.x) + b.hw, Math.abs(b.z) + b.hd)); for (const d of D) R2 = Math.max(R2, Math.hypot(Math.abs(d.x) + d.w / 2, Math.abs(d.z) + d.d / 2));
    const sc = 1 / R2; for (const b of B) { b.x *= sc; b.z *= sc; b.hw *= sc; b.hd *= sc; b.h *= sc; } for (const d of D) { d.x *= sc; d.z *= sc; d.w *= sc; d.d *= sc; }
    // links: cross-district first, then those leading to the most used files
    const L = []; for (const [a, b] of city.edges) { const A = at.get(a), Bb = at.get(b); if (A != null && Bb != null) L.push([A, Bb, (B[A].m !== B[Bb].m ? 1000 : 0) + city.files[b].dep]); }
    L.sort((p, q) => q[2] - p[2]);
    return { D, B, L: L.slice(0, 40), mods: city.mods, nd: D.length, sc, real: !!city.real, fn: city.fn || 0 };
  }

  // ---- geometry: everything is a dot. Facade lattices, roofs, ground, stars, plus a few hairlines. ----
  const PS = 14; // point stride: pos3 normal3 b4 (h, delay, glow, rnd) k4 (kind, size, section, tag)
  const LS = 11; // line stride: pos3 rgba4 g4 (mode, phase, 0, 0)
  const MAXPTS = 60000;
  function fdGeom(C) {
    const P = [], Ln = [], SK = 1.0;
    const pt = (x, y, z, nx, ny, nz, h, dl, g, r, kind, size, sec, tag) => P.push(x, y, z, nx, ny, nz, h, dl, g, r, kind, size, sec, tag || 0);
    // facade spacing: fine, but never more than MAXPTS dots in all
    const base = 0.14 * (C.sc || 0.1);
    let est = 0; for (const b of C.B) { const w = b.hw * 2, d = b.hd * 2; est += (2 * (w + d) * b.h + w * d) / (base * base); }
    const sp = base * Math.max(1, Math.sqrt(est / MAXPTS));
    const entries = C.B.map((b, i) => i).filter((i) => C.B[i].entry).sort((a, b) => C.B[b].out - C.B[a].out).slice(0, 4);
    const beams = C.B.map((b, i) => i).sort((a, b) => C.B[b].g - C.B[a].g).slice(0, C.real ? 2 : 2);
    for (const b of C.B) {
      const R = rng(((b.x * 9973) | 0) + ((b.z * 7919) | 0) + 5), x0 = b.x - b.hw, x1 = b.x + b.hw, z0 = b.z - b.hd, z1 = b.z + b.hd;
      const dl = (b.di / Math.max(1, C.nd)) * 0.4 + b.rnd * 0.25, tag = b.cyc ? 1 : 0, rows = Math.max(2, Math.round(b.h / sp));
      const face = (ax, nx, nz, w, fx) => { // ax: along-face unit vector (x or z); w: length
        const cols = Math.max(2, Math.round(w / sp));
        for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
          const u = (i + 0.5) / cols, yu = (j + 0.5) / rows, x = fx(u)[0], z = fx(u)[1];
          pt(x, yu, z, nx, 0, nz, b.h, dl, b.g, R(), 0, 1.9, b.m, tag);
        }
      };
      face(0, 0, 1, b.hw * 2, (u) => [x0 + u * b.hw * 2, z1]); face(0, 0, -1, b.hw * 2, (u) => [x0 + u * b.hw * 2, z0]);
      face(1, 1, 0, b.hd * 2, (u) => [x1, z0 + u * b.hd * 2]); face(1, -1, 0, b.hd * 2, (u) => [x0, z0 + u * b.hd * 2]);
      const rc = Math.max(2, Math.round(b.hw * 2 / sp)), rr = Math.max(2, Math.round(b.hd * 2 / sp));
      for (let i = 0; i < rc; i++) for (let j = 0; j < rr; j++) pt(x0 + (i + 0.5) / rc * b.hw * 2, 1, z0 + (j + 0.5) / rr * b.hd * 2, 0, 1, 0, b.h, dl, b.g, R(), 1, 2.2, b.m, tag);
      // footprint: dots that land on the ground, one cluster per file read
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) pt(x0 + (i + 0.5) / 3 * b.hw * 2, 0, z0 + (j + 0.5) / 3 * b.hd * 2, 0, 1, 0, 0, b.rnd * 0.85, 0, R(), 7, 1.5, b.m, tag);
    }
    // ground: a sparse dot grid that falls away like a planet surface
    const G = 3.2, gs = 0.075;
    for (let x = -G; x <= G + 1e-6; x += gs) for (let z = -G; z <= G + 1e-6; z += gs) { const r = Math.hypot(x, z); pt(x, 0, z, 0, 1, 0, 0, 0, 0.36 * (1 - Math.min(1, r / (G * 1.1))) + 0.04, 0, 2, 1.25, -1); }
    // a very faint dotted outline around each district
    for (const d of C.D) {
      const x0 = d.x - d.w / 2, x1 = d.x + d.w / 2, z0 = d.z - d.d / 2, z1 = d.z + d.d / 2, st = 0.03;
      for (let x = x0; x <= x1; x += st) { pt(x, 0.001, z0, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); pt(x, 0.001, z1, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); }
      for (let z = z0; z <= z1; z += st) { pt(x0, 0.001, z, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); pt(x1, 0.001, z, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); }
    }
    // distant stars
    const S = rng(99);
    for (let i = 0; i < 420; i++) { const th = S() * TAU, y = 0.04 + S() * 0.96, r = 12 + S() * 10, q = Math.sqrt(1 - y * y); pt(Math.cos(th) * q * r, y * r * 0.8, Math.sin(th) * q * r, 0, 0, 0, 0, 0, 0.18 + S() * 0.35, S(), 3, 1.0, -1); }
    // markers: amber where the program starts, coral for a cycle or a broken file
    for (const i of entries) { const b = C.B[i]; pt(b.x, b.h + 0.008, b.z, 0, 1, 0, 0, 0, 1, 0, 4, 7, b.m); }
    for (const b of C.B) if (b.cyc) pt(b.x, b.h + 0.008, b.z, 0, 1, 0, 0, 0, 1, 0, 6, 6, b.m);
    // hairlines: rings under the amber markers, faint beams over the most used files, and the links
    const ln = (a, bq, c, mode, ph) => { Ln.push(a[0], a[1], a[2], c[0], c[1], c[2], c[3], mode, ph, 0, 0, bq[0], bq[1], bq[2], c[0], c[1], c[2], c[4] ?? c[3], mode, ph, 0, 0); };
    for (const i of entries) {
      const b = C.B[i], rad = 0.03; let prev = null;
      for (let k = 0; k <= 16; k++) { const a = (k / 16) * TAU, p = [b.x + Math.cos(a) * rad, b.h + 0.008, b.z + Math.sin(a) * rad]; if (prev) ln(prev, p, [1, 0.71, 0.28, 0.6], 2, i * 0.37); prev = p; }
    }
    for (const i of beams) { const b = C.B[i]; ln([b.x, b.h, b.z], [b.x, b.h + 0.5, b.z], [0.85, 0.92, 1, 0.34, 0], 3, 0); }
    const SEG = 14;
    C.L.forEach(([a, b], li) => {
      const A = C.B[a], Bq = C.B[b], len = Math.hypot(A.x - Bq.x, A.z - Bq.z), arc = 0.03 + len * 0.2;
      const p = (s) => [A.x + (Bq.x - A.x) * s, A.h + (Bq.h - A.h) * s + 4 * s * (1 - s) * arc + 0.006, A.z + (Bq.z - A.z) * s];
      for (let k = 0; k < SEG; k++) ln(p(k / SEG), p((k + 1) / SEG), [0.92, 0.95, 1, 0.25], 1, 0);
    });
    return { pts: new Float32Array(P), lines: lnArr(Ln) };
  }
  // ln() pushes two vertices as one flat run of 2*LS floats
  const lnArr = (a) => new Float32Array(a);

  // 4x4 column-major helpers
  const mMul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
  const FOV = 38 * Math.PI / 180, TANH = Math.tan(FOV / 2), NEAR = 0.01, FAR = 40;
  function mP(aspect, ox, oy) {
    const f = 1 / TANH, m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (FAR + NEAR) / (NEAR - FAR); m[11] = -1; m[14] = 2 * FAR * NEAR / (NEAR - FAR); m[8] = -ox; m[9] = -oy; return m;
  }
  function mLook(e, c) {
    let f = [c[0] - e[0], c[1] - e[1], c[2] - e[2]]; const fl = Math.hypot(...f) || 1; f = f.map((v) => v / fl);
    let s = [-f[2], 0, f[0]]; const sl = Math.hypot(...s) || 1; s = s.map((v) => v / sl);
    const u = [s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]];
    return new Float32Array([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -(s[0] * e[0] + s[1] * e[1] + s[2] * e[2]), -(u[0] * e[0] + u[1] * e[1] + u[2] * e[2]), f[0] * e[0] + f[1] * e[1] + f[2] * e[2], 1]);
  }
  const dropY = (x, z) => -(x * x + z * z) * 0.1; // the ground bends away like a planet

  const RISE = `float riseOf(float delay, float prog) { float t = clamp((prog - delay) / 0.3, 0., 1.); float k = t - 1.; return t >= 1. ? 1. : max(0., 1. + 2.3 * k * k * k + 1.3 * k * k); }`;
  const VS_P = `attribute vec3 aP; attribute vec3 aN; attribute vec4 aB; attribute vec4 aK;
uniform mat4 uMV, uP; uniform float uT, uLand, uRise, uTrail, uLit, uPx, uDn, uHi, uHiAmt, uLight, uFogN, uFogF;
varying vec3 vC; varying float vA;
${RISE}
void main(){
  float kind = aK.x; vec3 p = aP; float a = 1.; float rise = 1.; float lt = 1.;
  if (kind < 1.5) { rise = riseOf(aB.y, uRise); p.y = aP.y * aB.x * rise; }
  if (kind > 6.5) { lt = clamp((uLand - aB.y) / 0.16, 0., 1.); p.y = (1. - lt) * 0.22; }
  if (kind < 2.5 || kind > 3.5) p.y += -(p.x * p.x + p.z * p.z) * 0.1;
  vec4 v = uMV * vec4(p, 1.); gl_Position = uP * v;
  float dep = length(v.xyz);
  float f = smoothstep(uFogN, uFogF, dep);
  vec3 base = uLight > 0.5 ? vec3(0.17, 0.19, 0.24) : vec3(0.91, 0.93, 0.95);
  vec3 col = base; float sz = aK.y;
  float ghost = 0.5 + 0.1 * sin(uT * 0.55 + aB.w * 6.2832);
  if (kind < 1.5) {
    vec3 nv = (uMV * vec4(aN, 0.)).xyz;
    float facing = dot(nv, -normalize(v.xyz));
    vec3 L = normalize(vec3(-0.55, 0.55, 0.62));
    float fac = max(0., dot(normalize(nv), L));
    float br = kind > 0.5 ? 0.9 : (0.2 + 0.8 * fac) * (0.26 + 0.74 * pow(aP.y, 1.3));
    float vis = mix(1., step(aB.w, 0.6 + 0.4 * aB.z), uLit);
    a = br * mix(ghost, 1., uLit) * vis * (facing > 0.03 ? 1. : 0.);
    a *= clamp((rise - aP.y * 0.5) * 2., 0., 1.);
    col = mix(base, vec3(1., 0.48, 0.42), aB.z * 0. + aK.w * uLit);
  } else if (kind < 2.5) { a = aB.z * mix(0.75, 1., uLit); }
  else if (kind < 3.5) { a = aB.z * (0.8 + 0.2 * sin(uT * 0.7 + aB.w * 40.)); f = 0.; }
  else if (kind < 4.5) { float s = smoothstep(0.55, 0.9, uLit); a = s * (0.65 + 0.35 * sin(uT * 2.2)); col = vec3(1., 0.71, 0.28); sz *= 0.85 + 0.25 * sin(uT * 2.2); }
  else if (kind < 5.5) { a = uTrail * smoothstep(0.3, 0.6, uLit + 0.4) * 0.9; }
  else if (kind < 6.5) { a = smoothstep(0.55, 0.9, uLit); col = vec3(1., 0.48, 0.42); }
  else { a = 0.95 * lt * mix(1., 0.7, uLit); a *= lt; }
  if (uHi > -0.5 && aK.z > -0.5) a *= mix(1., abs(aK.z - uHi) < 0.5 ? 1.8 : 0.22, uHiAmt);
  a *= (1. - f);
  float near = clamp(uDn / dep, 0.7, 1.8);
  gl_PointSize = max(sz * uPx * near, uPx * 1.1);
  vC = col; vA = a * (uLight > 0.5 ? 1.8 : 1.);
}`;
  const FS_P = `precision mediump float; varying vec3 vC; varying float vA;
void main(){ float l = length(gl_PointCoord * 2. - 1.); if (l > 1.) discard; float m = 1. - smoothstep(0.5, 1., l); float a = min(1., m * vA); gl_FragColor = vec4(vC * a, a); }`;
  const VS_L = `attribute vec3 aP; attribute vec4 aC; attribute vec4 aG;
uniform mat4 uMV, uP; uniform float uT, uTrail, uLit, uLight, uFogN, uFogF;
varying vec4 vC;
void main(){
  vec3 p = aP; p.y += -(p.x * p.x + p.z * p.z) * 0.1;
  vec4 v = uMV * vec4(p, 1.); gl_Position = uP * v;
  float a = aC.a; float mode = aG.x;
  if (mode > 0.5 && mode < 1.5) a *= uTrail * smoothstep(0.2, 0.6, uLit + 0.4);
  else if (mode > 1.5 && mode < 2.5) a *= smoothstep(0.55, 0.9, uLit) * (0.55 + 0.45 * sin(uT * 2.2 + aG.y));
  else if (mode > 2.5) a *= smoothstep(0.55, 0.9, uLit);
  a *= 1. - smoothstep(uFogN, uFogF, length(v.xyz));
  vec3 c = uLight > 0.5 && mode < 1.5 ? vec3(0.2, 0.22, 0.28) : aC.rgb;
  vC = vec4(c, a * (uLight > 0.5 ? 1.6 : 1.));
}`;
  const FS_L = `precision mediump float; varying vec4 vC; void main(){ gl_FragColor = vec4(vC.rgb * vC.a, vC.a); }`;
  // the rim light: a bright thin atmosphere edge along a very large circle, haze above it
  const VS_R = `attribute vec2 aQ; void main(){ gl_Position = vec4(aQ, 0., 1.); }`;
  const FS_R = `precision mediump float; uniform vec3 uC; uniform vec2 uRes; uniform float uK, uLight, uDpr;
void main(){
  vec2 p = gl_FragCoord.xy; float d = distance(p, uC.xy) - uC.z;
  float line = exp(-d * d / (2. * (0.8 * uDpr) * (0.8 * uDpr)));
  float outer = d > 0. ? exp(-d / (0.035 * uRes.y)) * 0.5 + exp(-d / (0.17 * uRes.y)) * 0.1 : exp(d / (0.012 * uRes.y)) * 0.16;
  float side = mix(0.22, 1., 1. - smoothstep(0.18 * uRes.x, 0.62 * uRes.x, abs(p.x - uC.x)));
  float I = (line * 0.95 + outer) * uK * side;
  if (uLight > 0.5) { float s = I * 0.22; gl_FragColor = vec4(vec3(0.42, 0.46, 0.56) * s, s); }
  else gl_FragColor = vec4(vec3(0.78, 0.9, 1.) * I, I);
}`;

  /* fdCity(canvas, opts): draws the repository as a city of dots into any canvas.
     opts: { graph (the app graph, S.G), interactive, still, progress, arms (only used when there is no graph) }.
     Returns { setProgress(v), setGraph(graph), setArms(arms), highlight(sectionIndex|null), fly(ms), destroy() }. */
  function fdCity(canvas, opts = {}) {
    const o = opts, I = o._i || {};
    let city = null, gl = null, ctx2 = null, dead = false, geo = null, bufs = {}, sparks = null, tipEl = null;
    const st = { W: 0, H: 0, dpr: 1, res: 1, light: fdLight(), t: 3.2, tPrev: 0, raf: 0, active: false, inView: true, vis: false, tShow: 0, mx: -1, my: -1, mv: false, cam: null,
      prog: o.progress ?? 1, shown: o.progress ?? 1, ptx: 0, pty: 0, px: 0, py: 0, hi: -1, hiAmt: 0, hiT: 0, fly: null, fsum: 0, fcnt: 0, dirty: true };
    const still = () => o.still || FD_STILL || fdReduced.matches;
    const stage = !!I.stage;

    function source(g, arms) {
      let gg = g || o.graph;
      if (!gg && !arms && !o.arms && typeof S !== 'undefined' && S.G && !I.synthOnly) gg = S.G;
      try { if (gg && gg.files) { const n = fdNorm(gg); if (n.files.length) return n; } } catch {}
      return fdSynth(arms || o.arms, 140);
    }
    function rebuild(g, arms) { city = fdBuild(source(g, arms)); geo = fdGeom(city); sparks = new Float32Array(city.L.length * PS); upload(); st.dirty = true; }
    function upload() {
      if (!gl || !geo) return;
      const mk = (k, arr, dyn) => { const b = bufs[k] || (bufs[k] = gl.createBuffer()); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, dyn ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); };
      mk('pts', geo.pts); mk('lines', geo.lines); mk('sp', sparks, true);
      if (!bufs.q) { bufs.q = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.q); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); }
    }
    function initGL() {
      gl = null; bufs = {};
      try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false }); } catch {}
      if (!gl) { try { ctx2 = canvas.getContext('2d'); } catch {} return; }
      const mkp = (vs, fs) => {
        const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
        const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
        p.u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; p.u[nm] = gl.getUniformLocation(p, nm); } return p;
      };
      st.pP = mkp(VS_P, FS_P); st.pL = mkp(VS_L, FS_L); st.pR = mkp(VS_R, FS_R);
      if (!st.pP || !st.pL || !st.pR) { gl = null; try { ctx2 = canvas.getContext('2d'); } catch {} }
    }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { initGL(); upload(); st.dirty = true; kick(); });

    function size() {
      const W = canvas.clientWidth || innerWidth, H = canvas.clientHeight || innerHeight, dpr = Math.min(2, devicePixelRatio || 1) * st.res;
      if (W === st.W && H === st.H && dpr === st.dpr) return;
      st.W = W; st.H = H; st.dpr = dpr; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); st.dirty = true;
    }

    function camera(now) {
      const W = st.W, H = st.H, lay = I.layout ? I.layout(W, H) : { r: Math.min(W * 0.5, H * 0.9), cy: 0.55, cx: 0.5, rim: 0.4 };
      let ent = 1; if (!stage && !still()) ent = Math.min(1, (now - st.tShow) / (I.entrance || 1800));
      let fl = 0; if (st.fly) { fl = Math.min(1, (now - st.fly.t0) / st.fly.ms); fl = fl * fl * (3 - 2 * fl); }
      const Dn = (H / 2) / (lay.r * TANH) * 1.25;
      const D = Dn * (1 + (1 - ease(ent)) * 0.4) * (1 - 0.94 * fl);
      const yaw = still() ? 0.75 : 0.75 + st.t * 0.03 + st.px * 0.38 + fl * 0.5;
      const pitch = (21 * Math.PI / 180 + st.py * 0.09) * (1 - 0.6 * fl);
      const ty = 0.05 * (1 - fl) + 0.035 * fl;
      const eye = [Math.sin(yaw) * Math.cos(pitch) * D, ty + Math.sin(pitch) * D, Math.cos(yaw) * Math.cos(pitch) * D];
      const ox = lay.cx != null ? (2 * lay.cx - 1) : 0, oy = (1 - 2 * lay.cy) * (1 - fl);
      return { MV: mLook(eye, [0, ty, 0]), P: mP(W / H, ox * (1 - fl), oy), Dn, ent, fl, lay };
    }

    // what the scene shows at a given progress: files land, towers rise, calls are traced, ideas light up
    function params(now, prog) {
      let land = 1, rise = 1, trail = 1, lit = I.lit ?? 1;
      if (stage) {
        land = Math.min(1, Math.max(0, (prog - 0.05) / 0.6)); rise = Math.min(1, Math.max(0, (prog - 0.64) / 0.15));
        trail = Math.min(1, Math.max(0, (prog - 0.77) / 0.14)); lit = smooth((prog - 0.9) / 0.09);
      } else if (!still()) { const e = Math.min(1, (now - st.tShow) / (I.entrance || 1800)); rise = e; trail = (I.lit ?? 1) > 0.5 ? smooth((e - 0.75) / 0.25) : 0; }
      if (!stage && still()) trail = (I.lit ?? 1) > 0.5 ? 1 : 0;
      return { land, rise, trail, lit };
    }

    function frame(now) {
      size();
      const raw = now - st.tPrev; st.tPrev = now;
      if (!still()) st.t += (raw > 100 ? 16 : raw) / 1000;
      const k = still() ? 0 : Math.min(3, Math.max(0.2, raw / 16.667));
      st.light = fdLight();
      st.shown += (st.prog - st.shown) * (still() ? 1 : Math.min(1, 0.07 * k));
      if (Math.abs(st.prog - st.shown) < 0.002) st.shown = st.prog;
      const pe = still() ? 0 : Math.min(1, 0.025 * k); st.px += (st.ptx - st.px) * pe; st.py += (st.pty - st.py) * pe;
      if (st.hiAmt !== st.hiT) { st.hiAmt += (st.hiT - st.hiAmt) * Math.min(1, 0.12 * Math.max(k, 0.5)); if (Math.abs(st.hiAmt - st.hiT) < 0.01) st.hiAmt = st.hiT; }
      const cam = camera(now); st.cam = cam;
      const pr = params(now, Math.min(1, Math.max(0, st.shown)));
      if (gl && city) drawGL(cam, pr); else if (ctx2 && city) draw2d(cam, pr);
      if (st.mv) { st.mv = false; pick(); }
      if (!still() && st.active) { // adapt: lower the render resolution when frames run long
        st.fsum += raw; st.fcnt++;
        if (st.fcnt >= 30) { const avg = st.fsum / st.fcnt; if (avg > 26 && st.res > 0.55) { st.res = Math.max(0.55, st.res * (avg > 50 ? 0.6 : 0.82)); size(); } st.fsum = 0; st.fcnt = 0; }
      }
      st.dirty = false;
      if (st.fly && now - st.fly.t0 > st.fly.ms + 60) st.fly = null;
    }

    const attrs = (p, stride, list) => { for (const [n, sz, off] of list) { const l = gl.getAttribLocation(p, n); if (l < 0) continue; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, sz, gl.FLOAT, false, stride * 4, off * 4); } };
    const PA = [['aP', 3, 0], ['aN', 3, 3], ['aB', 4, 6], ['aK', 4, 10]];
    function sparkUpdate(pr) {
      const C = city; let n = 0;
      C.L.forEach(([a, b], li) => {
        const A = C.B[a], Bq = C.B[b], len = Math.hypot(A.x - Bq.x, A.z - Bq.z), arc = 0.03 + len * 0.2, s = (st.t * 0.12 + li * 0.618) % 1, o = n * PS;
        const f = sparks; f[o] = A.x + (Bq.x - A.x) * s; f[o + 1] = A.h + (Bq.h - A.h) * s + 4 * s * (1 - s) * arc + 0.006; f[o + 2] = A.z + (Bq.z - A.z) * s;
        f[o + 3] = 0; f[o + 4] = 0; f[o + 5] = 0; f[o + 6] = 0; f[o + 7] = 0; f[o + 8] = 0; f[o + 9] = 0; f[o + 10] = 5; f[o + 11] = 3; f[o + 12] = -1; f[o + 13] = 0; n++;
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, bufs.sp); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sparks); return n;
    }
    function drawGL(cam, pr) {
      const L = st.light, Pp = st.pP, Pl = st.pL, Pr = st.pR, W = canvas.width, H = canvas.height, dpr = st.dpr;
      gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, L ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      const fogN = cam.Dn * 0.85, fogF = cam.Dn * 2.2;
      // rim light first, behind everything
      const lay = cam.lay, R = W * 1.25, rimTop = (lay.rim ?? 0.4) * H + st.py * H * 0.02;
      gl.useProgram(Pr); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.q);
      const q = gl.getAttribLocation(Pr, 'aQ'); gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, 2, gl.FLOAT, false, 8, 0);
      gl.uniform3f(Pr.u.uC, W / 2 + st.px * W * 0.03, (H - rimTop) - R, R); gl.uniform2f(Pr.u.uRes, W, H); gl.uniform1f(Pr.u.uDpr, dpr); gl.uniform1f(Pr.u.uLight, L ? 1 : 0);
      const ent = stage ? 0.35 + 0.65 * Math.min(1, st.shown) : (still() ? 1 : ease(cam.ent));
      gl.uniform1f(Pr.u.uK, (I.rimK ?? 1) * ent * (0.92 + 0.08 * Math.sin(st.t * 0.8)));
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disableVertexAttribArray(q);
      // dots
      const setCommon = (p) => { gl.uniformMatrix4fv(p.u.uMV, false, cam.MV); gl.uniformMatrix4fv(p.u.uP, false, cam.P); for (const [n, v] of [['uT', st.t], ['uTrail', pr.trail], ['uLit', pr.lit], ['uLight', L ? 1 : 0], ['uFogN', fogN], ['uFogF', fogF]]) gl.uniform1f(p.u[n], v); };
      gl.useProgram(Pl); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.lines); attrs(Pl, LS, [['aP', 3, 0], ['aC', 4, 3], ['aG', 4, 7]]); setCommon(Pl);
      gl.drawArrays(gl.LINES, 0, geo.lines.length / LS);
      gl.useProgram(Pp); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.pts); attrs(Pp, PS, PA); setCommon(Pp);
      for (const [n, v] of [['uLand', pr.land], ['uRise', pr.rise], ['uPx', dpr * 1.0], ['uDn', cam.Dn], ['uHi', st.hi], ['uHiAmt', st.hiAmt]]) gl.uniform1f(Pp.u[n], v);
      gl.drawArrays(gl.POINTS, 0, geo.pts.length / PS);
      if (pr.trail > 0.02 && pr.lit > 0.3) { const n = sparkUpdate(pr); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.sp); attrs(Pp, PS, PA); gl.drawArrays(gl.POINTS, 0, n); }
      for (let a = 0; a < 8; a++) gl.disableVertexAttribArray(a);
    }

    // 2D fallback: the same dots through the same camera
    function draw2d(cam, pr) {
      const c = ctx2, W = st.W, H = st.H, MV = cam.MV, P = cam.P, L = st.light, dpr = st.dpr, pts = geo.pts;
      c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
      const lay = cam.lay, rimY = (lay.rim ?? 0.4) * H, R = W * 1.25;
      c.lineWidth = 1.2; c.strokeStyle = L ? 'rgba(90,100,125,0.25)' : 'rgba(200,225,255,0.7)'; c.beginPath(); c.arc(W / 2, rimY + R, R, 0, TAU); c.stroke();
      c.strokeStyle = L ? 'rgba(90,100,125,0.08)' : 'rgba(200,225,255,0.12)'; c.lineWidth = 8; c.stroke();
      const n = pts.length / PS, step = Math.max(1, Math.floor(n / 16000)), col = L ? '40,46,60' : '233,237,243';
      for (let i = 0; i < n; i += step) {
        const o = i * PS, kind = pts[o + 10]; if (kind > 1.5 && kind !== 2 && kind !== 4) continue;
        let x = pts[o], y = pts[o + 1], z = pts[o + 2];
        if (kind < 1.5) { const t = Math.min(1, Math.max(0, (pr.rise - pts[o + 7]) / 0.3)); y *= pts[o + 6] * t; if (t <= 0) continue; }
        y += dropY(x, z);
        const vx = MV[0] * x + MV[4] * y + MV[8] * z + MV[12], vy = MV[1] * x + MV[5] * y + MV[9] * z + MV[13], vz = MV[2] * x + MV[6] * y + MV[10] * z + MV[14];
        if (vz > -0.02) continue;
        if (kind < 1.5) { const nx = pts[o + 3], ny = pts[o + 4], nz = pts[o + 5], fz = (MV[2] * nx + MV[6] * ny + MV[10] * nz) * vz * -1 + (MV[0] * nx + MV[4] * ny + MV[8] * nz) * vx * -1 * 0; if ((MV[2] * nx + MV[6] * ny + MV[10] * nz) > 0.05) continue; }
        const sx = ((P[0] * vx + P[8] * vz) / -vz * 0.5 + 0.5) * W, sy = (0.5 - (P[5] * vy + P[9] * vz) / -vz * 0.5) * H, f = 1 - smooth((Math.hypot(vx, vy, vz) - cam.Dn * 0.85) / (cam.Dn * 1.35));
        let a = kind === 2 ? pts[o + 8] : kind === 4 ? 0.9 : (0.25 + 0.5 * pts[o + 5 + 0]) * (pr.lit > 0.5 ? (pts[o + 9] < 0.6 + 0.4 * pts[o + 8] ? 1 : 0) : 0.3) * (0.3 + 0.7 * Math.pow(pts[o + 1], 1.3));
        a *= f * (L ? 1.8 : 1); if (a < 0.03) continue;
        c.fillStyle = kind === 4 ? 'rgba(255,181,71,0.9)' : `rgba(${col},${Math.min(1, a).toFixed(2)})`; const s = kind === 4 ? 4 : 1.6; c.fillRect(sx - s / 2, sy - s / 2, s, s);
      }
    }

    // hover: the nearest rooftop under the pointer names its file
    function pick() {
      if (!I.tip || !st.cam || !city || !city.real) return hideTip();
      const cam = st.cam, W = st.W, H = st.H, MV = cam.MV, P = cam.P, r = canvas.getBoundingClientRect(), mx = st.mx - r.left, my = st.my - r.top;
      if (mx < 0 || my < 0 || mx > W || my > H) return hideTip();
      let best = null, bd = 20 * 20;
      for (const b of city.B) {
        const x = b.x, y = b.h * 0.7 + dropY(b.x, b.z), z = b.z;
        const vx = MV[0] * x + MV[4] * y + MV[8] * z + MV[12], vy = MV[1] * x + MV[5] * y + MV[9] * z + MV[13], vz = MV[2] * x + MV[6] * y + MV[10] * z + MV[14];
        if (vz > -0.02) continue;
        const sx = ((P[0] * vx + P[8] * vz) / -vz * 0.5 + 0.5) * W, sy = (0.5 - (P[5] * vy + P[9] * vz) / -vz * 0.5) * H, d = (sx - mx) ** 2 + (sy - my) ** 2 - (b.hw * 2 / -vz) * 4000;
        if (d < bd) { bd = d; best = b; }
      }
      if (!best) return hideTip();
      if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'fd-tip'; document.body.appendChild(tipEl); }
      const rgb = city.mods[best.m]?.rgb || [200, 200, 200];
      tipEl.innerHTML = `<i style="background:rgb(${rgb[0]},${rgb[1]},${rgb[2]})"></i>${String(best.name).replace(/[<>&]/g, '')}<em>${best.loc.toLocaleString('en-US')} lines</em>`;
      tipEl.style.transform = `translate(${Math.round(st.mx + 14)}px, ${Math.round(st.my + 14)}px)`; tipEl.classList.add('on');
    }
    const hideTip = () => { tipEl?.classList.remove('on'); };

    const canSee = () => !dead && canvas.isConnected && st.inView && !document.hidden && canvas.getClientRects().length > 0 && !(I.hiddenCheck && I.hiddenCheck());
    function loop(now) { st.raf = 0; if (!st.active) return; frame(now); st.raf = requestAnimationFrame(loop); }
    function kick() { if (st.raf || dead) return; if (st.active) return; if (!canSee()) return; st.raf = requestAnimationFrame((n) => { st.raf = 0; frame(n); }); }
    function sync() {
      if (dead) return;
      const v = canSee();
      if (v && !st.vis) { st.tShow = performance.now(); size(); if (I.onShow) I.onShow(api); }
      if (!v && st.vis) hideTip();
      st.vis = v;
      const on = v && !still();
      if (on && !st.active) { st.active = true; st.tPrev = performance.now(); if (!st.raf) st.raf = requestAnimationFrame(loop); }
      else if (!on && st.active) { st.active = false; cancelAnimationFrame(st.raf); st.raf = 0; }
      if (!on && v && st.dirty) kick();
      if (!v && !canvas.isConnected && I.autoDestroy) api.destroy();
    }
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((en) => { st.inView = en[en.length - 1].isIntersecting; sync(); }) : null; io?.observe(canvas);
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { size(); st.dirty = true; kick(); }) : null; ro?.observe(canvas);
    const onVis = () => sync(), onTheme = () => { st.dirty = true; kick(); };
    document.addEventListener('visibilitychange', onVis);
    const mo = new MutationObserver(onTheme); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    fdReduced.addEventListener?.('change', onVis);
    const timer = setInterval(sync, 250);
    const onMove = (e) => {
      if (!(o.interactive || I.interactive)) return;
      const r = canvas.getBoundingClientRect(); if (!r.width) return;
      if (I.interactive) { st.ptx = Math.max(-1, Math.min(1, (e.clientX / innerWidth - 0.5) * 2)); st.pty = Math.max(-1, Math.min(1, (e.clientY / innerHeight - 0.5) * 2)); }
      else { st.ptx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2)); st.pty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2)); }
      st.mx = e.clientX; st.my = e.clientY; st.mv = !!(e.target && !e.target.closest?.('input, button, a, .recent, .home-field, .home-top, .home-title, .home-tag, .fd-skip, header'));
      if (!st.mv) hideTip();
      st.dirty = true; if (still()) kick();
    };
    addEventListener('pointermove', onMove, { passive: true });

    const api = {
      setProgress(v) { st.prog = Math.max(0, Math.min(1, +v || 0)); st.dirty = true; if (!st.active) kick(); },
      setGraph(g, op) { rebuild(g || null, null); if (op && op.rise) st.tShow = performance.now(); st.dirty = true; if (!st.active) kick(); },
      setArms(a) { if (a && a.length) { o.arms = a; rebuild(null, a); st.dirty = true; if (!st.active) kick(); } },
      highlight(i) { st.hi = i == null ? -1 : +i; st.hiT = i == null ? 0 : 1; if (i != null) st.hiAmt = Math.max(st.hiAmt, 0.01); st.dirty = true; if (!st.active) kick(); },
      fly(ms) { if (still()) return; st.fly = { t0: performance.now(), ms }; },
      sections: () => (city ? city.mods.length : 0),
      counts: () => (city ? { files: city.B.length, calls: city.fn || 0 } : null),
      destroy() {
        if (dead) return; dead = true; cancelAnimationFrame(st.raf); clearInterval(timer); io?.disconnect(); ro?.disconnect(); mo.disconnect(); tipEl?.remove();
        document.removeEventListener('visibilitychange', onVis); removeEventListener('pointermove', onMove); fdReduced.removeEventListener?.('change', onVis);
        try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
      },
    };
    size(); initGL(); rebuild(null, null); sync(); if (!st.active) { st.dirty = true; kick(); }
    return api;
  }
  window.fdCity = fdCity; window.fdGalaxy = fdCity;

  // ---- home and boot screens ----
  const fdInst = [];
  const realGraph = () => { try { return typeof S !== 'undefined' && S.G && S.G.files ? S.G : null; } catch { return null; } };
  document.querySelectorAll('canvas.fd-canvas').forEach((cv) => {
    const load = !!cv.closest('#loading');
    const cfg = {
        interactive: true, autoDestroy: true, stage: load, tip: !load, entrance: 2400, synthOnly: !load ? false : true, lit: load ? 1 : 0.0,
        layout: load ? (W, H) => ({ r: Math.min(W * 0.46, H * 0.7), cy: 0.46, cx: 0.5, rim: 0.3 }) : (W, H) => ({ r: Math.min(W * 0.58, H * 0.9), cy: W < 700 ? 0.74 : 0.7, cx: 0.5, rim: W < 700 ? 0.4 : 0.44 }),
        onShow: load ? null : (a) => { const G = realGraph(); if (G) { cfg.lit = 1; a.setGraph(G); } },
    };
    const g = fdCity(cv, { progress: load ? 0 : 1, _i: cfg });
    g.load = load; fdInst.push(g);
  });
  window.fd = {
    instances: fdInst,
    progress: (v) => fdInst.forEach((i) => { if (i.load) i.setProgress(v); }),
    fly: (ms) => fdInst.forEach((i) => { if (i.load) { const G = realGraph(); if (G) i.setGraph(G); i.fly(ms); } }),
    counts: () => { const i = fdInst.find((x) => x.load); return i ? i.counts() : null; },
  };

  // pointer: recent cards lean and the Open button is magnetic
  addEventListener('pointermove', (e) => { fdTilt(e); }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { fdTiltReset(); });

  // recent repository cards lean toward the pointer, and the grid drifts a few pixels with it
  let fdTiltRaf = 0, fdTiltEv = null, fdTiltCard = null;
  function fdTiltReset() { if (fdTiltCard) { fdTiltCard.style.removeProperty('--rx'); fdTiltCard.style.removeProperty('--ry'); fdTiltCard = null; } }
  function fdTilt(e) {
    if (fdReduced.matches) return;
    fdTiltEv = e; if (fdTiltRaf) return;
    fdTiltRaf = requestAnimationFrame(() => {
      fdTiltRaf = 0; const ev = fdTiltEv, home = document.getElementById('home');
      if (!ev || !home || home.classList.contains('hidden')) return;
      home.style.setProperty('--px', ((ev.clientX / innerWidth - 0.5) * 2).toFixed(3)); home.style.setProperty('--py', ((ev.clientY / innerHeight - 0.5) * 2).toFixed(3));
      fdMagnet(ev);
      const card = ev.pointerType === 'touch' ? null : ev.target?.closest?.('.recent');
      if (card !== fdTiltCard) fdTiltReset();
      if (card) {
        const r = card.getBoundingClientRect(), nx = (ev.clientX - r.left) / r.width - 0.5, ny = (ev.clientY - r.top) / r.height - 0.5;
        card.style.setProperty('--rx', (-ny * 7).toFixed(2) + 'deg'); card.style.setProperty('--ry', (nx * 9).toFixed(2) + 'deg'); fdTiltCard = card;
      }
    });
  }

  // the Open button leans a few pixels toward the pointer when it is near
  let fdMag = null;
  function fdMagnet(ev) {
    const b = document.querySelector('#home .home-field .btn.primary'); if (!b) return;
    if (ev.pointerType === 'touch') { if (fdMag) { b.style.removeProperty('--mgx'); b.style.removeProperty('--mgy'); fdMag = null; } return; }
    const r = b.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, dx = ev.clientX - cx, dy = ev.clientY - cy, d = Math.hypot(dx, dy);
    if (d < 130 && r.width) { const f = (1 - d / 130) * 3 / (d || 1); b.style.setProperty('--mgx', (dx * f).toFixed(2) + 'px'); b.style.setProperty('--mgy', (dy * f).toFixed(2) + 'px'); fdMag = 1; }
    else if (fdMag) { b.style.removeProperty('--mgx'); b.style.removeProperty('--mgy'); fdMag = null; }
  }

  // each recent card gets an icon for where it lives
  const fdIco = { GitHub: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="8" r="2.2"/><path d="M6 8.2v7.6M18 10.2c0 4-6 3-11 6"/>', Folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>' };
  function fdDecorate() {
    document.querySelectorAll('#homeRecent .recent:not([data-ico])').forEach((c, i) => {
      c.dataset.ico = 1; c.style.setProperty('--ci', i);
      const k = c.querySelector('.rc-kind'); if (!k) return;
      const kind = k.textContent.trim(), gh = kind === 'GitHub';
      k.insertAdjacentHTML('afterbegin', `<svg class="rc-ico" viewBox="0 0 24 24" aria-hidden="true" >${fdIco[gh ? 'GitHub' : 'Folder']}</svg>`);
    });
  }
  const fdRec = document.getElementById('homeRecent');
  if (fdRec) { new MutationObserver(fdDecorate).observe(fdRec, { childList: true }); fdDecorate(); }

  // "/" jumps to the address field on the home screen
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const home = document.getElementById('home'); if (!home || home.classList.contains('hidden')) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault(); document.getElementById('homeInput')?.focus();
  });
})();
