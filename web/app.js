/* CodeArch explorer. Read only. Vanilla JS + Cytoscape.
   Colour meaning (kept consistent everywhere): layer ramp teal->indigo = foundation->entry,
   red = problem, amber = attention, green = healthy/tested, blue = selection, violet = AI. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = (p) => p.split('/').pop();
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const S = {
  G: null, status: {}, gh: null, knowledge: '', view: 'overview', pane: 'files', insp: 'details',
  sel: null, fnSel: null, modSel: null, trace: null, traceInfo: null, mode: 'files', showTypes: false, showAll: false,
  open: new Set(), tabs: [], activeTab: null, fileCache: new Map(), callersOf: new Map(), chat: [], busy: false, readme: '',
};

/* ---------- colour ---------- */
// Layer ramp is relative: 0 = foundation, max = entry/orchestration.
const layerColor = (l) => { const max = Math.max(1, (S.G?.stats.layers || 1) - 1); return css(`--l${Math.round((l / max) * 4)}`); };
const MODULE_COLORS = ['#6aa0ff', '#3ec7a6', '#f0a35e', '#c48cf0', '#4cc0dd', '#ee86ad', '#e3c25a', '#9aa9c4', '#8ccf6e', '#ff8f73', '#7f8cff', '#56d0c0'];
const modColor = (id) => MODULE_COLORS[id % MODULE_COLORS.length];
function severity(f) {
  if (!S._sev) {
    const F = S.G.findings;
    S._sev = {};
    for (const c of F.cycles) for (const p of c) S._sev[p] = 'bad';
    for (const b of F.broken) S._sev[b.file] = 'bad';
    for (const x of F.hotspots || []) S._sev[x.file] ||= 'warn';
    for (const p of F.untested) S._sev[p] ||= 'warn';
  }
  return S._sev[f.path];
}
const sevColor = (s) => (s === 'bad' ? css('--bad') : s === 'warn' ? css('--warn') : 'transparent');
const cxClass = (c) => (c >= 20 ? 'bad' : c >= 10 ? 'warn' : '');

/* ---------- boot ---------- */
const STEPS = [['fetch', 'Fetching the repository'], ['scan', 'Finding source files'], ['parse', 'Parsing code'], ['resolve', 'Resolving imports'], ['functions', 'Linking function calls'], ['graph', 'Building the dependency graph'], ['findings', 'Finding modules and issues']];
function paintLoading(phase) {
  const i = STEPS.findIndex(([k]) => k === (/^(locating|cloning|updating)$/.test(phase) ? 'fetch' : phase));
  $('#loadSteps').innerHTML = STEPS.map(([, label], j) => `<li class="${j < i || phase === 'ready' ? 'done' : j === i ? 'now' : ''}">${label}</li>`).join('');
}
async function boot() {
  if (new URLSearchParams(location.search).has('home')) return showHome();
  paintLoading('starting');
  for (;;) {
    try {
      S.status = await (await fetch('/api/status')).json();
      if (S.status.phase === 'home') return showHome(S.status.openError);
      if (S.status.phase === 'error') { $('#loadTitle').textContent = 'Analysis failed'; $('#loadError').textContent = S.status.error; $('#loadError').classList.remove('hidden'); return; }
      paintLoading(S.status.phase);
      if (S.status.phase === 'ready') break;
    } catch { $('#loadTitle').textContent = 'Waiting for the server'; }
    await new Promise((r) => setTimeout(r, 300));
  }
  S.G = await (await fetch('/api/graph')).json();
  S.knowledge = (await (await fetch('/api/knowledge')).json()).text || '';
  for (const e of S.G.fnEdges) { if (!S.callersOf.has(e.to)) S.callersOf.set(e.to, []); S.callersOf.get(e.to).push(e.from); }
  for (const p of Object.keys(S.G.files)) { const d = p.split('/'); const depth = S.G.stats.logic <= 60 ? d.length - 1 : 1; for (let i = 1; i <= depth; i++) S.open.add(d.slice(0, i).join('/')); }
  if (S.G.stats.logic > 40 && S.G.modules.length > 2) S.mode = 'modules';
  document.title = `${S.G.root} · CodeArch`;
  $('#repoName').textContent = S.G.root;
  renderLangs(); renderStatus(); renderTree(); renderModulesList(); renderInsights(); renderOverview(); renderDetails(); setupChat();
  $('#loading').remove();
  applyHash();
  loadReadme();
  loadGithub();
}

const LANG_NAMES = { ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', py: 'Python', pyi: 'Python', go: 'Go', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', scala: 'Scala', cs: 'C#', rs: 'Rust', c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', rb: 'Ruby', php: 'PHP', swift: 'Swift', zig: 'Zig', lua: 'Lua', dart: 'Dart' };
function languages() {
  const by = {};
  for (const f of Object.values(S.G.files)) { const l = LANG_NAMES[f.path.split('.').pop()] || 'Other'; by[l] = (by[l] || 0) + f.loc; }
  const total = Object.values(by).reduce((a, b) => a + b, 0) || 1;
  return Object.entries(by).sort((a, b) => b[1] - a[1]).map(([name, loc]) => ({ name, share: loc / total }));
}
function renderLangs() {
  $('#langChips').innerHTML = languages().slice(0, 3).map((l) => `<span class="lang-chip">${esc(l.name)}</span>`).join('');
}
function renderStatus() {
  const st = S.G.stats;
  $('#statusText').textContent = 'Ready';
  $('#statusStats').textContent = `${st.logic} source files · ${st.functions.toLocaleString()} functions · ${st.loc.toLocaleString()} lines`;
  $('#statusAi').innerHTML = S.status.ai ? `<span class="dot-s" style="background:${css('--ai')}"></span>AI ${esc(S.status.model)}` : '<span class="dot-s" style="background:var(--line2)"></span>AI off';
  $('#statusGh').innerHTML = S.status.github ? `<span class="dot-s" style="background:${S.status.githubAuth ? css('--good') : css('--warn')}"></span>GitHub${S.status.githubAuth ? '' : ' (no token)'}` : '';
}

/* ---------- home: recent repos, open by URL or path ---------- */
function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 60) return min < 2 ? 'just now' : `${min} min ago`;
  if (min < 1440) return plural(Math.round(min / 60), 'hour') + ' ago';
  return plural(Math.round(min / 1440), 'day') + ' ago';
}
async function showHome(error) {
  $('#loading').classList.add('hidden');
  $('#home').classList.remove('hidden');
  const err = $('#homeError');
  err.textContent = error || ''; err.classList.toggle('hidden', !error);
  const recent = await (await fetch('/api/recent')).json();
  $('#homeRecent').innerHTML = recent.length ? `<h2>Recent</h2><div class="card">${recent.map((r) => `<div class="row" data-target="${esc(r.url || r.root)}"><span class="r-dot" style="background:var(--accent)"></span><div class="r-main"><div class="r-title">${esc(r.name)}</div><div class="r-sub">${esc(r.url || r.root)}</div></div><span class="r-num">${ago(r.opened)}</span></div>`).join('')}</div>` : '';
  $('#homeInput').focus();
}
async function openTarget(target) {
  const res = await fetch('/api/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target }) });
  if (!res.ok) return showHome((await res.json().catch(() => ({}))).error || 'Could not open that.');
  location.href = '/'; // fresh page: loading screen, then the repo (or home with the error)
}
$('#homeForm').addEventListener('submit', (e) => { e.preventDefault(); const t = $('#homeInput').value.trim(); if (t) openTarget(t); });
$('#homeRecent').addEventListener('click', (e) => { const r = e.target.closest('[data-target]'); if (r) openTarget(r.dataset.target); });
$('#homeBtn').addEventListener('click', () => { location.href = '/?home=1'; });

/* ---------- views & panes ---------- */
function go(view) {
  S.view = view;
  $$('#viewNav button').forEach((b) => b.classList.toggle('on', b.dataset.go === view));
  $$('#main .view').forEach((v) => v.classList.toggle('on', v.id === view));
  if (view === 'map') { if (!S.cy) renderGraph(); else { S.cy.resize(); highlightGraph(); } }
  if (view === 'code') renderCodeView();
}
$('#viewNav').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.go); });
function showPane(pane) {
  S.pane = pane;
  $$('#sideTabs button').forEach((b) => b.classList.toggle('on', b.dataset.pane === pane));
  $$('#side .pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === pane));
  if (pane === 'changes') renderChanges();
  if (pane === 'issues') renderIssues();
}
$('#sideTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showPane(b.dataset.pane); });
function showInsp(which) {
  S.insp = which;
  $$('.insp-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.insp === which));
  $$('.insp-pane').forEach((p) => p.classList.toggle('on', p.id === which));
  if (which === 'ask' && S.status.ai) $('#chatInput').focus();
}
$('.insp-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showInsp(b.dataset.insp); });

/* ---------- file tree ---------- */
function buildTree(paths) {
  const root = { children: new Map() };
  for (const p of paths) {
    let node = root; const parts = p.split('/');
    parts.forEach((part, i) => {
      const key = parts.slice(0, i + 1).join('/');
      if (!node.children.has(part)) node.children.set(part, { name: part, path: key, file: i === parts.length - 1, children: new Map() });
      node = node.children.get(part);
    });
  }
  return root;
}
const skippedKind = () => S._sk || (S._sk = Object.fromEntries(S.G.skipped.map((s) => [s.path, s.kind])));
function renderTree() {
  const tree = buildTree(S.showAll ? S.G.tree : Object.keys(S.G.files));
  const count = (n) => (n.file ? (S.G.files[n.path] ? 1 : 0) : [...n.children.values()].reduce((s, c) => s + count(c), 0));
  const hits = S.trace ? new Set(S.trace.files) : null;
  const out = [];
  const walk = (node, depth) => {
    const kids = [...node.children.values()].sort((a, b) => (a.file - b.file) || a.name.localeCompare(b.name));
    for (const c of kids) {
      const pad = `padding-left:${10 + depth * 13}px`;
      if (c.file) {
        const f = S.G.files[c.path];
        const sev = f && severity(f);
        out.push(`<div class="node ${f ? '' : 'dim'} ${S.sel === c.path ? 'sel' : ''} ${hits?.has(c.path) ? 'hit' : ''}" style="${pad}" data-path="${esc(c.path)}"><span class="chev"></span>${f ? `<span class="dot" style="background:${layerColor(f.layer)}"></span>` : ''}<span class="name">${esc(c.name)}</span>${sev ? `<span class="flag" style="background:${sevColor(sev)}"></span>` : ''}<span class="badge">${f ? '' : esc(skippedKind()[c.path] || '')}</span></div>`);
      } else {
        const n = count(c);
        const open = S.open.has(c.path);
        out.push(`<div class="node ${n ? '' : 'dim'}" style="${pad}" data-dir="${esc(c.path)}"><span class="chev ${open ? 'open' : ''}">▶</span><span class="name">${esc(c.name)}</span><span class="badge">${n || ''}</span></div>`);
        if (open) walk(c, depth + 1);
      }
    }
  };
  walk(tree, 0);
  $('#tree').innerHTML = out.join('') || '<div class="empty">No source files</div>';
}
$('#tree').addEventListener('click', (e) => {
  const n = e.target.closest('.node'); if (!n) return;
  if (n.dataset.dir) { S.open.has(n.dataset.dir) ? S.open.delete(n.dataset.dir) : S.open.add(n.dataset.dir); renderTree(); return; }
  S.G.files[n.dataset.path] ? select(n.dataset.path) : openFile(n.dataset.path);
});
$('#tree').addEventListener('dblclick', (e) => { const n = e.target.closest('.node[data-path]'); if (n) openFile(n.dataset.path); });
$('#showAll').addEventListener('change', (e) => { S.showAll = e.target.checked; renderTree(); });
function revealInTree(p) {
  const parts = p.split('/');
  for (let i = 1; i < parts.length; i++) S.open.add(parts.slice(0, i).join('/'));
  renderTree();
  $(`#tree .node[data-path="${CSS.escape(p)}"]`)?.scrollIntoView({ block: 'nearest' });
}

/* ---------- modules list ---------- */
function moduleNotes() {
  // First sentence of each "### module" section in the AI explanation, when present.
  if (S._notes && S._notesFor === S.knowledge) return S._notes;
  S._notes = {}; S._notesFor = S.knowledge;
  const re = /^###\s+(.+)\n+([\s\S]*?)(?=\n###\s|\n##\s|$)/gm;
  let m;
  while ((m = re.exec(S.knowledge))) {
    const text = m[2].replace(/^[-*]\s+/gm, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    S._notes[m[1].trim()] = (text.match(/^.*?[.!?](\s|$)/) || [text])[0].slice(0, 180);
  }
  return S._notes;
}
const moduleBlurb = (m) => moduleNotes()[m.name] || m.files.slice().sort((a, b) => (b === m.hub) - (a === m.hub) || S.G.files[b].impact - S.G.files[a].impact).slice(0, 3).map(base).join(', ');
function renderModulesList() {
  $('#modulesList').innerHTML = `<div class="list">${S.G.modules.map((m) => `<div class="row" data-module="${m.id}"><span class="r-dot" style="background:${modColor(m.id)};border-radius:3px"></span><div class="r-main"><div class="r-title">${esc(m.name)}</div><div class="r-sub">${esc(m.dir || 'root')}</div></div><span class="r-num">${m.files.length}</span></div>`).join('')}</div>`;
}
$('#modulesList').addEventListener('click', (e) => { const r = e.target.closest('[data-module]'); if (r) showModule(+r.dataset.module, true); });

/* ---------- insights ---------- */
function fileLink(p, meta = '') {
  const f = S.G.files[p];
  return `<div class="d-link" data-sel="${esc(p)}">${f ? `<span class="r-dot" style="background:${layerColor(f.layer)}"></span>` : ''}<span class="t">${esc(p)}</span>${meta ? `<span class="m">${esc(meta)}</span>` : ''}</div>`;
}
function insightGroups() {
  const F = S.G.findings;
  return [
    { key: 'broken', title: 'Broken imports', sev: 'bad', items: F.broken, row: (x) => `<div class="d-link" data-open="${esc(x.file)}" data-line="${x.line}"><span class="t">${esc(x.file)}:${x.line}</span><span class="m">${esc(x.spec)}</span></div>` },
    { key: 'cycles', title: 'Dependency cycles', sev: 'bad', items: F.cycles, row: (c) => `<div class="d-link" data-sel="${esc(c[0])}"><span class="t">${c.map(base).map(esc).join(' → ')}</span></div>` },
    { key: 'hotspots', title: 'Hotspots', sev: 'warn', items: F.hotspots || [], row: (x) => fileLink(x.file, `cx ${x.complexity} · ${x.impact} affected${x.commits != null ? ` · ${x.commits} commits` : ''}`) },
    { key: 'complex', title: 'Complex functions', sev: 'warn', items: F.complexFunctions || [], row: (x) => `<div class="d-link" data-goto="${esc(x.file + '#' + x.name)}"><span class="t">${esc(x.name)}</span><span class="m">${x.complexity} · ${esc(base(x.file))}</span></div>` },
    { key: 'untested', title: 'Untested hubs', sev: 'warn', items: F.untested, row: (p) => fileLink(p, `${S.G.files[p].impact} affected`) },
    { key: 'misplaced', title: 'Misplaced files', sev: 'warn', items: F.misplaced || [], row: (x) => fileLink(x.file, `fits ${x.module}`) },
    { key: 'dead', title: 'Possibly dead functions', sev: 'warn', items: F.deadFunctions, row: (x) => `<div class="d-link" data-goto="${esc(x.file + '#' + x.name)}"><span class="t">${esc(x.name)}</span><span class="m">${esc(base(x.file))}:${x.line}</span></div>` },
    { key: 'unused', title: 'Unused exports', sev: 'warn', items: F.unusedExports, row: (x) => fileLink(x.file, x.names.join(', ')) },
    { key: 'reading', title: 'Reading path', sev: '', items: S.G.readingOrder, row: (p) => fileLink(p, `layer ${S.G.files[p].layer}`) },
    { key: 'hubs', title: 'Most depended on', sev: '', items: F.hubs, row: (x) => fileLink(x.file, `${x.impact} affected`) },
    { key: 'incidental', title: 'Placement only couplings', sev: '', items: F.incidental, row: (x) => `<div class="d-link" data-sel="${esc(x.from)}"><span class="t">${esc(base(x.from))} → ${esc(base(x.to))}</span><span class="m">${esc(x.calls.join(', '))}</span></div>` },
    { key: 'orphans', title: 'Orphan files', sev: '', items: F.orphans, row: (p) => fileLink(p) },
    { key: 'starter', title: 'Good first files', sev: 'good', items: F.starter, row: (p) => fileLink(p, `${S.G.files[p].loc} lines`) },
  ];
}
function renderInsights(openKey) {
  const sevBg = (g) => (!g.items.length ? css('--line2') : g.sev === 'bad' ? css('--bad') : g.sev === 'warn' ? css('--warn') : g.sev === 'good' ? css('--good') : css('--line2'));
  $('#insights').innerHTML = `<div class="list">${insightGroups().map((g) => {
    const open = openKey ? g.key === openKey : g.items.length && g.sev && g.items.length < 12;
    return `<div class="grp" data-key="${g.key}"><div class="grp-h"><span class="sev" style="background:${sevBg(g)}"></span>${g.title}<span class="n">${g.items.length}</span></div><div class="grp-b ${open && g.items.length ? '' : 'hidden'}"><div class="d-list">${g.items.slice(0, g.key === 'reading' ? 500 : 80).map(g.row).join('')}</div></div></div>`;
  }).join('')}</div>`;
  if (openKey) $(`#insights .grp[data-key="${openKey}"]`)?.scrollIntoView({ block: 'start' });
}
function sideListClick(e) {
  const hd = e.target.closest('.grp-h'); if (hd) { hd.nextElementSibling.classList.toggle('hidden'); return; }
  linkClick(e);
}
$('#insights').addEventListener('click', sideListClick);

// Shared click handling for links rendered anywhere.
function linkClick(e) {
  const t = e.target.closest('[data-sel],[data-open],[data-goto],[data-module],[data-doc],[data-issue]');
  if (!t) return false;
  if (t.dataset.sel) { S.G.files[t.dataset.sel] ? select(t.dataset.sel) : openFile(t.dataset.sel); }
  else if (t.dataset.open) openFile(t.dataset.open, t.dataset.line ? +t.dataset.line : undefined);
  else if (t.dataset.goto) { const [p, n] = t.dataset.goto.split('#'); gotoFn(p, n); }
  else if (t.dataset.module) showModule(+t.dataset.module, true);
  else if (t.dataset.doc) openDoc(t.dataset.doc);
  else if (t.dataset.issue) showIssue(+t.dataset.issue);
  return true;
}

/* ---------- overview ---------- */
function renderOverview() {
  const G = S.G, F = G.findings, st = G.stats;
  const langs = languages();
  const tested = Object.values(G.files).filter((f) => f.tests.length).length;
  const testShare = Math.round((tested / Math.max(1, st.logic)) * 100);
  const desc = S.gh?.meta?.description || firstParagraph(knowledgeSection('What it is')) || firstParagraph(S.readme) || `${plural(st.logic, 'source file')} organised into ${plural(G.modules.length, 'module')} across ${plural(st.layers, 'dependency layer')}.`;
  const entries = Object.values(G.files).filter((f) => f.entry).sort((a, b) => b.deps.length - a.deps.length).slice(0, 4);
  const goodIssues = (S.gh?.issues || []).filter((i) => i.good && !i.assigned).slice(0, 4);
  const docs = (G.docs || []).slice(0, 8);
  const langColors = [css('--l2'), css('--l0'), css('--l4'), css('--warn'), css('--text3')];
  const stat = (key, n, label, cls) => `<div class="stat ${cls}" data-insight="${key}"><b>${n}</b><span>${label}</span></div>`;
  $('#overview').innerHTML = `<div class="ov">
    <div class="ov-hero">
      <h1>${esc(G.root)}</h1>
      <p id="ovDesc">${esc(desc)}</p>
      <div class="ov-meta">
        <span class="langbar">${langs.map((l, i) => `<i style="width:${(l.share * 100).toFixed(1)}%;background:${langColors[i] || langColors[4]}"></i>`).join('')}</span>
        <span>${langs.filter((l) => l.share >= 0.01).slice(0, 3).map((l) => `${esc(l.name)} ${Math.round(l.share * 100)}%`).join(' · ')}</span>
        <span><b>${st.logic}</b> files</span><span><b>${st.functions.toLocaleString()}</b> functions</span><span><b>${st.loc.toLocaleString()}</b> lines</span>
        ${S.gh?.meta ? `<span>★ <b>${S.gh.meta.stars.toLocaleString()}</b></span><a href="${esc(S.gh.meta.url)}" target="_blank" rel="noopener">${esc(S.gh.repo)}</a>` : ''}
      </div>
      <div class="ov-actions">
        <button class="btn primary" data-act="open-map"><svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="10" cy="18" r="2.5"/><path d="M8 7l8 1M7.5 8.5l2 7M16.5 10l-5 6"/></svg>Open the map</button>
        ${S.knowledge ? `<button class="btn ai" data-act="read-explain"><svg viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5z"/><path d="M9 10h6M9 14h6"/></svg>Read the explanation</button>`
          : S.status.ai ? `<button class="btn ai" data-act="explain"><svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/></svg>Explain with AI</button>` : ''}
        <button class="btn" data-act="read-overview">Structural overview</button>
      </div>
    </div>

    <div class="sec"><div class="sec-h"><h2>Health</h2></div><div class="health">
      ${stat('cycles', F.cycles.length, 'dependency cycles', F.cycles.length ? 'bad' : 'good')}
      ${stat('broken', F.broken.length, 'broken imports', F.broken.length ? 'bad' : 'good')}
      ${stat('hotspots', (F.hotspots || []).length, 'hotspots', (F.hotspots || []).length ? 'warn' : 'good')}
      ${stat('untested', F.untested.length, 'untested hubs', F.untested.length ? 'warn' : 'good')}
      ${stat('untested', `${testShare}%`, 'files with tests', testShare >= 50 ? 'good' : testShare >= 20 ? 'warn' : 'bad')}
    </div></div>

    <div class="sec"><div class="sec-h"><h2>Modules</h2><span class="link" data-act="map-modules">View on map</span></div><div class="mods">
      ${G.modules.filter((m) => m.files.length > 1 || G.modules.length < 8).slice(0, 12).map((m) => `<div class="mod" data-module="${m.id}" style="--mc:${modColor(m.id)}">
        <div class="mod-h"><i></i><span>${esc(m.name)}</span></div>
        <p>${esc(moduleBlurb(m))}</p>
        <div class="mod-f"><span>${plural(m.files.length, 'file')}</span><span class="cohesion" title="Cohesion ${Math.round(m.cohesion * 100)}%"><i style="width:${Math.round(m.cohesion * 100)}%"></i></span></div>
      </div>`).join('')}
    </div></div>

    <div class="sec cols">
      <div class="card"><div class="card-h">Start here<span class="link" data-insight="reading" style="margin-left:auto;text-transform:none;letter-spacing:0;color:var(--accent);cursor:pointer;font-weight:500">Full reading path</span></div>
        ${entries.map((f) => `<div class="row" data-sel="${esc(f.path)}"><span class="r-dot" style="background:${layerColor(f.layer)}"></span><div class="r-main"><div class="r-title">${esc(base(f.path))}</div><div class="r-sub">Entry point · ${esc(dirOf(f.path) || 'root')}</div></div></div>`).join('')}
        ${G.readingOrder.slice(0, 4).map((p) => `<div class="row" data-sel="${esc(p)}"><span class="r-dot" style="background:${layerColor(G.files[p].layer)}"></span><div class="r-main"><div class="r-title">${esc(base(p))}</div><div class="r-sub">Foundation · used by ${plural(G.files[p].dependents.length, 'file')}</div></div></div>`).join('')}
      </div>
      <div class="card"><div class="card-h">${goodIssues.length ? 'Good first issues' : 'Good first files'}</div>
        ${goodIssues.length ? goodIssues.map((i) => `<div class="row" data-issue="${i.number}"><span class="r-dot" style="background:${css('--good')}"></span><div class="r-main"><div class="r-title">${esc(i.title)}</div><div class="r-sub">#${i.number}${i.files.length ? ` · ${esc(i.files.map(base).join(', '))}` : ''}</div></div></div>`).join('')
          : F.starter.slice(0, 6).map((p) => `<div class="row" data-sel="${esc(p)}"><span class="r-dot" style="background:${css('--good')}"></span><div class="r-main"><div class="r-title">${esc(base(p))}</div><div class="r-sub">${G.files[p].loc} lines · low impact</div></div></div>`).join('') || '<div class="empty">None found</div>'}
      </div>
    </div>

    ${docs.length ? `<div class="sec"><div class="sec-h"><h2>Project docs</h2></div><div class="card">
      ${docs.map((d) => `<div class="row" data-doc="${esc(d.path)}"><svg viewBox="0 0 24 24" class="ico" style="color:var(--text3)"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/></svg><div class="r-main"><div class="r-title">${esc(d.title)}</div><div class="r-sub">${esc(d.path)}</div></div></div>`).join('')}
    </div></div>` : ''}
  </div>`;
}
$('#overview').addEventListener('click', (e) => {
  const st = e.target.closest('[data-insight]'); if (st) { showPane('insights'); renderInsights(st.dataset.insight); return; }
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act;
    if (act === 'open-map') go('map');
    if (act === 'map-modules') { setMode('modules'); go('map'); }
    if (act === 'read-explain' || act === 'read-overview') openExplain();
    if (act === 'explain') { openExplain(); generateKnowledge(); }
    return;
  }
  linkClick(e);
});
function knowledgeSection(title) {
  const m = S.knowledge.match(new RegExp(`^##\\s+${title}[^\\n]*\\n+([\\s\\S]*?)(?=\\n##\\s|$)`, 'm'));
  return m ? m[1] : '';
}
function firstParagraph(text) {
  if (!text) return '';
  for (const block of text.split(/\n\s*\n/)) {
    const t = block.trim();
    if (!t || /^(#|!\[|\[!\[|<|```|\||-{3,}|={3,})/.test(t)) continue;
    const plain = t.replace(/\[([^\]]+)\](\([^)]+\)|\[[^\]]*\])?/g, '$1').replace(/[*_`>]/g, '').replace(/\s+/g, ' ').trim();
    if (plain.length > 30) return plain.length > 320 ? plain.slice(0, 317).replace(/\s\S*$/, '') + '...' : plain;
  }
  return '';
}
async function loadReadme() {
  const d = (S.G.docs || []).find((x) => x.priority >= 100);
  if (!d) return;
  S.readme = (await (await fetch('/api/file?path=' + encodeURIComponent(d.path))).json()).text || '';
  if (!S.gh?.meta?.description && !knowledgeSection('What it is')) { const p = firstParagraph(S.readme); if (p && $('#ovDesc')) $('#ovDesc').textContent = p; }
}
async function loadGithub() {
  if (!S.status.github) return;
  try { S.gh = await (await fetch('/api/github')).json(); } catch { return; }
  if (!S.gh.github) return;
  $('#issuesTab').classList.remove('hidden');
  renderOverview();
  if (S.pane === 'issues') renderIssues();
}

/* ---------- selection & details ---------- */
function select(path, { fn = null } = {}) {
  S.sel = path; S.fnSel = fn; S.modSel = null; S.traceInfo = null;
  setHash(fn ? { f: path, fn } : { f: path });
  $$('#tree .node.sel').forEach((n) => n.classList.remove('sel'));
  $(`#tree .node[data-path="${CSS.escape(path)}"]`)?.classList.add('sel');
  showInsp('details');
  renderDetails();
  if (S.mode === 'functions' && S.cy) renderGraph(); else highlightGraph();
  updateFocus();
}
function renderDetails() {
  const d = $('#details');
  const G = S.G;
  if (S.modSel != null) return renderModuleDetails(G.modules[S.modSel]);
  if (S.traceInfo && !S.sel) return renderTraceDetails();
  if (!S.sel) {
    const ext = Object.entries(G.externals).sort((a, b) => b[1].length - a[1].length).slice(0, 12);
    d.innerHTML = `<div class="d-kicker">Repository</div><div class="d-title">${esc(G.root)}</div>
      <div class="d-sub">${plural(G.stats.logic, 'source file')}, ${plural(G.modules.length, 'module')}, ${plural(G.stats.layers, 'layer')}. ${Object.entries(G.stats.skipped).map(([k, v]) => `${v} ${k}`).join(', ')} set aside.</div>
      <div class="d-sec">Most depended on</div><div class="d-list">${G.findings.hubs.slice(0, 6).map((x) => fileLink(x.file, `${x.impact}`)).join('')}</div>
      ${ext.length ? `<div class="d-sec">Packages</div><div class="chips">${ext.map(([k, v]) => `<span class="pill">${esc(k)} <span class="muted">${v.length}</span></span>`).join('')}</div>` : ''}`;
    return;
  }
  const f = G.files[S.sel];
  if (S.fnSel) return renderFnDetails(f, f.functions.find((x) => x.name === S.fnSel));
  const mod = G.modules[f.module];
  const cyc = G.findings.cycles.find((c) => c.includes(f.path));
  const broken = G.findings.broken.filter((b) => b.file === f.path);
  const chips = [`<span class="pill" style="color:${layerColor(f.layer)}">layer ${f.layer}</span>`, `<span class="pill">${esc(f.role)}</span>`];
  if (mod) chips.push(`<span class="pill link" data-module="${mod.id}"><i style="width:7px;height:7px;border-radius:2px;background:${modColor(mod.id)}"></i>${esc(mod.name)}</span>`);
  if (f.entry) chips.push('<span class="pill blue">entry point</span>');
  if (cyc) chips.push(`<span class="pill bad">cycle of ${cyc.length}</span>`);
  if (broken.length) chips.push(`<span class="pill bad">${plural(broken.length, 'broken import')}</span>`);
  if (f.tests.length) chips.push(`<span class="pill good">${plural(f.tests.length, 'test')}</span>`);
  else if (f.impact >= 3) chips.push('<span class="pill warn">untested hub</span>');
  if (f.unusedExports.length) chips.push(`<span class="pill warn">${plural(f.unusedExports.length, 'unused export')}</span>`);
  const pkgs = [...new Set(f.imports.filter((i) => !i.target && !i.spec.startsWith('.')).map((i) => i.spec))];
  const fnList = [...new Map(f.functions.map((fn) => [fn.name, fn])).values()]; // @overload repeats a name
  const fnDot = (c) => (cxClass(c) ? sevColor(cxClass(c)) : css('--line2'));
  d.innerHTML = `<div class="d-kicker">File</div><div class="d-title mono">${esc(f.path)}</div>
    ${f.header ? `<div class="d-sub">${esc(f.header)}</div>` : ''}
    <div class="chips">${chips.join('')}</div>
    <div class="metrics"><div><b>${f.deps.length}</b><span>depends on</span></div><div><b>${f.dependents.length}</b><span>used by</span></div><div class="${f.impact >= 10 ? 'warn' : ''}"><b>${f.impact}</b><span>affected by a change</span></div></div>
    <div class="metrics"><div><b>${f.loc}</b><span>lines</span></div><div class="${cxClass(f.maxComplexity)}"><b>${f.maxComplexity || 0}</b><span>max complexity</span></div><div><b>${f.commits ?? '·'}</b><span>commits this year</span></div></div>
    <div class="d-actions"><button class="btn" data-act="open-code">Open code</button><button class="btn ai" data-act="ask-file">Ask AI</button></div>
    ${f.functions.length ? `<div class="d-sec">Functions <span>${fnList.length}</span></div><div class="d-list">${fnList.map((fn) => `<div class="d-link" data-goto="${esc(f.path + '#' + fn.name)}"><span class="r-dot" style="background:${fnDot(fn.complexity)}"></span><span class="t">${esc(fn.name)}</span><span class="m">${fn.in ? `${fn.in} caller${fn.in > 1 ? 's' : ''}` : ''}</span></div>`).join('')}</div>` : ''}
    ${broken.length ? `<div class="d-sec">Broken imports</div><div class="d-list">${broken.map((b) => `<div class="d-link" data-open="${esc(f.path)}" data-line="${b.line}"><span class="r-dot" style="background:${css('--bad')}"></span><span class="t">${esc(b.spec)}</span><span class="m">line ${b.line}</span></div>`).join('')}</div>` : ''}
    ${f.deps.length ? `<div class="d-sec">Depends on <span>${f.deps.length}</span></div><div class="d-list">${f.deps.map((p) => fileLink(p)).join('')}</div>` : ''}
    ${f.dependents.length ? `<div class="d-sec">Used by <span>${f.dependents.length}</span></div><div class="d-list">${f.dependents.map((p) => fileLink(p)).join('')}</div>` : ''}
    ${f.tests.length ? `<div class="d-sec">Tests</div><div class="d-list">${f.tests.map((p) => `<div class="d-link" data-open="${esc(p)}"><span class="r-dot" style="background:${css('--good')}"></span><span class="t">${esc(p)}</span></div>`).join('')}</div>` : ''}
    ${f.unusedExports.length ? `<div class="d-sec">Exported, never imported</div><div class="chips">${f.unusedExports.map((n) => `<span class="pill warn">${esc(n)}</span>`).join('')}</div>` : ''}
    ${pkgs.length ? `<div class="d-sec">Packages</div><div class="chips">${pkgs.slice(0, 20).map((n) => `<span class="pill">${esc(n)}</span>`).join('')}</div>` : ''}`;
}
function renderFnDetails(f, fn) {
  if (!fn) { S.fnSel = null; return renderDetails(); }
  const callers = [...new Set(S.callersOf.get(`${f.path}#${fn.name}`) || [])];
  const fnLink = (x) => { const [p, n] = x.split('#'); return `<div class="d-link" data-goto="${esc(x)}"><span class="r-dot" style="background:${layerColor(S.G.files[p].layer)}"></span><span class="t">${esc(n)}</span><span class="m">${p === f.path ? '' : esc(base(p))}</span></div>`; };
  const chips = [];
  if (fn.exported) chips.push('<span class="pill blue">exported</span>');
  if (fn.async) chips.push('<span class="pill">async</span>');
  if (fn.usesMutable.length) chips.push('<span class="pill warn">mutates module state</span>');
  else if (fn.detachable && Object.keys(f.state).length) chips.push('<span class="pill good">detachable</span>');
  $('#details').innerHTML = `<div class="d-kicker">Function</div><div class="d-title mono">${esc(fn.name)}<span class="muted">(${esc(fn.params)})</span></div>
    <div class="d-link" data-sel="${esc(f.path)}" style="margin:6px -8px 0"><span class="r-dot" style="background:${layerColor(f.layer)}"></span><span class="t">${esc(f.path)}</span><span class="m">lines ${fn.line}-${fn.end}</span></div>
    ${fn.doc ? `<div class="d-sub">${esc(fn.doc)}</div>` : ''}
    <div class="chips">${chips.join('')}</div>
    <div class="metrics"><div class="${cxClass(fn.complexity)}"><b>${fn.complexity}</b><span>complexity</span></div><div><b>${callers.length}</b><span>callers</span></div><div><b>${new Set(fn.out).size}</b><span>calls</span></div></div>
    <div class="d-actions"><button class="btn" data-act="open-fn">Open at line ${fn.line}</button><button class="btn ai" data-act="ask-file">Ask AI</button></div>
    ${fn.out.length ? `<div class="d-sec">Calls</div><div class="d-list">${[...new Set(fn.out)].map(fnLink).join('')}</div>` : ''}
    ${callers.length ? `<div class="d-sec">Called by</div><div class="d-list">${callers.map(fnLink).join('')}</div>` : ''}
    ${fn.usesState.length ? `<div class="d-sec">Module state used</div><div class="chips">${fn.usesState.map((n) => `<span class="pill ${fn.usesMutable.includes(n) ? 'warn' : ''}">${esc(n)}</span>`).join('')}</div>` : ''}`;
}
function showModule(id, focusMap = false) {
  S.modSel = id; S.sel = null; S.fnSel = null; S.trace = null; S.traceInfo = null;
  setHash({ m: id });
  showInsp('details');
  renderDetails();
  if (focusMap) { if (S.mode !== 'modules') setMode('modules'); go('map'); }
  highlightGraph();
  updateFocus();
}
function renderModuleDetails(m) {
  const usedBy = S.G.modules.filter((x) => x.deps.some((d) => d.to === m.id));
  const modLink = (x, extra) => `<div class="d-link" data-module="${x.id}"><span class="r-dot" style="background:${modColor(x.id)};border-radius:2px"></span><span class="t">${esc(x.name)}</span><span class="m">${esc(extra)}</span></div>`;
  const note = moduleNotes()[m.name];
  $('#details').innerHTML = `<div class="d-kicker"><i style="width:9px;height:9px;border-radius:3px;background:${modColor(m.id)}"></i>Module</div><div class="d-title">${esc(m.name)}</div>
    <div class="d-sub">${note ? esc(note) : `${plural(m.files.length, 'file')}, mostly in ${esc(m.dir || 'the root')}.`}</div>
    <div class="metrics"><div class="${m.cohesion < 0.3 ? 'warn' : m.cohesion > 0.6 ? 'good' : ''}"><b>${Math.round(m.cohesion * 100)}%</b><span>cohesion</span></div><div><b>${m.deps.length}</b><span>depends on</span></div><div><b>${usedBy.length}</b><span>used by</span></div></div>
    <div class="d-actions"><button class="btn" data-act="module-files">Show files on map</button><button class="btn ai" data-act="ask-module">Ask AI</button></div>
    <div class="d-sec">Files <span>${m.files.length}</span></div><div class="d-list">${m.files.slice().sort((a, b) => S.G.files[b].impact - S.G.files[a].impact).map((p) => fileLink(p, p === m.hub ? 'core' : '')).join('')}</div>
    ${m.deps.length ? `<div class="d-sec">Depends on</div><div class="d-list">${m.deps.map((d) => modLink(S.G.modules[d.to], plural(d.weight, 'import'))).join('')}</div>` : ''}
    ${usedBy.length ? `<div class="d-sec">Used by</div><div class="d-list">${usedBy.map((x) => modLink(x, '')).join('')}</div>` : ''}`;
}
function renderTraceDetails() {
  const { q, hits } = S.traceInfo;
  const core = hits.filter((x) => x.role === 'core'), support = hits.filter((x) => x.role !== 'core');
  const row = (x, color) => `<div class="d-link" data-sel="${esc(x.file)}"><span class="r-dot" style="background:${color}"></span><span class="t">${esc(x.file)}</span></div>${x.why ? `<div class="muted" style="font-size:11.5px;margin:-2px 0 4px 22px">${esc(x.why)}</div>` : ''}`;
  $('#details').innerHTML = `<div class="d-kicker">Feature</div><div class="d-title">${esc(q)}</div>
    <div class="d-sub">${plural(core.length, 'core file')}, ${support.length} supporting.</div>
    <div class="d-actions"><button class="btn ai" data-act="ask-feature">Ask AI how it works</button></div>
    <div class="d-sec">Core</div><div class="d-list">${core.map((x) => row(x, css('--warn'))).join('') || '<div class="empty">None</div>'}</div>
    ${support.length ? `<div class="d-sec">Supporting</div><div class="d-list">${support.map((x) => row(x, css('--line2'))).join('')}</div>` : ''}`;
}
$('#details').addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act;
    if (act === 'open-code') openFile(S.sel);
    if (act === 'open-fn') { const fn = S.G.files[S.sel].functions.find((x) => x.name === S.fnSel); openFile(S.sel, fn?.line); }
    if (act === 'ask-file') askAbout(S.fnSel ? `What does ${S.fnSel} in ${base(S.sel)} do, and who relies on it?` : `What is ${base(S.sel)} responsible for, and how does it fit in?`);
    if (act === 'ask-module') askAbout(`Explain the ${S.G.modules[S.modSel].name} module: what it does and how it connects to the rest.`);
    if (act === 'ask-feature') askAbout(`How does "${S.traceInfo.q}" work in this codebase? Walk through the flow.`);
    if (act === 'module-files') openModuleFiles(S.modSel);
    if (act === 'ask-issue') { const i = S.gh.issues.find((x) => x.number === S.issueSel); if (i) askAbout(`GitHub issue #${i.number}: "${i.title}". Which files would I change to fix it, and where should I start?`); }
    return;
  }
  linkClick(e);
});
function gotoFn(path, name) {
  const fn = S.G.files[path]?.functions.find((x) => x.name === name);
  select(path, { fn: name });
  openFile(path, fn?.line);
}

/* ---------- map ---------- */
function setMode(mode) {
  S.mode = mode;
  $$('#graphMode button').forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
  if (S.view === 'map' || S.cy) renderGraph();
}
$('#graphMode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
$('#typesBtn').addEventListener('click', () => { S.showTypes = !S.showTypes; $('#typesBtn').classList.toggle('on', S.showTypes); renderGraph(); });
const zoomBy = (k) => S.cy?.zoom({ level: S.cy.zoom() * k, renderedPosition: { x: S.cy.width() / 2, y: S.cy.height() / 2 } });
$('#zoomIn').addEventListener('click', () => zoomBy(1.25));
$('#zoomOut').addEventListener('click', () => zoomBy(0.8));
$('#fitBtn').addEventListener('click', () => S.cy?.fit(undefined, 40));
const groupNodeId = (p) => { const f = S.G.files[p]; return S.mode === 'modules' ? 'm' + f.module : S.mode === 'layers' ? 'c' + f.comp : p; };

function renderGraph() {
  const G = S.G;
  $$('#graphMode button').forEach((x) => x.classList.toggle('on', x.dataset.mode === S.mode));
  const els = [];
  let layout;
  const edges = G.edges.filter((e) => S.showTypes || !e.typeOnly);
  if (S.mode === 'modules') {
    const linked = new Set(G.modules.flatMap((m) => (m.deps.length ? [m.id, ...m.deps.map((d) => d.to)] : [])));
    const shown = G.modules.filter((m) => linked.has(m.id) || m.files.length > 2);
    for (const m of shown) els.push({ data: { id: 'm' + m.id, label: `${m.name}\n${plural(m.files.length, 'file')}`, color: modColor(m.id), w: Math.max(96, m.name.length * 7.2 + 34), h: 52 + Math.min(26, Math.sqrt(m.files.length) * 3) }, classes: 'module' });
    for (const m of shown) for (const d of m.deps) els.push({ data: { id: `m${m.id}>m${d.to}`, source: 'm' + m.id, target: 'm' + d.to, w: Math.min(7, 1 + Math.log2(1 + d.weight)) }, classes: 'weighted' });
    layout = { name: 'dagre', rankDir: 'LR', nodeSep: 40, rankSep: 130, animate: false };
    const hidden = G.modules.length - shown.length;
    $('#graphNote').textContent = `${plural(shown.length, 'module')}${hidden ? ` · ${hidden} standalone hidden` : ''}`;
  } else if (S.mode === 'files') {
    for (const f of Object.values(G.files)) { const sev = severity(f); els.push({ data: { id: f.path, label: base(f.path), color: layerColor(f.layer), ring: sevColor(sev), size: 14 + Math.min(26, Math.sqrt(f.impact) * 5) }, classes: [f.entry ? 'entry' : '', sev ? 'flagged' : ''].join(' ') }); }
    for (const e of edges) els.push({ data: { id: e.from + '>' + e.to, source: e.from, target: e.to }, classes: [e.cycle ? 'cycle' : '', e.typeOnly ? 'type' : ''].join(' ') });
    layout = { name: 'dagre', rankDir: 'LR', nodeSep: 12, rankSep: 90, animate: false };
    $('#graphNote').textContent = `${plural(Object.keys(G.files).length, 'file')} · ${plural(edges.length, 'import')}`;
  } else if (S.mode === 'layers') {
    for (const c of G.comps) {
      const multi = c.files.length > 1, isCycle = multi && !c.package;
      const label = c.package ? `${dirOf(c.files[0]).split('/').pop() || 'root'} (${c.files.length})` : isCycle ? `cycle (${c.files.length})` : base(c.files[0]);
      els.push({ data: { id: 'c' + c.id, label, color: isCycle ? css('--bad') : layerColor(c.layer), size: 16 + Math.min(36, c.files.length * 5), files: c.files }, classes: multi ? 'group' : '' });
    }
    const seen = new Set();
    for (const c of G.comps) for (const n of c.next) { const id = `c${c.id}>c${n}`; if (!seen.has(id)) { seen.add(id); els.push({ data: { id, source: 'c' + c.id, target: 'c' + n } }); } }
    layout = { name: 'dagre', rankDir: 'RL', nodeSep: 10, rankSep: 110, animate: false, ranker: 'longest-path' };
    $('#graphNote').textContent = `${plural(G.stats.layers, 'layer')} · foundations on the right`;
  } else {
    const all = G.stats.functions <= 250;
    const focus = S.sel;
    const keep = new Set();
    for (const f of Object.values(G.files)) for (const fn of f.functions) if ((all && !focus) || f.path === focus) keep.add(`${f.path}#${fn.name}`);
    if (focus) for (const e of G.fnEdges) { if (e.from.startsWith(focus + '#')) keep.add(e.to); if (e.to.startsWith(focus + '#')) keep.add(e.from); }
    for (const id of keep) { const [p, n] = id.split('#'); els.push({ data: { id, label: n, color: p === focus ? css('--accent') : layerColor(G.files[p].layer), size: 14 }, classes: p === focus ? 'focus' : '' }); }
    for (const e of G.fnEdges) if (keep.has(e.from) && keep.has(e.to)) els.push({ data: { id: e.from + '>' + e.to, source: e.from, target: e.to } });
    layout = { name: 'dagre', rankDir: 'LR', nodeSep: 10, rankSep: 70, animate: false };
    $('#graphNote').textContent = focus ? `Calls in and out of ${base(focus)}` : all ? 'All function calls' : 'Select a file to see its calls';
  }
  const text = css('--text2'), line = css('--line2'), bg = css('--bg'), accent = css('--accent'), ai = css('--ai');
  S.cy?.destroy();
  S.cy = cytoscape({
    container: $('#cy'), elements: els, minZoom: 0.05, maxZoom: 3,
    style: [
      { selector: 'node', style: { 'background-color': 'data(color)', label: 'data(label)', color: text, 'font-size': 11, 'font-family': 'Inter, sans-serif', 'text-valign': 'bottom', 'text-margin-y': 5, 'min-zoomed-font-size': 7, 'text-outline-color': bg, 'text-outline-width': 2.5 } },
      { selector: 'node[size]', style: { width: 'data(size)', height: 'data(size)' } },
      { selector: 'node.module', style: { shape: 'round-rectangle', 'text-valign': 'center', 'text-halign': 'center', 'text-wrap': 'wrap', color: '#0b0d10', 'font-weight': 600, 'font-size': 11.5, 'text-outline-width': 0, width: 'data(w)', height: 'data(h)', 'background-opacity': 0.92 } },
      { selector: 'node.group', style: { shape: 'round-rectangle' } },
      { selector: 'node.flagged', style: { 'border-width': 2.5, 'border-color': 'data(ring)' } },
      { selector: 'node.entry', style: { shape: 'diamond' } },
      { selector: 'node.focus', style: { 'border-width': 2, 'border-color': text } },
      { selector: 'edge', style: { width: 1, 'line-color': line, 'target-arrow-color': line, 'target-arrow-shape': 'triangle', 'arrow-scale': 0.7, 'curve-style': 'bezier', opacity: 0.85 } },
      { selector: 'edge.weighted', style: { width: 'data(w)', opacity: 0.7 } },
      { selector: 'edge.type', style: { 'line-style': 'dashed' } },
      { selector: 'edge.cycle', style: { 'line-color': css('--bad'), 'target-arrow-color': css('--bad') } },
      { selector: '.faded', style: { opacity: 0.1 } },
      { selector: 'node.me, node.out, node.in, node.hit', style: { 'min-zoomed-font-size': 0 } },
      { selector: 'node.me', style: { 'border-width': 3, 'border-color': accent, 'z-index': 10 } },
      { selector: 'node.out', style: { 'border-width': 2, 'border-color': accent } },
      { selector: 'node.in', style: { 'border-width': 2, 'border-color': ai } },
      { selector: 'edge.out', style: { 'line-color': accent, 'target-arrow-color': accent, width: 1.8, opacity: 1 } },
      { selector: 'edge.in', style: { 'line-color': ai, 'target-arrow-color': ai, width: 1.8, opacity: 1 } },
      { selector: 'node.hit', style: { 'background-color': css('--warn'), 'border-width': 3, 'border-color': css('--warn'), 'z-index': 10 } },
    ],
    layout,
  });
  S.cy.on('tap', 'node', (e) => {
    const id = e.target.id();
    if (S.mode === 'modules') return showModule(+id.slice(1));
    if (S.mode === 'layers') return select(e.target.data('files')[0]);
    if (S.mode === 'functions') { const [p, fn] = id.split('#'); return select(p, { fn }); }
    select(id);
  });
  S.cy.on('dbltap', 'node', (e) => {
    const id = e.target.id();
    if (S.mode === 'modules') return openModuleFiles(+id.slice(1));
    if (S.mode === 'functions') { const [p, fn] = id.split('#'); return gotoFn(p, fn); }
    openFile(S.mode === 'layers' ? e.target.data('files')[0] : id);
  });
  S.cy.on('tap', (e) => { if (e.target === S.cy) clearSelection(); });
  S.cy.on('mouseover', 'node', (e) => {
    const n = e.target, ev = e.originalEvent, id = n.id();
    if (S.mode === 'modules') { const m = S.G.modules[+id.slice(1)]; return showTip(ev.clientX, ev.clientY, m.name, moduleBlurb(m)); }
    if (S.mode === 'layers' && n.data('files').length > 1) return showTip(ev.clientX, ev.clientY, n.data('label'), n.data('files').map(base).join(', '));
    const p = S.mode === 'layers' ? n.data('files')[0] : id.split('#')[0];
    const f = S.G.files[p];
    if (S.mode === 'functions') { const fn = f.functions.find((x) => x.name === id.split('#')[1]); return showTip(ev.clientX, ev.clientY, `${fn.name}(${fn.params})`, fn.doc || `${base(p)} · complexity ${fn.complexity}`); }
    showTip(ev.clientX, ev.clientY, f.path, f.summary);
  });
  S.cy.on('mouseout', 'node', hideTip);
  renderLegend();
  highlightGraph();
}
function renderLegend() {
  const L = $('#legend');
  if (S.mode === 'modules') { L.innerHTML = '<span>Colour = module</span><span>Line width = imports between modules</span>'; return; }
  if (S.mode === 'functions') { L.innerHTML = `<span><i style="background:${css('--accent')}"></i>selected file</span><span><span class="ramp" style="width:40px"></span>layer</span>`; return; }
  L.innerHTML = `<span><span class="ramp"></span>foundation to entry</span><span><i style="border:2.5px solid ${css('--bad')}"></i>problem</span><span><i style="border:2.5px solid ${css('--warn')}"></i>attention</span><span><i style="background:${css('--bad')};border-radius:2px"></i>cycle</span>${S.mode === 'files' ? '<span>◆ entry point</span>' : ''}`;
}
function highlightGraph() {
  const cy = S.cy; if (!cy) return;
  cy.elements().removeClass('faded out in me hit');
  if (S.trace && S.mode !== 'functions') {
    const ids = new Set(S.trace.files.map(groupNodeId));
    const keep = new Set([...ids, ...S.trace.closure.map(groupNodeId)]);
    cy.nodes().forEach((n) => { if (!keep.has(n.id())) n.addClass('faded'); else if (ids.has(n.id())) n.addClass('hit'); });
    cy.edges().forEach((e) => { if (!keep.has(e.source().id()) || !keep.has(e.target().id())) e.addClass('faded'); });
    return;
  }
  const id = S.modSel != null ? (S.mode === 'modules' ? 'm' + S.modSel : null) : S.sel && S.mode !== 'functions' ? groupNodeId(S.sel) : null;
  if (!id) return;
  const me = cy.getElementById(id); if (!me.length) return;
  cy.elements().addClass('faded');
  me.removeClass('faded').addClass('me');
  me.outgoers().removeClass('faded').addClass('out');
  me.incomers().removeClass('faded').addClass('in');
}
function clearSelection() {
  S.sel = null; S.fnSel = null; S.modSel = null; S.trace = null; S.traceInfo = null;
  setHash({}); renderDetails(); highlightGraph(); renderTree(); updateFocus();
}
function openModuleFiles(id) {
  const m = S.G.modules[id];
  setMode('files'); go('map');
  S.trace = { files: m.files, closure: m.files };
  highlightGraph(); renderTree();
}

/* ---------- code & docs ---------- */
function openTab(tab) {
  if (!S.tabs.some((t) => t.id === tab.id)) S.tabs.push(tab);
  S.activeTab = tab.id;
  go('code');
}
function openFile(path, line) {
  S.pendingLine = line;
  openTab({ id: path, title: base(path), kind: /\.(md|mdx|markdown)$/i.test(path) ? 'doc' : 'file' });
  if (S.G.files[path] && S.sel !== path) { S.sel = path; S.fnSel = null; S.modSel = null; renderDetails(); updateFocus(); }
  if (S.G.files[path]) revealInTree(path);
}
function openDoc(path) { openTab({ id: path, title: base(path), kind: 'doc' }); }
function openExplain() { openTab({ id: ':explain', title: S.knowledge ? 'Explanation' : 'Overview', kind: 'explain' }); }
function renderCodeView() {
  $('#codeCount').textContent = S.tabs.length; $('#codeCount').classList.toggle('hidden', !S.tabs.length);
  $('#tabs').innerHTML = S.tabs.map((t) => `<div class="tab ${t.id === S.activeTab ? 'on' : ''} ${t.kind !== 'file' ? 'doc' : ''}" data-id="${esc(t.id)}">${esc(t.title)}<span class="x">×</span></div>`).join('');
  const tab = S.tabs.find((t) => t.id === S.activeTab);
  const body = $('#codeBody');
  if (!tab) { $('#codeHead').innerHTML = ''; body.className = 'scroll'; body.innerHTML = '<div class="empty-view" style="padding-top:20vh"><b>No file open</b><span>Pick a file in the explorer or on the map.</span></div>'; return; }
  if (tab.kind === 'explain') return renderExplain();
  if (tab.kind === 'doc') return renderDocFile(tab.id);
  renderCode(tab.id);
}
$('#tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.tab'); if (!t) return;
  if (e.target.classList.contains('x')) {
    S.tabs = S.tabs.filter((x) => x.id !== t.dataset.id);
    if (S.activeTab === t.dataset.id) S.activeTab = S.tabs.at(-1)?.id || null;
  } else S.activeTab = t.dataset.id;
  renderCodeView();
});
async function fileText(path) {
  if (!S.fileCache.has(path)) { const r = await (await fetch('/api/file?path=' + encodeURIComponent(path))).json(); S.fileCache.set(path, r.text ?? r.error ?? ''); }
  return S.fileCache.get(path);
}
async function renderDocFile(path) {
  $('#codeHead').innerHTML = `<span class="pill ai">doc</span><span class="path">${esc(path)}</span>`;
  const body = $('#codeBody'); body.className = 'scroll doc';
  const text = await fileText(path);
  if (S.activeTab !== path) return;
  body.innerHTML = `<div class="doc-wrap md">${/\.(md|mdx|markdown)$/i.test(path) ? md(text) : `<pre>${esc(text)}</pre>`}</div>`;
  body.scrollTop = 0;
}
async function renderCode(path) {
  const f = S.G.files[path];
  $('#codeHead').innerHTML = `${f ? `<span class="pill" style="color:${layerColor(f.layer)}">layer ${f.layer}</span>` : `<span class="pill">${esc(skippedKind()[path] || 'file')}</span>`}<span class="path">${esc(path)}</span>
    ${f ? `<span class="acts"><button class="btn" data-act="map">Show on map</button><button class="btn ai" data-act="ask">Ask AI</button></span><span class="sum">${esc(f.summary)}</span>` : ''}`;
  const body = $('#codeBody'); body.className = 'scroll';
  if (!S.fileCache.has(path)) body.innerHTML = '<div class="empty">Loading</div>';
  const text = await fileText(path);
  if (S.activeTab !== path) return;
  const lines = highlight(text, path);
  const fnAt = new Map((f?.functions || []).map((fn) => [fn.line, fn]));
  body.innerHTML = lines.map((l, i) => {
    let src = l || ' ';
    const fn = fnAt.get(i + 1);
    if (fn) {
      const short = fn.name.split('.').pop();
      const re = new RegExp(`(^|[^\\w$#])(${short.replace(/[$#[\]]/g, '\\$&')})(?=[^\\w$]|$)`);
      src = src.replace(re, `$1<span class="tk-fn" data-fn="${esc(fn.name)}">$2</span>`);
    }
    return `<div class="ln ${fn ? 'fnline' : ''}" data-line="${i + 1}"><span class="no">${i + 1}</span><span class="src">${src}</span></div>`;
  }).join('');
  if (S.pendingLine) {
    const el = $(`#codeBody .ln[data-line="${S.pendingLine}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); }
    S.pendingLine = null;
  } else body.scrollTop = 0;
}
$('#codeHead').addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  const path = S.activeTab;
  if (a.dataset.act === 'map') { select(path); go('map'); }
  if (a.dataset.act === 'ask') askAbout(`What is ${base(path)} responsible for, and how does it fit in?`);
  if (a.dataset.act === 'generate') generateKnowledge();
  if (a.dataset.act === 'download') download(`${S.G.root}-${S.knowledge ? 'explanation' : 'overview'}.md`, docText());
});
$('#codeBody').addEventListener('mouseover', (e) => {
  const t = e.target.closest('.tk-fn'); if (!t) return;
  const f = S.G.files[S.activeTab]; const fn = f?.functions.find((x) => x.name === t.dataset.fn); if (!fn) return;
  showTip(e.clientX, e.clientY, `${fn.name}(${fn.params})`, `${fn.doc ? fn.doc + ' · ' : ''}complexity ${fn.complexity} · ${(S.callersOf.get(`${f.path}#${fn.name}`) || []).length} callers`);
});
$('#codeBody').addEventListener('mouseout', (e) => { if (e.target.closest('.tk-fn')) hideTip(); });
$('#codeBody').addEventListener('click', (e) => {
  const t = e.target.closest('.tk-fn');
  if (t) { select(S.activeTab, { fn: t.dataset.fn }); return; }
  const c = e.target.closest('code.link'); if (c) { openFile(c.dataset.open, c.dataset.line ? +c.dataset.line : undefined); return; }
  const s = e.target.closest('.tk-s'); const f = S.G.files[S.activeTab];
  if (s && f) { const spec = s.textContent.replace(/^['"`]|['"`]$/g, ''); const imp = f.imports.find((i) => i.spec === spec && i.target); if (imp) openFile(imp.target); }
});
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  a.download = name; a.click();
}

const KW = 'import|from|export|default|const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|super|this|async|await|try|catch|finally|throw|typeof|instanceof|in|of|null|undefined|true|false|interface|type|enum|implements|public|private|protected|readonly|static|yield|delete|void|as|declare|module|require|def|elif|lambda|pass|raise|with|None|True|False|self|not|and|or|is|func|package|go|defer|chan|map|struct|range|fn|pub|impl|trait|mod|use|mut|match|loop|where|crate|fun|val|object|when|data|sealed|override|open|internal|namespace|using|virtual|final|abstract|end|elsif|unless|begin|rescue|ensure|then|local|nil|guard|extension|protocol|init|include|typedef|sizeof|unsigned|signed|char|int|void|bool|float|double|long|short|auto|template|typename';
const LINE_COMMENT = (p) => (/\.(py|pyi|rb|rake)$/.test(p) ? '#[^\\n]*' : /\.lua$/.test(p) ? '--[^\\n]*' : '\\/\\/[^\\n]*');
const tokenFor = (p) => new RegExp(`(${LINE_COMMENT(p)})|(\\/\\*[\\s\\S]*?\\*\\/|"""[\\s\\S]*?"""|'''[\\s\\S]*?''')|('(?:\\\\.|[^'\\\\\\n])*'|"(?:\\\\.|[^"\\\\\\n])*"|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(${KW})\\b|\\b(\\d[\\d_.]*)\\b`, 'g');
function highlight(src, file = '') {
  const out = []; let last = 0; let m;
  const push = (text, cls) => text.split('\n').forEach((part, i) => { if (i) out.push('\n'); if (part) out.push(cls ? `<span class="${cls}">${esc(part)}</span>` : esc(part)); });
  const T = tokenFor(file);
  while ((m = T.exec(src))) { push(src.slice(last, m.index)); push(m[0], m[1] || m[2] ? 'tk-c' : m[3] ? 'tk-s' : m[4] ? 'tk-k' : 'tk-n'); last = T.lastIndex; }
  push(src.slice(last));
  return out.join('').split('\n');
}

/* ---------- explanation (AI knowledge or structural overview) ---------- */
function overviewMarkdown() {
  const G = S.G, F = G.findings, max = G.stats.layers - 1;
  const entries = Object.values(G.files).filter((f) => f.entry);
  const ext = Object.entries(G.externals).sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([k]) => k);
  let s = `# ${G.root}\n\n${G.stats.logic} source files and ${G.stats.functions} functions in ${G.modules.length} modules and ${G.stats.layers} dependency layers.${ext.length ? ` Main packages: ${ext.join(', ')}.` : ''}\n\n## Entry points\n`;
  s += entries.slice(0, 10).map((f) => `- \`${f.path}\`${f.header ? `: ${f.header}` : ''}`).join('\n') || 'No clear entry point.';
  s += '\n\n## Modules\n';
  for (const m of G.modules.slice(0, 12)) {
    const fs = m.files.map((p) => G.files[p]);
    const top = fs.slice().sort((a, b) => b.impact - a.impact).slice(0, 3);
    const deps = m.deps.map((d) => G.modules[d.to].name);
    s += `### ${m.name}\n${fs.length} file${fs.length > 1 ? 's' : ''} in \`${m.dir || '.'}\`${deps.length ? `, uses ${deps.slice(0, 4).join(', ')}` : ''}. Key: ${top.map((f) => `\`${f.path}\``).join(', ')}.\n\n`;
  }
  s += `## Layers\nLayer 0 has no internal dependencies; entry code sits at layer ${max}.\n`;
  for (let l = 0; l <= max; l++) { const fs = Object.values(G.files).filter((f) => f.layer === l); s += `- Layer ${l}: ${fs.length} files, e.g. ${fs.slice(0, 3).map((f) => `\`${f.path}\``).join(', ')}\n`; }
  s += `\n## Where to start\n- Foundations: ${G.readingOrder.slice(0, 4).map((p) => `\`${p}\``).join(', ')}\n- Small, low risk files: ${F.starter.slice(0, 4).map((p) => `\`${p}\``).join(', ') || 'none found'}\n`;
  s += `\n## Risks\n- ${F.cycles.length} dependency cycles, ${F.broken.length} broken imports\n- Hotspots: ${(F.hotspots || []).slice(0, 3).map((x) => `\`${x.file}\``).join(', ') || 'none'}\n- ${F.untested.length} high impact files without tests\n`;
  return s;
}
const docText = () => S.knowledge || overviewMarkdown();
function renderExplain() {
  const ai = S.status.ai;
  $('#codeHead').innerHTML = `<span class="pill ${S.knowledge ? 'ai' : ''}">${S.knowledge ? 'AI explanation' : 'Structural overview'}</span><span class="acts">${ai ? `<button class="btn ai" data-act="generate" ${S.status.building ? 'disabled' : ''}>${S.knowledge ? 'Regenerate' : 'Explain with AI'}</button>` : ''}<button class="btn" data-act="download">Download</button></span>`;
  if (S.status.building) return;
  const body = $('#codeBody'); body.className = 'scroll doc';
  body.innerHTML = `<div class="doc-wrap md">${md(docText())}</div>`;
}
async function generateKnowledge() {
  if (!S.status.ai || S.status.building) return;
  S.status.building = true;
  if (S.activeTab === ':explain') renderExplain();
  const body = $('#codeBody'); let text = '', stage = 'Reading the codebase';
  body.className = 'scroll doc';
  const paint = (sub = '') => { if (!text && S.activeTab === ':explain') body.innerHTML = `<div class="doc-wrap"><div class="empty-view" style="padding-top:16vh"><div class="mark big" style="margin:0 auto 10px;animation:pulse 1s infinite alternate"></div><b>${esc(stage)}</b><span>${esc(sub)}</span></div></div>`; };
  paint();
  await streamSSE('/api/knowledge', {}, {
    progress: (p) => { if (p.step === 'module') stage = `Explaining ${p.name} · ${p.i} of ${p.n}`; else if (p.step === 'overview') stage = 'Writing the overview'; paint(); },
    text: (t) => { text += t; if (S.activeTab === ':explain') body.innerHTML = `<div class="doc-wrap md">${md(text)}</div>`; },
    tool: (t) => paint(t.input?.path || t.input?.query || t.input?.name || ''),
    error: (m) => { body.insertAdjacentHTML('beforeend', `<p class="empty">${esc(m)}</p>`); },
  });
  S.status.building = false;
  S.knowledge = (await (await fetch('/api/knowledge')).json()).text || S.knowledge;
  S._notes = null;
  const t = S.tabs.find((x) => x.id === ':explain'); if (t) t.title = 'Explanation';
  renderOverview(); renderModulesList();
  if (S.view === 'code') renderCodeView();
}

/* ---------- markdown ---------- */
function md(src) {
  // READMEs: drop layout HTML and badges, resolve "[name]: url" link definitions. Code fences stay untouched.
  const refs = {};
  const cleaned = String(src).replace(/\r/g, '').split(/(^```[\s\S]*?^```)/m).map((part, n) => (n % 2 ? part : part
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(img|div|p|a|picture|source|br|hr|center|details|summary|h[1-6]|sub|sup|span|table|tr|td|th)\b[^>]*>/gi, '')
    .replace(/^\[([^\]]+)\]:\s*(\S+).*$/gm, (_, k, url) => { refs[k.toLowerCase()] = url; return ''; }))).join('');
  const blocks = []; const lines = cleaned.split('\n'); let i = 0; let list = null;
  const inline = (t) => esc(t)
    .replace(/\[([^\]]+)\](?:\[([^\]]*)\])?(?![(:])/g, (all, label, key) => { const url = refs[(key || label).toLowerCase()]; return url && /^https?:/.test(url) ? `[${label}](${url})` : all; })
    .replace(/`([^`]+)`/g, (_, c) => { const p = c.replace(/:\d+(-\d+)?$/, ''); return S.G?.files[p] || S.G?.tree.includes(p) ? `<code class="link" data-open="${esc(p)}" data-line="${(c.match(/:(\d+)/) || [])[1] || ''}">${c}</code>` : `<code>${c}</code>`; })
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, '$1<i>$2</i>');
  const closeList = () => { if (list) { blocks.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) { closeList(); const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); blocks.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); i++; continue; }
    if (/^\s*<[^>]+>\s*$/.test(l) || /^<!--/.test(l)) { i++; continue; } // raw HTML lines (badges, layout) are noise here
    const hm = l.match(/^(#{1,4})\s+(.*)/);
    if (hm) { closeList(); blocks.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:-]+\|/.test(lines[i + 1] || '')) {
      closeList();
      const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = row(l); i += 2; const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(row(lines[i++]));
      blocks.push(`<table><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (/^>\s?/.test(l)) { closeList(); const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); blocks.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`); continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(l)) { closeList(); blocks.push('<hr>'); i++; continue; }
    const lm = l.match(/^\s*([-*+]|\d+\.)\s+(.*)/);
    if (lm) { const t = /\d/.test(lm[1]) ? 'ol' : 'ul'; if (list !== t) { closeList(); blocks.push(`<${t}>`); list = t; } blocks.push(`<li>${inline(lm[2])}</li>`); i++; continue; }
    closeList();
    if (l.trim()) { const buf = [l]; while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|```|\s*[-*+]\s|\s*\d+\.\s|>|\|)/.test(lines[i + 1])) buf.push(lines[++i]); blocks.push(`<p>${inline(buf.join(' '))}</p>`); }
    i++;
  }
  closeList();
  return blocks.join('');
}

/* ---------- search & feature trace ---------- */
let omniTimer, omniItems = [], omniIdx = 0;
$('#omni').addEventListener('input', () => { clearTimeout(omniTimer); omniTimer = setTimeout(runOmni, 120); });
$('#omni').addEventListener('focus', () => { if ($('#omni').value) runOmni(); });
$('#omni').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); omniIdx = Math.max(0, Math.min(omniItems.length - 1, omniIdx + (e.key === 'ArrowDown' ? 1 : -1))); paintOmni(); }
  else if (e.key === 'Enter') { e.preventDefault(); omniItems[omniIdx]?.go(); closeOmni(); }
  else if (e.key === 'Escape') closeOmni();
});
const closeOmni = () => { $('#omniResults').classList.add('hidden'); $('#omni').blur(); };
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('#omniResults').classList.add('hidden'); });
async function runOmni() {
  const q = $('#omni').value.trim();
  if (!q || !S.G) { $('#omniResults').classList.add('hidden'); return; }
  const hits = await (await fetch('/api/search?q=' + encodeURIComponent(q))).json();
  const ql = q.toLowerCase();
  omniItems = [];
  if (hits.length) omniItems.push({ head: 'Feature', title: `Trace “${q}”`, sub: `${plural(hits.filter((x) => x.role === 'core').length, 'core file')}, ${hits.filter((x) => x.role !== 'core').length} supporting`, go: () => traceFeature(q, hits) });
  for (const p of Object.keys(S.G.files).filter((p) => base(p).toLowerCase().includes(ql)).slice(0, 5)) omniItems.push({ head: 'Files', title: base(p), sub: p, go: () => select(p) });
  for (const x of hits.slice(0, 8)) for (const fn of x.fns.slice(0, 2)) omniItems.push({ head: 'Functions', title: fn, sub: x.file, go: () => gotoFn(x.file, fn) });
  for (const m of S.G.modules.filter((m) => m.name.toLowerCase().includes(ql)).slice(0, 3)) omniItems.push({ head: 'Modules', title: m.name, sub: plural(m.files.length, 'file'), go: () => showModule(m.id, true) });
  omniIdx = 0; paintOmni();
}
function paintOmni() {
  const dd = $('#omniResults');
  if (!omniItems.length) { dd.innerHTML = '<div class="empty">No matches</div>'; dd.classList.remove('hidden'); return; }
  let head = '';
  dd.innerHTML = omniItems.map((it, i) => { const hd = it.head !== head ? `<div class="dd-head">${it.head}</div>` : ''; head = it.head; return `${hd}<div class="dd-item ${i === omniIdx ? 'on' : ''}" data-i="${i}"><b>${esc(it.title)}</b><small>${esc(it.sub)}</small></div>`; }).join('');
  dd.classList.remove('hidden');
}
$('#omniResults').addEventListener('click', (e) => { const it = e.target.closest('[data-i]'); if (it) { omniItems[+it.dataset.i].go(); closeOmni(); } });
function traceFeature(q, hits) {
  S.sel = null; S.fnSel = null; S.modSel = null;
  S.trace = { files: hits.filter((x) => x.role === 'core').map((x) => x.file), closure: hits.map((x) => x.file) };
  S.traceInfo = { q, hits };
  if (S.mode === 'functions') S.mode = 'files';
  if (S.view !== 'map') go('map');
  renderGraph(); renderTree();
  showInsp('details'); renderDetails(); updateFocus();
  setHash({ q });
}

/* ---------- changes & issues ---------- */
async function renderChanges() {
  const el = $('#changes');
  el.innerHTML = '<div class="empty">Checking</div>';
  const c = await (await fetch('/api/changes')).json();
  if (!c.git) { el.innerHTML = '<div class="empty">Not a git repository</div>'; return; }
  const changed = c.files.filter((p) => S.G.files[p]);
  if (!c.files.length) { el.innerHTML = `<div class="empty">No changes${c.base ? ` against ${esc(c.base)}` : ''}</div>`; return; }
  const affected = new Set(); const q = [...changed];
  while (q.length) for (const d of S.G.files[q.shift()].dependents) if (!affected.has(d) && !changed.includes(d)) { affected.add(d); q.push(d); }
  const tests = [...new Set([...changed, ...affected].flatMap((p) => S.G.files[p].tests))];
  const other = c.files.length - changed.length;
  const grp = (title, sev, items, row, open = true) => `<div class="grp"><div class="grp-h"><span class="sev" style="background:${sev}"></span>${title}<span class="n">${items.length}</span></div><div class="grp-b ${open ? '' : 'hidden'}"><div class="d-list">${items.map(row).join('')}</div></div></div>`;
  el.innerHTML = `<div class="side-note">${esc(c.branch || 'Working tree')}${c.base ? ` vs ${esc(c.base)}` : ''}${other ? ` · ${plural(other, 'other file')}` : ''}</div>
    ${changed.length ? '<div style="padding:0 14px 8px"><button class="btn" id="changesShow" style="height:28px;font-size:12px">Show on map</button></div>' : ''}
    <div class="list">${grp('Changed', css('--accent'), changed, (p) => fileLink(p, `${S.G.files[p].impact} affected`))}
    ${grp('Affected', css('--warn'), [...affected].sort((a, b) => S.G.files[b].impact - S.G.files[a].impact), (p) => fileLink(p), affected.size < 25)}
    ${grp('Tests to run', css('--good'), tests, (p) => `<div class="d-link" data-open="${esc(p)}"><span class="t">${esc(p)}</span></div>`)}</div>`;
  $('#changesShow')?.addEventListener('click', () => {
    S.trace = { files: changed, closure: [...changed, ...affected] }; S.traceInfo = null;
    setMode('files'); go('map'); highlightGraph(); renderTree();
  });
}
$('#changes').addEventListener('click', sideListClick);
function renderIssues() {
  const el = $('#issues');
  const gh = S.gh;
  if (!gh) { el.innerHTML = '<div class="empty">Loading</div>'; return; }
  if (gh.error) { el.innerHTML = `<div class="empty">${esc(gh.error)}</div>`; return; }
  if (!gh.issues.length) { el.innerHTML = '<div class="empty">No open issues</div>'; return; }
  const label = (l) => `<span class="label" style="color:#${l.color};border-color:#${l.color}66;background:#${l.color}1a">${esc(l.name)}</span>`;
  el.innerHTML = `<div class="side-note">${plural(gh.issues.length, 'open issue')} · ${gh.issues.filter((i) => i.good).length} good first</div><div class="list">${gh.issues.map((i) => `<div class="issue" data-issue="${i.number}">
    <div class="issue-t">${i.good ? `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${css('--good')};margin-right:6px;vertical-align:1px"></span>` : ''}${esc(i.title)}</div>
    <div class="issue-m">#${i.number}${i.assigned ? ' · assigned' : ''}${i.comments ? ` · ${plural(i.comments, 'comment')}` : ''} ${i.labels.slice(0, 3).map(label).join('')}</div></div>`).join('')}</div>`;
}
$('#issues').addEventListener('click', linkClick);
function showIssue(n) {
  const i = S.gh?.issues.find((x) => x.number === n); if (!i) return;
  S.sel = null; S.modSel = null; S.traceInfo = null; S.issueSel = n;
  S.trace = i.files.length ? { files: i.files, closure: i.files } : null;
  highlightGraph(); renderTree();
  showInsp('details');
  $('#details').innerHTML = `<div class="d-kicker">Issue #${i.number}</div><div class="d-title">${esc(i.title)}</div>
    <div class="chips">${i.good ? '<span class="pill good">good first issue</span>' : ''}${i.assigned ? '<span class="pill">assigned</span>' : '<span class="pill blue">unassigned</span>'}${i.labels.filter((l) => !(i.good && /good.?first/i.test(l.name))).map((l) => `<span class="pill">${esc(l.name)}</span>`).join('')}</div>
    <div class="d-actions"><a class="btn" href="${esc(i.url)}" target="_blank" rel="noopener">Open on GitHub</a><button class="btn ai" data-act="ask-issue">Ask AI where to start</button></div>
    <div class="d-sec">Likely code</div><div class="d-list">${i.files.map((p) => fileLink(p)).join('') || '<div class="empty">No strong match</div>'}</div>`;
}

/* ---------- ask AI ---------- */
function setupChat() {
  const input = $('#chatInput');
  if (!S.status.ai) { input.disabled = true; $('#chatSend').disabled = true; input.placeholder = 'Add ANTHROPIC_API_KEY to .env to ask'; }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  $('#chatForm').addEventListener('submit', (e) => { e.preventDefault(); ask(); });
  paintChatEmpty();
}
function paintChatEmpty() {
  if (S.chat.length) return;
  if (!S.status.ai) { $('#chatLog').innerHTML = '<div class="empty">AI is off</div>'; return; }
  const sugg = ['How is this codebase organised?', 'Where does execution start?', 'What should I read first?', 'What are the riskiest parts?'];
  $('#chatLog').innerHTML = `<div class="chat-empty">${sugg.map((s) => `<span class="pill ai" data-q="${esc(s)}">${esc(s)}</span>`).join('')}</div>`;
}
$('#chatLog').addEventListener('click', (e) => {
  const p = e.target.closest('[data-q]'); if (p) return askAbout(p.dataset.q);
  const c = e.target.closest('code.link'); if (c) openFile(c.dataset.open, c.dataset.line ? +c.dataset.line : undefined);
});
function updateFocus() {
  const f = S.modSel != null ? `${S.G.modules[S.modSel].name} module` : S.sel ? (S.fnSel ? `${S.fnSel} in ${base(S.sel)}` : base(S.sel)) : '';
  $('#chatFocus').textContent = f ? `Context: ${f}` : '';
}
function askAbout(q) {
  showInsp('ask');
  if (!S.status.ai) return;
  $('#chatInput').value = q; ask();
}
async function ask() {
  const input = $('#chatInput'); const q = input.value.trim();
  if (!q || S.busy || !S.status.ai) return;
  S.busy = true; input.value = ''; input.style.height = 'auto'; $('#chatSend').disabled = true;
  const log = $('#chatLog');
  if (!S.chat.length) log.innerHTML = '';
  log.append(h(`<div class="msg user">${esc(q)}</div>`));
  const box = h('<div class="msg"><div class="tool">Thinking</div></div>'); log.append(box);
  log.scrollTop = log.scrollHeight;
  let text = ''; const steps = [];
  const paint = () => { box.innerHTML = steps.map((s) => `<div class="tool">${esc(s)}</div>`).join('') + md(text); log.scrollTop = log.scrollHeight; };
  const focus = S.modSel != null ? { file: S.G.modules[S.modSel].hub, fn: null } : S.sel ? { file: S.sel, fn: S.fnSel } : null;
  await streamSSE('/api/ask', { question: q, focus, history: S.chat }, {
    text: (t) => { text += t; paint(); },
    tool: (t) => { steps.push(`${t.name.replace(/_/g, ' ')} ${t.input?.path || t.input?.query || t.input?.name || ''}`); paint(); },
    error: (m) => { text += `\n\n${m}`; paint(); },
  });
  S.chat.push({ role: 'user', content: q }, { role: 'assistant', content: text || '(no answer)' });
  S.busy = false; $('#chatSend').disabled = false; input.focus();
}
async function streamSSE(url, payload, on) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok || !res.body) { on.error?.((await res.json().catch(() => ({}))).error || res.statusText); return; }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let k;
    while ((k = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, k); buf = buf.slice(k + 2);
      const ev = (chunk.match(/^event: (.*)$/m) || [])[1]; const data = (chunk.match(/^data: (.*)$/m) || [])[1];
      if (ev && data) on[ev]?.(JSON.parse(data));
    }
  }
}

/* ---------- tooltip ---------- */
const tip = $('#tip');
function showTip(x, y, title, body) {
  tip.innerHTML = `<b>${esc(title)}</b><span>${esc(body)}</span>`;
  tip.classList.remove('hidden');
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(x + 14, innerWidth - r.width - 8) + 'px';
  tip.style.top = Math.min(y + 14, innerHeight - r.height - 8) + 'px';
}
const hideTip = () => tip.classList.add('hidden');
$('#tree').addEventListener('mouseover', (e) => { const n = e.target.closest('[data-path]'); const f = n && S.G.files[n.dataset.path]; if (f) showTip(e.clientX, e.clientY, f.path, f.summary); else hideTip(); });
$('#tree').addEventListener('mouseleave', hideTip);

/* ---------- presentation: mind map, slides, listen, theme ---------- */
function openOverlay(html) { $('#overlayBody').innerHTML = html; $('#overlay').classList.remove('hidden'); }
function closeOverlay() { $('#overlay').classList.add('hidden'); $('#overlayBody').innerHTML = ''; document.removeEventListener('keydown', slideKeys); }
$('#overlayClose').addEventListener('click', closeOverlay);
$('.tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'theme') return toggleTheme();
  if (!S.G) return;
  if (act === 'mindmap') mindMap();
  if (act === 'slides') slides();
  if (act === 'listen') listen();
});
function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('ca-theme', next); } catch {}
  if (S.G) { renderTree(); renderOverview(); renderInsights(); renderModulesList(); renderStatus(); renderDetails(); if (S.cy) renderGraph(); }
}
function mindTree() {
  if (S.knowledge) {
    const root = { name: S.G.root, kids: [] }; let h2 = null;
    for (const l of S.knowledge.split('\n')) {
      const m = l.match(/^(##|###)\s+(.*)/); if (!m) continue;
      const name = m[2].replace(/`/g, '').slice(0, 40);
      if (m[1] === '##') { h2 = { name, kids: [] }; root.kids.push(h2); } else if (h2) h2.kids.push({ name, kids: [] });
    }
    if (root.kids.length) return root;
  }
  return { name: S.G.root, kids: S.G.modules.slice(0, 12).map((m) => ({ name: m.name, color: modColor(m.id), kids: m.files.map((p) => S.G.files[p]).sort((a, b) => b.impact - a.impact).slice(0, 7).map((f) => ({ name: base(f.path), path: f.path, kids: [] })) })) };
}
function mindMap() {
  const t = mindTree();
  const W = 1600, H = 1000, cx = W / 2, cy = H / 2;
  const parts = []; const n1 = t.kids.length || 1;
  t.kids.forEach((k, i) => {
    const a = (i / n1) * Math.PI * 2 - Math.PI / 2;
    const x = cx + Math.cos(a) * 340, y = cy + Math.sin(a) * 270;
    const col = k.color || MODULE_COLORS[i % MODULE_COLORS.length];
    parts.push(`<path d="M${cx},${cy} Q${(cx + x) / 2},${cy} ${x},${y}" stroke="${col}" stroke-opacity=".55" fill="none" stroke-width="2.5"/>`);
    const m = k.kids.length, dir = Math.cos(a) >= -0.01 ? 1 : -1;
    k.kids.forEach((c, j) => {
      const x2 = x + dir * 120, y2 = y + (j - (m - 1) / 2) * 22;
      parts.push(`<path d="M${x},${y} C${x + dir * 60},${y} ${x + dir * 60},${y2} ${x2},${y2}" stroke="${col}" stroke-opacity=".35" fill="none"/>`);
      parts.push(`<circle cx="${x2}" cy="${y2}" r="3" fill="${col}"/><text x="${x2 + dir * 8}" y="${y2 + 4}" text-anchor="${dir > 0 ? 'start' : 'end'}" ${c.path ? `data-sel="${esc(c.path)}" style="cursor:pointer"` : ''}>${esc(c.name)}</text>`);
    });
    parts.push(`<circle cx="${x}" cy="${y}" r="7" fill="${col}"/><text x="${x}" y="${y - 14}" text-anchor="middle" style="font-weight:600">${esc(k.name)}</text>`);
  });
  parts.push(`<circle cx="${cx}" cy="${cy}" r="12" fill="${css('--accent')}"/><text x="${cx}" y="${cy - 20}" text-anchor="middle" style="font-size:16px;font-weight:700">${esc(t.name)}</text>`);
  const svg = `<svg id="mindmap" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
  openOverlay(`${svg}<div class="mm-tools"><button class="btn" id="mmDl">Download SVG</button></div>`);
  $('#mmDl').addEventListener('click', () => download(`${S.G.root}-mindmap.svg`, svg.replace('<svg ', `<svg style="background:${css('--bg')};font-family:Inter,sans-serif" `).replace(/<text /g, `<text fill="${css('--text')}" font-size="12" `)));
  $('#mindmap').addEventListener('click', (e) => { const o = e.target.closest('[data-sel]'); if (o) { closeOverlay(); select(o.dataset.sel); go('map'); } });
  panZoom($('#mindmap'), W, H);
}
function panZoom(svg, W, H) {
  let vb = [0, 0, W, H], drag = null;
  const set = () => svg.setAttribute('viewBox', vb.join(' '));
  svg.addEventListener('wheel', (e) => { e.preventDefault(); const k = e.deltaY > 0 ? 1.1 : 0.9; const r = svg.getBoundingClientRect(); const px = vb[0] + (e.clientX - r.left) / r.width * vb[2], py = vb[1] + (e.clientY - r.top) / r.height * vb[3]; vb = [px - (px - vb[0]) * k, py - (py - vb[1]) * k, vb[2] * k, vb[3] * k]; set(); }, { passive: false });
  svg.addEventListener('mousedown', (e) => { drag = [e.clientX, e.clientY]; });
  addEventListener('mouseup', () => { drag = null; });
  svg.addEventListener('mousemove', (e) => { if (!drag) return; const r = svg.getBoundingClientRect(); vb[0] -= (e.clientX - drag[0]) / r.width * vb[2]; vb[1] -= (e.clientY - drag[1]) / r.height * vb[3]; drag = [e.clientX, e.clientY]; set(); });
}
let slideIdx = 0, slideList = [];
function slides() {
  const secs = docText().split(/\n(?=## )/);
  const title = (secs[0].match(/^# (.*)/m) || [, S.G.root])[1];
  slideList = [{ h: title, body: secs[0].replace(/^# .*\n?/m, ''), first: true }, ...secs.slice(1).flatMap((s) => {
    const h2 = (s.match(/^## (.*)/) || [, ''])[1]; const body = s.replace(/^## .*\n?/, '');
    const subs = body.split(/\n(?=### )/).filter((x) => x.trim());
    return subs.length > 1 && body.length > 900 ? subs.map((b, i) => ({ h: i ? (b.match(/^### (.*)/) || [, ''])[1] : h2, kicker: h2, body: i ? b.replace(/^### .*\n?/, '') : b })) : [{ h: h2, body }];
  })];
  slideIdx = 0; openOverlay('<div id="slideHost"></div>'); paintSlide();
  document.addEventListener('keydown', slideKeys);
  $('#slideHost').addEventListener('click', (e) => { if (e.target.closest('code.link, a')) return; slideIdx = Math.min(slideList.length - 1, slideIdx + 1); paintSlide(); });
}
function slideKeys(e) {
  if (e.key === 'ArrowRight' || e.key === ' ') slideIdx = Math.min(slideList.length - 1, slideIdx + 1);
  else if (e.key === 'ArrowLeft') slideIdx = Math.max(0, slideIdx - 1);
  else return;
  e.preventDefault(); paintSlide();
}
function paintSlide() {
  const s = slideList[slideIdx];
  $('#slideHost').innerHTML = `<div class="slide">${s.kicker && s.kicker !== s.h ? `<div class="kicker">${esc(s.kicker)}</div>` : ''}${s.first ? `<h1>${esc(s.h)}</h1>` : `<h2>${esc(s.h)}</h2>`}<div class="md">${md(s.body)}</div></div><div class="slide-nav">${slideList.map((_, i) => `<i class="${i === slideIdx ? 'on' : ''}"></i>`).join('')}</div>`;
}
function listen() {
  const btn = $('#listenBtn');
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); btn.classList.remove('on'); return; }
  const plain = docText().replace(/```[\s\S]*?```/g, '').replace(/`([^`]+)`/g, (_, c) => base(c)).replace(/[#*>_|]/g, '').replace(/\n+/g, '. ').replace(/\.\s*\./g, '.');
  const chunks = plain.match(/[^.!?]+[.!?]+/g) || [plain];
  const groups = []; let cur = '';
  for (const c of chunks) { if ((cur + c).length > 220) { groups.push(cur); cur = ''; } cur += c; }
  if (cur) groups.push(cur);
  groups.forEach((g, i) => { const u = new SpeechSynthesisUtterance(g); u.rate = 1.02; if (i === groups.length - 1) u.onend = () => btn.classList.remove('on'); speechSynthesis.speak(u); });
  btn.classList.add('on');
}

/* ---------- keyboard & deep links ---------- */
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea') || !S.G) return;
  if (e.key === '/') { e.preventDefault(); $('#omni').focus(); }
  if (e.key === 'Escape') { if (!$('#overlay').classList.contains('hidden')) closeOverlay(); else clearSelection(); }
  if (!$('#overlay').classList.contains('hidden')) return;
  if (e.key === '1') go('overview');
  if (e.key === '2') go('map');
  if (e.key === '3') go('code');
});
function setHash(o) {
  const q = new URLSearchParams(o).toString();
  history.replaceState(null, '', q ? '#' + q : location.pathname + location.search);
}
async function applyHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('f') && S.G.files[p.get('f')]) { if (p.get('fn')) gotoFn(p.get('f'), p.get('fn')); else { select(p.get('f')); go('map'); } }
  else if (p.get('m') && S.G.modules[+p.get('m')]) showModule(+p.get('m'), true);
  else if (p.get('q')) { $('#omni').value = p.get('q'); traceFeature(p.get('q'), await (await fetch('/api/search?q=' + encodeURIComponent(p.get('q')))).json()); }
}

boot();
