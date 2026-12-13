/* Code city: the repository as a night city. Each file is a tower (height from lines, glow from how many files use it),
   each section is a district with a coloured plate, dependencies are light trails with travelling pulses.
   Raw WebGL (a few small draw calls, MSAA, fog), isometric 2D canvas fallback. Used for the home screen, the boot
   screen and, through window.fdCity (alias fdGalaxy), any other canvas. Paused when hidden, offscreen or the tab is
   hidden; one still frame under reduced motion. Prefix: fd. */
(() => {
  const TAU = Math.PI * 2;
  const fdReduced = matchMedia('(prefers-reduced-motion: reduce)');
  const FD_STILL = new URLSearchParams(location.search).has('still');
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
    const files = [], idx = new Map();
    for (const f of raw) {
      const m = byId.get(+f.module);
      if (m == null) continue;
      idx.set(f.path, files.length); files.push({ m, loc: Math.max(1, +f.loc || 1), dep: (f.dependents || []).length, path: f.path || '' });
    }
    const edges = [];
    for (const e of graph.edges || []) { const a = idx.get(e.from), b = idx.get(e.to); if (a != null && b != null && a !== b) edges.push([a, b]); }
    return { mods: mods.map((m, i) => ({ name: m.name || '', rgb: col(m, i) })), files, edges };
  }
  function fdSynth(arms, total) {
    const R = rng(11), A = (arms && arms.length ? arms : FD_PAL.slice(0, 5).map((c) => ({ color: c, weight: 1 }))).slice(0, 12);
    const tw = A.reduce((s, a) => s + (+a.weight || 1), 0), mods = A.map((a, i) => ({ name: a.name || '', rgb: fdRgb(a.color ?? FD_PAL[i % 6]) }));
    const files = [], dirs = ['core', 'util', 'api', 'ui', 'db', 'cli'];
    A.forEach((a, mi) => {
      const n = Math.max(6, Math.round(total * (+a.weight || 1) / tw));
      for (let k = 0; k < n; k++) {
        const loc = Math.round(Math.exp(2.6 + R() * 5.2 + (R() < 0.08 ? 1 : 0)));
        files.push({ m: mi, loc, dep: Math.floor(Math.pow(R(), 3.2) * 24), path: `${mi}/${dirs[Math.floor(R() * dirs.length)]}/${k}` });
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
        const h = 0.1 + 2.5 * Math.pow(Math.log1p(f.loc) / Math.log1p(2500), 1.35);
        at.set(f.i, B.length);
        B.push({ x, z: zz, hw: s / 2, hd: s / 2 * (0.85 + R() * 0.3), h, g: Math.min(1, Math.log1p(f.dep) / Math.log1p(Math.max(6, maxDep))), m: d.mi, di, rnd: R() });
      });
    });
    let R2 = 1; for (const b of B) R2 = Math.max(R2, Math.hypot(Math.abs(b.x) + b.hw, Math.abs(b.z) + b.hd)); for (const d of D) R2 = Math.max(R2, Math.hypot(Math.abs(d.x) + d.w / 2, Math.abs(d.z) + d.d / 2));
    const sc = 1 / R2; for (const b of B) { b.x *= sc; b.z *= sc; b.hw *= sc; b.hd *= sc; b.h *= sc; } for (const d of D) { d.x *= sc; d.z *= sc; d.w *= sc; d.d *= sc; }
    // links: cross-district first, then those leading to the most used files
    const L = []; for (const [a, b] of city.edges) { const A = at.get(a), Bb = at.get(b); if (A != null && Bb != null) L.push([A, Bb, (B[A].m !== B[Bb].m ? 1000 : 0) + city.files[b].dep]); }
    L.sort((p, q) => q[2] - p[2]);
    return { D, B, L: L.slice(0, 150), mods: city.mods, nd: D.length };
  }

  // ---- geometry ----
  const SA = 14; // solid stride: pos3 normal3 b4 col3 dist1
  const SBS = 11; // line stride: pos3 col4 g4
  function fdGeom(C, light) {
    const sol = [], pl = [], sh = [], gr = [], pe = [], ed = [], tr = [];
    const nd = Math.max(1, C.nd);
    const face = (o, p, n, b, c, di) => { for (const v of p) o.push(v[0], v[1], v[2], n[0], n[1], n[2], b[0], b[1], b[2], b[3], c[0], c[1], c[2], di); };
    for (const b of C.B) {
      const x0 = b.x - b.hw, x1 = b.x + b.hw, z0 = b.z - b.hd, z1 = b.z + b.hd, c = C.mods[b.m].rgb.map((v) => v / 255), dl = (b.di / nd) * 0.5 + b.rnd * 0.18;
      const bb = [b.h, b.g, dl, b.rnd];
      const quad = (a, bq, cq, d, n) => face(sol, [a, bq, cq, a, cq, d], n, bb, c, b.m);
      quad([x0, 1, z0], [x0, 1, z1], [x1, 1, z1], [x1, 1, z0], [0, 1, 0]);
      quad([x0, 0, z1], [x1, 0, z1], [x1, 1, z1], [x0, 1, z1], [0, 0, 1]);
      quad([x1, 0, z0], [x0, 0, z0], [x0, 1, z0], [x1, 1, z0], [0, 0, -1]);
      quad([x1, 0, z1], [x1, 0, z0], [x1, 1, z0], [x1, 1, z1], [1, 0, 0]);
      quad([x0, 0, z0], [x0, 0, z1], [x0, 1, z1], [x0, 1, z0], [-1, 0, 0]);
      const eg = [dl, b.h, b.m]; // edges: 4 verticals and the roof outline
      const ln = (a, bq) => { for (const v of [a, bq]) ed.push(v[0], v[1], v[2], 0.78, 0.9, 1, 0.22 + b.g * 0.3, 1, eg[0], eg[1], eg[2]); };
      const cs = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      for (let k = 0; k < 4; k++) { ln([cs[k][0], 0, cs[k][1]], [cs[k][0], 1, cs[k][1]]); ln([cs[k][0], 1, cs[k][1]], [cs[(k + 1) % 4][0], 1, cs[(k + 1) % 4][1]]); }
      // soft shadow: the footprint stretched away from the sun
      const sx = b.h * 0.45, sz = b.h * 0.3, sq = [[x0, z0], [x1 + sx, z0], [x1 + sx, z1 + sz], [x0, z0], [x1 + sx, z1 + sz], [x0, z1 + sz]];
      for (const p of sq) sh.push(p[0], 0.001, p[1], 0.05, 0.06, 0.12, 0.2, 3, dl, 0, b.m);
    }
    // plates and outlines
    for (const d of C.D) {
      const c = C.mods[d.mi].rgb.map((v) => v / 255), x0 = d.x - d.w / 2, x1 = d.x + d.w / 2, z0 = d.z - d.d / 2, z1 = d.z + d.d / 2, y = 0.0015;
      for (const p of [[x0, z0], [x1, z0], [x1, z1], [x0, z0], [x1, z1], [x0, z1]]) pl.push(p[0], y, p[1], c[0], c[1], c[2], 0.13, 0, 0, 0, d.mi);
      const cs = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      for (let k = 0; k < 4; k++) for (const p of [cs[k], cs[(k + 1) % 4]]) pe.push(p[0], y, p[1], c[0], c[1], c[2], 0.5, 0, 0, 0, d.mi);
    }
    // ground grid
    const G = 3.2, st = 0.06;
    for (let v = -G; v <= G + 1e-6; v += st) { for (const p of [[v, -G, v, G], [-G, v, G, v]]) { gr.push(p[0], 0, p[1], 0.6, 0.75, 1, 0.07, 0, 0, 0, -1); gr.push(p[2], 0, p[3], 0.6, 0.75, 1, 0.07, 0, 0, 0, -1); } }
    // light trails: low arcs between rooftops, with pulses travelling along them
    const S = 14;
    C.L.forEach(([a, b], li) => {
      const A = C.B[a], Bq = C.B[b], ca = C.mods[A.m].rgb.map((v) => v / 255), ph = (li * 0.6180339) % 1, len = Math.hypot(A.x - Bq.x, A.z - Bq.z), arc = 0.03 + len * 0.22;
      const pt = (s) => [A.x + (Bq.x - A.x) * s, A.h + (Bq.h - A.h) * s + 4 * s * (1 - s) * arc + 0.004, A.z + (Bq.z - A.z) * s];
      for (let k = 0; k < S; k++) for (const s of [k / S, (k + 1) / S]) { const p = pt(s); tr.push(p[0], p[1], p[2], ca[0] * 0.5 + 0.5, ca[1] * 0.5 + 0.5, ca[2] * 0.5 + 0.5, 0.5, 2, s, ph, -1); }
    });
    return { sol: new Float32Array(sol), pl: new Float32Array(pl), sh: new Float32Array(sh), gr: new Float32Array(gr), pe: new Float32Array(pe), ed: new Float32Array(ed), tr: new Float32Array(tr) };
  }
  // 4x4 column-major helpers
  const mMul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
  const FOV = 38 * Math.PI / 180, TANH = Math.tan(FOV / 2), NEAR = 0.01, FAR = 40;
  function mP(aspect, ox, oy) {
    const f = 1 / TANH, m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (FAR + NEAR) / (NEAR - FAR); m[11] = -1; m[14] = 2 * FAR * NEAR / (NEAR - FAR); m[8] = -ox; m[9] = -oy; return m;
  }
  function mLook(e, c) {
    let f = [c[0] - e[0], c[1] - e[1], c[2] - e[2]]; const fl = Math.hypot(...f) || 1; f = f.map((v) => v / fl);
    let s = [f[2] * 0 - f[1] * 0, 0, 0]; s = [-f[2], 0, f[0]]; const sl = Math.hypot(...s) || 1; s = s.map((v) => v / sl);
    const u = [s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]];
    return new Float32Array([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -(s[0] * e[0] + s[1] * e[1] + s[2] * e[2]), -(u[0] * e[0] + u[1] * e[1] + u[2] * e[2]), f[0] * e[0] + f[1] * e[1] + f[2] * e[2], 1]);
  }

  const RISE = `float riseOf(float delay, float prog) { float t = clamp((prog - delay) / 0.3, 0., 1.); float k = t - 1.; return t >= 1. ? 1. : max(0., 1. + 2.3 * k * k * k + 1.3 * k * k); }`;
  const VS_A = `attribute vec3 aP; attribute vec3 aN; attribute vec4 aB; attribute vec3 aC; attribute float aD;
uniform mat4 uMV, uP; uniform float uProg;
varying vec3 vN; varying vec3 vC; varying float vY, vG, vD, vDepth, vRise;
${RISE}
void main(){
  float rise = riseOf(aB.z, uProg);
  vec4 v = uMV * vec4(aP.x, aP.y * aB.x * rise, aP.z, 1.);
  gl_Position = uP * v; vDepth = length(v.xyz);
  vN = aN; vC = aC; vY = aP.y; vG = aB.y; vD = aD; vRise = rise;
}`;
  const FS_A = `precision mediump float; varying vec3 vN; varying vec3 vC; varying float vY, vG, vD, vDepth, vRise;
uniform float uLight, uHi, uHiAmt, uFogN, uFogF;
void main(){
  vec3 L = normalize(vec3(-0.45, 0.8, 0.35)); float lam = max(dot(vN, L), 0.); float top = vN.y > 0.5 ? 1. : 0.;
  vec3 col;
  if (uLight < 0.5) {
    vec3 tint = mix(vec3(0.72, 0.86, 1.), vC, 0.22);
    col = vec3(0.07, 0.09, 0.125) + vec3(0.10, 0.12, 0.17) * lam + vC * 0.04;
    col += tint * pow(vY, 2.4) * (0.10 + 0.7 * vG) * (1. - top);
    col = mix(col, tint * (0.28 + 0.8 * vG), top * 0.9);
  } else {
    col = vec3(0.80) + vec3(0.18) * lam; col = mix(col, vec3(0.99), top * 0.9);
    col = mix(col, vC * 0.9, (0.05 + 0.30 * vG * pow(vY, 3.)) * (1. - top * 0.4));
  }
  if (uHi > -0.5) { float m = abs(vD - uHi) < 0.5 ? 1.45 : 0.32; m = mix(1., m, uHiAmt); if (uLight < 0.5) col *= m; else col = mix(vec3(0.96), col, min(1., m)); }
  float f = smoothstep(uFogN, uFogF, vDepth);
  gl_FragColor = vec4(col * (1. - f), 1. - f);
}`;
  const VS_B = `attribute vec3 aP; attribute vec4 aC; attribute vec4 aG;
uniform mat4 uMV, uP; uniform float uT, uProg, uK, uTrail, uHi, uHiAmt, uLight, uNeu, uFogN, uFogF;
varying vec4 vC; varying float vW;
${RISE}
void main(){
  float mode = aG.x; float rise = 1.;
  if (mode > 0.5 && mode < 1.5 || mode > 2.5) rise = riseOf(aG.y, uProg);
  vec3 p = aP; if (mode > 0.5 && mode < 1.5) p.y = aP.y * aG.z * rise;
  vec4 v = uMV * vec4(p, 1.); gl_Position = uP * v;
  float a = aC.a * uK; vW = 0.;
  if (mode > 0.5 && mode < 1.5) a *= clamp(rise, 0., 1.);
  else if (mode > 2.5) a *= clamp(rise, 0., 1.) * uLight;
  else if (mode > 1.5) { float d = fract(uT * 0.2 + aG.z); float dd = abs(aG.y - d); vW = exp(-dd * dd * 1500.); a = aC.a * uK * uTrail * (0.3 + 2.4 * vW); }
  if (uHi > -0.5 && aG.w > -0.5) { float m = abs(aG.w - uHi) < 0.5 ? 1.6 : 0.3; a *= mix(1., m, uHiAmt); }
  a *= 1. - smoothstep(uFogN, uFogF, length(v.xyz));
  vec3 c = mix(aC.rgb, vec3(0.1, 0.12, 0.18), uNeu);
  vC = vec4(c, min(a, 1.));
}`;
  const FS_B = `precision mediump float; varying vec4 vC; varying float vW;
void main(){ vec3 c = mix(vC.rgb, vec3(1.), vW * 0.65); gl_FragColor = vec4(c * vC.a, vC.a); }`;

  /* fdCity(canvas, opts): draws the repository as a city into any canvas.
     opts: { graph (the app graph, S.G), interactive, still, progress, arms (only used when there is no graph) }.
     Returns { setProgress(v), setGraph(graph), setArms(arms), highlight(sectionIndex|null), fly(ms), destroy() }. */
  function fdCity(canvas, opts = {}) {
    const o = opts, I = o._i || {};
    let city = null, gl = null, ctx2 = null, dead = false, geo = null, bufs = null;
    const st = { W: 0, H: 0, dpr: 1, res: 1, light: fdLight(), t: 3.2, tPrev: 0, raf: 0, active: false, inView: true, vis: false, tShow: 0,
      prog: o.progress ?? 1, shown: o.progress ?? 1, ptx: 0, pty: 0, px: 0, py: 0, hi: -1, hiAmt: 0, hiT: 0, fly: null, fsum: 0, fcnt: 0, dirty: true };
    const still = () => o.still || FD_STILL || fdReduced.matches;

    function source(g, arms) {
      let gg = g || o.graph;
      if (!gg && !arms && !o.arms && typeof S !== 'undefined' && S.G && !I.synthOnly) gg = S.G;
      try { if (gg && gg.files) { const n = fdNorm(gg); if (n.files.length) return n; } } catch {}
      return fdSynth(arms || o.arms, 140);
    }
    function rebuild(g, arms) {
      city = fdBuild(source(g, arms)); geo = fdGeom(city); upload(); st.dirty = true;
    }
    function upload() {
      if (!gl || !geo) return;
      const mk = (k, arr) => { const b = bufs[k] || (bufs[k] = gl.createBuffer()); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); };
      for (const k of ['sol', 'pl', 'sh', 'gr', 'pe', 'ed', 'tr']) mk(k, geo[k]);
    }
    function initGL() {
      gl = null; bufs = {};
      try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false }); } catch {}
      if (!gl) { try { ctx2 = canvas.getContext('2d'); } catch {} return; }
      const mkp = (vs, fs) => {
        const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; };
        const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
        p.u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(p, i).name; p.u[nm] = gl.getUniformLocation(p, nm); } return p;
      };
      st.pA = mkp(VS_A, FS_A); st.pB = mkp(VS_B, FS_B);
      if (!st.pA || !st.pB) { gl = null; try { ctx2 = canvas.getContext('2d'); } catch {} }
    }
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { initGL(); upload(); st.dirty = true; kick(); });

    function size() {
      const W = canvas.clientWidth || innerWidth, H = canvas.clientHeight || innerHeight, dpr = Math.min(2, devicePixelRatio || 1) * st.res;
      if (W === st.W && H === st.H && dpr === st.dpr) return;
      st.W = W; st.H = H; st.dpr = dpr; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); st.dirty = true;
    }

    function camera(now) {
      const W = st.W, H = st.H, lay = I.layout ? I.layout(W, H) : { r: Math.min(W * 0.5, H * 0.9), cy: 0.5, cx: 0.5 };
      let ent = 1; if (I.entrance && !still()) ent = Math.min(1, (now - st.tShow) / I.entrance);
      let fl = 0; if (st.fly) { fl = Math.min(1, (now - st.fly.t0) / st.fly.ms); fl = fl * fl * (3 - 2 * fl); }
      const Dn = (H / 2) / (lay.r * TANH) * 1.25;
      const D = Dn * (1 + (1 - ease(ent)) * 0.5) * (1 - 0.94 * fl);
      const lim = 0.5;
      const yaw = still() ? 0.75 : 0.75 + st.t * 0.045 + st.px * lim + fl * 0.5;
      const pitch = (31 * Math.PI / 180 + st.py * 0.12 + (1 - ease(ent)) * 0.2) * (1 - 0.78 * fl);
      const ty = 0.06 * (1 - fl) + 0.04 * fl;
      const eye = [Math.sin(yaw) * Math.cos(pitch) * D, ty + Math.sin(pitch) * D, Math.cos(yaw) * Math.cos(pitch) * D];
      const ox = lay.cx != null ? (2 * lay.cx - 1) : 0, oy = (1 - 2 * lay.cy) * (1 - fl);
      return { MV: mLook(eye, [0, ty, 0]), P: mP(W / H, ox * (1 - fl), oy), Dn, ent, fl, eye };
    }

    function frame(now) {
      size();
      const raw = now - st.tPrev; st.tPrev = now;
      if (!still()) st.t += (raw > 100 ? 16 : raw) / 1000;
      const k = still() ? 0 : Math.min(3, Math.max(0.2, raw / 16.667));
      st.light = fdLight();
      st.shown += (st.prog - st.shown) * (still() ? 1 : Math.min(1, 0.07 * k));
      if (Math.abs(st.prog - st.shown) < 0.002) st.shown = st.prog;
      const pe = still() ? 0 : Math.min(1, 0.06 * k); st.px += (st.ptx - st.px) * pe; st.py += (st.pty - st.py) * pe;
      if (st.hiAmt !== st.hiT) { st.hiAmt += (st.hiT - st.hiAmt) * Math.min(1, 0.12 * Math.max(k, 0.5)); if (Math.abs(st.hiAmt - st.hiT) < 0.01) st.hiAmt = st.hiT; }
      const cam = camera(now);
      let prog = Math.min(1, Math.max(0, st.shown)); if (I.entrance && !still()) prog = Math.min(prog, Math.min(1, (now - st.tShow) / I.entrance));
      const trail = smooth((prog - 0.8) / 0.2);
      if (gl && city) drawGL(cam, prog, trail); else if (ctx2 && city) draw2d(cam, prog);
      if (!still() && st.active) { // adapt: lower the render resolution when frames run long
        st.fsum += raw; st.fcnt++;
        if (st.fcnt >= 30) { const avg = st.fsum / st.fcnt; if (avg > 26 && st.res > 0.55) { st.res = Math.max(0.55, st.res * (avg > 50 ? 0.6 : 0.82)); size(); } st.fsum = 0; st.fcnt = 0; }
      }
      st.dirty = false;
      if (st.fly && now - st.fly.t0 > st.fly.ms + 60) st.fly = null;
    }

    function attrs(p, stride, list) { for (const [n, sz, off] of list) { const l = gl.getAttribLocation(p, n); if (l < 0) continue; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, sz, gl.FLOAT, false, stride * 4, off * 4); } }
    function drawGL(cam, prog, trail) {
      const L = st.light, A = st.pA, B = st.pB;
      gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const fogN = cam.Dn * 0.8, fogF = cam.Dn * 2.1, hi = st.hi;
      const setB = (k, neu) => { gl.uniform1f(B.u.uK, k); gl.uniform1f(B.u.uNeu, neu); };
      gl.useProgram(B);
      gl.uniformMatrix4fv(B.u.uMV, false, cam.MV); gl.uniformMatrix4fv(B.u.uP, false, cam.P);
      for (const [n, v] of [['uT', st.t], ['uProg', prog], ['uTrail', trail], ['uHi', hi], ['uHiAmt', st.hiAmt], ['uLight', L ? 1 : 0], ['uFogN', fogN], ['uFogF', fogF]]) gl.uniform1f(B.u[n], v);
      const bl = (k, mode, count, kk, neu, add) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, bufs[k]); attrs(B, SBS, [['aP', 3, 0], ['aC', 4, 3], ['aG', 4, 7]]);
        setB(kk, neu); gl.blendFunc(gl.ONE, add ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(mode, 0, count);
      };
      gl.depthMask(false);
      bl('gr', gl.LINES, geo.gr.length / SBS, L ? 1.1 : 1, L ? 1 : 0, false);
      bl('pl', gl.TRIANGLES, geo.pl.length / SBS, L ? 0.55 : 1, 0, false);
      if (L) bl('sh', gl.TRIANGLES, geo.sh.length / SBS, 1, 0, false);
      bl('pe', gl.LINES, geo.pe.length / SBS, L ? 0.8 : 1, 0, false);
      gl.depthMask(true);
      gl.useProgram(A); gl.bindBuffer(gl.ARRAY_BUFFER, bufs.sol);
      attrs(A, SA, [['aP', 3, 0], ['aN', 3, 3], ['aB', 4, 6], ['aC', 3, 10], ['aD', 1, 13]]);
      gl.uniformMatrix4fv(A.u.uMV, false, cam.MV); gl.uniformMatrix4fv(A.u.uP, false, cam.P);
      for (const [n, v] of [['uProg', prog], ['uLight', L ? 1 : 0], ['uHi', hi], ['uHiAmt', st.hiAmt], ['uFogN', fogN], ['uFogF', fogF]]) gl.uniform1f(A.u[n], v);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.TRIANGLES, 0, geo.sol.length / SA);
      gl.useProgram(B); gl.depthMask(false);
      bl('ed', gl.LINES, geo.ed.length / SBS, L ? 1.3 : 1, L ? 1 : 0, false);
      if (trail > 0.01) bl('tr', gl.LINES, geo.tr.length / SBS, L ? 1.4 : 1, 0, !L);
      gl.depthMask(true);
      for (const a of [0, 1, 2, 3, 4, 5]) gl.disableVertexAttribArray(a);
    }

    // 2D fallback: isometric towers from the same camera, painted back to front
    function draw2d(cam, prog) {
      const c = ctx2, W = st.W, H = st.H, MV = cam.MV, P = cam.P, L = st.light;
      c.setTransform(st.dpr, 0, 0, st.dpr, 0, 0); c.clearRect(0, 0, W, H);
      const pr = (x, y, z) => {
        const vx = MV[0] * x + MV[4] * y + MV[8] * z + MV[12], vy = MV[1] * x + MV[5] * y + MV[9] * z + MV[13], vz = MV[2] * x + MV[6] * y + MV[10] * z + MV[14];
        if (vz > -0.02) return null; return [((P[0] * vx + P[8] * vz) / -vz * 0.5 + 0.5) * W, (0.5 - (P[5] * vy + P[9] * vz) / -vz * 0.5) * H, -vz];
      };
      const items = city.B.map((b) => { const p = pr(b.x, 0, b.z); return p ? { b, d: p[2] } : null; }).filter(Boolean).sort((a, b) => b.d - a.d);
      for (const { b } of items) {
        const t = Math.min(1, Math.max(0, (prog - ((b.di / Math.max(1, city.nd)) * 0.5 + b.rnd * 0.18)) / 0.3)), h = b.h * ease(t); if (h <= 0.001) continue;
        const rgb = city.mods[b.m].rgb, x0 = b.x - b.hw, x1 = b.x + b.hw, z0 = b.z - b.hd, z1 = b.z + b.hd;
        const q = (pts, fill) => { const ps = pts.map((p) => pr(p[0], p[1], p[2])); if (ps.some((p) => !p)) return; c.beginPath(); ps.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); c.closePath(); c.fillStyle = fill; c.fill(); };
        const tint = (a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
        q([[x0, 0, z1], [x1, 0, z1], [x1, h, z1], [x0, h, z1]], L ? '#d9dbe2' : '#161c28');
        q([[x1, 0, z1], [x1, 0, z0], [x1, h, z0], [x1, h, z1]], L ? '#c4c7d0' : '#0e131c');
        q([[x0, h, z0], [x0, h, z1], [x1, h, z1], [x1, h, z0]], L ? '#fbfbfd' : `rgb(${(150 + rgb[0] * 0.3) | 0},${(185 + rgb[1] * 0.2) | 0},255)`);
        if (b.g > 0.3 && !L) q([[x0, h * 0.9, z1], [x1, h * 0.9, z1], [x1, h, z1], [x0, h, z1]], tint(0.35 * b.g));
      }
    }

    const canSee = () => !dead && canvas.isConnected && st.inView && !document.hidden && canvas.getClientRects().length > 0 && !(I.hiddenCheck && I.hiddenCheck());
    function loop(now) { st.raf = 0; if (!st.active) return; frame(now); st.raf = requestAnimationFrame(loop); }
    function kick() { if (st.raf || dead) return; if (st.active) return; if (!canSee()) return; st.raf = requestAnimationFrame((n) => { st.raf = 0; frame(n); }); }
    function sync() {
      if (dead) return;
      const v = canSee();
      if (v && !st.vis) { st.tShow = performance.now(); size(); if (I.onShow) I.onShow(api); }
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
      destroy() {
        if (dead) return; dead = true; cancelAnimationFrame(st.raf); clearInterval(timer); io?.disconnect(); ro?.disconnect(); mo.disconnect();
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
    const g = fdCity(cv, {
      progress: load ? 0 : 1,
      _i: {
        interactive: true, autoDestroy: true, entrance: load ? 0 : 2400, synthOnly: true,
        layout: load ? (W, H) => ({ r: Math.min(W * 0.46, H * 0.74), cy: 0.42, cx: 0.5 }) : (W, H) => ({ r: Math.min(W * 0.58, H * 0.95), cy: W < 700 ? 0.66 : 0.6, cx: 0.5 }),
        onShow: load ? null : (a) => { const G = realGraph(); if (G) a.setGraph(G); },
      },
    });
    g.load = load; fdInst.push(g);
  });
  window.fd = {
    instances: fdInst,
    progress: (v) => fdInst.forEach((i) => { if (i.load) i.setProgress(v); }),
    fly: (ms) => fdInst.forEach((i) => { if (i.load) { const G = realGraph(); if (G) i.setGraph(G); i.fly(ms); } }),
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
