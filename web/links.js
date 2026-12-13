/* ---------- Links: one file in the middle, the files that use it on the left, the files it uses on the right ---------- */
// "Two-column river": streams flow from callers into the centre card and out to the files it uses.
// Hooks into app.js by wrapping graphElements, renderGraph, renderDetails, renderLegend,
// renderCrumbs, select, go and fileBrief. Every top-level name here starts with lk.
const lkTop = 12;
const lkOpen = new Set();
const lk = { trail: [], prev: null, more: new Set(), hov: null, edges: new Map(), W: 0, H: 0, timer: 0, built: false, gid: 0 };
const lkMotion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
const lkRound = (n) => Math.round(n * 10) / 10;
const lkClamp = (n, a, b) => Math.max(a, Math.min(b, n));
const lkWeight = (e) => Math.max(1, (e.names || []).length, (e.uses || []).length, (e.calls || []).length);
const lkHost = () => $('#river');
const lkVisible = () => !!lkHost() && !lkHost().classList.contains('hidden');

// The file in the middle: the picked one, else the one last shown, else the most used file.
function lkCenter() {
  const F = S.G.files;
  if (S.sel && F[S.sel]) return S.sel;
  if (S.lkAt && F[S.lkAt]) return S.lkAt;
  return S.G.findings.hubs[0]?.file || Object.keys(F)[0];
}

function lkRel(p) {
  const G = S.G, imp = (x) => G.files[x]?.impact || 0;
  const ok = (e) => e.from !== e.to && G.files[e.from] && G.files[e.to] && (S.showTypes || !e.typeOnly);
  const inn = G.edges.filter((e) => e.to === p && ok(e)).sort((a, b) => imp(b.from) - imp(a.from) || a.from.localeCompare(b.from));
  const out = G.edges.filter((e) => e.from === p && ok(e)).sort((a, b) => imp(b.to) - imp(a.to) || a.to.localeCompare(b.to));
  return { inn, out };
}
const lkNames = (e) => { const n = e.names || []; return n.slice(0, 3).join(', ') + (n.length > 3 ? ` +${n.length - 3}` : ''); };
const lkModName = (m) => S.G.modules[m]?.name || 'Other';
// The map layer is ours, so the Cytoscape canvas gets no elements in this mode.
const lkGE0 = graphElements;
graphElements = function () {
  if (S.mode !== 'links') return lkGE0();
  const c = lkCenter(), { inn, out } = lkRel(c);
  S.lkAt = c;
  return { els: [], center: c, layout: { name: 'grid' }, note: inn.length + out.length ? `${base(c)}: used by ${plural(inn.length, 'file')}, uses ${plural(out.length, 'file')}` : `${base(c)} has no links to other files` };
};

/* ---------- the river ---------- */
function lkInit(host) {
  if (lk.built) return;
  lk.built = true;
  host.innerHTML = '<div class="rv-stage"><div class="rv-trail"></div><svg class="rv-svg" aria-hidden="true"></svg><div class="rv-pills"></div><div class="rv-card"></div></div>';
  lk.stage = host.firstChild; lk.svg = $('.rv-svg', host); lk.pills = $('.rv-pills', host); lk.card = $('.rv-card', host); lk.trailEl = $('.rv-trail', host);
  const hov = (ev) => { const t = ev.target.closest?.('[data-k]'); lkHover(t || null, ev.clientX, ev.clientY); };
  host.addEventListener('mouseover', hov);
  host.addEventListener('mouseleave', () => lkHover(null));
  host.addEventListener('mousemove', (ev) => { const t = $('#tip'); if (lk.hov && !t.classList.contains('hidden')) { const r = t.getBoundingClientRect(); t.style.left = Math.min(ev.clientX + 14, innerWidth - r.width - 8) + 'px'; t.style.top = Math.min(ev.clientY + 14, innerHeight - r.height - 8) + 'px'; } });
  host.addEventListener('focusin', (ev) => { const t = ev.target.closest?.('[data-k]'); if (t) { const r = t.getBoundingClientRect(); lkHover(t, r.left + r.width / 2, r.bottom); } });
  host.addEventListener('focusout', (ev) => { if (ev.target.closest?.('[data-k]')) lkHover(null); });
  host.addEventListener('click', (ev) => {
    const more = ev.target.closest('[data-more]'); if (more) { lk.more.add(more.dataset.more); lkDraw(false); return; }
    const tr = ev.target.closest('[data-t]'); if (tr) { clearTimeout(lk.timer); select(tr.dataset.t); return; }
    if (ev.target.closest('[data-open]')) { openFile(lkCenter()); return; }
    const p = ev.target.closest('[data-p]');
    if (p) { const path = p.dataset.p; clearTimeout(lk.timer); lk.timer = setTimeout(() => { if (S.mode === 'links') select(path); }, 240); }
  });
  host.addEventListener('dblclick', (ev) => { const p = ev.target.closest('[data-p]'); if (p) { clearTimeout(lk.timer); openFile(p.dataset.p); } });
  host.addEventListener('keydown', lkKeys);
  new ResizeObserver(() => { if (!lkVisible() || S.mode !== 'links') return; const h = lkHost(); if (h.clientWidth !== lk.W || h.clientHeight !== lk.H) lkDraw(false); }).observe(host);
  // Fit means "back to the middle of this file"; zoom and save do not apply to this view.
  $('.map-zoom').addEventListener('click', (ev) => {
    if (!lkVisible()) return;
    const b = ev.target.closest('button'); if (!b) return;
    ev.stopPropagation();
    if (b.id === 'fitBtn') { lk.more.clear(); lkHost().scrollTop = 0; lkDraw(true); }
  }, true);
}

function lkKeys(ev) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  if (!keys.includes(ev.key) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  const all = [...lkHost().querySelectorAll('.rv-pill')]; if (!all.length) return;
  const col = (s) => all.filter((x) => x.dataset.side === s);
  const cur = document.activeElement?.closest?.('.rv-pill');
  let next = null;
  if (!cur) next = ev.key === 'ArrowRight' ? col('out')[0] || col('in')[0] : col('in')[0] || col('out')[0];
  else {
    const side = cur.dataset.side, i = +cur.dataset.i, mine = col(side);
    if (ev.key === 'ArrowDown') next = mine[i + 1];
    else if (ev.key === 'ArrowUp') next = mine[i - 1];
    else {
      const toward = ev.key === 'ArrowLeft' ? 'in' : 'out';
      if (side !== toward) { const o = col(toward); next = o[Math.min(i, o.length - 1)]; }
    }
  }
  ev.preventDefault(); ev.stopPropagation();
  next?.focus();
}

function lkHover(el, x, y) {
  const k = el ? el.dataset.k : null;
  if (k === lk.hov) return;
  lk.hov = k;
  const st = lk.stage; if (!st) return;
  st.classList.toggle('rv-dim', !!k);
  st.querySelectorAll('[data-k]').forEach((n) => n.classList.toggle('on', !!k && n.dataset.k === k));
  if (!k) { hideTip(); return; }
  const e = lk.edges.get(el.dataset.e); if (!e) return;
  const note = S.G.linkNotes?.[el.dataset.e];
  const calls = lkCalls(e).slice(0, 6).map((c) => `${shortFn(c.a)}() calls ${shortFn(c.b)}()`);
  const names = e.names || [];
  const what = calls.length ? calls.join(' · ') : names.length ? `Imports ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` +${names.length - 8}` : ''}` : 'Imports the whole file';
  const more = lkCalls(e).length - calls.length;
  showTip(x, y, `${base(e.from)} uses ${base(e.to)}`, note || what + (more > 0 ? ` · +${more} more` : ''), note ? what : e.cycle ? 'These two files depend on each other' : '');
}

// One ribbon: left end (x0, y0, thickness t0) to right end (x1, y1, t1), an S curve.
// A wide invisible line along the middle of a stream, so thin streams are easy to hover.
function lkSpine(x0, y0, x1, y1) { const m = (x0 + x1) / 2, r = lkRound; return `M${r(x0)},${r(y0)}C${r(m)},${r(y0)} ${r(m)},${r(y1)} ${r(x1)},${r(y1)}`; }
function lkRibbon(x0, y0, t0, x1, y1, t1) {
  const m = (x0 + x1) / 2, r = lkRound;
  return `M${r(x0)},${r(y0 - t0 / 2)}C${r(m)},${r(y0 - t0 / 2)} ${r(m)},${r(y1 - t1 / 2)} ${r(x1)},${r(y1 - t1 / 2)}L${r(x1)},${r(y1 + t1 / 2)}C${r(m)},${r(y1 + t1 / 2)} ${r(m)},${r(y0 + t0 / 2)} ${r(x0)},${r(y0 + t0 / 2)}Z`;
}

function lkDraw(anim = true) {
  const host = lkHost();
  if (!S.G || S.mode !== 'links' || !host || !lkVisible()) return;
  lkInit(host);
  const W = host.clientWidth, H = host.clientHeight;
  if (W < 80 || H < 80) return;
  const G = S.G, c = lkCenter(), f = G.files[c]; if (!f) return;
  lk.W = W; lk.H = H;
  const moved = lk.prev !== c;
  if (moved) {
    lk.trail = lk.trail.filter((p) => G.files[p] && p !== c);
    if (lk.prev && G.files[lk.prev]) {
      const back = lk.trail.indexOf(c);
      if (back < 0) { lk.trail = lk.trail.filter((p) => p !== lk.prev); lk.trail.push(lk.prev); if (lk.trail.length > 8) lk.trail.shift(); }
    }
    lk.more.clear(); lk.prev = c; host.scrollTop = 0;
  }
  S.lkAt = c;
  if (graphElements.last) graphElements.last.center = c; else graphElements.last = { center: c };
  lk.hov = null; hideTip();

  let { inn, out } = lkRel(c);
  const pk = lkPicked('links');
  const allIn = inn.length, allOut = out.length;
  if (pk.size) { inn = inn.filter((e) => pk.has(e.from)); out = out.filter((e) => pk.has(e.to)); }
  const rank = (list, end) => list.slice().sort((a, b) => lkWeight(b) - lkWeight(a) || (G.files[b[end]].impact || 0) - (G.files[a[end]].impact || 0) || a[end].localeCompare(b[end]));
  const mk = (list, kind, end) => {
    const all = rank(list, end), cut = all.length <= lkTop + 2 || lk.more.has(kind) ? all.length : lkTop;
    return { kind, end, shown: all.slice(0, cut), rest: all.length - cut };
  };
  const sides = [mk(inn, 'in', 'from'), mk(out, 'out', 'to')];

  // Geometry.
  const cardW = lkClamp(W * 0.26, 180, 300), cardH = 150, pad = 24, rowH = 40, pillH = 32, top = 72;
  const pillW = Math.max(110, Math.min(250, (W - cardW - pad * 2 - 150) / 2));
  const rows = Math.max(1, ...sides.map((s) => s.shown.length + (s.rest > 0 ? 1 : 0)));
  const stageH = Math.max(H, top + rows * rowH + 40), cy = stageH / 2, cx = W / 2;
  const cardL = cx - cardW / 2, cardR = cx + cardW / 2;
  Object.assign(lk.stage.style, { width: W + 'px', height: stageH + 'px' });
  lk.svg.setAttribute('viewBox', `0 0 ${W} ${stageH}`);
  lk.svg.setAttribute('width', W); lk.svg.setAttribute('height', stageH);
  lk.stage.classList.toggle('rv-fresh', anim && lkMotion());
  lk.stage.classList.remove('rv-dim');

  const bad = css('--bad'), centreCol = modColor(f.module);
  const ask = []; lk.edges = new Map();
  let defs = '', paths = '', pills = '';
  for (const s of sides) {
    const n = s.shown.length, rowsN = n + (s.rest > 0 ? 1 : 0);
    const px = s.kind === 'in' ? pad : W - pad - pillW;
    const slot = (cardH - 30) / Math.max(1, n);
    s.shown.forEach((e, i) => {
      const p = e[s.end], fp = G.files[p], id = e.from + '>' + e.to, known = !!G.linkNotes?.[id];
      lk.edges.set(id, e);
      if (!known) ask.push('link:' + id);
      const w = lkWeight(e), col = e.cycle ? bad : modColor(fp.module);
      const yc = cy + (i - (rowsN - 1) / 2) * rowH;
      const yCard = cy - cardH / 2 + 15 + (i + 0.5) * slot;
      const t = Math.min(18, 3 + 2.2 * Math.sqrt(w)), te = Math.min(t, slot * 0.9);
      const gid = 'rvg' + (lk.gid++), k = `${s.kind}:${p}`;
      const endCol = e.cycle ? bad : centreCol;
      let x0, y0, t0, x1, y1, t1, g0, g1;
      if (s.kind === 'in') { x0 = px + pillW; y0 = yc; t0 = t; x1 = cardL; y1 = yCard; t1 = te; g0 = [col, 0.7]; g1 = [endCol, 0.3]; }
      else { x0 = cardR; y0 = yCard; t0 = te; x1 = px; y1 = yc; t1 = t; g0 = [endCol, 0.3]; g1 = [col, 0.7]; }
      defs += `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${lkRound(x0)}" y1="0" x2="${lkRound(x1)}" y2="0"><stop offset="0" stop-color="${g0[0]}" stop-opacity="${g0[1]}"/><stop offset="1" stop-color="${g1[0]}" stop-opacity="${g1[1]}"/></linearGradient>`;
      paths += `<path class="rv-r ${e.cycle ? 'cyc' : ''}" d="${lkRibbon(x0, y0, t0, x1, y1, t1)}" fill="url(#${gid})" data-k="${esc(k)}" data-p="${esc(p)}" data-e="${esc(id)}" style="--c:${col};animation-delay:${i * 40}ms"/><path class="rv-hit" d="${lkSpine(x0, y0, x1, y1)}" data-k="${esc(k)}" data-p="${esc(p)}" data-e="${esc(id)}"/>`;
      const unread = !known && localLive();
      pills += `<button class="rv-pill ${s.kind} ${e.cycle ? 'cyc' : ''} ${unread ? 'unread' : ''}" data-k="${esc(k)}" data-p="${esc(p)}" data-e="${esc(id)}" data-side="${s.kind}" data-i="${i}" aria-label="${esc(base(p))}, ${s.kind === 'in' ? 'uses' : 'used by'} ${esc(base(c))}. Enter to centre on it" style="left:${lkRound(px)}px;top:${lkRound(yc - pillH / 2)}px;width:${lkRound(pillW)}px;--c:${col};animation-delay:${i * 35}ms"><i class="rv-dot"></i><span class="rv-n">${esc(base(p))}</span><span class="rv-w" title="${w === 1 ? '1 name' : w + ' names'} used">${w}</span></button>`;
    });
    if (s.rest > 0) {
      const yc = cy + (n - (rowsN - 1) / 2) * rowH;
      pills += `<button class="rv-pill rv-more" data-more="${s.kind}" data-side="${s.kind}" data-i="${n}" style="left:${lkRound(px)}px;top:${lkRound(yc - pillH / 2)}px;width:${lkRound(pillW)}px;animation-delay:${n * 35}ms">+${s.rest} more</button>`;
    }
  }
  lk.svg.innerHTML = `<defs>${defs}</defs>${paths}`;
  lk.pills.innerHTML = pills;
  focusLocal(ask.slice(0, 24));

  // The centre card keeps its element, so colour and place glide to the new file.
  const card = lk.card;
  Object.assign(card.style, { left: lkRound(cardL) + 'px', top: lkRound(cy - cardH / 2) + 'px', width: lkRound(cardW) + 'px', height: cardH + 'px' });
  card.style.setProperty('--c', centreCol);
  const sum = sumOf(f) ? shortLine(sumOf(f), 130) : c;
  card.innerHTML = `<div class="rv-k"><i class="rv-dot"></i>${esc(lkModName(f.module))}</div><div class="rv-t" title="${esc(c)}">${esc(base(c))}</div><div class="rv-s">${esc(sum)}</div><div class="rv-m"><span>Used by <b>${inn.length}</b>${pk.size ? ` of ${allIn}` : ''}</span><span>Uses <b>${out.length}</b>${pk.size ? ` of ${allOut}` : ''}</span><button class="rv-open" data-open="1" title="Read this file">Read it</button></div>${inn.length + out.length ? '' : `<div class="rv-none">${pk.size ? 'None of the chosen files link here' : 'No links to other files'}</div>`}`;
  if (moved && lkMotion()) { card.classList.remove('rv-pulse'); void card.offsetWidth; card.classList.add('rv-pulse'); }

  // Trail of earlier centres, click to go back.
  lk.trailEl.innerHTML = lk.trail.map((p) => `<button data-t="${esc(p)}" title="${esc(p)}">${esc(base(p))}</button><span>›</span>`).join('') + `<b>${esc(base(c))}</b>`;
  const note = $('#graphNote'); if (note) note.textContent = `${base(c)}: used by ${plural(inn.length, 'file')}, uses ${plural(out.length, 'file')}`;
  renderCrumbs();
}

const lkRG0 = renderGraph;
let lkLast = null;
renderGraph = function () {
  lkRG0();
  const links = S.mode === 'links', rv = lkHost();
  if (rv) rv.classList.toggle('hidden', !links);
  $('.map-zoom')?.classList.toggle('lk-on', links && S.mapModule == null);
  if (links && S.G) { $('#cy').classList.add('hidden'); lkDraw(true); }
  // The panel follows the mode: the link list in Links, the usual details elsewhere.
  if (links !== (lkLast === 'links') || links) renderDetails();
  lkLast = S.mode;
};

const lkRL0 = renderLegend;
renderLegend = function () {
  if (S.mode !== 'links') return lkRL0();
  const sw = (c) => `<i style="width:16px;height:6px;border-radius:3px;background:${c}"></i>`;
  $('#legend').innerHTML = `<span>${sw(css('--in'))}Left: files that use it</span><span>${sw(css('--accent'))}Right: files it uses</span><span>Thicker stream: more of it is used</span><span>${sw(css('--bad'))}Red: the two depend on each other</span><span>Dashed pill: not explained yet</span><span>Click a file to centre on it, double click to read it</span>`;
};
const lkRC0 = renderCrumbs;
renderCrumbs = function () {
  lkRC0();
  const el = $('#mapCrumbs'); if (!el || !S.G || S.mode !== 'links') return;
  const c = graphElements.last?.center || lkCenter();
  el.innerHTML = `${lkPickBtn('links')}<span class="sep">›</span><button class="cur mono">${esc(base(c))}</button>`;
};

// Picking another file moves the centre.
const lkSel0 = select;
select = function (...a) {
  lkSel0(...a);
  if (S.mode === 'links' && S.view === 'map' && lk.prev !== lkCenter()) lkDraw(true);
};
const lkGo0 = go;
go = function (view) {
  lkGo0(view);
  if (view === 'map' && S.mode === 'links' && lk.prev !== lkCenter()) lkDraw(true);
};

// The panel beside the map: every file on each side, grouped by section, each opening to its function level uses.
function lkCalls(e) {
  const seen = new Set(), list = [];
  const add = (a, b, how) => { const k = a + '|' + b; if (seen.has(k)) return; seen.add(k); list.push({ a, b, how }); };
  for (const u of e.uses || []) add(u.from, u.to, u.how);
  const pf = e.from + '#', pt = e.to + '#';
  for (const x of S.G.fnEdges) if (x.from.startsWith(pf) && x.to.startsWith(pt)) add(x.from.slice(pf.length), x.to.slice(pt.length));
  return list;
}
function lkRow(e, side) {
  const q = side === 'in' ? e.from : e.to, key = e.from + '>' + e.to, open = lkOpen.has(key);
  let body = '';
  if (open) {
    const calls = lkCalls(e), note = S.G.linkNotes?.[key];
    const fn = (id, n) => `<span class="lk-f" data-lk-fn="${esc(id)}" title="Read ${esc(n)}">${esc(shortFn(n))}()</span>`;
    body = `<div class="lk-body">${note ? `<div class="lk-note">${esc(note)}</div>` : ''}${calls.slice(0, 30).map((c) => `<div class="lk-fn">${fn(e.from + '#' + c.a, c.a)}<span class="muted">calls</span>${fn(e.to + '#' + c.b, c.b)}</div>`).join('')}${calls.length > 30 ? `<div class="lk-none">${calls.length - 30} more</div>` : ''}${calls.length ? '' : `<div class="lk-none">${(e.names || []).length ? `Imports ${esc((e.names || []).slice(0, 8).join(', '))}` : 'Imports the whole file'}</div>`}</div>`;
  }
  return `<div class="lk-row ${open ? 'open' : ''}" data-lk-tog="${esc(key)}"><svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg><span class="t" title="${esc(q)}">${esc(base(q))}</span><span class="m">${esc(lkNames(e))}</span><button class="lk-go" data-lk-center="${esc(q)}" title="Centre the map on this file">Centre</button></div>${body}`;
}
function lkPanel(p) {
  const G = S.G, f = G.files[p], { inn, out } = lkRel(p);
  const sect = (title, list, side) => {
    const head = `<div class="d-sec">${title}<span>${list.length}</span></div>`;
    if (!list.length) return `${head}<div class="lk-none">None</div>`;
    const by = new Map();
    for (const e of list) { const m = G.files[side === 'in' ? e.from : e.to].module; (by.get(m) || by.set(m, []).get(m)).push(e); }
    return head + [...by].sort((a, b) => b[1].length - a[1].length).map(([m, es]) => `<div class="lk-grp"><span class="r-dot" style="background:${modColor(m)}"></span>${esc(lkModName(m))}<span class="m">${es.length}</span></div>${es.map((e) => lkRow(e, side)).join('')}`).join('');
  };
  return `<div class="d-kicker">Links</div><div class="d-title mono">${esc(base(p))}</div>
    <div class="d-sub">${esc(sumOf(f) ? firstSent(sumOf(f)) : p)}</div>
    <div class="d-actions"><button class="btn" data-lk-read="${esc(p)}">Read it</button></div>
    ${sect('Used by', inn, 'in')}${sect('Uses', out, 'out')}`;
}
const lkRD0 = renderDetails;
renderDetails = function () {
  lkRD0();
  const d = $('#details'); if (!d || !S.G) return;
  if (S.view === 'map' && S.mode === 'links' && !S.fnSel && S.modSel == null && S.areaSel == null && !S.traceInfo && !S.conceptSel && (S.sel || !S.linkSel)) { d.innerHTML = lkPanel(lkCenter()); return; }
  const act = S.sel && S.G.files[S.sel] && S.modSel == null ? d.querySelector('.d-actions') : null;
  if (act && !act.querySelector('[data-lk-links]')) act.insertAdjacentHTML('beforeend', '<button class="btn" data-lk-links="1" title="Every file this one uses and every file that uses it">See all links</button>');
};
$('#details').addEventListener('click', (e) => {
  const t = (k) => e.target.closest(`[${k}]`);
  let b;
  if ((b = t('data-lk-fn'))) { const id = b.dataset.lkFn, k = id.indexOf('#'); gotoFn(id.slice(0, k), id.slice(k + 1)); return; }
  if ((b = t('data-lk-read'))) { openFile(b.dataset.lkRead); return; }
  if ((b = t('data-lk-links'))) { const p = S.sel; S.fnSel = null; select(p); setMode('links'); go('map'); return; }
  if ((b = t('data-lk-center'))) { select(b.dataset.lkCenter); return; }
  if ((b = t('data-lk-tog'))) { const k = b.dataset.lkTog; lkOpen.has(k) ? lkOpen.delete(k) : lkOpen.add(k); renderDetails(); }
});

// Entry from the code view and from search.
$('#codeHead').addEventListener('click', (e) => {
  if (!e.target.closest('[data-act="links"]')) return;
  const path = S.activeTab; if (!S.G.files[path]) return;
  S.fnSel = null; select(path); setMode('links'); go('map');
});
const lkFB0 = fileBrief;
fileBrief = function (f) { return lkFB0(f).replace(/<button class="btn" data-act="calls"/g, '<button class="btn" data-act="links" title="Every file this one uses and every file that uses it">Links</button>$&'); };
if (typeof paletteActions === 'function') {
  const lkPA0 = paletteActions;
  paletteActions = function () {
    const out = lkPA0();
    if (S.sel && S.G.files[S.sel]) {
      const i = out.findIndex((x) => x.head === 'Pages');
      out.splice(i < 0 ? out.length : i, 0, { head: 'Actions', title: `Links of ${base(S.sel)}`, sub: 'What it uses and what uses it', go: () => { const p = S.sel; S.fnSel = null; select(p); setMode('links'); go('map'); } });
    }
    return out;
  };
}
// A pill stops being dashed once the local model has explained its link.
const lkAU0 = applyUpdates;
applyUpdates = function (list) {
  const r = lkAU0(list);
  if ((list || []).some((u) => u.kind === 'link') && S.mode === 'links' && S.view === 'map' && lk.built) lk.pills.querySelectorAll('.unread').forEach((p) => { if (S.G.linkNotes?.[p.dataset.e]) p.classList.remove('unread'); });
  return r;
};

/* ---------- picker: choose which files (Links) or functions (Calls) the river shows ---------- */
// Shared with callriver.js. Selection is kept per repo in localStorage; an empty selection means "everything".
const lkPickKey = (kind) => `ca-pick:${kind}:${repoKey()}:${Object.keys(S.G.files).length}`;
const lkPickCache = {};
function lkPicked(kind) {
  if (!S.G) return new Set();
  const k = lkPickKey(kind);
  if (!lkPickCache[k]) { try { lkPickCache[k] = new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { lkPickCache[k] = new Set(); } }
  return lkPickCache[k];
}
function lkPickSave(kind, set) {
  const k = lkPickKey(kind); lkPickCache[k] = set;
  try { set.size ? localStorage.setItem(k, JSON.stringify([...set])) : localStorage.removeItem(k); } catch {}
}
function lkPickBtn(kind) {
  const n = lkPicked(kind).size, name = kind === 'links' ? 'Links' : 'Calls';
  return `<button class="cur lk-pick" data-pick="${kind}" aria-haspopup="dialog" aria-expanded="false" title="Choose which ${kind === 'links' ? 'files' : 'functions'} to show">${name}${n ? `<span class="lk-badge">${n}</span>` : ''}<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
}
// Every item the river can show: { id, label, sub, mod }.
function lkPickItems(kind) {
  const G = S.G;
  if (kind === 'links') {
    const seen = new Set(); for (const e of G.edges) { if (e.from !== e.to) { seen.add(e.from); seen.add(e.to); } }
    return [...seen].filter((p) => G.files[p]).map((p) => ({ id: p, label: base(p), sub: p, mod: G.files[p].module }));
  }
  const seen = new Set(); for (const e of G.fnEdges) { if (e.from !== e.to) { seen.add(e.from); seen.add(e.to); } }
  return [...seen].map((id) => ({ id, fn: fnById(id) })).filter((x) => x.fn).map(({ id, fn }) => { const p = id.slice(0, id.indexOf('#')); return { id, label: shortFn(fn.name) + '()', sub: base(p), mod: G.files[p]?.module }; });
}
let lkPop = null;
function lkPickClose(focusBack = true) {
  if (!lkPop) return;
  const { el, btn, off } = lkPop; lkPop = null; off();
  el.remove(); btn?.setAttribute('aria-expanded', 'false');
  if (focusBack) $('#mapCrumbs .lk-pick')?.focus();
}
function lkPickOpen(kind, btn) {
  if (lkPop) { lkPickClose(); return; }
  const items = lkPickItems(kind).sort((a, b) => (a.mod ?? 1e9) - (b.mod ?? 1e9) || a.label.localeCompare(b.label));
  const sel = new Set([...lkPicked(kind)].filter((id) => items.some((i) => i.id === id)));
  const redraw = () => { lkPickSave(kind, sel); const h = kind === 'links' ? lkDraw : crDraw; renderCrumbs(); h(false); const nb = $('#mapCrumbs .lk-pick'); if (nb && lkPop) { lkPop.btn = nb; nb.setAttribute('aria-expanded', 'true'); } };
  const el = document.createElement('div');
  el.className = 'lk-pop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', kind === 'links' ? 'Choose files' : 'Choose functions');
  el.innerHTML = `<div class="lk-ph"><input class="lk-q" type="search" placeholder="Search ${kind === 'links' ? 'files' : 'functions'}" aria-label="Search" autocomplete="off" spellcheck="false"><div class="lk-pa"><button data-a="all">All</button><button data-a="clear">Clear</button></div></div><div class="lk-pc" aria-live="polite"></div><div class="lk-pl" role="listbox" aria-multiselectable="true" tabindex="-1"></div>`;
  document.body.appendChild(el);
  const r = btn.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - 348)) + 'px'; el.style.top = r.bottom + 8 + 'px';
  btn.setAttribute('aria-expanded', 'true');
  const q = $('.lk-q', el), list = $('.lk-pl', el), cnt = $('.lk-pc', el);
  let shown = [], cur = 0;
  const MAX = 250;
  const paint = () => {
    const t = q.value.trim().toLowerCase();
    const m = t ? items.filter((i) => (i.label + ' ' + i.sub).toLowerCase().includes(t)) : items;
    shown = m.slice(0, MAX); cur = Math.min(cur, Math.max(0, shown.length - 1));
    let h = '', last = Symbol();
    shown.forEach((i, n) => {
      if (i.mod !== last) { last = i.mod; const tot = m.filter((x) => x.mod === i.mod).length, on = m.filter((x) => x.mod === i.mod && sel.has(x.id)).length; h += `<div class="lk-pg"><i style="background:${i.mod != null ? modColor(i.mod) : 'var(--text3)'}"></i>${esc(i.mod != null ? lkModName(i.mod) : 'Other')}<span>${on ? on + ' / ' : ''}${tot}</span></div>`; }
      h += `<div class="lk-po${sel.has(i.id) ? ' on' : ''}${n === cur ? ' cur' : ''}" role="option" aria-selected="${sel.has(i.id)}" data-n="${n}"><span class="lk-cb" aria-hidden="true"></span><span class="lk-pn">${esc(i.label)}</span><span class="lk-ps">${esc(i.sub)}</span></div>`;
    });
    if (!shown.length) h = '<div class="lk-pe">Nothing matches</div>';
    list.innerHTML = h;
    cnt.textContent = `${sel.size ? sel.size + ' chosen of ' : ''}${plural(items.length, kind === 'links' ? 'file' : 'function')}${sel.size ? '' : ' · showing all'}${m.length > MAX ? ` · first ${MAX} listed, search to narrow` : ''}`;
    list.querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  };
  const toggle = (i) => { sel.has(i.id) ? sel.delete(i.id) : sel.add(i.id); paint(); redraw(); };
  list.addEventListener('click', (ev) => { const o = ev.target.closest('.lk-po'); if (o) { cur = +o.dataset.n; toggle(shown[cur]); q.focus(); } });
  el.addEventListener('click', (ev) => {
    const a = ev.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'all') items.forEach((i) => sel.add(i.id)); else sel.clear();
    paint(); redraw();
  });
  q.addEventListener('input', () => { cur = 0; paint(); });
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); lkPickClose(); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); cur = Math.min(shown.length - 1, cur + 1); paint(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); cur = Math.max(0, cur - 1); paint(); }
    else if (ev.key === 'Enter' && shown[cur]) { ev.preventDefault(); toggle(shown[cur]); }
    else if (ev.key === 'Tab') { ev.preventDefault(); const b = [...el.querySelectorAll('input,button')]; const i = b.indexOf(document.activeElement); b[(i + (ev.shiftKey ? -1 : 1) + b.length) % b.length].focus(); }
  });
  const away = (ev) => { if (!el.contains(ev.target) && !ev.target.closest?.('[data-pick]')) lkPickClose(false); };
  setTimeout(() => document.addEventListener('pointerdown', away, true));
  lkPop = { el, btn, off: () => document.removeEventListener('pointerdown', away, true) };
  paint(); q.focus();
}
$('#mapCrumbs')?.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pick]'); if (b) { ev.stopPropagation(); lkPickOpen(b.dataset.pick, b); } }, true);
// Leaving the river closes the picker.
const lkGoClose0 = go; go = function (v) { lkPickClose(false); return lkGoClose0(v); };
