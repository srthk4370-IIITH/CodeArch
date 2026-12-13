/* Home visual: "code becoming structure". A small built-in job queue scrolls past a lens; each function and call
   detaches as a dot and settles into a graph (nodes = functions sized by calls, hairlines = calls, dotted circles = files).
   Canvas 2D, two canvases, ~14 nodes. Deterministic and offline. Prefix hv. */
(() => {
  'use strict';
  const stage = document.getElementById('hvStage'); if (!stage) return;
  const cvC = stage.querySelector('.hv-code'), cvG = stage.querySelector('.hv-graph'), capEl = document.getElementById('hvCap'), home = document.getElementById('home');
  const gC = cvC.getContext('2d'), g = cvG.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // ---- the sample: a tiny job queue in three files ----
  const FILES = [['queue.js', `// queue.js
const jobs = [];
const MAX_TRIES = 4;

function enqueue(job) {
  job.tries = 0;
  jobs.push(job);
  log('queued', job.id);
  schedule(job);
}

function dequeue() {
  const job = jobs.shift();
  if (job) log('picked', job.id);
  return job;
}

function drain() {
  let job;
  while ((job = dequeue())) run(job);
}

function run(job) {
  try {
    job.fn();
    log('done', job.id);
  } catch (err) {
    fail(job, err);
  }
}

function fail(job, err) {
  log('failed', err.message);
  if (job.tries < MAX_TRIES) retry(job);
}

function retry(job) {
  job.tries += 1;
  schedule(job, backoff(job.tries));
}

function backoff(n) {
  return Math.min(30000, 500 * 2 ** n);
}
`], ['sched.js', `// sched.js
const timers = new Map();

function schedule(job, delay = 0) {
  const at = now() + delay;
  timers.set(job.id, { job, at });
  log('timer', at);
}

function tick() {
  for (const [id, t] of timers) {
    if (t.at <= now()) fire(id);
  }
}

function fire(id) {
  const { job } = timers.get(id);
  timers.delete(id);
  enqueue(job);
  drain();
}

function now() {
  return Date.now();
}
`], ['log.js', `// log.js
function log(kind, detail) {
  write(fmt(kind, detail));
}

function fmt(kind, detail) {
  return \`\${now()} \${kind} \${detail}\`;
}

function write(line) {
  process.stdout.write(line + '\\n');
}
`]];
  const LINES = [], FN = new Map();
  FILES.forEach(([, txt], fi) => txt.replace(/\n$/, '').split('\n').forEach((text) => LINES.push({ text, file: fi })));
  LINES.forEach((l) => { const m = /^function (\w+)/.exec(l.text); if (m) FN.set(m[1], { name: m[1], file: l.file }); });
  const KW = /^(function|const|let|return|if|while|for|of|try|catch|new)$/;
  const TOK = /(\/\/.*$)|('[^']*'|`[^`]*`)|(\b\d[\d_.]*\b)|([A-Za-z_]\w*)/g;
  let cur = null;
  LINES.forEach((l) => {
    const m = /^function (\w+)/.exec(l.text); if (m) cur = m[1];
    l.fn = cur; if (l.text === '}') cur = null;
    l.keys = []; const code = l.text.replace(/\/\/.*$/, (c) => ' '.repeat(c.length)); let k; const re = /\b([A-Za-z_]\w*)\(/g;
    while ((k = re.exec(code))) if (FN.has(k[1])) l.keys.push({ name: k[1], col: k.index, def: /function $/.test(code.slice(0, k.index)) });
    l.segs = []; let last = 0, t;
    TOK.lastIndex = 0;
    while ((t = TOK.exec(l.text))) {
      if (t.index > last) l.segs.push({ t: l.text.slice(last, t.index), col: last, k: 'p' });
      const kind = t[1] ? 'c' : t[2] ? 's' : t[3] ? 'n' : KW.test(t[4]) ? 'k' : FN.has(t[4]) ? 'f' : 'p';
      l.segs.push({ t: t[0], col: t.index, k: kind }); last = t.index + t[0].length;
    }
    if (last < l.text.length) l.segs.push({ t: l.text.slice(last), col: last, k: 'p' });
  });
  const N = LINES.length, LH = 20, TOTAL = N * LH, SPEED = 24, FILE_NAMES = FILES.map((f) => f[0]);

  // ---- theme ----
  let light = false, ink = [232, 236, 244], acc = [79, 179, 255];
  const isLight = () => { const t = document.documentElement.dataset.theme; return t === 'light' || (t !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches); };
  const I = (a, c) => { c = c || ink; return `rgba(${c[0]},${c[1]},${c[2]},${a})`; };
  const A = (a) => I(a, acc);
  function pal(bright) {
    const m = bright ? 2.3 : 1;
    return light
      ? { p: I(.48 * m, [26, 29, 38]), k: I(.55 * m, [52, 84, 128]), s: I(.34 * m, [46, 98, 74]), n: I(.34 * m, [110, 80, 40]), c: I(.2 * m, [26, 29, 38]), f: I(.7 * m, [14, 18, 28]) }
      : { p: I(.3 * m, ink), k: I(.42 * m, [150, 178, 212]), s: I(.36 * m, [160, 192, 172]), n: I(.34 * m, [204, 188, 160]), c: I(.19 * m, ink), f: I(.58 * m, [255, 255, 255]) };
  }

  // ---- geometry ----
  let W = 0, H = 0, dpr = 1, codeW = 260, lensX = 270, scanY = 200, rx0 = 0, rx1 = 0, ry0 = 0, ry1 = 0, sc = 1, charW = 7.5, stripD = null, stripB = null, font = '';
  function buildStrips() {
    const narrow = W < 560, fs = narrow ? 11 : 12.5;
    font = `400 ${fs}px "Geist Mono", ui-monospace, Menlo, Consolas, monospace`;
    gC.font = font; charW = gC.measureText('MMMMMMMMMM').width / 10 || 7.5;
    const mk = (bright) => {
      const c = document.createElement('canvas'); c.width = Math.ceil(codeW * dpr); c.height = Math.ceil(TOTAL * dpr);
      const x = c.getContext('2d'); x.scale(dpr, dpr); x.font = font; x.textBaseline = 'middle'; const p = pal(bright);
      LINES.forEach((l, i) => { const y = i * LH + LH / 2; l.segs.forEach((s) => { x.fillStyle = p[s.k]; x.fillText(s.t, s.col * charW, y); }); });
      x.globalCompositeOperation = 'destination-out'; const gr = x.createLinearGradient(codeW - 46, 0, codeW, 0); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, '#000'); x.fillStyle = gr; x.fillRect(codeW - 46, 0, 46, TOTAL);
      return c;
    };
    stripD = mk(false); stripB = mk(true);
  }
  function resize() {
    const r = stage.getBoundingClientRect(); if (r.width < 10 || r.height < 10) return;
    W = Math.round(r.width); H = Math.round(r.height); dpr = Math.min(2, window.devicePixelRatio || 1);
    codeW = Math.round(Math.max(150, Math.min(310, W * 0.4))); lensX = codeW + 14; scanY = Math.round(H * 0.46);
    rx0 = lensX + Math.min(54, W * 0.08); rx1 = W - 18; ry0 = 22; ry1 = H - 30; sc = Math.max(.55, Math.min(1.3, Math.min(rx1 - rx0, ry1 - ry0) / 290));
    cvG.width = Math.round(W * dpr); cvG.height = Math.round(H * dpr); cvG.style.width = W + 'px'; cvG.style.height = H + 'px';
    cvC.width = Math.round(codeW * dpr); cvC.height = Math.round(H * dpr); cvC.style.width = codeW + 'px'; cvC.style.height = H + 'px';
    light = isLight(); ink = light ? [24, 27, 36] : [232, 236, 244]; acc = light ? [10, 112, 200] : [79, 179, 255];
    buildStrips();
    if (!inited) { inited = true; resetSim(); }
    if (reduce.matches) { resetSim(); settle(); }
    draw();
  }

  // ---- simulation ----
  let inited = false, T = 0, s = 0, lastK = -1, nodes = new Map(), edges = new Map(), dots = [], lit = [], pulses = [], rnd = 1;
  const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  const GC = [[.2, .5], [.8, .2], [.68, .86]];
  function resetSim() { T = 0; s = LH / 2 - scanY; lastK = -1; nodes = new Map(); edges = new Map(); dots = []; lit = []; pulses = []; rnd = 7; }
  function ensure(name) {
    let n = nodes.get(name);
    if (!n) { n = { name, file: FN.get(name).file, x: rx0 - 12, y: scanY + (rand() - .5) * 40, vx: 0, vy: 0, r: 2, calls: 0, touch: -1e9, form: -1e9, born: -1, ph: rand() * 6.28, boost: -1e9 }; nodes.set(name, n); }
    return n;
  }
  function edge(a, b) { const key = a + '>' + b; let e = edges.get(key); if (!e) { e = { a: nodes.get(a), b: nodes.get(b), touch: -1e9, form: -1e9, w: 0 }; edges.set(key, e); } return e; }
  function arrive(d) {
    const n = d.node; if (n.born < 0) n.born = T; n.touch = T; n.form = T;
    if (d.from) { const c = nodes.get(d.from); if (c.born < 0) c.born = T; c.touch = T; const e = edge(d.from, n.name); e.touch = T; e.form = T; e.w++; n.calls++; }
  }
  function read(k) {
    const l = LINES[k % N]; if (!l.keys.length) return;
    lit.push({ k, t0: T, line: l });
    l.keys.forEach((key, i) => {
      const n = ensure(key.name); if (l.fn && l.fn !== key.name) ensure(l.fn);
      if (l.fn && !key.def) { const c = nodes.get(l.fn); if (c.born < 0) { c.born = T; c.touch = T; } }
      dots.push({ node: n, from: key.def ? null : l.fn, sx: Math.min(codeW - 6, (key.col + key.name.length / 2) * charW), sy: scanY, t0: T, delay: i * .14, dur: 1.15, sign: key.name.length % 2 ? 1 : -1 });
    });
  }
  function step(dt) {
    T += dt; s += SPEED * dt;
    const kr = Math.floor((s + scanY - LH / 2) / LH);
    while (lastK < kr) { lastK++; if (lastK >= 0) read(lastK); }
    for (let i = dots.length - 1; i >= 0; i--) { const d = dots[i]; if (T - d.t0 - d.delay >= d.dur) { arrive(d); dots.splice(i, 1); } }
    for (let i = lit.length - 1; i >= 0; i--) if (T - lit[i].t0 > 1.7) lit.splice(i, 1);
    for (let i = pulses.length - 1; i >= 0; i--) if (T - pulses[i].t0 > .9) pulses.splice(i, 1);
    // forces
    const list = [...nodes.values()], rw = rx1 - rx0, rh = ry1 - ry0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i]; let ax = 0, ay = 0;
      for (let j = 0; j < list.length; j++) if (j !== i) { const b = list[j]; const dx = a.x - b.x, dy = a.y - b.y, d2 = Math.max(dx * dx + dy * dy, 36), d = Math.sqrt(d2), f = 6500 * sc * sc / d2; ax += dx / d * f; ay += dy / d * f; }
      const c = GC[a.file]; ax += (rx0 + rw * c[0] - a.x) * 1.5; ay += (ry0 + rh * c[1] - a.y) * 1.5;
      ax += 9 * Math.sin(T * .45 + a.ph); ay += 9 * Math.cos(T * .37 + a.ph * 1.3);
      if (a.x < rx0) ax += (rx0 - a.x) * 8; if (a.x > rx1) ax += (rx1 - a.x) * 8; if (a.y < ry0) ay += (ry0 - a.y) * 8; if (a.y > ry1) ay += (ry1 - a.y) * 8;
      a.ax = ax; a.ay = ay;
    }
    edges.forEach((e) => { if (!e.a || !e.b || e.a === e.b) return; const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.hypot(dx, dy) || 1, f = (d - 104 * sc) * 9, fx = dx / d * f, fy = dy / d * f; e.a.ax += fx; e.a.ay += fy; e.b.ax -= fx; e.b.ay -= fy; });
    const damp = Math.exp(-2.6 * dt);
    list.forEach((a) => {
      a.vx = (a.vx + a.ax * dt) * damp; a.vy = (a.vy + a.ay * dt) * damp; const v = Math.hypot(a.vx, a.vy); if (v > 220) { a.vx *= 220 / v; a.vy *= 220 / v; }
      a.x += a.vx * dt; a.y += a.vy * dt; a.r += ((3 + 2.1 * Math.sqrt(a.calls)) * (T - a.boost < .5 ? 1 + .35 * (1 - (T - a.boost) / .5) : 1) - a.r) * Math.min(1, dt * 6);
    });
  }
  function settle() { for (let i = 0; i < 2600; i++) step(1 / 30); nodes.forEach((n) => { n.touch = T; n.form = -1e9; }); edges.forEach((e) => { e.touch = T; e.form = -1e9; }); dots = []; lit = []; s = 8 * LH - scanY + LH / 2 + 6 * LH; }

  // ---- drawing ----
  const na = (n) => n.born < 0 ? 0 : Math.max(.2, 1 - (T - n.touch) / 55) * Math.min(1, (T - n.born) / .6);
  let lx = 0, ly = 0, tlx = 0, tly = 0, hover = null, sel = null, px = -1, py = -1;
  const off = (n) => [lx * (3 + n.r * 1.2), ly * (2 + n.r * 0.8)];
  function drawCode() {
    gC.setTransform(dpr, 0, 0, dpr, 0, 0); gC.clearRect(0, 0, codeW, H);
    const p = -(((s % TOTAL) + TOTAL) % TOTAL);
    for (let m = -1; m <= 1; m++) {
      const y = p + m * TOTAL; if (y > H || y + TOTAL < 0) continue;
      gC.globalAlpha = 1; gC.drawImage(stripD, 0, y, codeW, TOTAL);
      gC.save(); gC.beginPath(); gC.rect(0, scanY - LH * 2.2, codeW, LH * 4.4); gC.clip(); gC.globalAlpha = .28; gC.drawImage(stripB, 0, y, codeW, TOTAL); gC.restore();
      gC.save(); gC.beginPath(); gC.rect(0, scanY - LH * .75, codeW, LH * 1.5); gC.clip(); gC.globalAlpha = .9; gC.drawImage(stripB, 0, y, codeW, TOTAL); gC.restore();
    }
    gC.globalAlpha = 1; gC.font = font; gC.textBaseline = 'middle';
    lit.forEach((e) => { const y = e.k * LH + LH / 2 - s, a = Math.max(0, 1 - (T - e.t0) / 1.7); gC.fillStyle = A(a); e.line.keys.forEach((k) => gC.fillText(k.name, k.col * charW, y)); });
  }
  function bez(d, t) {
    const dn = d.node, o = off(dn), ex = dn.x + o[0], ey = dn.y + o[1], mx = (d.sx + ex) / 2, my = (d.sy + ey) / 2 - 38 * d.sign, u = 1 - t;
    return [u * u * d.sx + 2 * u * t * mx + t * t * ex, u * u * d.sy + 2 * u * t * my + t * t * ey];
  }
  function label(n, a) {
    const o = off(n); g.font = `500 11px "Geist Mono", ui-monospace, Menlo, Consolas, monospace`; g.textBaseline = 'middle';
    const x = n.x + o[0] + n.r + 7, y = n.y + o[1]; const w = g.measureText(n.name).width, flip = x + w > W - 4;
    g.fillStyle = I(a * .96); g.textAlign = flip ? 'right' : 'left'; g.fillText(n.name, flip ? x - 2 * n.r - 14 : x, y); g.textAlign = 'left';
  }
  function draw() {
    if (!W) return;
    drawCode();
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    // lens
    const lg = g.createLinearGradient(0, 0, 0, H); lg.addColorStop(0, I(0)); lg.addColorStop(.3, I(.2)); lg.addColorStop(.7, I(.2)); lg.addColorStop(1, I(0));
    g.fillStyle = lg; g.fillRect(lensX, 0, 1, H);
    const sg = g.createLinearGradient(0, scanY, lensX, scanY); sg.addColorStop(0, I(0)); sg.addColorStop(1, I(.12)); g.fillStyle = sg; g.fillRect(0, scanY, lensX, 1);
    const hg = g.createLinearGradient(0, scanY - 26, 0, scanY + 26); hg.addColorStop(0, A(0)); hg.addColorStop(.5, A(.85)); hg.addColorStop(1, A(0)); g.fillStyle = hg; g.fillRect(lensX - .5, scanY - 26, 2, 52);
    // groups
    const grp = [[], [], []]; nodes.forEach((n) => { if (n.born >= 0) grp[n.file].push(n); });
    g.setLineDash([1.2, 5.5]); g.lineCap = 'round'; g.lineWidth = 1.3;
    grp.forEach((arr, fi) => {
      if (!arr.length) return; let cx = 0, cy = 0, al = 0; arr.forEach((n) => { cx += n.x; cy += n.y; al = Math.max(al, na(n)); }); cx /= arr.length; cy /= arr.length;
      let r = 0; arr.forEach((n) => { r = Math.max(r, Math.hypot(n.x - cx, n.y - cy) + n.r); }); r += 24;
      const st = groups[fi]; if (!st.r) { st.x = cx; st.y = cy; st.r = r; } const k = reduce.matches ? 1 : .08; st.x += (cx - st.x) * k; st.y += (cy - st.y) * k; st.r += (r - st.r) * k;
      const o = off({ r: 6 }); g.strokeStyle = I(.2 * al); g.beginPath(); g.arc(st.x + o[0] * .5, st.y + o[1] * .5, st.r, 0, 6.2832); g.stroke();
    });
    g.setLineDash([]);
    g.font = '500 10px "Geist Mono", ui-monospace, Menlo, Consolas, monospace'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    grp.forEach((arr, fi) => { if (!arr.length) return; let al = 0; arr.forEach((n) => { al = Math.max(al, na(n)); }); const st = groups[fi]; const o = off({ r: 6 }); g.fillStyle = I(.34 * al); g.fillText(FILE_NAMES[fi], st.x + o[0] * .5, Math.max(11, st.y - st.r - 7) + o[1] * .5); });
    g.textAlign = 'left';
    // edges
    const hv = hover && nodes.get(hover);
    g.lineWidth = .9;
    edges.forEach((e) => {
      if (!e.a || !e.b || e.a.born < 0 || e.b.born < 0 || e.a === e.b) return;
      const oa = off(e.a), ob = off(e.b), a = Math.min(na(e.a), na(e.b)), f = Math.max(0, 1 - (T - e.form) / 1.8), on = hv && (e.a === hv || e.b === hv);
      g.strokeStyle = I((hv ? (on ? .6 : .07) : .24) * a); g.lineWidth = Math.min(1.6, .8 + e.w * .12); g.beginPath(); g.moveTo(e.a.x + oa[0], e.a.y + oa[1]); g.lineTo(e.b.x + ob[0], e.b.y + ob[1]); g.stroke();
      if (f > 0) { g.strokeStyle = A(.9 * f); g.lineWidth = 1.3; g.stroke(); }
    });
    // nodes
    nodes.forEach((n) => {
      if (n.born < 0) return; const o = off(n), x = n.x + o[0], y = n.y + o[1], a = na(n), f = Math.max(0, 1 - (T - n.form) / 1.8), dim = hv && hv !== n && !(edges.get(hv.name + '>' + n.name) || edges.get(n.name + '>' + hv.name));
      g.fillStyle = I((dim ? .25 : .9) * a); g.beginPath(); g.arc(x, y, n.r, 0, 6.2832); g.fill();
      if (f > 0) { g.fillStyle = A(.16 * f); g.beginPath(); g.arc(x, y, n.r + 7 * f + 3, 0, 6.2832); g.fill(); g.fillStyle = A(f); g.beginPath(); g.arc(x, y, n.r, 0, 6.2832); g.fill(); }
      if (f > .25) label(n, f * a);
    });
    // dots in flight
    dots.forEach((d) => {
      const t = (T - d.t0 - d.delay) / d.dur; if (t <= 0) return; const e = t * t * (3 - 2 * t), q = bez(d, e), q2 = bez(d, Math.max(0, e - .07));
      g.fillStyle = A(.35); g.beginPath(); g.arc(q2[0], q2[1], 1.4, 0, 6.2832); g.fill(); g.fillStyle = A(1); g.beginPath(); g.arc(q[0], q[1], 2.2, 0, 6.2832); g.fill();
    });
    // pulses
    pulses.forEach((p) => { const age = (T - p.t0) / .9, n = nodes.get(p.n), o = off(n); g.strokeStyle = A(.7 * (1 - age)); g.lineWidth = 1.2; g.beginPath(); g.arc(n.x + o[0], n.y + o[1], n.r + 4 + age * 34, 0, 6.2832); g.stroke(); });
    // hover or selected label
    const sh = hv || (sel && T < sel.until ? nodes.get(sel.n) : null); if (sh && sh.born >= 0) { const f = Math.max(0, 1 - (T - sh.form) / 1.8); if (f <= .25) label(sh, 1); }
  }
  const groups = [{}, {}, {}];

  // ---- loop ----
  // Idle pages cost nothing: about 30 frames a second, and the scene rests after a minute without input.
  let raf = 0, last = 0, frames = 0, capT = -1, drawn = 0, poked = performance.now();
  function caption() {
    let n = 0; nodes.forEach((x) => { if (x.born >= 0) n++; }); let e = 0; edges.forEach((x) => { if (x.touch > -1e8) e++; });
    capEl.textContent = n ? `${n} ${n === 1 ? 'function' : 'functions'} · ${e} ${e === 1 ? 'call' : 'calls'}` : '';
  }
  function frame(now) {
    if (now - poked > 60000) { raf = 0; return; }
    raf = requestAnimationFrame(frame);
    if (now - drawn < 30) return;
    drawn = now;
    const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    if (++frames % 40 === 0 && isLight() !== light) resize();
    lx += (tlx - lx) * .06; ly += (tly - ly) * .06;
    step(dt); draw(); if (T - capT > .5) { capT = T; caption(); }
  }
  function start() { if (raf || reduce.matches || !W) return; last = performance.now(); if (last - poked > 60000) poked = last; raf = requestAnimationFrame(frame); }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  new IntersectionObserver((es) => { es.forEach((e) => { if (e.isIntersecting) { resize(); start(); } else stop(); }); }).observe(stage);
  new ResizeObserver(() => { resize(); }).observe(stage);
  reduce.addEventListener?.('change', () => { stop(); resetSim(); resize(); start(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (W) { buildStrips(); draw(); } });

  // ---- pointer ----
  const pick = () => { let best = null, bd = 1e9; nodes.forEach((n) => { if (n.born < 0) return; const o = off(n), d = Math.hypot(px - n.x - o[0], py - n.y - o[1]); if (d < n.r + 10 && d < bd) { bd = d; best = n.name; } }); return best; };
  const redrawStatic = () => { if (!raf) draw(); };
  addEventListener('pointermove', (e) => {
    if (home && home.classList.contains('hidden')) return;
    poked = performance.now(); if (!raf && W && stage.getClientRects().length) start();
    const r = cvG.getBoundingClientRect(); px = e.clientX - r.left; py = e.clientY - r.top;
    if (!reduce.matches && e.pointerType !== 'touch') { tlx = (e.clientX / innerWidth - .5) * 2; tly = (e.clientY / innerHeight - .5) * 2; }
    const inside = px >= 0 && py >= 0 && px <= W && py <= H, h = inside && e.pointerType !== 'touch' ? pick() : null;
    if (h !== hover) { hover = h; cvG.classList.toggle('hit', !!h); redrawStatic(); }
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { tlx = tly = 0; if (hover) { hover = null; cvG.classList.remove('hit'); redrawStatic(); } });
  cvG.addEventListener('click', (e) => {
    const r = cvG.getBoundingClientRect(); px = e.clientX - r.left; py = e.clientY - r.top; const h = pick(); if (!h) return;
    const n = nodes.get(h); n.boost = T; pulses.push({ n: h, t0: T }); sel = { n: h, until: T + 2.4 }; redrawStatic();
  });
})();
