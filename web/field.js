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
  const MAXPTS = (navigator.hardwareConcurrency || 8) <= 4 ? 30000 : 55000;
  function fdGeom(C, cap) {
    const MAXP = cap || MAXPTS;
    const P = [], Ln = [], SK = 1.0;
    const pt = (x, y, z, nx, ny, nz, h, dl, g, r, kind, size, sec, tag) => P.push(x, y, z, nx, ny, nz, h, dl, g, r, kind, size, sec, tag || 0);
    // facade spacing: fine, but never more than MAXPTS dots in all
    const base = 0.14 * (C.sc || 0.1);
    let est = 0; for (const b of C.B) { const w = b.hw * 2, d = b.hd * 2; est += (2 * (w + d) * b.h + w * d) / (base * base); }
    const sp = base * Math.max(1, Math.sqrt(est / MAXP));
    const entries = C.B.map((b, i) => i).filter((i) => C.B[i].entry).sort((a, b) => C.B[b].out - C.B[a].out).slice(0, 4);
    const beams = C.B.map((b, i) => i).sort((a, b) => C.B[b].g - C.B[a].g).slice(0, C.real ? 2 : 2);
    for (const b of C.B) {
      const R = rng(((b.x * 9973) | 0) + ((b.z * 7919) | 0) + 5), x0 = b.x - b.hw, x1 = b.x + b.hw, z0 = b.z - b.hd, z1 = b.z + b.hd;
      const dl = b.rnd * 0.7, tag = b.cyc ? 1 : 0, rows = Math.max(2, Math.round(b.h / sp));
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
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) pt(x0 + (i + 0.5) / 3 * b.hw * 2, 0, z0 + (j + 0.5) / 3 * b.hd * 2, 0, 1, 0, 0, dl, 0, R(), 7, 1.7, b.m, tag);
    }
    // ground: a sparse dot grid that falls away like a planet surface
    const G = 3.2, gs = 0.075;
    for (let x = -G; x <= G + 1e-6; x += gs) for (let z = -G; z <= G + 1e-6; z += gs) { const r = Math.hypot(x, z); pt(x, 0, z, 0, 1, 0, 0, 0, 0.5 * (1 - Math.min(1, r / (G * 1.1))) + 0.05, 0, 2, 1.25, -1); }
    // a very faint dotted outline around each district
    for (const d of C.D) {
      const x0 = d.x - d.w / 2, x1 = d.x + d.w / 2, z0 = d.z - d.d / 2, z1 = d.z + d.d / 2, st = 0.03;
      for (let x = x0; x <= x1; x += st) { pt(x, 0.001, z0, 0, 1, 0, 0, 0, 0.85, 0, 2, 1.3, -1); pt(x, 0.001, z1, 0, 1, 0, 0, 0, 0.85, 0, 2, 1.2, -1); }
      for (let z = z0; z <= z1; z += st) { pt(x0, 0.001, z, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); pt(x1, 0.001, z, 0, 1, 0, 0, 0, 0.5, 0, 2, 1.2, -1); }
    }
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
  const RISE = `float riseOf(float delay, float prog) { float t = clamp((prog - delay) / 0.3, 0., 1.); float k = t - 1.; return t >= 1. ? 1. : max(0., 1. + 2.3 * k * k * k + 1.3 * k * k); }`;
  // uRead: how far the reading has got (files land, extrude, then light up window by window, in a fixed order per file)
  const VS_P = `attribute vec3 aP; attribute vec3 aN; attribute vec4 aB; attribute vec4 aK;
uniform mat4 uMV, uP; uniform float uT, uRead, uTrail, uMark, uStart, uFade, uPx, uDn, uHi, uHiAmt, uLight, uFogN, uFogF;
varying vec3 vC; varying float vA;
${RISE}
void main(){
  float kind = aK.x; vec3 p = aP; float a = 1.; float rise = 1.; float lt = 1.;
  if (kind < 1.5) { rise = riseOf(aB.y + 0.02, uRead); p.y = aP.y * aB.x * rise; }
  if (kind > 6.5) { lt = clamp((uRead - aB.y) / 0.07, 0., 1.); p.y = (1. - lt) * 0.12; }
  vec4 v = uMV * vec4(p, 1.); gl_Position = uP * v;
  float dep = length(v.xyz);
  float f = smoothstep(uFogN, uFogF, dep);
  vec3 base = uLight > 0.5 ? vec3(0.17, 0.19, 0.24) : vec3(0.91, 0.93, 0.95);
  vec3 col = base; float sz = aK.y;
  if (kind < 1.5) {
    vec3 nv = (uMV * vec4(aN, 0.)).xyz;
    float facing = dot(nv, -normalize(v.xyz));
    vec3 L = normalize(vec3(-0.55, 0.55, 0.62));
    float fac = max(0., dot(normalize(nv), L));
    float br = kind > 0.5 ? 0.9 : (0.25 + 0.75 * fac) * (0.3 + 0.7 * pow(aP.y, 1.3));
    float litB = clamp((uRead - aB.y - 0.1) / 0.25, 0., 1.);
    float order = aB.w * 0.7 + (1. - aP.y) * 0.3;
    float on = step(order, litB * 1.02) * step(aB.w, 0.62 + 0.38 * aB.z);
    a = br * mix(0.27, 1., on) * (facing > 0.03 ? 1. : 0.);
    a *= clamp((rise - aP.y * 0.5) * 2., 0., 1.);
    col = mix(base, vec3(1., 0.48, 0.42), aK.w * uMark);
  } else if (kind < 2.5) { a = aB.z * uStart * 1.5; }
  else if (kind < 4.5) { a = smoothstep(0., 1., uMark) * (0.65 + 0.35 * sin(uT * 1.6)); col = vec3(1., 0.71, 0.28); sz *= 0.85 + 0.25 * sin(uT * 1.6); }
  else if (kind < 5.5) { a = uTrail * 0.9; }
  else if (kind < 6.5) { a = smoothstep(0., 1., uMark); col = vec3(1., 0.48, 0.42); }
  else { a = 0.8 * lt; }
  if (uHi > -0.5 && aK.z > -0.5) a *= mix(1., abs(aK.z - uHi) < 0.5 ? 1.8 : 0.22, uHiAmt);
  a *= (1. - f) * uFade;
  float near = clamp(uDn / dep, 0.7, 1.8);
  gl_PointSize = max(sz * uPx * near, uPx * 1.1);
  vC = col; vA = a * (uLight > 0.5 ? 1.8 : 1.);
}`;
  const FS_P = `precision mediump float; varying vec3 vC; varying float vA;
void main(){ float l = length(gl_PointCoord * 2. - 1.); if (l > 1.) discard; float m = 1. - smoothstep(0.5, 1., l); float a = min(1., m * vA); gl_FragColor = vec4(vC * a, a); }`;
  const VS_L = `attribute vec3 aP; attribute vec4 aC; attribute vec4 aG;
uniform mat4 uMV, uP; uniform float uT, uTrail, uMark, uFade, uLight, uFogN, uFogF;
varying vec4 vC;
void main(){
  vec4 v = uMV * vec4(aP, 1.); gl_Position = uP * v;
  float a = aC.a; float mode = aG.x;
  if (mode > 0.5 && mode < 1.5) a *= uTrail;
  else if (mode > 1.5 && mode < 2.5) a *= smoothstep(0., 1., uMark) * (0.55 + 0.45 * sin(uT * 1.6 + aG.y));
  else if (mode > 2.5) a *= smoothstep(0., 1., uMark);
  a *= (1. - smoothstep(uFogN, uFogF, length(v.xyz))) * uFade;
  vec3 c = uLight > 0.5 && mode < 1.5 ? vec3(0.2, 0.22, 0.28) : aC.rgb;
  vC = vec4(c, a * (uLight > 0.5 ? 1.6 : 1.));
}`;
  const FS_L = `precision mediump float; varying vec4 vC; void main(){ gl_FragColor = vec4(vC.rgb * vC.a, vC.a); }`;

  /* fdCity(canvas, opts): draws the repository as a city of dots into any canvas.
     opts: { graph (the app graph, S.G), interactive, still, progress, arms (only used when there is no graph) }.
     Returns { setProgress(v), setGraph(graph, {fade}), setArms(arms), setCount(n), highlight(sectionIndex|null), fly(ms), destroy() }.
     With opts._i.stage the scene is the loading story: a flat dotted blueprint seen from above, tilting to a three-quarter
     view while towers extrude and light up window by window as files are read, links last, then a descent. One camera path. */
  function fdCity(canvas, opts = {}) {
    const o = opts, I = o._i || {};
    let gl = null, ctx2 = null, dead = false, cur = null, old = null, tipEl = null;
    const st = { W: 0, H: 0, dpr: 1, res: 1, light: fdLight(), t: 3.2, tPrev: 0, raf: 0, active: false, inView: true, vis: false, tShow: 0, mx: -1, my: -1, mv: false, cam: null,
      prog: o.progress ?? 1, shown: o.progress ?? 1, ptx: 0, pty: 0, px: 0, py: 0, hi: -1, hiAmt: 0, hiT: 0, fly: null, xf: null, fsum: 0, fcnt: 0, dirty: true };
    const still = () => o.still || FD_STILL || fdReduced.matches;
    const stage = !!I.stage;

    function source(g, arms, count) {
      let gg = g || o.graph;
      if (!gg && !arms && !o.arms && typeof S !== 'undefined' && S.G && !I.synthOnly) gg = S.G;
      try { if (gg && gg.files) { const n = fdNorm(gg); if (n.files.length) return n; } } catch {}
      return fdSynth(arms || o.arms, count || o.count || 140);
    }
    function mkSet(g, arms, count) {
      const city = fdBuild(source(g, arms, count)), geo = fdGeom(city, o.maxDots);
      return { city, geo, bufs: null, sparks: new Float32Array(city.L.length * PS) };
    }
    function upload(s) {
      if (!gl || !s) return; s.bufs = s.bufs || {};
      const mk = (k, arr, dyn) => { const b = s.bufs[k] || (s.bufs[k] = gl.createBuffer()); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, dyn ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW); };
      mk('pts', s.geo.pts); mk('lines', s.geo.lines); mk('sp', s.sparks, true);
    }
    function free(s) { if (gl && s?.bufs) for (const k in s.bufs) gl.deleteBuffer(s.bufs[k]); }
    // the first city is built at once; a replacement dissolves in over the old one, never jumps
    function setSet(s, fadeMs) {
      upload(s);
      if (fadeMs && cur && !still()) { free(old); old = cur; cur = s; st.xf = { t0: performance.now(), ms: fadeMs }; } else { free(old); old = null; st.xf = null; free(cur); cur = s; }
      st.dirty = true; if (!st.active) kick();
    }
    function initGL() {
      gl = null;
      try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false }); } catch {}
      if (!gl) { try { ctx2 = canvas.getContext('2d'); } catch {} return; }
      const mkp = (vs, fs) => {
        const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
        const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
        p.u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; p.u[nm] = gl.getUniformLocation(p, nm); } return p;
      };
      st.pP = mkp(VS_P, FS_P); st.pL = mkp(VS_L, FS_L);
      if (!st.pP || !st.pL) { gl = null; try { ctx2 = canvas.getContext('2d'); } catch {} }
    }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { initGL(); if (cur) { cur.bufs = null; upload(cur); } if (old) { old.bufs = null; upload(old); } st.dirty = true; kick(); });

    function size() {
      const W = canvas.clientWidth || innerWidth, H = canvas.clientHeight || innerHeight, dpr = Math.min(2, devicePixelRatio || 1) * st.res;
      if (W === st.W && H === st.H && dpr === st.dpr) return false;
      st.W = W; st.H = H; st.dpr = dpr; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); st.dirty = true; return true;
    }

    // One camera path for the whole loading story, a pure function of progress: top-down blueprint, slow tilt to three-quarter,
    // then the descent continues from exactly where the path ended.
    function camera(now, ps) {
      const W = st.W, H = st.H, lay = I.layout ? I.layout(W, H) : { r: Math.min(W * 0.5, H * 0.9), cy: 0.52, cx: 0.5 };
      let ent = 1; if (!stage && !still()) ent = Math.min(1, (now - st.tShow) / (I.entrance || 1800));
      let fl = 0; if (st.fly) { fl = Math.min(1, (now - st.fly.t0) / st.fly.ms); fl = fl * fl * (3 - 2 * fl); }
      const tl = stage ? smooth((ps - 0.01) / 0.9) : 1;
      const Dn = (H / 2) / (lay.r * TANH) * 1.2;
      const D = Dn * (1.1 - 0.1 * tl) * (1 + (1 - ease(ent)) * 0.3) * (1 - 0.94 * fl);
      const pitch = ((84 - 57 * tl) * Math.PI / 180 + st.py * 0.07) * (1 - 0.72 * fl);
      const yaw = still() ? 0.75 : (stage ? 0.1 + 0.75 * tl : 0.75) + st.t * 0.012 + st.px * 0.3 + fl * 0.5;
      const ty = 0.03 * (1 - fl) + 0.03 * fl;
      const eye = [Math.sin(yaw) * Math.cos(pitch) * D, ty + Math.sin(pitch) * D, Math.cos(yaw) * Math.cos(pitch) * D];
      const ox = lay.cx != null ? (2 * lay.cx - 1) : 0, oy = (1 - 2 * lay.cy) * (1 - fl);
      return { MV: mLook(eye, [0, ty, 0]), P: mP(W / H, ox * (1 - fl), oy), Dn, ent, fl, lay };
    }

    // what the scene shows at a given progress: files are read in turn, then calls are traced, then entry points and cycles are marked
    function params(now, p) {
      let read = 1.3, trail = 1, mark = 1, start = 1;
      if (stage) {
        read = Math.min(1.3, Math.max(0, (p - 0.04) / 0.7) * 1.3); trail = Math.min(1, Math.max(0, (p - 0.76) / 0.14)); mark = smooth((p - 0.9) / 0.08); start = smooth(p / 0.06);
      } else if (!still()) { const e = Math.min(1, (now - st.tShow) / (I.entrance || 1800)); read = e * 1.3; trail = smooth((e - 0.75) / 0.25); }
      return { read, trail, mark, start };
    }

    function frame(now) {
      const resized = size();
      const raw = now - st.tPrev; st.tPrev = now;
      if (!still()) st.t += (raw > 100 ? 16 : raw) / 1000;
      const k = still() ? 0 : Math.min(3, Math.max(0.2, raw / 16.667));
      st.light = fdLight();
      st.shown += (st.prog - st.shown) * (still() ? 1 : Math.min(1, 0.07 * k));
      if (Math.abs(st.prog - st.shown) < 0.002) st.shown = st.prog;
      const pe = still() ? 0 : Math.min(1, 0.025 * k); st.px += (st.ptx - st.px) * pe; st.py += (st.pty - st.py) * pe;
      if (st.hiAmt !== st.hiT) { st.hiAmt += (st.hiT - st.hiAmt) * Math.min(1, 0.12 * Math.max(k, 0.5)); if (Math.abs(st.hiAmt - st.hiT) < 0.01) st.hiAmt = st.hiT; }
      const ps = Math.min(1, Math.max(0, st.shown)), cam = camera(now, ps); st.cam = cam;
      const pr = params(now, ps);
      let m = 1; if (st.xf) { m = smooth((now - st.xf.t0) / st.xf.ms); if (m >= 1) { free(old); old = null; st.xf = null; } }
      if (gl && cur) { drawGL(cam, pr, m); } else if (ctx2 && cur) draw2d(cam, pr);
      if (st.mv) { st.mv = false; pick(); }
      if (!still() && st.active && !resized) { // adapt: lower the render resolution when frames run long. The resize happens at the start of the next frame, so no blank frame
        st.fsum += raw; st.fcnt++;
        if (st.fcnt >= 8) { const avg = st.fsum / st.fcnt; if (avg > 26 && st.res > 0.55) st.res = Math.max(0.55, st.res * (avg > 50 ? 0.6 : 0.82)); st.fsum = 0; st.fcnt = 0; }
      }
      st.dirty = false;
    }

    const attrs = (p, stride, list) => { for (const [n, sz, off] of list) { const l = gl.getAttribLocation(p, n); if (l < 0) continue; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, sz, gl.FLOAT, false, stride * 4, off * 4); } };
    const PA = [['aP', 3, 0], ['aN', 3, 3], ['aB', 4, 6], ['aK', 4, 10]];
    function sparkUpdate(s) {
      const C = s.city; let n = 0;
      C.L.forEach(([a, b], li) => {
        const A = C.B[a], Bq = C.B[b], len = Math.hypot(A.x - Bq.x, A.z - Bq.z), arc = 0.03 + len * 0.2, q = (st.t * 0.12 + li * 0.618) % 1, o = n * PS, f = s.sparks;
        f[o] = A.x + (Bq.x - A.x) * q; f[o + 1] = A.h + (Bq.h - A.h) * q + 4 * q * (1 - q) * arc + 0.006; f[o + 2] = A.z + (Bq.z - A.z) * q;
        for (let j = 3; j < 10; j++) f[o + j] = 0; f[o + 10] = 5; f[o + 11] = 3; f[o + 12] = -1; f[o + 13] = 0; n++;
      });
      gl.bindBuffer(gl.ARRAY_BUFFER, s.bufs.sp); gl.bufferSubData(gl.ARRAY_BUFFER, 0, s.sparks); return n;
    }
    function drawGL(cam, pr, m) {
      const L = st.light, Pp = st.pP, Pl = st.pL, dpr = st.dpr;
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, L ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
      const fogN = cam.Dn * 1.0, fogF = cam.Dn * 2.7;
      const one = (s, fade) => {
        const setCommon = (p) => { gl.uniformMatrix4fv(p.u.uMV, false, cam.MV); gl.uniformMatrix4fv(p.u.uP, false, cam.P); for (const [n, v] of [['uT', st.t], ['uTrail', pr.trail], ['uMark', pr.mark], ['uFade', fade], ['uLight', L ? 1 : 0], ['uFogN', fogN], ['uFogF', fogF]]) gl.uniform1f(p.u[n], v); };
        gl.useProgram(Pl); gl.bindBuffer(gl.ARRAY_BUFFER, s.bufs.lines); attrs(Pl, LS, [['aP', 3, 0], ['aC', 4, 3], ['aG', 4, 7]]); setCommon(Pl);
        gl.drawArrays(gl.LINES, 0, s.geo.lines.length / LS);
        gl.useProgram(Pp); gl.bindBuffer(gl.ARRAY_BUFFER, s.bufs.pts); attrs(Pp, PS, PA); setCommon(Pp);
        for (const [n, v] of [['uRead', pr.read], ['uStart', pr.start], ['uPx', dpr], ['uDn', cam.Dn], ['uHi', st.hi], ['uHiAmt', st.hiAmt]]) gl.uniform1f(Pp.u[n], v);
        gl.drawArrays(gl.POINTS, 0, s.geo.pts.length / PS);
        if (pr.trail > 0.02 && pr.mark > 0.02) { const n = sparkUpdate(s); gl.bindBuffer(gl.ARRAY_BUFFER, s.bufs.sp); attrs(Pp, PS, PA); gl.drawArrays(gl.POINTS, 0, n); }
      };
      if (old && old.bufs) one(old, 1 - m);
      one(cur, old ? m : 1);
      for (let a = 0; a < 8; a++) gl.disableVertexAttribArray(a);
    }

    // 2D fallback: the same dots through the same camera
    function draw2d(cam, pr) {
      const c = ctx2, W = st.W, H = st.H, MV = cam.MV, P = cam.P, L = st.light, dpr = st.dpr, pts = cur.geo.pts;
      c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
      const n = pts.length / PS, step = Math.max(1, Math.floor(n / 16000)), col = L ? '40,46,60' : '233,237,243';
      for (let i = 0; i < n; i += step) {
        const o = i * PS, kind = pts[o + 10]; if (kind > 1.5 && kind !== 2 && kind !== 4) continue;
        let x = pts[o], y = pts[o + 1], z = pts[o + 2];
        if (kind < 1.5) { const t = Math.min(1, Math.max(0, (pr.read - pts[o + 7]) / 0.3)); y *= pts[o + 6] * t; if (t <= 0) continue; }
        const vx = MV[0] * x + MV[4] * y + MV[8] * z + MV[12], vy = MV[1] * x + MV[5] * y + MV[9] * z + MV[13], vz = MV[2] * x + MV[6] * y + MV[10] * z + MV[14];
        if (vz > -0.02) continue;
        if (kind < 1.5) { const nx = pts[o + 3], ny = pts[o + 4], nz = pts[o + 5]; if ((MV[2] * nx + MV[6] * ny + MV[10] * nz) > 0.05) continue; }
        const sx = ((P[0] * vx + P[8] * vz) / -vz * 0.5 + 0.5) * W, sy = (0.5 - (P[5] * vy + P[9] * vz) / -vz * 0.5) * H, f = 1 - smooth((Math.hypot(vx, vy, vz) - cam.Dn) / (cam.Dn * 1.7));
        const litB = Math.min(1, Math.max(0, (pr.read - pts[o + 7] - 0.1) / 0.25));
        let a = kind === 2 ? pts[o + 8] * pr.start : kind === 4 ? 0.9 * pr.mark : (0.2 + 0.7 * Math.pow(pts[o + 1], 1.3)) * (pts[o + 9] < litB ? 1 : 0.16);
        a *= f * (L ? 1.8 : 1); if (a < 0.03) continue;
        c.fillStyle = kind === 4 ? 'rgba(255,181,71,0.9)' : `rgba(${col},${Math.min(1, a).toFixed(2)})`; const s = kind === 4 ? 4 : 1.6; c.fillRect(sx - s / 2, sy - s / 2, s, s);
      }
    }

    // hover: the nearest rooftop under the pointer names its file (off unless opts._i.tip)
    function pick() {
      if (!I.tip || !st.cam || !cur || !cur.city.real) return hideTip();
      const city = cur.city, cam = st.cam, W = st.W, H = st.H, MV = cam.MV, P = cam.P, r = canvas.getBoundingClientRect(), mx = st.mx - r.left, my = st.my - r.top;
      if (mx < 0 || my < 0 || mx > W || my > H) return hideTip();
      let best = null, bd = 20 * 20;
      for (const b of city.B) {
        const x = b.x, y = b.h * 0.7, z = b.z;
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
    function loop() { st.raf = 0; if (!st.active) return; frame(performance.now()); st.raf = requestAnimationFrame(loop); }
    function kick() { if (st.raf || dead) return; if (st.active) return; if (!canSee()) return; st.raf = requestAnimationFrame(() => { st.raf = 0; frame(performance.now()); if (st.active && !st.raf) st.raf = requestAnimationFrame(loop); }); }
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
    const ro = 'ResizeObserver' in window ? new ResizeObserver(() => { st.dirty = true; if (!st.active) { size(); kick(); } }) : null; ro?.observe(canvas);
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
      st.mx = e.clientX; st.my = e.clientY; st.mv = !!(I.tip && e.target && !e.target.closest?.('input, button, a, header'));
      if (!st.mv) hideTip();
      st.dirty = true; if (still()) kick();
    };
    addEventListener('pointermove', onMove, { passive: true });

    const api = {
      setProgress(v) { st.prog = Math.max(0, Math.min(1, +v || 0)); st.dirty = true; if (!st.active) kick(); },
      setGraph(g, op) { setSet(mkSet(g || null, null), op && op.fade); if (op && op.rise) st.tShow = performance.now(); },
      setArms(a) { if (a && a.length) { o.arms = a; setSet(mkSet(null, a)); } },
      // the blueprint is sized to the real number of files, set before anything has landed on it
      setCount(n) { n = Math.max(12, Math.min(900, Math.round(+n) || 0)); if (n && n !== o.count && st.shown < 0.1) { o.count = n; setSet(mkSet(null, null, n)); } },
      highlight(i) { st.hi = i == null ? -1 : +i; st.hiT = i == null ? 0 : 1; if (i != null) st.hiAmt = Math.max(st.hiAmt, 0.01); st.dirty = true; if (!st.active) kick(); },
      fly(ms) { if (still()) return; st.fly = { t0: performance.now(), ms }; },
      _dbg: () => ({ active: st.active, vis: st.vis, fly: st.fly && Math.round((performance.now() - st.fly.t0) / st.fly.ms * 100) / 100, xf: !!st.xf, old: !!old, t: Math.round(st.t * 10) / 10, res: st.res }),
      sections: () => (cur ? cur.city.mods.length : 0),
      counts: () => (cur ? { files: cur.city.B.length, calls: cur.city.fn || 0 } : null),
      destroy() {
        if (dead) return; dead = true; cancelAnimationFrame(st.raf); clearInterval(timer); io?.disconnect(); ro?.disconnect(); mo.disconnect(); tipEl?.remove();
        document.removeEventListener('visibilitychange', onVis); removeEventListener('pointermove', onMove); fdReduced.removeEventListener?.('change', onVis);
        try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
      },
    };
    size(); initGL(); setSet(mkSet(null, null)); sync(); if (!st.active) { st.dirty = true; kick(); }
    return api;
  }
  window.fdCity = fdCity; window.fdGalaxy = fdCity;

  // ---- boot screen: the only place the city lives now ----
  const fdInst = [];
  const realGraph = () => { try { return typeof S !== 'undefined' && S.G && S.G.files ? S.G : null; } catch { return null; } };
  document.querySelectorAll('#loading canvas.fd-canvas').forEach((cv) => {
    const g = fdCity(cv, {
      progress: 0,
      _i: { interactive: true, autoDestroy: true, stage: true, synthOnly: true, entrance: 0, layout: (W, H) => ({ r: Math.min(W * 0.42, H * 0.66), cy: 0.5, cx: 0.5 }) },
    });
    g.load = true; fdInst.push(g);
  });
  window.fd = {
    instances: fdInst,
    progress: (v) => fdInst.forEach((i) => i.setProgress(v)),
    // the real graph dissolves in over the placeholder while the camera is already descending
    fly: (ms) => fdInst.forEach((i) => { const G = realGraph(); if (G) i.setGraph(G, { fade: Math.round(ms * 0.55) }); i.fly(ms); }),
    count: (n) => fdInst.forEach((i) => i.setCount(n)),
    counts: () => { const i = fdInst[0]; return i ? i.counts() : null; },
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
