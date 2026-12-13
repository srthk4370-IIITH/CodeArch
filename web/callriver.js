/* ---------- Calls: one function in the middle, its callers on the left, what it calls on the right ---------- */
// The Links river, drawn for functions. It borrows the rv- classes (copied to #callriver in mapviews.css)
// and the ribbon maker from links.js. Every top-level name here starts with cr.
const crTop = 12;
const cr = { trail: [], prev: null, more: new Set(), hov: null, edges: new Map(), W: 0, H: 0, timer: 0, built: false, gid: 0 };
const crHost = () => $('#callriver');
const crVisible = () => !!crHost() && !crHost().classList.contains('hidden');
const crId = (p, n) => `${p}#${n}`;

// The map layer is ours in this mode: Cytoscape gets no elements, the picked function is still worked out here.
const crGE0 = graphElements;
graphElements = function () {
  if (S.mode !== 'calls') return crGE0();
  const c = callsFocus();
  if (!c) return { els: [], layout: { name: 'grid' }, note: 'No function with calls found' };
  S.callsAt = c;
  const { inn, out } = crRel(c);
  return { els: [], center: c, layout: { name: 'grid' }, note: `${shortFn(fnById(c).name)}: ${plural(inn.length, 'caller')}, ${plural(out.length, 'call')}` };
};

// Callers and callees with the number of call sites, busiest first.
function crRel(c) {
  const G = S.G, me = fnById(c);
  const count = (arr, t) => { let n = 0; for (const x of arr || []) if (x === t) n++; return n; };
  const inn = new Map(), out = new Map();
  for (const e of G.fnEdges) {
    if (e.from === e.to) continue;
    if (e.to === c && fnById(e.from) && !inn.has(e.from)) inn.set(e.from, Math.max(1, count(fnById(e.from).out, c)));
    if (e.from === c && fnById(e.to) && !out.has(e.to)) out.set(e.to, Math.max(1, count(me?.out, e.to)));
  }
  const tier = (id) => ({ hard: 3, easy: 2 })[fnById(id)?.tier] || 1;
  const sort = (m) => [...m].map(([id, w]) => ({ id, w })).sort((a, b) => b.w - a.w || tier(b.id) - tier(a.id) || a.id.localeCompare(b.id));
  return { inn: sort(inn), out: sort(out) };
}

function crInit(host) {
  if (cr.built) return;
  cr.built = true;
  host.innerHTML = '<div class="rv-stage"><div class="rv-trail"></div><svg class="rv-svg" aria-hidden="true"></svg><div class="rv-pills"></div><div class="rv-card"></div></div>';
  cr.stage = host.firstChild; cr.svg = $('.rv-svg', host); cr.pills = $('.rv-pills', host); cr.card = $('.rv-card', host); cr.trailEl = $('.rv-trail', host);
  host.addEventListener('mouseover', (ev) => { const t = ev.target.closest?.('[data-k]'); crHover(t || null, ev.clientX, ev.clientY); });
  host.addEventListener('mouseleave', () => crHover(null));
  host.addEventListener('mousemove', (ev) => { const t = $('#tip'); if (cr.hov && !t.classList.contains('hidden')) { const r = t.getBoundingClientRect(); t.style.left = Math.min(ev.clientX + 14, innerWidth - r.width - 8) + 'px'; t.style.top = Math.min(ev.clientY + 14, innerHeight - r.height - 8) + 'px'; } });
  host.addEventListener('focusin', (ev) => { const t = ev.target.closest?.('[data-k]'); if (t) { const r = t.getBoundingClientRect(); crHover(t, r.left + r.width / 2, r.bottom); } });
  host.addEventListener('focusout', (ev) => { if (ev.target.closest?.('[data-k]')) crHover(null); });
  const split = (id) => { const k = id.indexOf('#'); return [id.slice(0, k), id.slice(k + 1)]; };
  host.addEventListener('click', (ev) => {
    const more = ev.target.closest('[data-more]'); if (more) { cr.more.add(more.dataset.more); crDraw(false); return; }
    const tr = ev.target.closest('[data-t]'); if (tr) { clearTimeout(cr.timer); const [p, n] = split(tr.dataset.t); select(p, { fn: n }); return; }
    if (ev.target.closest('[data-open]')) { const [p, n] = split(S.callsAt); gotoFn(p, n); return; }
    const p = ev.target.closest('[data-p]');
    if (p) { const id = p.dataset.p; clearTimeout(cr.timer); cr.timer = setTimeout(() => { if (S.mode === 'calls') { const [fp, n] = split(id); select(fp, { fn: n }); } }, 240); }
  });
  host.addEventListener('dblclick', (ev) => { const p = ev.target.closest('[data-p]'); if (p) { clearTimeout(cr.timer); const [fp, n] = split(p.dataset.p); gotoFn(fp, n); } });
  new ResizeObserver(() => { if (!crVisible() || S.mode !== 'calls') return; const h = crHost(); if (h.clientWidth !== cr.W || h.clientHeight !== cr.H) crDraw(false); }).observe(host);
  $('.map-zoom').addEventListener('click', (ev) => {
    if (!crVisible()) return;
    const b = ev.target.closest('button'); if (!b) return;
    ev.stopPropagation();
    if (b.id === 'fitBtn') { cr.more.clear(); crHost().scrollTop = 0; crDraw(true); }
  }, true);
}

function crHover(el, x, y) {
  const k = el ? el.dataset.k : null;
  if (k === cr.hov) return;
  cr.hov = k;
  const st = cr.stage; if (!st) return;
  st.classList.toggle('rv-dim', !!k);
  st.querySelectorAll('[data-k]').forEach((n) => n.classList.toggle('on', !!k && n.dataset.k === k));
  if (!k) { hideTip(); return; }
  const id = el.dataset.e, i = id.indexOf('>'), a = fnById(id.slice(0, i)), b = fnById(id.slice(i + 1)); if (!a || !b) return;
  const note = S.G.callNotes?.[id];
  if (!note) focusLocal(['call:' + id]);
  const how = `${shortFn(a.name)}() ${useText(a.outUse?.[id.slice(i + 1)])}`;
  showTip(x, y, `${shortFn(a.name)} uses ${shortFn(b.name)}`, note || `${how}. ${firstSent(sumOf(b))}`, `${cr.edges.get(id) || 1} call site${(cr.edges.get(id) || 1) === 1 ? '' : 's'}${note ? ' · explained by the local model' : ''}`);
}

function crDraw(anim = true) {
  const host = crHost();
  if (!S.G || S.mode !== 'calls' || !host || !crVisible()) return;
  crInit(host);
  const W = host.clientWidth, H = host.clientHeight;
  if (W < 80 || H < 80) return;
  const G = S.G, c = callsFocus(), fn = c && fnById(c); if (!fn) return;
  const [cp, cn] = [c.slice(0, c.indexOf('#')), c.slice(c.indexOf('#') + 1)], cf = G.files[cp];
  cr.W = W; cr.H = H;
  const moved = cr.prev !== c;
  if (moved) {
    cr.trail = cr.trail.filter((p) => fnById(p) && p !== c);
    if (cr.prev && fnById(cr.prev)) cr.trail = [...cr.trail.filter((p) => p !== cr.prev), cr.prev].slice(-8);
    cr.more.clear(); cr.prev = c; host.scrollTop = 0;
  }
  S.callsAt = c;
  cr.hov = null; hideTip();

  let { inn, out } = crRel(c);
  const pk = lkPicked('calls'), allIn = inn.length, allOut = out.length;
  if (pk.size) { inn = inn.filter((x) => pk.has(x.id)); out = out.filter((x) => pk.has(x.id)); }
  const mk = (list, kind) => { const cut = list.length <= crTop + 2 || cr.more.has(kind) ? list.length : crTop; return { kind, shown: list.slice(0, cut), rest: list.length - cut }; };
  const sides = [mk(inn, 'in'), mk(out, 'out')];

  const cardW = Math.max(220, Math.min(320, W * 0.27)), cardH = 212, pad = 24, rowH = 44, pillH = 36, top = 72;
  const pillW = Math.max(130, Math.min(270, (W - cardW - pad * 2 - 150) / 2));
  const rows = Math.max(1, ...sides.map((s) => s.shown.length + (s.rest > 0 ? 1 : 0)));
  const stageH = Math.max(H, top + rows * rowH + 40), cy = stageH / 2, cx = W / 2;
  const cardL = cx - cardW / 2, cardR = cx + cardW / 2;
  Object.assign(cr.stage.style, { width: W + 'px', height: stageH + 'px' });
  cr.svg.setAttribute('viewBox', `0 0 ${W} ${stageH}`); cr.svg.setAttribute('width', W); cr.svg.setAttribute('height', stageH);
  cr.stage.classList.toggle('rv-fresh', anim && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  cr.stage.classList.remove('rv-dim');

  const centreCol = modColor(cf.module), R = lkRound;
  const ask = []; cr.edges = new Map();
  let defs = '', paths = '', pills = '';
  for (const s of sides) {
    const n = s.shown.length, rowsN = n + (s.rest > 0 ? 1 : 0);
    const px = s.kind === 'in' ? pad : W - pad - pillW, slot = (cardH - 30) / Math.max(1, n);
    s.shown.forEach(({ id, w }, i) => {
      const p = id.slice(0, id.indexOf('#')), f = G.files[p], other = fnById(id), eid = s.kind === 'in' ? `${id}>${c}` : `${c}>${id}`;
      cr.edges.set(eid, w);
      if (!G.callNotes?.[eid]) ask.push('call:' + eid);
      const col = modColor(f.module), yc = cy + (i - (rowsN - 1) / 2) * rowH, yCard = cy - cardH / 2 + 15 + (i + 0.5) * slot;
      const t = Math.min(16, 3 + 2.4 * Math.sqrt(w)), te = Math.min(t, slot * 0.9), gid = 'crg' + (cr.gid++), k = `${s.kind}:${id}`;
      let x0, y0, t0, x1, y1, t1, g0, g1;
      if (s.kind === 'in') { x0 = px + pillW; y0 = yc; t0 = t; x1 = cardL; y1 = yCard; t1 = te; g0 = [col, 0.7]; g1 = [centreCol, 0.3]; }
      else { x0 = cardR; y0 = yCard; t0 = te; x1 = px; y1 = yc; t1 = t; g0 = [centreCol, 0.3]; g1 = [col, 0.7]; }
      defs += `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${R(x0)}" y1="0" x2="${R(x1)}" y2="0"><stop offset="0" stop-color="${g0[0]}" stop-opacity="${g0[1]}"/><stop offset="1" stop-color="${g1[0]}" stop-opacity="${g1[1]}"/></linearGradient>`;
      paths += `<path class="rv-r" d="${lkRibbon(x0, y0, t0, x1, y1, t1)}" fill="url(#${gid})" data-k="${esc(k)}" data-p="${esc(id)}" data-e="${esc(eid)}" style="--c:${col};animation-delay:${i * 40}ms"/><path class="rv-hit" d="${lkSpine(x0, y0, x1, y1)}" data-k="${esc(k)}" data-p="${esc(id)}" data-e="${esc(eid)}"/>`;
      const unread = !G.callNotes?.[eid] && localLive();
      pills += `<button class="rv-pill cr-pill ${s.kind} ${unread ? 'unread' : ''}" data-k="${esc(k)}" data-p="${esc(id)}" data-e="${esc(eid)}" data-side="${s.kind}" data-i="${i}" aria-label="${esc(shortFn(other.name))} in ${esc(base(p))}, ${s.kind === 'in' ? 'calls' : 'called by'} ${esc(shortFn(cn))}. Enter to centre on it" style="left:${R(px)}px;top:${R(yc - pillH / 2)}px;width:${R(pillW)}px;height:${pillH}px;--c:${col};animation-delay:${i * 35}ms"><i class="rv-dot"></i><span class="rv-n">${esc(shortFn(other.name))}</span><span class="cr-file">${esc(base(p))}</span>${w > 1 ? `<span class="rv-w" title="${w} call sites">${w}</span>` : ''}</button>`;
    });
    if (s.rest > 0) {
      const yc = cy + (n - (rowsN - 1) / 2) * rowH;
      pills += `<button class="rv-pill rv-more" data-more="${s.kind}" data-side="${s.kind}" data-i="${n}" style="left:${R(px)}px;top:${R(yc - pillH / 2)}px;width:${R(pillW)}px;height:${pillH}px">+${s.rest} more</button>`;
    }
  }
  cr.svg.innerHTML = `<defs>${defs}</defs>${paths}`;
  cr.pills.innerHTML = pills;
  focusLocal(ask.slice(0, 24));

  const card = cr.card;
  Object.assign(card.style, { left: R(cardL) + 'px', top: R(cy - cardH / 2) + 'px', width: R(cardW) + 'px', height: cardH + 'px' });
  card.style.setProperty('--c', centreCol);
  const sum = sumOf(fn) ? shortLine(sumOf(fn), 120) : `${cn} in ${base(cp)}`;
  const tier = (TIER[fn.tier] || TIER.easy).label;
  card.innerHTML = `<div class="rv-k"><i class="rv-dot"></i>${esc(S.G.modules[cf.module]?.name || 'Other')}</div><div class="rv-t" title="${esc(cn)}">${esc(shortFn(cn))}()</div><div class="cr-at" title="${esc(cp)}">${esc(base(cp))}:${fn.line}</div><div class="rv-s">${esc(sum)}</div><div class="rv-m"><span>Called by <b>${inn.length}</b>${pk.size ? ` of ${allIn}` : ''}</span><span>Calls <b>${out.length}</b>${pk.size ? ` of ${allOut}` : ''}</span><span title="Complexity">${esc(tier)}${fn.complexity != null ? ` · cx <b>${fn.complexity}</b>` : ''}</span><button class="rv-open" data-open="1" title="Read this function">Read it</button></div>${inn.length + out.length ? '' : `<div class="rv-none">${pk.size ? 'None of the chosen functions are connected here' : 'No calls to or from other functions'}</div>`}`;
  if (moved && !matchMedia('(prefers-reduced-motion: reduce)').matches) { card.classList.remove('rv-pulse'); void card.offsetWidth; card.classList.add('rv-pulse'); }

  cr.trailEl.innerHTML = cr.trail.map((p) => `<button data-t="${esc(p)}" title="${esc(p)}">${esc(shortFn(p.slice(p.indexOf('#') + 1)))}</button><span>›</span>`).join('') + `<b>${esc(shortFn(cn))}</b>`;
  const note = $('#graphNote'); if (note) note.textContent = `${shortFn(cn)}: ${plural(inn.length, 'caller')}, ${plural(out.length, 'call')}`;
}

const crRG0 = renderGraph;
renderGraph = function () {
  crRG0();
  const on = S.mode === 'calls', h = crHost();
  if (h) h.classList.toggle('hidden', !on);
  $('.map-zoom')?.classList.toggle('lk-on', on || (S.mode === 'links' && S.mapModule == null));
  if (on && S.G) { $('#cy').classList.add('hidden'); crDraw(true); }
};

const crRL0 = renderLegend;
renderLegend = function () {
  if (S.mode !== 'calls') return crRL0();
  const sw = (c) => `<i style="width:16px;height:6px;border-radius:3px;background:${c}"></i>`;
  $('#legend').innerHTML = `<span>${sw(css('--text3'))}Left: functions that call it</span><span>${sw(css('--accent'))}Right: functions it calls</span><span>Thicker stream: more call sites</span><span>Colour: the section a function lives in</span><span>Dashed pill: link not explained yet</span><span>Click a function to centre on it, double click to read it</span>`;
};

const crRC0 = renderCrumbs;
renderCrumbs = function () {
  crRC0();
  const el = $('#mapCrumbs'); if (!el || !S.G || S.mode !== 'calls') return;
  const c = graphElements.last?.center || S.callsAt; if (!c) return;
  el.innerHTML = `${lkPickBtn('calls')}<span class="sep">›</span><button class="cur mono">${esc(shortFn(c.split('#')[1]))}<span class="muted">${esc(base(c.split('#')[0]))}</span></button>`;
};

// A pill stops being dashed once the local model has explained its call.
const crAU0 = applyUpdates;
applyUpdates = function (list) {
  const r = crAU0(list);
  if ((list || []).some((u) => u.kind === 'call') && S.mode === 'calls' && S.view === 'map' && cr.built) cr.pills.querySelectorAll('.unread').forEach((p) => { if (S.G.callNotes?.[p.dataset.e]) p.classList.remove('unread'); });
  return r;
};
