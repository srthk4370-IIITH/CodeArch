/* ---------- Links: one file, every file that uses it and every file it uses ---------- */
// Hooks into app.js by wrapping graphElements, renderGraph, renderDetails, renderLegend,
// renderCrumbs, select, go and fileBrief. Every top-level name here starts with lk.
const lkMax = 14;
const lkOpen = new Set();
let lkHold = false, lkTimer = 0;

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

function lkElements() {
  const G = S.G, c = lkCenter(), els = [];
  S.lkAt = c;
  const { inn, out } = lkRel(c);
  // A few over the limit still show one by one: a group of one or two files says less than the files.
  const cut = (l) => l.slice(0, l.length <= lkMax + 4 ? l.length : lkMax);
  const heads = { in: cut(inn), out: cut(out) };
  const shown = new Set([c]);
  for (const e of heads.in) shown.add(e.from);
  for (const e of heads.out) shown.add(e.to);
  const rest = { in: inn.slice(heads.in.length).filter((e) => !shown.has(e.from)), out: out.slice(heads.out.length).filter((e) => !shown.has(e.to)) };
  const groups = { in: lkGroups(rest.in, 'from'), out: lkGroups(rest.out, 'to') };
  const wordy = shown.size + groups.in.length + groups.out.length <= lkMax + 1;
  const node = (p, role) => {
    const f = G.files[p], col = modColor(f.module), sev = severity(f), name = base(p);
    const sub = wordy ? shortLine(sumOf(f), 62) : '';
    const label = sub ? `${name}\n${sub}` : name;
    return { data: { id: p, label, color: role === 'c' ? css('--text') : sev ? sevColor(sev) : col, bg: col, bga: role === 'c' ? 0.24 : 0.12, w: wordy ? 230 : labelW(name, 7.4) + 14, h: wordy ? 34 + Math.ceil(Math.max(1, sub.length) / 33) * 15 : 38, ri: readFrac([p]) }, classes: `lkn ${role === 'c' ? 'lkc' : ''} ${wordy ? 'lkwordy' : ''}` };
  };
  els.push(node(c, 'c'));
  for (const p of shown) if (p !== c) els.push(node(p, 'o'));
  const ask = [], seen = new Set();
  const edge = (e) => {
    const id = e.from + '>' + e.to; if (seen.has(id)) return; seen.add(id);
    const known = !!G.linkNotes?.[id]; if (!known) ask.push('link:' + id);
    els.push({ data: { id, source: e.from, target: e.to, color: modColor(G.files[e.from].module), label: lkNames(e) }, classes: `lke ${e.to === c ? 'lkin' : 'lkout'} ${known || !localLive() ? '' : 'unread'}` });
  };
  heads.in.forEach(edge); heads.out.forEach(edge);
  // A file that is on both sides keeps one box; the arrow back to it still shows.
  for (const e of out) if (shown.has(e.to)) edge(e);
  for (const e of inn) if (shown.has(e.from)) edge(e);
  for (const side of ['in', 'out']) for (const g of groups[side]) {
    const id = `lkG:${side}:${g.key}`, col = g.key === '*' ? css('--text2') : modColor(+g.key);
    els.push({ data: { id, label: `${g.n} more in ${g.name}`, color: col, bg: col, bga: 0.06, w: 190, h: 40, mod: g.key }, classes: 'lkn lkg' });
    const sid = side === 'in' ? id : c, tid = side === 'in' ? c : id;
    els.push({ data: { id: sid + '>' + tid, source: sid, target: tid, color: col, label: '' }, classes: `lke ${side === 'in' ? 'lkin' : 'lkout'}` });
  }
  focusLocal(ask.slice(0, 24));
  const note = `${base(c)}: used by ${plural(inn.length, 'file')}, uses ${plural(out.length, 'file')}`;
  return { els, center: c, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 10, rankSep: 260 }, note: inn.length + out.length ? note : `${base(c)} has no links to other files` };
}
// The files past the cut, one group per section (the smallest sections share a last group).
function lkGroups(list, end) {
  const by = new Map();
  for (const e of list) { const m = S.G.files[e[end]].module; (by.get(m) || by.set(m, []).get(m)).push(e); }
  const sorted = [...by].sort((a, b) => b[1].length - a[1].length);
  const top = sorted.slice(0, 6).map(([m, es]) => ({ key: String(m), n: es.length, name: lkModName(m) }));
  const left = sorted.slice(6).reduce((n, [, es]) => n + es.length, 0);
  if (left) top.push({ key: '*', n: left, name: 'other sections' });
  return top;
}

const lkGE0 = graphElements;
graphElements = function () { return S.mode === 'links' ? lkElements() : lkGE0(); };

// Styles for this mode, added on top of the map's own.
function lkStyle() {
  const cy = S.cy, text2 = css('--text2'), accent = css('--accent'), ai = css('--ai');
  cy.style()
    .selector('node.lkn').style({ height: 'data(h)', 'text-wrap': 'wrap', 'text-max-width': 210, 'font-size': 12, 'line-height': 1.4, 'font-family': 'Geist Mono, monospace', 'border-width': 1.5 })
    .selector('node.lkn.lkwordy').style({ 'font-family': 'Geist, Inter, sans-serif', 'text-justification': 'left' })
    .selector('node.lkc').style({ 'border-width': 2.6, 'font-weight': 600, 'z-index': 8 })
    .selector('node.lkg').style({ 'border-style': 'dashed', 'font-family': 'Geist, Inter, sans-serif', 'font-weight': 500 })
    .selector('edge.lkin').style({ 'line-color': ai, 'target-arrow-color': ai, opacity: 0.75 })
    .selector('edge.lkout').style({ 'line-color': accent, 'target-arrow-color': accent, opacity: 0.75 })
    .selector('edge.lke').style({ 'font-size': 10, 'font-family': 'Geist Mono, monospace', color: text2, 'text-background-color': css('--bg'), 'text-background-opacity': 0.9, 'text-background-padding': 2, 'min-zoomed-font-size': 7 })
    // Names sit near the far file, where the lines are apart, not where they meet in the middle.
    .selector('edge.lkin').style({ 'source-label': 'data(label)', 'source-text-offset': 150 })
    .selector('edge.lkout').style({ 'target-label': 'data(label)', 'target-text-offset': 150 })
    .update();
  cy.fit(undefined, 64);
  if (cy.zoom() > 1.2) { cy.zoom(1.2); cy.center(); }
  // Click re-centres (after a beat, so a double click can open the file instead).
  cy.removeListener('tap', 'node'); cy.removeListener('dbltap', 'node');
  cy.on('tap', 'node', (e) => {
    const n = e.target, id = n.id();
    if (n.hasClass('lkg')) { if (n.data('mod') !== '*') showModule(+n.data('mod')); return; }
    lkHold = true; try { select(id); } finally { lkHold = false; }
    clearTimeout(lkTimer);
    if (id !== graphElements.last?.center) lkTimer = setTimeout(() => { if (S.mode === 'links' && S.view === 'map') renderGraph(); }, 260);
  });
  cy.on('dbltap', 'node', (e) => {
    const n = e.target; clearTimeout(lkTimer);
    if (n.hasClass('lkg')) { if (n.data('mod') !== '*') openModule(+n.data('mod')); return; }
    openFile(n.id());
  });
  cy.on('mouseover', 'node.lkg', (e) => { const ev = e.originalEvent; showTip(ev.clientX, ev.clientY, e.target.data('label'), 'Files in this section that are linked to this one', 'Click to see the section, double click to open it'); });
}
const lkRG0 = renderGraph;
let lkLast = null;
renderGraph = function () {
  lkRG0(); if (S.mode === 'links' && S.cy) lkStyle();
  // The panel follows the mode: the link list in Links, the usual details elsewhere.
  if ((S.mode === 'links') !== (lkLast === 'links') || S.mode === 'links') renderDetails();
  lkLast = S.mode;
};

const lkRL0 = renderLegend;
renderLegend = function () {
  if (S.mode !== 'links') return lkRL0();
  const line = (c, dash) => `<i style="height:0;border-top:2px ${dash ? 'dashed' : 'solid'} ${c};border-radius:0"></i>`;
  $('#legend').innerHTML = `<span>${line(css('--ai'))}Files that use it, on the left</span><span>${line(css('--accent'))}Files it uses, on the right</span><span>Text on a line: what is imported</span><span>${line('#8b93a2', true)}Dashed: not explained yet</span><span>Click a file to centre on it, double click to read it</span>`;
};
const lkRC0 = renderCrumbs;
renderCrumbs = function () {
  lkRC0();
  const el = $('#mapCrumbs'); if (!el || !S.G || S.mode !== 'links') return;
  const c = graphElements.last?.center || lkCenter();
  el.innerHTML = `<button class="cur">Links</button><span class="sep">›</span><button class="cur mono">${esc(base(c))}</button>`;
};

// Picking another file moves the centre.
const lkSel0 = select;
select = function (...a) {
  lkSel0(...a);
  if (S.mode === 'links' && S.view === 'map' && S.cy && !lkHold && graphElements.last?.center !== lkCenter()) renderGraph();
};
const lkGo0 = go;
go = function (view) {
  lkGo0(view);
  if (view === 'map' && S.mode === 'links' && S.cy && graphElements.last?.center !== lkCenter()) renderGraph();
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
// A line stops being dashed once the local model has explained it.
const lkAU0 = applyUpdates;
applyUpdates = function (list) {
  const r = lkAU0(list);
  if ((list || []).some((u) => u.kind === 'link') && S.mode === 'links' && S.view === 'map' && S.cy) S.cy.edges().forEach((e) => { if (S.G.linkNotes?.[e.id()]) e.removeClass('unread'); });
  return r;
};
