/* Story: plain-English flowcharts. How it works (ideas), Idea flows (functions), What happens when (timeline). */
const stFnId = (id) => (typeof fnById === 'function' ? fnById(id) : null);
const stPath = (id) => id.slice(0, id.indexOf('#'));
const stName = (id) => id.slice(id.indexOf('#') + 1);
const stBase = (p) => String(p).split('/').pop();
const stTrim = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/[\s,;:.]+\S*$/, '') + '...' : t; };
const stSum = (id, n = 90) => { const f = stFnId(id); return f ? stTrim(firstSent(f.llm || f.summary || ''), n) : ''; };
const stIdeaName = (i) => ((S.G.ideaNotes || {})[i.id]?.name || i.name || '').replace(/\s+/g, ' ');
const stIdeaWhat = (i) => (S.G.ideaNotes || {})[i.id]?.what || '';
const stColor = (path) => { const m = S.G.files[path]?.module; return typeof modColor === 'function' && m != null ? modColor(+m || 0) : 'var(--accent)'; };
S.stTab = S.stTab || 'how'; S.stIdea = S.stIdea || null; S.stEntry = S.stEntry || null; S.stOpen = S.stOpen || {};

/* ---- layered layout shared by every chart ---- */
function stLayout(nodes, edges, start, W, H, GX, GY) {
  const ids = nodes.map((n) => n.id), out = new Map(ids.map((i) => [i, []]));
  for (const e of edges) if (out.has(e.from) && out.has(e.to) && e.from !== e.to) out.get(e.from).push(e);
  // Depth-first from the start drops back edges, so cycles never loop the layering.
  const state = new Map(), fwd = [], order = [];
  const visit = (n) => { state.set(n, 1); for (const e of out.get(n)) { const s = state.get(e.to); if (s === 1) continue; fwd.push(e); if (!s) visit(e.to); } state.set(n, 2); order.push(n); };
  if (out.has(start)) visit(start);
  for (const i of ids) if (!state.has(i)) visit(i);
  const layer = new Map(ids.map((i) => [i, 0]));
  for (const n of order.reverse()) for (const e of fwd) if (e.from === n) layer.set(e.to, Math.max(layer.get(e.to), layer.get(n) + 1));
  const rows = []; for (const i of ids) (rows[layer.get(i)] ||= []).push(i);
  const x = new Map();
  rows.forEach((row, r) => {
    if (r > 0) { const bc = (i) => { const p = fwd.filter((e) => e.to === i && x.has(e.from)).map((e) => x.get(e.from)); return p.length ? p.reduce((a, b) => a + b, 0) / p.length : 0; }; row.sort((a, b) => bc(a) - bc(b)); }
    row.forEach((i, k) => x.set(i, (k - (row.length - 1) / 2) * (W + GX)));
  });
  const maxRow = Math.max(1, ...rows.map((r) => r.length)), width = maxRow * (W + GX) - GX, pad = 80;
  const pos = new Map(ids.map((i) => [i, { x: x.get(i) + width / 2 + pad, y: layer.get(i) * (H + GY) + pad }]));
  return { pos, fwd, width: width + pad * 2, height: rows.length * (H + GY) - GY + pad * 2 };
}

/* nodes: {id,title,sub,badge,color,tip,pop}, edges: {from,to,w,label}. Returns markup (HTML nodes over an SVG of arrows). */
function stChart(nodes, edges, start, o = {}) {
  const W = o.w || 230, H = o.h || 96, GX = o.gx || 36, GY = o.gy || 64;
  const L = stLayout(nodes, edges, start, W, H, GX, GY);
  const maxW = Math.max(1, ...L.fwd.map((e) => e.w || 1));
  // Arrows that jump rows are the busy part of a chart: only the heaviest few stay, so it reads at a glance.
  const longOnes = L.fwd.filter((e) => L.pos.get(e.to).y - L.pos.get(e.from).y > H + GY + 1).sort((a, b) => (b.w || 1) - (a.w || 1));
  const drop = new Set(longOnes.slice(o.maxSkip ?? 5));
  L.fwd = L.fwd.filter((e) => !drop.has(e));
  const xs = [...L.pos.values()].map((p) => p.x); L.left = Math.min(...xs); L.right = Math.max(...xs) + W;
  let d = 0, sk = 0;
  const paths = L.fwd.map((e) => {
    const a = L.pos.get(e.from), b = L.pos.get(e.to);
    // Arrows that skip a row leave from the side and arc around the boxes between, never through them.
    const skip = b.y - a.y > H + GY + 1;
    const side = skip ? (sk++ % 2 ? -1 : 1) : 0;
    const x1 = skip ? (side > 0 ? a.x + W : a.x) : a.x + W / 2, y1 = skip ? a.y + H / 2 : a.y + H;
    const x2 = skip ? (side > 0 ? b.x + W + 2 : b.x - 2) : b.x + W / 2, y2 = skip ? b.y + H / 2 : b.y - 2;
    // Side arcs clear every box: they swing out past the widest row.
    const edgeX = side > 0 ? L.right + 26 + 12 * (sk % 3) : L.left - 26 - 12 * (sk % 3), k = Math.max(24, (y2 - y1) / 2);
    const sw = (1.3 + 2.4 * ((e.w || 1) / maxW)).toFixed(1);
    const lab = e.label ? `<span class="st-lab" style="left:${((x1 + x2) / 2).toFixed(0)}px;top:${((y1 + y2) / 2).toFixed(0)}px" title="${esc(e.label)}" data-f="${esc(e.from)}" data-t="${esc(e.to)}">${esc(stTrim(e.label, 34))}</span>` : '';
    return { svg: `<path class="st-arrow" pathLength="1" style="animation-delay:${(d++ * 40 + 120)}ms" data-f="${esc(e.from)}" data-t="${esc(e.to)}" stroke-width="${sw}" d="${skip ? `M${x1} ${y1} C${edgeX} ${y1} ${edgeX} ${y2} ${x2} ${y2}` : `M${x1} ${y1} C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`}" marker-end="url(#st-ah)"/>`, lab };
  });
  const html = nodes.map((n, k) => { const p = L.pos.get(n.id); return `<div class="st-node ${n.id === start ? 'st-start' : ''}" tabindex="0" data-n="${esc(n.id)}" ${n.tip ? `title="${esc(n.tip)}"` : ''} style="left:${p.x}px;top:${p.y}px;width:${W}px;min-height:${H}px;--c:${n.color || 'var(--accent)'};animation-delay:${k * 45}ms">
    <div class="st-nt">${esc(n.title)}</div>${n.sub ? `<div class="st-ns">${esc(n.sub)}</div>` : ''}${n.badge ? `<span class="st-badge">${esc(n.badge)}</span>` : ''}${n.pop || ''}</div>`; }).join('');
  return `<div class="st-chart ${o.cls || ''}" style="width:${L.width}px;height:${L.height + (o.extra || 0)}px"><svg width="${L.width}" height="${L.height}" aria-hidden="true"><defs><marker id="st-ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" class="st-head"/></marker></defs>${paths.map((p) => p.svg).join('')}</svg>${paths.map((p) => p.lab).join('')}${html}</div>`;
}

/* ---- idea-level overview ---- */
function stOverview() {
  const ideas = S.G.ideas || [], owner = new Map();
  for (const i of ideas) for (const f of i.functions) if (!owner.has(f)) owner.set(f, i.id);
  const w = new Map();
  for (const e of S.G.fnEdges || []) { const a = owner.get(e.from), b = owner.get(e.to); if (a && b && a !== b) { const k = a + '\n' + b; w.set(k, (w.get(k) || 0) + 1); } }
  const tot = (id) => { let t = 0; for (const [k, v] of w) if (k.split('\n').includes(id)) t += v; return t; };
  const keep = ideas.map((i) => ({ i, s: tot(i.id) * 2 + i.functions.length })).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.i);
  const ids = new Set(keep.map((i) => i.id));
  const edges = [...w].map(([k, v]) => { const [a, b] = k.split('\n'); return { from: a, to: b, w: v }; }).filter((e) => ids.has(e.from) && ids.has(e.to));
  // The two directions of a pair of ideas collapse into the heavier one so the chart reads top to bottom.
  const net = new Map();
  for (const e of edges) { const r = edges.find((x) => x.from === e.to && x.to === e.from); if (!r || e.w > r.w || (e.w === r.w && e.from < e.to)) net.set(e.from + '>' + e.to, e); }
  const outW = (id) => edges.filter((e) => e.from === id).reduce((a, e) => a + e.w, 0);
  const entryCount = (i) => i.functions.filter((f) => S.G.files[stPath(f)]?.entry).length;
  const start = [...keep].sort((a, b) => entryCount(b) - entryCount(a) || outW(b.id) - outW(a.id))[0]?.id;
  return { keep, edges: [...net.values()], start };
}

function stHow() {
  const { keep, edges, start } = stOverview();
  if (!keep.length) return `<p class="st-empty">No clear ideas were found, so there is no overview yet.</p>`;
  const nodes = keep.map((i) => {
    const files = i.files.slice(0, 8);
    const pop = `<div class="st-pop" role="group"><div class="st-pop-h">${plural(i.files.length, 'file')}</div>${files.map((p) => `<button data-st-file="${esc(p)}">${esc(p)}</button>`).join('')}${i.files.length > 8 ? `<span>and ${i.files.length - 8} more</span>` : ''}<em>Click the box to see its flow</em></div>`;
    return { id: i.id, title: stIdeaName(i), sub: stTrim(stIdeaWhat(i) || `Starts at ${stName(i.start)}.`, 110), badge: plural(i.functions.length, 'function'), color: stColor(i.start.slice(0, i.start.indexOf('#'))), pop };
  });
  return `<p class="st-lead">Read it top to bottom. An arrow means the idea above hands work to the one below. Hover a box for its files, click it for how it flows.</p>
    <div class="st-scroll">${stChart(nodes, edges, start, { w: 250, h: 100, gy: 56, cls: 'st-big', extra: 150 })}</div>`;
}

/* ---- function flow of one idea ---- */
function stFlowData(i, cap = 14) {
  const inSet = new Set(i.functions), set = [], seen = new Set();
  const add = (id) => { if (!seen.has(id) && set.length < cap && inSet.has(id)) { seen.add(id); set.push(id); } };
  add(i.start); (i.flow || []).forEach(add);
  for (const e of S.G.fnEdges || []) if (seen.has(e.from)) add(e.to);
  const edges = [], dup = new Set();
  for (const e of S.G.fnEdges || []) {
    if (e.from === e.to || !seen.has(e.from) || !seen.has(e.to) || dup.has(e.from + e.to)) continue;
    dup.add(e.from + e.to); edges.push({ from: e.from, to: e.to, label: (S.G.callNotes || {})[e.from + '>' + e.to] || '' });
  }
  // Keep the picture legible: at most a few arrows per box.
  const per = new Map(), kept = edges.filter((e) => { const n = (per.get(e.from) || 0) + 1; per.set(e.from, n); return n <= 4; });
  return { set, edges: kept };
}
function stFnNode(id, full) {
  const f = stFnId(id), p = stPath(id);
  return { id, title: stName(id), sub: stSum(id, full ? 100 : 70), badge: stBase(p), color: stColor(p), tip: `${p}${f?.line ? ':' + f.line : ''}` };
}
function stIdeaFlowSvg(idea, opts = {}) {
  const i = typeof idea === 'string' ? (S.G.ideas || []).find((x) => x.id === idea) : idea; if (!i) return '';
  const { set, edges } = stFlowData(i, opts.cap || 12);
  if (!set.length) return '';
  const nodes = set.map((id) => stFnNode(id, false));
  return `<div class="st-scroll st-mini-wrap">${stChart(nodes, edges, i.start, { w: 190, h: 70, gx: 24, gy: 46, cls: 'st-mini' })}</div>`;
}
function stFlows() {
  const ideas = S.G.ideas || [];
  if (!ideas.length) return `<p class="st-empty">No ideas were found, so there is nothing to chart.</p>`;
  const i = ideas.find((x) => x.id === S.stIdea) || ideas[0];
  const { set, edges } = stFlowData(i, 16);
  const nodes = set.map((id) => stFnNode(id, true));
  return `<div class="st-chips">${ideas.map((x) => `<button class="st-chip ${x.id === i.id ? 'on' : ''}" data-st-idea="${esc(x.id)}">${esc(stIdeaName(x))}</button>`).join('')}</div>
    <p class="st-lead">${esc(stIdeaWhat(i) || `Starts at ${stName(i.start)}.`)} Each box is a function. Arrows show who calls whom. Click a box to open it.</p>
    <div class="st-scroll">${stChart(nodes, edges, i.start, { w: 230, h: 92, gy: 58, extra: 10 })}</div>`;
}

/* ---- what happens when ---- */
function stEntries() {
  const nm = /^(main|run|start|serve|listen|init|handle|app|cli|boot)/i, list = [];
  for (const [p, f] of Object.entries(S.G.files)) for (const fn of f.functions || []) {
    if (!(fn.out || []).length) continue;
    const main = /^(main|run|start|cli|boot)$/i.test(fn.name), top = fn.in === 0 && (fn.exported || f.entry);
    if (!(main && f.entry) && !top && !(f.entry && nm.test(fn.name))) continue;
    list.push({ id: p + '#' + fn.name, s: (main ? 50 : 0) + (f.entry ? 20 : 0) + (nm.test(fn.name) ? 10 : 0) + Math.min(15, fn.out.length), main });
  }
  return list.sort((a, b) => b.s - a.s).slice(0, 12);
}
const stAsk = (e) => e.main ? `When you run ${stBase(stPath(e.id))}` : `When ${stName(e.id)} is called`;
function stChain(root) {
  const total = Object.values(S.G.files).reduce((a, f) => a + (f.functions || []).length, 0);
  const callers = new Map();
  for (const e of S.G.fnEdges || []) { if (!callers.has(e.to)) callers.set(e.to, new Set()); callers.get(e.to).add(e.from); }
  const trivial = (id) => total >= 10 && (callers.get(id)?.size || 0) > total * 0.3;
  const seen = new Set([root]); let n = 0, cut = false;
  const walk = (id, depth) => {
    n++; const node = { id, depth, kids: [] }, f = stFnId(id);
    if (depth >= 4) return node;
    for (const t of [...new Set(f?.out || [])]) {
      if (seen.has(t) || !stFnId(t) || trivial(t)) continue;
      if (n >= 25) { cut = true; break; }
      seen.add(t); node.kids.push(walk(t, depth + 1));
    }
    return node;
  };
  const tree = walk(root, 0); return { tree, cut };
}
function stRows(node) {
  const f = stFnId(node.id), p = stPath(node.id), key = node.id;
  const closed = S.stOpen[key] === false;
  const sum = stSum(node.id, 130);
  const row = `<div class="st-step" style="--d:${node.depth};--c:${stColor(p)}" data-d="${node.depth}">
    ${node.kids.length ? `<button class="st-tog ${closed ? 'shut' : ''}" data-st-tog="${esc(key)}" aria-expanded="${!closed}" aria-label="${closed ? 'Expand' : 'Collapse'} ${esc(stName(node.id))}"></button>` : '<span class="st-tog none"></span>'}
    <button class="st-fn" data-st-go="${esc(node.id)}" title="${esc(p)}${f?.line ? ':' + f.line : ''}"><b>${esc(stName(node.id))}</b><span class="st-badge">${esc(stBase(p))}</span>${sum ? `<span class="st-sum">${esc(sum)}</span>` : ''}</button></div>`;
  return row + (closed ? (node.kids.length ? `<div class="st-more">${plural(countKids(node), 'step')} hidden</div>` : '') : node.kids.map((k) => stRows(k)).join(''));
}
function countKids(n) { return n.kids.reduce((a, k) => a + 1 + countKids(k), 0); }
function stWhen() {
  const es = stEntries();
  if (!es.length) return `<p class="st-empty">No clear starting points were found in this code.</p>`;
  const cur = es.find((e) => e.id === S.stEntry) || es[0];
  const { tree, cut } = stChain(cur.id);
  return `<p class="st-lead">Pick a moment and see what runs, step by step. Indented lines are called by the line above.</p>
    <div class="st-chips">${(S.stMore ? es : es.slice(0, 5).concat(es.indexOf(cur) >= 5 ? [cur] : [])).map((e) => `<button class="st-chip ${e.id === cur.id ? 'on' : ''}" data-st-entry="${esc(e.id)}" title="${esc(e.id)}">${esc(stAsk(e))}</button>`).join('')}${es.length > 5 && !S.stMore ? `<button class="st-chip st-morebtn" data-st-more="1">${es.length - 5} more moments</button>` : ''}</div>
    <div class="st-line">${stRows(tree)}${cut ? '<div class="st-more">There is more below this, shown only to a limited depth.</div>' : ''}</div>`;
}

/* ---- page ---- */
function renderStory() {
  const el = document.getElementById('story'); if (!el || !S.G) return;
  const tabs = [['how', 'How it works'], ['flows', 'Idea flows'], ['when', 'What happens when']];
  const body = S.stTab === 'flows' ? stFlows() : S.stTab === 'when' ? stWhen() : stHow();
  const keep = el.scrollTop;
  el.innerHTML = `<div class="page st-page"><div class="page-h"><div class="eyebrow"><i></i>Story</div><h1>The story of this code</h1><p>The same code told three ways, from the big picture down to a single run.</p></div>
    <div class="sub-tabs st-tabs">${tabs.map(([k, l]) => `<button data-st-tab="${k}" class="${S.stTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="st-body" data-tab="${S.stTab}">${body}</div></div>`;
  el.scrollTop = S.stKeep ? keep : 0; S.stKeep = false;
}

(() => {
  const el = document.getElementById('story'); if (!el) return;
  el.addEventListener('click', (e) => {
    const t = e.target;
    const tab = t.closest('[data-st-tab]'); if (tab) { S.stTab = tab.dataset.stTab; renderStory(); return; }
    const ch = t.closest('[data-st-idea]'); if (ch) { S.stIdea = ch.dataset.stIdea; renderStory(); return; }
    if (t.closest('[data-st-more]')) { S.stMore = true; renderStory(); return; }
    const en = t.closest('[data-st-entry]'); if (en) { S.stEntry = en.dataset.stEntry; renderStory(); return; }
    const tg = t.closest('[data-st-tog]'); if (tg) { const k = tg.dataset.stTog; S.stOpen[k] = S.stOpen[k] === false ? true : false; S.stKeep = true; renderStory(); return; }
    const go1 = t.closest('[data-st-go]'); if (go1) { const id = go1.dataset.stGo; gotoFn(stPath(id), stName(id)); return; }
    const fl = t.closest('[data-st-file]'); if (fl) { const p = fl.dataset.stFile; select(p); go('map'); return; }
    const nd = t.closest('.st-node');
    if (nd) {
      if (S.stTab === 'how') { S.stIdea = nd.dataset.n; S.stTab = 'flows'; renderStory(); return; }
      if (S.stTab === 'flows') { const id = nd.dataset.n; gotoFn(stPath(id), stName(id)); }
    }
  });
  el.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('st-node')) { e.preventDefault(); e.target.click(); } });
  // Hover or focus a box: its arrows light up, the rest soften.
  const mark = (nd) => {
    const ch = nd?.closest('.st-chart'); el.querySelectorAll('.st-chart.hl').forEach((c) => { c.classList.remove('hl'); c.querySelectorAll('.on').forEach((x) => x.classList.remove('on')); });
    if (!ch || !nd) return; const id = nd.dataset.n; ch.classList.add('hl'); nd.classList.add('on');
    const ids = new Set([id]);
    ch.querySelectorAll('[data-f]').forEach((a) => { if (a.dataset.f === id || a.dataset.t === id) { a.classList.add('on'); ids.add(a.dataset.f); ids.add(a.dataset.t); } });
    ch.querySelectorAll('.st-node').forEach((n) => { if (ids.has(n.dataset.n)) n.classList.add('on'); });
  };
  el.addEventListener('mouseover', (e) => { const n = e.target.closest('.st-node'); if (n) mark(n); });
  el.addEventListener('mouseout', (e) => { if (!e.relatedTarget?.closest?.('.st-node')) mark(null); });
  el.addEventListener('focusin', (e) => { const n = e.target.closest('.st-node'); if (n) mark(n); });
  el.addEventListener('focusout', () => mark(null));
})();
