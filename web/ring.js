/* Ring map: "All files" and "All functions" as hierarchical edge bundling (Holten).
   Sections sit around a circle by layer: entry code at the top, foundations at the bottom.
   Lines run leaf -> file -> section -> centre -> section -> leaf, so they never cross a box.
   Faint lines are painted on a canvas (thousands are cheap); picked lines are SVG. All names start with rg. */
const rg = { k: 1, x: 0, y: 0, leaves: [], edges: [], secs: [], hover: null, pin: null, marked: [], fitted: false, drag: null, moved: false, raf: 0, dens: 1 };
const rgReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const rgEl = () => $('#ring');
const rgVisible = () => !!rgEl() && !rgEl().classList.contains('hidden');
const rgNum = (n) => Math.round(n * 10) / 10;
const rgCut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function rgWants() {
  return !!S.G && ((S.mode === 'files' && S.mapModule == null && !S.split) || S.mode === 'allfns');
}

/* ---------- model: leaves, sections, edges, geometry ---------- */
function rgBuild() {
  const G = S.G, fns = S.mode === 'allfns';
  const secs = new Map(), leaves = [];
  const secOf = (id) => {
    let s = secs.get(id);
    if (!s) { s = { id, name: G.modules[id]?.name || 'Other', col: modColor(id), leaves: [], files: new Map(), layerSum: 0, n: 0 }; secs.set(id, s); }
    return s;
  };
  let hidden = 0, cut = false;
  const callers = (id) => S.callersOf.get(id)?.length || 0;
  if (!fns) {
    for (const f of Object.values(G.files)) {
      const s = secOf(f.module); s.layerSum += f.layer; s.n++;
      const rd = readOf(f), sev = severity(f);
      s.files.set(f.path, { path: f.path, leaves: [] });
      const L = { id: f.path, path: f.path, fn: null, label: rgCut(base(f.path), 24), sec: s, outs: [], ins: [], fan: f.dependents?.length || 0, entry: !!f.entry, sev, frac: rd.n ? rd.r / rd.n : 0, ai: rd.ai > rd.r / 2 };
      s.files.get(f.path).leaves.push(L); s.leaves.push(L);
    }
  } else {
    const deg = new Map();
    for (const e of G.fnEdges) if (e.from !== e.to) { deg.set(e.from, (deg.get(e.from) || 0) + 1); deg.set(e.to, (deg.get(e.to) || 0) + 1); }
    let all = [];
    for (const f of Object.values(G.files)) {
      if (S.fnScope != null && f.module !== S.fnScope) continue;
      for (const fn of uniqFns(f)) { const id = `${f.path}#${fn.name}`; all.push({ f, fn, id, d: deg.get(id) || 0 }); }
    }
    let shown = S.fnSimple ? all : all.filter((x) => x.d > 0 || x.fn.tier === 'hard');
    const LIMIT = 1500;
    cut = shown.length > LIMIT;
    if (cut) shown = shown.slice().sort((a, b) => (b.fn.tier === 'hard') - (a.fn.tier === 'hard') || b.d - a.d).slice(0, LIMIT);
    hidden = all.length - shown.length;
    const keep = new Map(shown.map((x) => [x.id, x]));
    for (const f of Object.values(G.files)) {
      const s0 = f.module;
      const mine = uniqFns(f).map((fn) => keep.get(`${f.path}#${fn.name}`)).filter(Boolean);
      if (!mine.length) continue;
      const s = secOf(s0); s.layerSum += f.layer; s.n++;
      const fi = { path: f.path, leaves: [] }; s.files.set(f.path, fi);
      for (const { fn, id } of mine) {
        const by = readBy(fn);
        const L = { id, path: f.path, fn: fn.name, label: rgCut(shortFn(fn.name), 24), sec: s, file: fi, outs: [], ins: [], fan: callers(id), entry: !!f.entry && fn.exported !== false && !callers(id), sev: fn.complexity >= 20 ? 'bad' : fn.tier === 'hard' ? 'warn' : '', frac: by ? 1 : 0, ai: by === 'cloud' };
        fi.leaves.push(L); s.leaves.push(L);
      }
    }
  }
  // Sections by layer, entry first, then dealt left and right so entry code sits at the top.
  const list = [...secs.values()];
  for (const s of list) { s.layer = s.n ? s.layerSum / s.n : 0; s.fileList = [...s.files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)); }
  list.sort((a, b) => b.layer - a.layer || (a.name < b.name ? -1 : 1));
  const right = [], left = [];
  list.forEach((s, i) => (i % 2 ? left : right).push(s));
  const order = [...right, ...left.reverse()];
  const GAP = 1.6, FGAP = 0.4, SLOT = 11;
  let slots = 0;
  for (const s of order) slots += GAP + s.leaves.length + (fns ? (s.fileList.length - 1) * FGAP : 0);
  slots = Math.max(slots, 1);
  const R = Math.max(210, (slots * SLOT) / (2 * Math.PI)), a = (2 * Math.PI) / slots;
  const ang = (slot) => -Math.PI / 2 + slot * a;
  const pt = (th, r) => [r * Math.cos(th), r * Math.sin(th)];
  let cur = 0; const out = [];
  order.forEach((s, si) => {
    s.si = si; cur += GAP / 2; s.s0 = cur;
    for (const fi of s.fileList) {
      fi.s0 = cur;
      for (const L of fi.leaves) { L.i = out.length; L.th = ang(cur + 0.5); [L.x, L.y] = pt(L.th, R); out.push(L); cur += 1; }
      fi.s1 = cur;
      const m = ang((fi.s0 + fi.s1) / 2); fi.th0 = ang(fi.s0 + 0.1); fi.th1 = ang(fi.s1 - 0.1); fi.pt = pt(m, R * 0.8);
      if (fns) cur += FGAP;
    }
    if (fns) cur -= FGAP;
    s.s1 = cur; s.th0 = ang(s.s0 + 0.05); s.th1 = ang(s.s1 - 0.05); s.thm = ang((s.s0 + s.s1) / 2); s.pt = pt(s.thm, R * 0.55);
    cur += GAP / 2;
  });
  // Edges
  const byId = new Map(out.map((L) => [L.id, L]));
  const raw = [], seen = new Set();
  if (!fns) { for (const e of G.edges) if ((S.showTypes || !e.typeOnly) && e.from !== e.to) raw.push([e.from, e.to, !!e.cycle]); }
  else for (const e of G.fnEdges) if (e.from !== e.to) raw.push([e.from, e.to, false]);
  const chain = (L) => {
    const c = [{ k: 'L' + L.i, p: [L.x, L.y] }];
    if (fns) c.push({ k: 'F' + L.path, p: L.file.pt });
    c.push({ k: 'S' + L.sec.id, p: L.sec.pt }, { k: 'R', p: [0, 0] });
    return c;
  };
  const edges = [];
  for (const [f, t, cyc] of raw) {
    const A = byId.get(f), B = byId.get(t); if (!A || !B) continue;
    const key = A.i + '>' + B.i; if (seen.has(key)) continue; seen.add(key);
    const ca = chain(A), cb = chain(B);
    let ia = ca.length - 1, ib = cb.length - 1;
    while (ia > 0 && ib > 0 && ca[ia - 1].k === cb[ib - 1].k) { ia--; ib--; }
    const P = ca.slice(0, ia + 1).map((c) => c.p).concat(cb.slice(0, ib).reverse().map((c) => c.p));
    let len = 0; for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    const d = rgBundle(P, 0.85);
    const e = { i: edges.length, s: A.i, t: B.i, cyc, d, len: len * 1.05, path: new Path2D(d), col: A.sec.col };
    edges.push(e); A.outs.push(e.i); B.ins.push(e.i);
  }
  return { leaves: out, edges, secs: order, R, spacing: (2 * Math.PI * R) / slots, fns, hidden, cut };
}

// d3.curveBundle equivalent: straighten the control points by (1 - beta), then a uniform B-spline.
function rgBundle(P, beta) {
  const n = P.length, x0 = P[0][0], y0 = P[0][1], dx = P[n - 1][0] - x0, dy = P[n - 1][1] - y0;
  const Q = P.map((p, i) => [beta * p[0] + (1 - beta) * (x0 + (dx * i) / (n - 1)), beta * p[1] + (1 - beta) * (y0 + (dy * i) / (n - 1))]);
  let s = '', a0 = 0, b0 = 0, a1 = 0, b1 = 0, st = 0;
  const f = rgNum;
  const seg = (x, y) => { s += `C${f((2 * a0 + a1) / 3)} ${f((2 * b0 + b1) / 3)} ${f((a0 + 2 * a1) / 3)} ${f((b0 + 2 * b1) / 3)} ${f((a0 + 4 * a1 + x) / 6)} ${f((b0 + 4 * b1 + y) / 6)}`; };
  for (const [x, y] of Q) {
    if (st === 0) { s += `M${f(x)} ${f(y)}`; st = 1; }
    else if (st === 1) st = 2;
    else { if (st === 2) { st = 3; s += `L${f((5 * a0 + a1) / 6)} ${f((5 * b0 + b1) / 6)}`; } seg(x, y); }
    a0 = a1; a1 = x; b0 = b1; b1 = y;
  }
  if (st === 3) seg(a1, b1);
  if (st >= 2) s += `L${f(a1)} ${f(b1)}`;
  return s;
}

/* ---------- drawing ---------- */
function rgDraw(intro = true) {
  const host = rgEl(); if (!host || !S.G) return;
  hideTip();
  const m = rgBuild();
  Object.assign(rg, { leaves: m.leaves, edges: m.edges, secs: m.secs, R: m.R, spacing: m.spacing, fns: m.fns, hover: null, pin: null, zoomSec: null, marked: [], dens: Math.min(1.4, Math.max(0.55, Math.sqrt(900 / Math.max(1, m.edges.length)))) });
  const maxLab = Math.max(6, ...rg.leaves.map((L) => L.label.length));
  rg.zone = Math.min(150, maxLab * 6.4 + 10);
  // A band hugs the dots with the section name written along it; file names sit outside the band.
  rg.BW = 16; rg.Rh = rg.R + (rg.fns ? 23 : 15); rg.LX = rg.Rh - rg.R + rg.BW / 2 + 5;
  rg.Rb = rg.Rh + rg.BW / 2 + 5 + rg.zone;
  if (!host.querySelector('canvas')) { const hint = host.querySelector('.rg-hint'); host.innerHTML = '<canvas></canvas><svg xmlns="http://www.w3.org/2000/svg"></svg>'; rg.cv = host.querySelector('canvas'); rg.svg = host.querySelector('svg'); rg.ctx = rg.cv.getContext('2d'); if (hint) host.appendChild(hint); }
  const bad = css('--bad'), good = css('--good'), ai = css('--ai');
  // gradients: faint at the source, strong at the target, so direction reads without arrows
  const lo = 0.05 * rg.dens, hi = 0.34 * rg.dens;
  const secIdx = new Map(rg.secs.map((s) => [s.id, s.si]));
  rg.eN = []; rg.eC = [];
  rg.edges.forEach((e, i) => { e.ix = i; });
  for (const e of rg.edges) {
    const A = rg.leaves[e.s], B = rg.leaves[e.t], col = e.cyc ? bad : e.col;
    const g = rg.ctx.createLinearGradient(A.x, A.y, B.x, B.y);
    g.addColorStop(0, mix(col, e.cyc ? 0.1 : lo)); g.addColorStop(1, mix(col, e.cyc ? 0.75 : hi));
    e.g = g; e.delay = (secIdx.get(A.sec.id) / Math.max(1, rg.secs.length)) * 380;
    (e.cyc ? rg.eC : rg.eN).push(e);
  }
  rg.intro = intro && !rgReduced() && rg.edges.length <= 4500;
  rg.t0 = performance.now();
  // svg: bands, arcs, section labels, leaves
  const arc = (r, a0, a1) => { const p = (t) => `${rgNum(r * Math.cos(t))} ${rgNum(r * Math.sin(t))}`; return `M${p(a0)}A${rgNum(r)} ${rgNum(r)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}`; };
  let h = '<g class="rg-g"><g class="rg-hlg"></g><g class="rg-arcs">';
  for (const s of rg.secs) {
    h += `<path class="rg-band" data-s="${s.si}" d="${arc(rg.Rh, s.th0, s.th1)}" stroke="${s.col}" style="stroke-width:${rg.BW}px"/>`;
    if (rg.fns) for (const fi of s.fileList) h += `<path class="rg-farc" data-f="${esc(fi.path)}" d="${arc(rg.R + 9, fi.th0, fi.th1)}" stroke="${s.col}"/>`;
  }
  h += '</g><g class="rg-sls">';
  for (const s of rg.secs) {
    // Text follows the band; on the lower half the path runs the other way so it reads upright.
    const low = Math.sin(s.thm) > 0.05, len = rg.Rh * (s.th1 - s.th0), fit = Math.floor((len - 10) / 6.2);
    if (fit < 3) continue;
    const p = (t) => `${rgNum(rg.Rh * Math.cos(t))} ${rgNum(rg.Rh * Math.sin(t))}`, big = s.th1 - s.th0 > Math.PI ? 1 : 0;
    const d = low ? `M${p(s.th1)}A${rgNum(rg.Rh)} ${rgNum(rg.Rh)} 0 ${big} 0 ${p(s.th0)}` : `M${p(s.th0)}A${rgNum(rg.Rh)} ${rgNum(rg.Rh)} 0 ${big} 1 ${p(s.th1)}`;
    h += `<path id="rgsp${s.si}" d="${d}" fill="none" stroke="none"/><text class="rg-sl" data-s="${s.si}"><textPath href="#rgsp${s.si}" startOffset="50%" text-anchor="middle">${esc(rgCut(s.name, fit))}</textPath></text>`;
  }
  h += `</g><g class="rg-leaves${rg.intro ? ' rg-fade' : ''}">`;
  const maxFan = Math.max(1, ...rg.leaves.map((L) => L.fan));
  for (const L of rg.leaves) {
    L.q = Math.sqrt(L.fan / maxFan); L.r0 = 2 + 3.4 * L.q;
    const col = L.sev ? sevColor(L.sev) : L.sec.col, deg = (L.th * 180) / Math.PI, flip = Math.cos(L.th) < -0.001;
    L.col = col;
    h += `<g class="rg-leaf" data-i="${L.i}" transform="translate(${rgNum(L.x)} ${rgNum(L.y)})"><circle class="rg-d" fill="${col}" stroke="${col}"/><circle class="rg-rd" fill="${L.ai ? ai : good}"/>${L.entry ? `<circle class="rg-en"/>` : ''}<text class="rg-lab${L.sev === 'bad' ? ' bad' : ''}" transform="rotate(${rgNum(flip ? deg + 180 : deg)})" x="${flip ? -(rg.LX) : rg.LX}" ${flip ? 'text-anchor="end"' : ''}>${esc(L.label)}</text></g>`;
  }
  h += '</g></g>';
  rg.svg.innerHTML = h;
  rg.g = rg.svg.querySelector('.rg-g'); rg.hlg = rg.svg.querySelector('.rg-hlg');
  const els = rg.svg.querySelectorAll('.rg-leaf');
  els.forEach((g, i) => { const L = rg.leaves[i]; L.g = g; L.dEl = g.querySelector('.rg-d'); L.rEl = g.querySelector('.rg-rd'); L.eEl = g.querySelector('.rg-en'); });
  rg.sizedK = null; rg.slR = null; rg.lhDone = false;
  host.querySelector('.rg-chip')?.remove();
  host.classList.remove('rg-dim');
  rgNote(m);
  rgLegend();
  rgFit();
  rgHighlight();
}
function rgNote(m) {
  const lk = rg.edges.length, cyc = rg.edges.filter((e) => e.cyc).length;
  if (!m.fns) { $('#graphNote').textContent = `${plural(rg.leaves.length, 'file')} · ${plural(lk, 'link')}${cyc ? ` · ${plural(cyc, 'link')} in cycles` : ''}`; return; }
  const files = new Set(rg.leaves.map((L) => L.path)).size;
  $('#graphNote').textContent = `${plural(rg.leaves.length, 'function')} in ${plural(files, 'file')}${m.hidden ? ` · ${m.hidden} ${m.cut ? 'more not shown' : 'simple ones hidden'}` : ''}`;
}

function rgSize() {
  const k = rg.k, dense = k < 0.7;
  if (!dense && rg.sizedK === 'big') return;
  rg.sizedK = dense ? k : 'big';
  for (const L of rg.leaves) {
    const r = dense ? Math.max(L.r0, (1.1 + 2.2 * L.q) / k) : L.r0, f = rgNum(r);
    L.dEl.setAttribute('r', f);
    L.rEl.setAttribute('r', rgNum(Math.max(0, (r - 0.9) * Math.sqrt(L.frac))));
    if (L.eEl) L.eEl.setAttribute('r', rgNum(r + 2.6));
  }
}
function rgView() {
  rg.svg.style.setProperty('--rgk', rg.k);
  rg.g.setAttribute('transform', `translate(${rgNum(rg.x)} ${rgNum(rg.y)}) scale(${rg.k})`);
  const nolab = rg.spacing * rg.k < 9;
  rgEl().classList.toggle('rg-nolabel', nolab);
  // Section names sit outside the file names, or close to the band when file names are hidden.
  rgSize();
  if (!nolab) rgLabelHits();
  rgRedraw();
}
function rgLabelHits() {
  if (rg.lhDone) return; rg.lhDone = true;
  // Measure every label first, then insert: a getBBox after each insert forces a layout per file (a freeze on big repos).
  const boxes = [];
  for (const L of rg.leaves) {
    const t = L.g.querySelector('.rg-lab'); if (!t) continue;
    let b; try { b = t.getBBox(); } catch { continue; }
    if (b.width) boxes.push([L, t, b]);
  }
  for (const [L, t, b] of boxes) {
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'), ph = Math.max(0, (16 - b.height) / 2);
    r.setAttribute('class', 'rg-lh'); r.setAttribute('transform', t.getAttribute('transform'));
    r.setAttribute('x', b.x - 3); r.setAttribute('y', b.y - ph - 1); r.setAttribute('width', b.width + 6); r.setAttribute('height', b.height + 2 * ph + 2);
    L.g.insertBefore(r, t);
  }
}
function rgFit() {
  const host = rgEl(), W = host.clientWidth, H = host.clientHeight;
  if (!W || !H) { rg.fitted = false; return; }
  // Fill the panel: with file names when they fit readable, else a bigger ring without them.
  const M = Math.min(W / 2 - 20, (H - 120) / 2), kFull = M / rg.Rb, kLab = 9 / rg.spacing, kHug = M / (rg.Rh + rg.BW / 2 + 4);
  const k = Math.max(0.04, Math.min(1.6, kFull >= kLab ? kFull : Math.min(kHug, kLab * 0.98)));
  rg.k = k; rg.x = W / 2; rg.y = H / 2 + 22; rg.fitted = true;
  rgResizeCanvas();
  rgView();
}
function rgResizeCanvas() {
  const host = rgEl(), dpr = devicePixelRatio || 1;
  rg.cv.width = Math.round(host.clientWidth * dpr); rg.cv.height = Math.round(host.clientHeight * dpr); rg.dpr = dpr;
}

/* canvas: every faint line, with a gradient from source to target */
function rgRedraw() { if (!rg.raf) rg.raf = requestAnimationFrame(rgPaint); }
function rgPaintLines(ctx, k, now, anim) {
  ctx.lineCap = 'round';
  let busy = false;
  for (const list of [rg.eN, rg.eC]) {
    for (const e of list) {
      let p = 1;
      if (anim) { p = Math.min(1, Math.max(0, (now - e.delay) / 700)); if (p <= 0) { busy = true; continue; } p = 1 - Math.pow(1 - p, 3); if (p < 1) busy = true; }
      ctx.strokeStyle = e.g;
      ctx.lineWidth = ((e.cyc ? 1.5 : 1) * Math.min(1.6, Math.max(1, k))) / k;
      if (p < 1) { ctx.setLineDash([e.len, e.len]); ctx.lineDashOffset = e.len * (1 - p); } else if (anim) ctx.setLineDash([]);
      ctx.stroke(e.path);
    }
  }
  ctx.setLineDash([]);
  return busy;
}
function rgPaint() {
  rg.raf = 0;
  const ctx = rg.ctx, d = rg.dpr || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, rg.cv.width, rg.cv.height);
  ctx.setTransform(d * rg.k, 0, 0, d * rg.k, d * rg.x, d * rg.y);
  const now = performance.now() - rg.t0, anim = rg.intro && now < 1200;
  if (rgPaintLines(ctx, rg.k, now, anim) && anim) rgRedraw(); else rg.intro = false;
}

/* ---------- highlight: blue = what it uses, teal = what uses it ---------- */
function rgPinFromState() {
  const L = rg.leaves; if (!L.length) return null;
  // A tour step or a map question holds the light until it is closed; picking a file takes over from a question.
  if (rg.ask && (rg.ask.key === 'tour' || !S.sel)) { const ids = L.filter(rg.ask.match).map((x) => x.i); if (ids.length) return { key: rg.ask.key, set: new Set(ids) }; }
  const idx = (id) => L.find((x) => x.id === id)?.i;
  if (rg.fns && S.fnPath?.length) { const ids = S.fnPath.map(idx).filter((i) => i != null); return ids.length ? { set: new Set(ids), path: ids } : null; }
  if (!rg.fns && S.trace?.files?.length) { const ids = S.trace.files.map(idx).filter((i) => i != null); return ids.length ? { set: new Set(ids) } : null; }
  if (S.sel) {
    if (rg.fns) {
      if (S.fnSel) { const i = idx(`${S.sel}#${S.fnSel}`); return i != null ? { set: new Set([i]) } : null; }
      const ids = L.filter((x) => x.path === S.sel).map((x) => x.i); return ids.length ? { set: new Set(ids) } : null;
    }
    const i = idx(S.sel); return i != null ? { set: new Set([i]) } : null;
  }
  if (S.modSel != null) { const ids = L.filter((x) => x.sec.id === S.modSel).map((x) => x.i); return ids.length ? { set: new Set(ids) } : null; }
  return null;
}
function rgHighlight() { if (!rgVisible() || !rg.g) return; rg.pin = rgPinFromState(); rgApply(); }
function rgApply() {
  const tgt = rg.hover || rg.pin, host = rgEl();
  for (const [L, c] of rg.marked) L.g.classList.remove('on', 'me', 'o', 'i');
  rg.marked = [];
  if (!tgt) { host.classList.remove('rg-dim'); rg.hlg.innerHTML = ''; return; }
  const mark = (L, c) => { L.g.classList.add('on'); if (c) L.g.classList.add(c); rg.marked.push([L, c]); };
  let paths = '', hits = '', n = 0, total = 0;
  // A solid line, plus a few travelling dots on the nearest ones so direction reads at a glance.
  const add = (e, c) => { total++; if (n >= 900) return; n++; const cl = `${c}${e.cyc ? ' c' : ''}`; paths += `<path class="rg-hl ${cl}" data-ln="${e.ix}" d="${e.d}"/>`; if (n <= 400) hits += `<path class="rg-hit" data-e="${e.ix}" d="${e.d}"/>`; if (n <= 40) paths += `<path class="rg-pu ${cl}" d="${e.d}"/>`; };
  if (tgt.path) {
    const pe = new Map(rg.edges.map((e) => [e.s + '>' + e.t, e]));
    tgt.path.forEach((i, j) => { mark(rg.leaves[i], 'me'); if (j && pe.has(tgt.path[j - 1] + '>' + i)) add(pe.get(tgt.path[j - 1] + '>' + i), 'p'); });
  } else {
    const seen = new Set();
    for (const i of tgt.set) {
      mark(rg.leaves[i], 'me');
      for (const ei of rg.leaves[i].outs) { const e = rg.edges[ei]; if (seen.has(ei)) continue; seen.add(ei); add(e, 'o'); if (!tgt.set.has(e.t)) mark(rg.leaves[e.t], 'o'); }
      for (const ei of rg.leaves[i].ins) { const e = rg.edges[ei]; if (seen.has(ei)) continue; seen.add(ei); if (tgt.set.has(e.s)) continue; add(e, 'i'); mark(rg.leaves[e.s], 'i'); }
    }
  }
  rg.hlg.innerHTML = paths + hits;
  rg.hlg.style.opacity = total > 300 ? 0.55 : total > 80 ? 0.75 : 1;
  host.classList.add('rg-dim');
}
function rgSetHover(t) {
  const key = t ? t.key : null;
  if ((rg.hover?.key || null) === key) return;
  rg.hover = t; rgApply();
}

/* ---------- interaction ---------- */
function rgWire() {
  const host = rgEl(); if (!host || host._rgWired) return; host._rgWired = true;
  const hit = (el) => el.closest?.('[data-i],[data-s],[data-f],[data-e]');
  // Hover picks the nearest dot by angle, so the pointer does not have to land on a 4px dot.
  const pickAt = (ev) => {
    const el = hit(ev.target);
    if (el?.dataset.e != null) return { edge: rg.edges[+el.dataset.e] };
    if (el) return el.dataset.i != null ? { leaf: rg.leaves[+el.dataset.i] } : el.dataset.f != null ? { file: el.dataset.f } : { sec: rg.secs[+el.dataset.s] };
    if (!rg.leaves.length) return null;
    // Only a dot itself (about 6px around it) counts; empty space and the ring between names picks nothing.
    const r0 = host.getBoundingClientRect(), x = (ev.clientX - r0.left - rg.x) / rg.k, y = (ev.clientY - r0.top - rg.y) / rg.k;
    if (Math.abs(Math.hypot(x, y) - rg.R) * rg.k > 7) return null;
    const th = Math.atan2(y, x); let best = null, bd = Infinity;
    for (const L of rg.leaves) { let d = Math.abs(L.th - th); if (d > Math.PI) d = 2 * Math.PI - d; if (d < bd) { bd = d; best = L; } }
    if (!best) return null;
    const dx = (best.x - x) * rg.k, dy = (best.y - y) * rg.k;
    return Math.hypot(dx, dy) <= 6 + best.r0 * rg.k ? { leaf: best } : null;
  };
  let pend = null;
  const onPick = () => {
    const ev = pend; pend = null; if (!ev || rg.drag || rg.tween) return;
    const t = pickAt(ev);
    if (!t) rg.hlg?.querySelector('.hot')?.classList.remove('hot');
    if (!t) { if (rg.hover?.key?.startsWith('find') || rg.hover?.key === 'tour') return; rgSetHover(null); hideTip(); host.style.cursor = ''; return; }
    host.style.cursor = 'pointer'; host.dispatchEvent(new Event('rg-hovered'));
    if (t.edge) { rgLinkTip(ev, t.edge); return tipOut(ev); }
    rg.hlg.querySelector('.hot')?.classList.remove('hot');
    if (t.leaf) { const L = t.leaf; if (rg.hover?.key === 'l' + L.i) return; rgSetHover({ key: 'l' + L.i, set: new Set([L.i]) }); L.fn ? fnTip(ev, L.path, L.fn) : fileTip(ev, L.path); return tipOut(ev); }
    if (t.file) { if (rg.hover?.key === 'f' + t.file) return; rgSetHover({ key: 'f' + t.file, set: new Set(rg.leaves.filter((x) => x.path === t.file).map((x) => x.i)) }); return fileTip(ev, t.file); }
    const s = t.sec; if (rg.hover?.key === 's' + s.si) return;
    rgSetHover({ key: 's' + s.si, set: new Set(s.leaves.map((x) => x.i)) });
    showTip(ev.clientX, ev.clientY, s.name, plural(s.leaves.length, rg.fns ? 'function' : 'file'), rg.zoomSec === s ? 'Click to see only this section' : 'Click to zoom into this section');
  };
  host.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'touch') return; const first = !pend; pend = ev; if (first) requestAnimationFrame(onPick); });
  host._rgPick = pickAt;
  host.addEventListener('mouseleave', () => { rgSetHover(null); hideTip(); });
  // The tip opens on the outer side of the ring, so it never covers the lines it describes.
  const tipOut = (ev) => {
    const t = $('#tip'); if (t.classList.contains('hidden') || !rg.hover) return;
    const r0 = host.getBoundingClientRect(), cx = r0.left + rg.x, cy = r0.top + rg.y, r = t.getBoundingClientRect();
    const right = ev.clientX >= cx, below = ev.clientY >= cy;
    let x = right ? ev.clientX + 22 : ev.clientX - r.width - 22, y = below ? ev.clientY + 14 : ev.clientY - r.height - 14;
    t.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px'; t.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  };
  host.addEventListener('mousemove', tipOut);
  host.addEventListener('click', (ev) => {
    if (rg.moved) { rg.moved = false; return; }
    if (ev.target.closest('.rg-chip')) return;
    const t = pickAt(ev);
    if (!t) return rg.zoomSec ? rgUnzoom() : clearSelection();
    if (t.edge) { const B = rg.leaves[t.edge.t]; return B.fn ? select(B.path, { fn: B.fn }) : select(B.path); }
    if (t.leaf) { const L = t.leaf; return L.fn ? select(L.path, { fn: L.fn }) : select(L.path); }
    if (t.file) return select(t.file);
    hideTip();
    if (rg.zoomSec === t.sec) return rgOnlySec(t.sec);
    rgZoomSec(t.sec);
  });
  host.addEventListener('dblclick', (ev) => {
    const t = pickAt(ev); if (!t?.leaf) return;
    const L = t.leaf; return L.fn ? gotoFn(L.path, L.fn) : openFile(L.path);
  });
  host.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const r = host.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    rgZoomAt(px, py, Math.exp(-dy * 0.0018));
  }, { passive: false });
  host.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    rg.drag = { x: ev.clientX, y: ev.clientY, ox: rg.x, oy: rg.y };
    const move = (e) => {
      const d = rg.drag; if (!d) return;
      if (!rg.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
      if (!rg.moved) { rg.moved = true; host.classList.add('rg-pan'); hideTip(); }
      rg.x = d.ox + e.clientX - d.x; rg.y = d.oy + e.clientY - d.y; rgView();
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); host.classList.remove('rg-pan'); rg.drag = null; setTimeout(() => { rg.moved = false; }, 0); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  // One quiet hint, until the first hover or click.
  let seen = false; try { seen = !!localStorage.getItem('ca.ringHint'); } catch {}
  if (!seen) {
    const hint = document.createElement('div'); hint.className = 'rg-hint'; hint.textContent = 'Hover a name. Click to focus.'; host.appendChild(hint);
    const gone = () => { try { localStorage.setItem('ca.ringHint', '1'); } catch {} hint.classList.add('out'); setTimeout(() => hint.remove(), 400); host.removeEventListener('click', gone); host.removeEventListener('wheel', gone); host.removeEventListener('rg-hovered', gone); };
    host.addEventListener('click', gone); host.addEventListener('wheel', gone); host.addEventListener('rg-hovered', gone);
  }
  new ResizeObserver(() => {
    if (!rgVisible() || !rg.g) return;
    if (!rg.fitted) return rgFit();
    rgResizeCanvas(); rgRedraw();
  }).observe(host);
  // Zoom and save act on the ring while it is showing; capture so the Cytoscape handlers do not run.
  $('.map-zoom').addEventListener('click', (ev) => {
    if (!rgVisible()) return;
    const b = ev.target.closest('button'); if (!b) return;
    ev.stopPropagation();
    const W = host.clientWidth, H = host.clientHeight;
    if (b.id === 'zoomIn') rgZoomAt(W / 2, H / 2, 1.25);
    else if (b.id === 'zoomOut') rgZoomAt(W / 2, H / 2, 0.8);
    else if (b.id === 'fitBtn') rgFit();
    else if (b.id === 'mapPng') rgPng();
  }, true);
  new MutationObserver(() => { if (rgVisible() && rg.g) { const { k, x, y } = rg; rgDraw(false); if (rg.fitted) { Object.assign(rg, { k, x, y }); rgView(); } } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
function rgZoomAt(px, py, f) {
  const k0 = rg.k, lo = 0.04, hi = 10, k = Math.min(hi, Math.max(lo, k0 * f));
  rg.x = px - ((px - rg.x) * k) / k0; rg.y = py - ((py - rg.y) * k) / k0; rg.k = k;
  rgView();
}

/* ---------- what a highlighted link means ---------- */
function rgLinkTip(ev, e) {
  const A = rg.leaves[e.s], B = rg.leaves[e.t];
  rg.hlg.querySelector('.hot')?.classList.remove('hot');
  rg.hlg.querySelector(`[data-ln="${e.ix}"]`)?.classList.add('hot');
  const a = A.fn ? `${shortFn(A.fn)}()` : base(A.path), b = B.fn ? `${shortFn(B.fn)}()` : base(B.path);
  let body = '', meta = e.cyc ? 'Part of a cycle: each side depends on the other' : '';
  if (A.fn) {
    body = S.G.callNotes?.[`${A.id}>${B.id}`] || `${a} calls ${b}${A.path !== B.path ? ` in ${base(B.path)}` : ''}.`;
  } else {
    const ge = (S.G.edges || []).find((x) => x.from === A.path && x.to === B.path);
    const names = [...new Set([...(ge?.names || []), ...(ge?.uses || []).map((u) => u.to)])].filter(Boolean).slice(0, 6);
    const calls = (S.G.fnEdges || []).filter((x) => x.from.startsWith(A.path + '#') && x.to.startsWith(B.path + '#')).length;
    body = S.G.linkNotes?.[`${A.path}>${B.path}`] || (names.length ? `Uses ${names.join(', ')}.` : `${a} uses ${b}.`);
    meta = [calls ? plural(calls, 'call') : '', meta, 'Click to open ' + b].filter(Boolean).join(' · ');
  }
  showTip(ev.clientX, ev.clientY, `${a}  →  ${b}`, body, meta);
}

/* ---------- zoom into a section, or any set of dots ---------- */
function rgBoxOf(leaves) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const put = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const L of leaves) { const c = Math.cos(L.th), s = Math.sin(L.th); put(L.x * 0.9, L.y * 0.9); put(c * rg.Rb, s * rg.Rb); }
  return { x0, y0, x1, y1 };
}
// Glide the view so the given dots fill the panel; labels become readable on the way in.
function rgGlideTo(leaves, { pad = 0.86, maxK = 4, left = 0, bottom = 0 } = {}) {
  const host = rgEl(), W = host.clientWidth - left, H = host.clientHeight - bottom; if (!W || !leaves.length) return;
  const b = rgBoxOf(leaves), bw = Math.max(40, b.x1 - b.x0), bh = Math.max(40, b.y1 - b.y0);
  const k = Math.max(0.05, Math.min(maxK, pad * Math.min(W / bw, (H - 130) / bh)));
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  rgTween(k, left + W / 2 - cx * k, H / 2 + 20 - cy * k);
}
function rgTween(k1, x1, y1, ms = 620) {
  const k0 = rg.k, x0 = rg.x, y0 = rg.y, t0 = performance.now();
  cancelAnimationFrame(rg.tween || 0);
  if (rgReduced()) { Object.assign(rg, { k: k1, x: x1, y: y1, tween: 0 }); return rgView(); }
  // Zoom in log space so the glide feels even at every scale.
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 4);
    const k = Math.exp(Math.log(k0) + (Math.log(k1) - Math.log(k0)) * e), f = (k - k0) / ((k1 - k0) || 1);
    const w = Math.abs(k1 - k0) < 1e-6 ? e : f;
    rg.k = k; rg.x = x0 + (x1 - x0) * w; rg.y = y0 + (y1 - y0) * w; rgView();
    rg.tween = p < 1 ? requestAnimationFrame(step) : 0;
  };
  rg.tween = requestAnimationFrame(step);
}
function rgZoomSec(s) {
  rg.zoomSec = s; rgGlideTo(s.leaves);
  rgChip(s.name, plural(s.leaves.length, rg.fns ? 'function' : 'file'), [['Only this section', () => rgOnlySec(s)], ['Whole ring', rgUnzoom]]);
  if (!rg.fns && typeof showModule === 'function' && S.G.modules[s.id]) showModule(s.id);
}
function rgOnlySec(s) { rgChip(null); rg.zoomSec = null; if (rg.fns) { S.fnScope = s.id; S.fnPath = null; renderGraph(); } else openModule(s.id); }
function rgUnzoom() {
  rg.zoomSec = null; rgChip(null);
  const host = rgEl(), { k, x, y } = rg; rgFit(); const t = { k: rg.k, x: rg.x, y: rg.y };
  Object.assign(rg, { k, x, y }); rgTween(t.k, t.x, t.y);
}
// A small floating chip that says where you are, with ways back.
function rgChip(title, sub, acts = []) {
  const host = rgEl(); let c = host.querySelector('.rg-chip');
  if (!title) { if (c) { c.classList.add('out'); setTimeout(() => c.remove(), 220); } return; }
  if (!c) { c = document.createElement('div'); c.className = 'rg-chip'; host.appendChild(c); }
  c.classList.remove('out');
  c.innerHTML = `<b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}${acts.map(([t], i) => `<button data-a="${i}">${esc(t)}</button>`).join('')}`;
  c.querySelectorAll('button').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); acts[+b.dataset.a][1](); }; });
}
addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || !rgVisible() || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if (rg.zoomSec) rgUnzoom();
});

/* ---------- legend, hooks ---------- */
function rgLegend() {
  const dot = (c, r, ring) => `<i style="width:${r * 2}px;height:${r * 2}px;border-radius:50%;background:${ring ? 'none' : mix(c, 0.4)};border:1.5px solid ${c}"></i>`;
  const line = (c) => `<i style="height:0;border-top:2px solid ${c};border-radius:0"></i>`;
  $('#legend').innerHTML = `<span>${dot(modColor(0), 5)}Colour: the section it belongs to</span><span>Top of the ring starts the program, the bottom is what it stands on</span><span>${dot('#8b93a2', 3)}${dot('#8b93a2', 6)}Bigger dot: used more widely</span><span>${dot(css('--good'), 6, true)}Green ring: where it starts</span><span>${line(css('--bad'))}Red line: a cycle</span><span>${dot(css('--warn'), 5)}Amber or red dot: complex or broken</span><span>${line(css('--accent'))}What the picked item uses</span><span>${line(css('--in'))}What uses the picked item</span><span>Hover to trace, click to pick, double click to open</span>`;
}
function rgFindLeaf(q) { q = q.toLowerCase(); return rg.leaves.filter((L) => L.label.toLowerCase().includes(q) || L.id.toLowerCase().includes(q)); }

/* ---------- png ---------- */
function rgPng() {
  if (!rg.leaves.length) return;
  const E = rg.Rb + 150, scale = Math.min(2, 4000 / (2 * E));
  const cv = document.createElement('canvas'); cv.width = Math.round(2 * E * scale); cv.height = cv.width;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = css('--bg'); ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(scale, 0, 0, scale, E * scale, E * scale);
  rgPaintLines(ctx, 1, 0, false);
  ctx.lineCap = 'butt';
  for (const p of rg.svg.querySelectorAll('.rg-band, .rg-farc')) { ctx.strokeStyle = p.getAttribute('stroke'); ctx.lineWidth = p.classList.contains('rg-band') ? 6 : 2; ctx.globalAlpha = p.classList.contains('rg-band') ? 0.9 : 0.55; ctx.stroke(new Path2D(p.getAttribute('d'))); }
  ctx.globalAlpha = 1;
  const fam = getComputedStyle(document.body).getPropertyValue('--mono') || 'monospace';
  for (const L of rg.leaves) {
    const r = L.r0;
    ctx.beginPath(); ctx.arc(L.x, L.y, r, 0, 7); ctx.fillStyle = mix(L.col, 0.4); ctx.fill(); ctx.strokeStyle = L.col; ctx.lineWidth = 1.2; ctx.stroke();
    if (L.frac) { ctx.beginPath(); ctx.arc(L.x, L.y, Math.max(0, (r - 0.9) * Math.sqrt(L.frac)), 0, 7); ctx.fillStyle = L.ai ? css('--ai') : css('--good'); ctx.fill(); }
    if (L.entry) { ctx.beginPath(); ctx.arc(L.x, L.y, r + 2.6, 0, 7); ctx.strokeStyle = css('--good'); ctx.lineWidth = 1.6; ctx.stroke(); }
    const flip = Math.cos(L.th) < -0.001;
    ctx.save(); ctx.translate(L.x, L.y); ctx.rotate(flip ? L.th + Math.PI : L.th);
    ctx.font = `10.5px ${fam}`; ctx.fillStyle = css('--text2'); ctx.textBaseline = 'middle'; ctx.textAlign = flip ? 'right' : 'left';
    ctx.fillText(L.label, flip ? -(rg.LX) : rg.LX, 0); ctx.restore();
  }
  for (const s of rg.secs) {
    const flip = Math.cos(s.thm) < -0.001;
    ctx.save(); ctx.rotate(flip ? s.thm + Math.PI : s.thm); ctx.translate(flip ? -rg.Rb : rg.Rb, 0);
    ctx.font = '600 12px Geist, sans-serif'; ctx.fillStyle = css('--text'); ctx.textBaseline = 'middle'; ctx.textAlign = flip ? 'right' : 'left';
    ctx.fillText(rgCut(s.name, 28), flip ? -10 : 10, 0); ctx.restore();
  }
  const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = `${S.G.root}-map.png`; a.click();
}

// Selection from anywhere (tree, details, search) re-lights the ring while it is showing.
const rgHighlightGraph = highlightGraph;
highlightGraph = function () { if (rgVisible()) return rgHighlight(); return rgHighlightGraph(); };
const rgRenderLegend = renderLegend;
renderLegend = function () { if (rgVisible()) return rgLegend(); return rgRenderLegend(); };
const rgFindOnMap = findOnMap;
findOnMap = function () {
  if (!rgVisible()) return rgFindOnMap();
  const q = $('#mapFind').value.trim();
  rg.hover = null;
  if (!q) { rgApply(); return; }
  const hits = rgFindLeaf(q); if (!hits.length) return;
  const L = hits[(S.findIdx || 0) % hits.length], host = rgEl();
  rg.hover = { key: 'find' + L.i, set: new Set([L.i]) }; rgApply();
  const k = Math.max(rg.k, 1.4);
  rg.x = host.clientWidth / 2 - L.x * k; rg.y = host.clientHeight / 2 - L.y * k; rg.k = k; rgView();
};
rgWire();
