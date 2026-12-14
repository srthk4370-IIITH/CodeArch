/* CodeArch explorer. Read only. Vanilla JS + Cytoscape.
   Colour meaning (kept consistent everywhere): layer ramp teal->indigo = foundation->entry,
   red = problem, amber = attention, green = healthy/tested, blue = selection, teal = AI. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = (p) => p.split('/').pop();
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const plural = (n, w) => `${n} ${n === 1 ? w : /[^aeiou]y$/.test(w) ? w.slice(0, -1) + 'ies' : w + 's'}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const S = {
  G: null, status: {}, gh: null, knowledge: '', view: 'overview', pane: 'files', insp: 'details',
  sel: null, fnSel: null, modSel: null, trace: null, traceInfo: null, mode: 'files', showTypes: false, showAll: false,
  open: new Set(), openFns: new Set(), split: false, tabs: [], activeTab: null, fileCache: new Map(), callersOf: new Map(), chat: [], busy: false, readme: '',
};

/* ---------- colour ---------- */
// Layer ramp is relative: 0 = foundation, max = entry/orchestration.
const layerColor = (l) => { const max = Math.max(1, (S.G?.stats.layers || 1) - 1); return css(`--l${Math.round((l / max) * 4)}`); };
const MODULE_COLORS = ['#4fb3ff', '#3ee6c1', '#ffb547', '#ff7a6b', '#9be15d', '#ff8fb8', '#f5d06f', '#3fd0e8', '#ffa07a', '#6fe3b0', '#7fa8ff', '#c9d66b'];
const modColor = (id) => MODULE_COLORS[id % MODULE_COLORS.length];
function severity(f) {
  if (!S._sev) {
    const F = S.G.findings;
    S._sev = {};
    for (const c of F.cycles) for (const p of c) S._sev[p] = 'bad';
    for (const b of F.broken) S._sev[b.file] = 'bad';
    for (const x of F.hotspots || []) S._sev[x.file] ||= 'warn';
  }
  return S._sev[f.path];
}
const sevColor = (s) => (s === 'bad' ? css('--bad') : s === 'warn' ? css('--warn') : 'transparent');
const cxClass = (c) => (c >= 20 ? 'bad' : c >= 10 ? 'warn' : '');

/* ---------- boot ---------- */
const STEPS = [['fetch', 'Fetching the repository'], ['scan', 'Finding source files'], ['parse', 'Parsing code'], ['resolve', 'Resolving imports'], ['functions', 'Linking function calls'], ['graph', 'Building the dependency graph'], ['findings', 'Finding modules and issues']];
function paintLoading(phase, detail = null) {
  const i = STEPS.findIndex(([k]) => k === (/^(locating|cloning|updating)$/.test(phase) ? 'fetch' : phase));
  // Parsing is the long step on a big repository: it shows how far it got.
  const count = (j) => (j === i && detail?.total ? ` <span class="muted">${detail.done} of ${detail.total}</span>` : '');
  $('#loadSteps').innerHTML = STEPS.map(([, label], j) => `<li class="${j < i || phase === 'ready' ? 'done' : j === i ? 'now' : ''}">${label}${count(j)}</li>`).join('');
  window.btPaint?.(phase, detail);
}
// Progress (chapters, studied, lessons, checks, notes) is kept in <repo>/.codearch/progress.json by the
// server; localStorage stays as a fast copy. On load both are merged; each change is sent back.
// Everything kept in this browser per repository is keyed by a stable id of the folder (the server's hash of its normalised
// path), never by the folder's name: two repositories both called "app" must not share notes, chapters or checks.
const repoKey = () => S.repoId || S.G.root;
const PROGRESS_KEYS = (who = repoKey()) => ({ studied: studiedKey(who), chapters: chapKey(who), lessons: lessonKey(who), checks: `ca-check:${who}`, notes: `ca-notes:${who}` });
// Before ids, the keys held the folder's name. They move to the id once, only when the server confirms this repository (its
// name matches and what it saved overlaps what the old key holds) and no other repository of that name claimed them first.
function migrateLegacyKeys(srv) {
  const root = S.G.root, id = S.repoId;
  if (!id || id === root || srv.name !== root) return;
  try {
    const claim = localStorage.getItem('ca-claim:' + root);
    if (claim && claim !== id) return;
    const nk = PROGRESS_KEYS(id), ok = PROGRESS_KEYS(root); let any = false;
    for (const f of Object.keys(nk)) {
      const old = localStorage.getItem(ok[f]); if (old == null) continue;
      any = true;
      let ov; try { ov = JSON.parse(old); } catch { continue; }
      const remote = srv[f], mine = Array.isArray(ov) ? ov : Object.keys(ov || {}), saved = Array.isArray(remote) ? remote : Object.keys(remote || {});
      if (saved.length && mine.length && !mine.some((x) => saved.includes(x))) continue; // shares nothing with what this repository saved: not its
      if (localStorage.getItem(nk[f]) == null) { localStorage.setItem(nk[f], old); localStorage.removeItem(ok[f]); }
    }
    if (any) localStorage.setItem('ca-claim:' + root, id);
  } catch {}
}
// Every answer carries the id of the repository the server has open (x-repo-id). One that differs from this page's repository
// is from a repository opened in another tab: it is dropped, and the page says so instead of mixing the two.
let _repoGone = false;
function repoChanged() {
  if (_repoGone) return; _repoGone = true;
  const b = document.createElement('div');
  b.setAttribute('role', 'alert');
  b.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:99999;background:#1b1f27;color:#fff;border:1px solid #4fb3ff;border-radius:10px;padding:10px 16px;font:14px system-ui,sans-serif;box-shadow:0 8px 30px #0008';
  b.innerHTML = 'Another repository was opened in a different tab. <button style="margin-left:10px;padding:4px 10px;border-radius:6px;border:0;background:#4fb3ff;color:#06121c;cursor:pointer">Reload</button>';
  b.querySelector('button').onclick = () => { location.href = '/?home=1'; };
  document.body.appendChild(b);
}
{
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...a) => {
    // Same-origin API calls say which repository this page shows, so the server refuses writes meant for another one.
    const url = typeof a[0] === 'string' ? a[0] : a[0]?.url || '';
    if (S.repoId && /^\/api\//.test(url.replace(location.origin, ''))) {
      const init = { ...(a[1] || {}) }, h = new Headers(init.headers || (a[0] instanceof Request ? a[0].headers : undefined));
      if (!h.has('x-repo-id')) h.set('x-repo-id', S.repoId);
      init.headers = h; a = [a[0], init];
    }
    const r = await nativeFetch(...a);
    if (r.status === 409 && S.repoId) { const b = await r.clone().json().catch(() => null); if (b?.repoMismatch) { repoChanged(); throw new Error('another repository is open'); } }
    const id = r.headers.get('x-repo-id');
    if (id && S.repoId && id !== S.repoId) { repoChanged(); throw new Error('another repository is open'); }
    return r;
  };
}
async function hydrateProgress() {
  try {
    const srv = await (await fetch('/api/progress')).json();
    if (srv.error) return;
    if (S.G.repoId && srv.id && S.G.repoId !== srv.id) return; // the server has another repository open now
    if (srv.id) S.repoId = S.G.repoId || srv.id;
    migrateLegacyKeys(srv);
    const keys = PROGRESS_KEYS(); let differs = false;
    for (const [f, k] of Object.entries(keys)) {
      let local; try { local = JSON.parse(localStorage.getItem(k) || 'null'); } catch { local = null; }
      const remote = srv[f];
      let merged;
      if (f === 'notes') { merged = { ...(remote || {}) }; for (const [id, n] of Object.entries(local || {})) if (!merged[id] || String(n.at || '') > String(merged[id].at || '')) merged[id] = n; }
      else merged = [...new Set([...(remote || []), ...(Array.isArray(local) ? local : [])])];
      if (JSON.stringify(merged) !== JSON.stringify(remote)) differs = true;
      try { localStorage.setItem(k, JSON.stringify(merged)); } catch {}
    }
    S._studied = S._chap = S._lessons = S._notes2 = undefined;
    if (differs) for (const f of Object.keys(keys)) pushProgress(f);
  } catch {}
}
const _pushTimers = {};
function pushProgress(field) {
  clearTimeout(_pushTimers[field]);
  _pushTimers[field] = setTimeout(() => {
    try { const v = JSON.parse(localStorage.getItem(PROGRESS_KEYS()[field]) || 'null'); if (v) fetch('/api/progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [field]: v, id: S.repoId || undefined }) }).catch(() => {}); } catch {}
  }, 400);
}
async function boot() {
  const setup = await (await fetch('/api/setup')).json();
  S.firstRun = !setup.done;
  // The root always opens at home. Inside a repository (this tab opened one, or reloads it) the flag keeps you there.
  const q = new URLSearchParams(location.search);
  let inRepo = false; try { inRepo = sessionStorage.getItem('ca-in') === '1'; } catch {}
  if (q.has('home') || q.has('repo') || !inRepo) { try { sessionStorage.removeItem('ca-in'); } catch {} return showHome(null, q.get('repo')); }
  paintLoading('starting');
  for (;;) {
    try {
      S.status = await (await fetch('/api/status')).json();
      if (S.status.phase === 'home') return showHome(S.status.openError);
      if (S.status.phase === 'error') { $('#loadTitle').textContent = 'Analysis failed'; $('#loadError').textContent = S.status.error; $('#loadError').classList.remove('hidden'); return; }
      paintLoading(S.status.phase, S.status.detail);
      if (S.status.phase === 'ready') break;
    } catch { $('#loadTitle').textContent = 'Waiting for the server'; }
    await new Promise((r) => setTimeout(r, 300));
  }
  { const gr = await fetch('/api/graph?lean=1'); S.lean = gr.headers.get('x-lean') === '1'; S.G = await gr.json(); S.repoId = S.G.repoId || gr.headers.get('x-repo-id') || null; } // per function details (behavior, doc, tierWhy) come with each file: ensureDetail
  try { sessionStorage.setItem('ca-in', '1'); } catch {}
  await hydrateProgress();
  S.knowledge = (await (await fetch('/api/knowledge')).json()).text || '';
  for (const e of S.G.fnEdges) { if (!S.callersOf.has(e.to)) S.callersOf.set(e.to, []); S.callersOf.get(e.to).push(e.from); }
  for (const p of Object.keys(S.G.files)) { const d = p.split('/'); const depth = S.G.stats.logic <= 60 ? d.length - 1 : 1; for (let i = 1; i <= depth; i++) S.open.add(d.slice(0, i).join('/')); }
  S.mode = S.G.modules.length > 2 && S.G.stats.logic > 12 ? 'modules' : 'files';
  document.title = `${S.G.root} · CodeArch`;
  $('#repoName').textContent = S.G.root;
  renderStatus(); renderTree(); renderOverview(); renderDetails(); setupChat(); renderNav(); go(S.view || 'overview');
  loadLearned().then(() => { if (S.view === 'lessons') renderLearn(); });
  fetch('/api/kb').then((r) => r.json()).then((k) => { S.kb = k; }).catch(() => {});
  if (window.btDone) await window.btDone(); else $('#loading').remove();
  if (typeof cxFromCli === 'function') cxFromCli();
  pollLocal();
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
// The models pill in the top bar says, in two words, what is reading the code; its panel says the rest.
function renderStatus() { if (typeof renderModels === 'function') renderModels(); }

/* ---------- local model: summaries written on this machine land while you browse ---------- */
// Best text for an item: what the local model wrote after reading the code, else the static facts.
const sumOf = (x) => x?.llm || x?.summary || '';
// How much attention a function needs: rules decide the ends, the local model the middle.
const TIER = { trivial: { label: 'Simple', cls: '' }, easy: { label: 'Straightforward', cls: 'good' }, hard: { label: 'Worth studying', cls: 'warn' } };
const tierColor = (t) => (t === 'hard' ? css('--warn') : t === 'easy' ? css('--good') : css('--line2'));
const byLabel = (fn) => (fn.llmBy === 'cloud' ? 'written by the cloud model' : fn.llm ? 'written by the local model' : 'from static analysis');
// Who has read a function: 'cloud' (AI), 'local' (Qwen) or nobody yet.
const readBy = (fn) => fn.read || (fn.llmBy === 'cloud' ? 'cloud' : fn.llm ? 'local' : null);
function readOf(f) {
  const fns = uniqFns(f);
  return { n: fns.length, r: fns.filter(readBy).length, ai: fns.filter((fn) => readBy(fn) === 'cloud').length };
}
// Changed since the last visit: a letter like an editor's git marks (A added, M changed).
const changeMark = (p) => { const c = S.G?.changes; if (!c) return ''; const k = c.files.added.includes(p) ? 'A' : c.files.changed.includes(p) ? 'M' : ''; return k ? `<span class="chg chg-${k}" title="${k === 'A' ? 'New' : 'Changed'} since your last visit">${k}</span>` : ''; };
// A small ring that fills as Qwen reads the file's functions; full and quiet once done.
function readRing(f) {
  if (!f || !S.local || S.local.status === 'off') return '';
  const { n, r, ai } = readOf(f);
  if (!n) return '';
  const pct = Math.round((100 * r) / n);
  return `<span class="rring ${r === n ? 'full' : ''}" style="--p:${pct}%" title="${r === n ? (n === 1 ? 'Its function is read' : `All ${n} functions read`) : `${r} of ${plural(n, 'function')} read`}${ai ? `, ${ai} by AI` : ''}"></span>`;
}
// Functions worth a closer look, foundations first so each builds on what was read before.
// The study path: functions worth studying, each after the hard functions it relies on, so every
// step builds on ones already read. Ties follow the file reading order (foundations first).
function studyList() {
  if (S._study && S._studyFor === S.G && S._studyN === studyCount()) return S._study;
  const rank = new Map(S.G.readingOrder.map((p, i) => [p, i]));
  const hard = [];
  for (const p of S.G.readingOrder) for (const fn of uniqFns(S.G.files[p])) if (fn.tier === 'hard') hard.push(`${p}#${fn.name}`);
  const isHard = new Set(hard), seen = new Set(), out = [];
  const visit = (id) => {
    if (seen.has(id)) return; seen.add(id);
    const fn = fnById(id);
    [...new Set(fn.out)].filter((c) => isHard.has(c)).sort((a, b) => rank.get(a.split('#')[0]) - rank.get(b.split('#')[0])).forEach(visit);
    out.push({ p: id.slice(0, id.indexOf('#')), fn, id });
  };
  hard.forEach(visit);
  S._study = out; S._studyFor = S.G; S._studyN = studyCount();
  return out;
}
const studyCount = () => Object.values(S.G.files).reduce((n, f) => n + f.functions.filter((fn) => fn.tier === 'hard').length, 0);
// What the learner has marked as understood, per repository, kept in this browser.
const studiedKey = (who = repoKey()) => `ca-studied:${who}:${Object.keys(S.G.files).length}`;
function studied() {
  if (!S._studied) { try { S._studied = new Set(JSON.parse(localStorage.getItem(studiedKey()) || '[]')); } catch { S._studied = new Set(); } }
  return S._studied;
}
function toggleStudied(id) {
  const set = studied();
  set.has(id) ? set.delete(id) : set.add(id);
  try { localStorage.setItem(studiedKey(), JSON.stringify([...set])); } catch {}
  pushProgress('studied');
}
const nextToStudy = (afterId = null) => { const list = studyList(), done = studied(); const i = afterId ? list.findIndex((x) => x.id === afterId) : -1; return list.slice(i + 1).find((x) => !done.has(x.id)) || list.find((x) => !done.has(x.id) && x.id !== afterId) || null; };
async function pollLocal() {
  clearTimeout(S.localTimer);
  let r;
  // away=1 while the tab is hidden: the quiet pace pauses the background read until the app is back.
  try { r = await (await fetch('/api/local?since=' + (S.localSeq || 0) + (document.hidden ? '&away=1' : ''))).json(); } catch { r = null; }
  if (!r) { S.localTimer = setTimeout(pollLocal, 4000); return; }
  S.local = r;
  // The server restarted its local job (seq went back): read it from the start again.
  if (typeof r.seq === 'number' && r.seq < (S.localSeq || 0)) S.localSeq = 0;
  applyUpdates(r.updates || []);
  if ((r.updates || []).some((u) => u.kind === 'area') || (r.status === 'done' && (r.updates || []).some((u) => u.kind === 'mod'))) { if (S.view === 'overview' && !S.status.building) renderOverview(); }
  renderLocalStatus(); renderActivity();
  if (['running', 'checking', 'waiting', 'gpu-busy'].includes(r.status) || (r.status === 'done' && Date.now() < (S.localWait || 0))) S.localTimer = setTimeout(pollLocal, r.background === false ? 2500 : 1500);
}
// Back on the tab: tell the server at once so a paused background read resumes.
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.local?.status === 'running') pollLocal(); });
// Summaries arriving from the local or cloud pass, in sequence.
function applyUpdates(list) {
  let touched = false, readTouched = false;
  for (const u of list) {
    S.localSeq = Math.max(S.localSeq || 0, u.seq);
    if (u.kind === 'fn') {
      const [p, n] = u.id.split('#'); const fn = S.G.files[p]?.functions.find((x) => x.name === n);
      if (fn) { if (u.text) fn.llm = u.text; if (u.how) fn.how = u.how; if (u.by) fn.llmBy = u.by; if (u.read) fn.read = fn.read === 'cloud' ? 'cloud' : u.read; if (u.deep) fn.deep = true; if (u.local) fn.llmLocal = u.local; if (u.howLocal) fn.howLocal = u.howLocal; if (u.tier) { fn.tier = u.tier; fn.tierBy = u.tierBy; fn.tierWhy = u.tierWhy; } }
      if (S.sel === p) touched = true;
      readTouched = true;
    }
    if (u.kind === 'file' && S.G.files[u.id]) { S.G.files[u.id].llm = u.text; if (S.sel === u.id) touched = true; }
    if (u.kind === 'mod' && S.G.modules[+u.id]) { S.G.modules[+u.id].llm = u.text; touched = touched || S.modSel === +u.id; }
    if (u.kind === 'area') { const a = (S.G.areas || []).find((x) => x.id === +u.id); if (a) a.llm = u.text; }
    if (u.kind === 'area' && S.areaSel === +u.id) touched = true;
    if (u.kind === 'idea' && u.name) { (S.G.ideaNotes ||= {})[u.id] = { name: u.name, what: u.what }; if (S.view === 'ideas' && typeof renderIdeas === 'function') renderIdeas(true); }
    if (u.kind === 'link') { (S.G.linkNotes ||= {})[u.id] = u.text; if (S.linkSel === u.id) touched = true; }
    if (u.kind === 'mlink') (S.G.moduleLinkNotes ||= {})[u.id] = u.text;
    if (u.kind === 'conc') { for (const [id, c] of Object.entries(u.entries || {})) S.G.concepts[id] = { ...(S.G.concepts[id] || {}), ...c }; const f = S.G.files[u.id]; if (f) { f.llmConcepts = u.items; for (const x of u.items || []) if (!(f.concepts || []).includes(x.id)) (f.concepts ||= []).push(x.id); } S.conceptsChanged = true; }
  }
  if (list.length && S.view === 'breakdown') { clearTimeout(S.bdTimer); S.bdTimer = setTimeout(renderBreakdown, 500); }
  // Read marks in the tree and outline, redrawn at most once a second while Qwen reads.
  if (readTouched && !S.readTimer) S.readTimer = setTimeout(() => { S.readTimer = null; renderTree(); renderOutline(); }, 1000);
  if (S.conceptsChanged) { S.conceptsChanged = false; clearTimeout(S.learnTimer); S.learnTimer = setTimeout(() => { if (S.view === 'lessons') renderLearn(); renderNav(); }, 400); }
  if (touched) { if (S.areaSel != null && !S.sel && S.modSel == null && !S.linkSel) showArea(S.areaSel); else if (S.linkSel && !S.sel) { const ed = S.G.edges.find((x) => `${x.from}>${x.to}` === S.linkSel); if (ed) showLink(ed); } else renderDetails(); }
}
// Tell the local model what the learner is looking at, so it reads that first.
const focusSent = new Set();
function focusLocal(ids) {
  const fresh = ids.filter((id) => !focusSent.has(id));
  if (!fresh.length || !['running', 'checking', 'done'].includes(S.local?.status)) return;
  fresh.forEach((id) => focusSent.add(id));
  S.localWait = Date.now() + 90000; // asked after the background pass: keep listening for the answer
  postJson('/api/local/focus', { ids: fresh }).catch(() => {});
  clearTimeout(S.localTimer); S.localTimer = setTimeout(pollLocal, 800);
}
const fileFnIds = (p) => (S.G.files[p]?.functions || []).filter((fn) => fn.tier !== 'trivial').map((fn) => `${p}#${fn.name}`);
// What an AI button will cost, shown on it before it is pressed ("saved" when an answer is kept).
S.costs = new Map();
const costText = (r) => (!r || r.tokens == null ? '' : r.saved || r.tokens === 0 ? 'saved' : r.tokens < 1000 ? `~${Math.max(10, Math.round(r.tokens / 10) * 10)} tokens` : `~${(r.tokens / 1000).toFixed(1)}k tokens`);
const costTag = (kind, id = '') => !S.status?.ai ? '' : `<span class="cost" data-cost="${esc(kind + '|' + id)}">${esc(costText(S.costs.get(kind + '|' + id)))}</span>`;
// A question to Ask AI reads a cached map of the repository plus the parts it opens: about 3k to 6k.
S.costs.set('ask|', { tokens: 4500 });
// Estimates are asked once each; when one lands, every tag on screen for it is filled (the panel may
// have been drawn again meanwhile).
const costAsked = new Set();
function paintCosts() {
  for (const el of $$('[data-cost]')) {
    const k = el.dataset.cost; if (!S.costs.has(k)) continue;
    const t = costText(S.costs.get(k));
    el.textContent = t;
    el.title = k.startsWith('ask|') ? 'A question usually uses 3k to 6k tokens' : t === 'saved' ? 'Answered before: no tokens' : 'Tokens this request will use, roughly';
  }
}
function fillCosts() {
  if (!S.status?.ai) return;
  paintCosts();
  for (const el of $$('[data-cost]')) {
    const k = el.dataset.cost, i = k.indexOf('|');
    if (S.costs.has(k) || costAsked.has(k)) continue;
    costAsked.add(k);
    fetch(`/api/estimate?kind=${encodeURIComponent(k.slice(0, i))}&id=${encodeURIComponent(k.slice(i + 1))}`).then((r) => r.json())
      .then((r) => { S.costs.set(k, r); paintCosts(); }).catch(() => {}).finally(() => costAsked.delete(k));
  }
}
async function explainFn(id) {
  S.costs.delete('fn|' + id);
  S.explaining = id; renderDetails();
  try {
    const r = await postJson('/api/explain-fn', { id });
    if (r.error) S.explainError = r.error; else { S.explainError = null; applyUpdates(r.updates || []); }
  } catch { S.explainError = 'Could not reach the server.'; }
  S.explaining = null; renderDetails();
}
function renderLocalStatus() {
  const L = S.local || {};
  $('#gpuAsk').classList.toggle('hidden', L.status !== 'gpu-busy');
  if (L.status === 'gpu-busy') $('#gpuAskText').textContent = `${L.gpu || 'Another program is using it'}. The local model would run slowly next to it.`;
  renderStatus();
}
$('#gpuAsk').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-gpu]'); if (!b) return;
  $('#gpuAsk').classList.add('hidden');
  await postJson('/api/local/device', { choice: b.dataset.gpu, remember: $('#gpuRemember').checked }).catch(() => {});
  clearTimeout(S.localTimer); S.localTimer = setTimeout(pollLocal, 500);
});
/* ---------- setup: AI provider, key, model, GitHub. First run and Settings ---------- */
const PROVIDER_INFO = {
  anthropic: { name: 'Anthropic', sub: 'Claude models', url: 'https://console.anthropic.com/settings/keys', prefix: 'sk-ant-...' },
  openai: { name: 'OpenAI', sub: 'GPT models', url: 'https://platform.openai.com/api-keys', prefix: 'sk-...' },
};
const postJson = async (url, body) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
/* ---------- home: recent repos, open by URL or path ---------- */
function ago(iso) {
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 60) return min < 2 ? 'just now' : `${min} min ago`;
  if (min < 1440) return plural(Math.round(min / 60), 'hour') + ' ago';
  return plural(Math.round(min / 1440), 'day') + ' ago';
}
// Cytoscape warns once about a custom wheel sensitivity (ours is deliberate, a gentler zoom): keep that out of the console.
function cytoscapeQuiet(o) { const w = console.warn; console.warn = () => {}; try { return cytoscape(o); } finally { console.warn = w; } }
let HOME_GONE = false; // show the moved or deleted entries
async function showHome(error, suggest) {
  $('#loading').classList.add('hidden');
  $('#home').classList.remove('hidden');
  document.body.classList.add('at-home');
  const err = $('#homeError');
  err.textContent = error || ''; err.classList.toggle('hidden', !error);
  const all = (await (await fetch('/api/recent?all=1')).json()).filter((r) => r.missing || !/[\\/](temp|tmp)[\\/]/i.test(r.root || ''));
  const recent = all.filter((r) => !r.missing), gone = all.filter((r) => r.missing); // folders that moved or were deleted wait behind a quiet toggle
  // The repository passed on the command line (or in ?repo=) comes first and is highlighted; opening it is your choice.
  if (!suggest) { try { suggest = (await (await fetch('/api/status')).json()).suggest?.target || null; } catch {} }
  let sug = null;
  if (suggest) {
    const same = (r) => r.root === suggest || r.url === suggest || r.name === suggest;
    sug = recent.find(same) || { name: suggest.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || suggest, root: suggest, url: /^(https?:|git@)/.test(suggest) ? suggest : null, opened: null };
    recent.splice(0, recent.length, sug, ...recent.filter((r) => r !== sug));
  }
  // Each recent repository as a card: where it lives, when it was opened, how far the guide got.
  const progress = (r) => { try { const d = JSON.parse(localStorage.getItem(`ca-chapters:${r.id || r.name}`) || '[]'); return d.length; } catch { return 0; } };
  const host = (r) => (r.url ? r.url.replace(/^https?:\/\/(www\.)?/, '') : r.root.replace(/\\/g, '/').split('/').slice(-3, -1).join('/'));
  const goneHtml = (list) => `<div class="rc-gone"><button class="link-btn" data-gone="toggle" aria-expanded="${HOME_GONE}">${list.length} moved or deleted, ${HOME_GONE ? 'hide' : 'show'}</button></div>${HOME_GONE ? `<div class="recent-grid">${list.map((r) => `<div class="recent missing"><div class="rc-top"><span class="rc-kind">Not found</span><button class="r-x" data-remove="${esc(r.id)}" title="Remove from recent" aria-label="Remove ${esc(r.name)} from recent">×</button></div><b>${esc(r.name)}</b><span class="rc-path">${esc(r.root.replace(/\\/g, '/'))}</span></div>`).join('')}</div>` : ''}`;
  $('#homeRecent').innerHTML = recent.length || gone.length ? `<div class="home-sec"><span>Recent</span></div>${recent.length ? `<div class="recent-grid">${recent.map((r) => { const n = progress(r);
    const isSug = r === sug;
    return `<div class="recent${isSug ? ' sug' : ''}" data-target="${esc(r.url || r.root)}" role="button" tabindex="0"><div class="rc-top"><span class="rc-kind">${isSug ? '<span class="sug-tag">Suggested</span>' : r.url ? 'GitHub' : 'Folder'}</span><button class="r-x" data-remove="${esc(r.id)}" title="Remove from recent" aria-label="Remove ${esc(r.name)} from recent">×</button></div><b>${esc(r.name)}</b><span class="rc-path">${esc(host(r))}</span><div class="rc-foot"><span>${isSug ? 'Open ' + esc(r.name) : r.opened ? ago(r.opened) : ''}</span>${n ? `<span class="rc-prog"><i style="width:${Math.min(100, Math.round(100 * n / 7))}%"></i></span>` : ''}</div></div>`; }).join('')}</div>` : ''}${gone.length ? goneHtml(gone) : ''}` : '';
  if (typeof renderModels === 'function') renderModels();
  if (S.firstRun && typeof frShow === 'function') frShow();
  if (sug && !$('#homeInput').value) $('#homeInput').value = suggest;
  $('#homeInput').focus();
}
async function openTarget(target) {
  const res = await fetch('/api/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target }) });
  if (!res.ok) return showHome((await res.json().catch(() => ({}))).error || 'Could not open that.');
  try { sessionStorage.setItem('ca-in', '1'); } catch {}
  location.href = '/'; // fresh page: loading screen, then the repo (or home with the error)
}
$('#homeForm').addEventListener('submit', (e) => { e.preventDefault(); const t = $('#homeInput').value.trim(); if (t) openTarget(t); });
$('#homeRecent').addEventListener('click', async (e) => {
  const x = e.target.closest('[data-remove]');
  if (x) { await fetch('/api/recent/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: x.dataset.remove }) }); return showHome(); }
  if (e.target.closest('[data-gone]')) { HOME_GONE = !HOME_GONE; return showHome(); }
  const r = e.target.closest('[data-target]'); if (r) openTarget(r.dataset.target);
});
$('#homeRecent').addEventListener('keydown', (e) => { const r = e.target.closest('[data-target]'); if (r && e.key === 'Enter') openTarget(r.dataset.target); });
$('#homeBrowse').addEventListener('click', async () => {
  const b = $('#homeBrowse'); b.disabled = true;
  try {
    const { path } = await (await fetch('/api/pick-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    if (path) { $('#homeInput').value = path; openTarget(path); }
  } finally { b.disabled = false; }
});
$('#homeSettings').addEventListener('click', () => openSettings());
$('#homeModels').addEventListener('click', () => openSettings());
$('#homeBtn').addEventListener('click', () => { location.href = '/?home=1'; });

/* ---------- spaces, pages & panes ---------- */
// Four spaces in the top bar. Understand and Contribute hold several pages, shown as tabs under it.
const VIEWS = ['overview', 'story', 'ideas', 'breakdown', 'map', 'code', 'lessons', 'stack', 'present', 'health', 'contribute'];
const SPACES = { understand: ['overview', 'ideas', 'breakdown', 'stack', 'lessons'], story: ['story'], map: ['map'], code: ['code'], contribute: ['contribute', 'health'] };
const spaceOf = (v) => Object.keys(SPACES).find((k) => SPACES[k].includes(v)) || 'understand';
S.lastIn = {}; S.ctab = 'start';
function go(view) {
  if (SPACES[view]) view = S.lastIn[view] || SPACES[view][0];
  if (!VIEWS.includes(view)) view = 'overview';
  S.view = view; S.lastIn[spaceOf(view)] = view;
  $$('#spaces [data-space]').forEach((b) => b.classList.toggle('on', b.dataset.space === spaceOf(view)));
  $$('#main .view').forEach((v) => v.classList.toggle('on', v.id === view));
  renderSubnav();
  syncPanel();
  if (view === 'map') { if (!S.cy || (S.mode === 'calls' && graphElements.last?.center !== callsFocus())) renderGraph(); else { S.cy.resize(); if (S.cyFit) { S.cy._moved = false; fitMap(S.cy); S.cyFit = false; } highlightGraph(); } }
  if (view === 'code') renderCodeView();
  if (view === 'lessons') { renderLearn(); renderLesson(); focusConcepts(); }
  if (view === 'present') renderPresent();
  if (view === 'ideas' && typeof renderIdeas === 'function') renderIdeas();
  if (view === 'story' && typeof renderStory === 'function') renderStory();
  if (view === 'stack' && typeof renderStack === 'function') renderStack();
  if (view === 'breakdown') renderBreakdown();
  if (view === 'health') renderInsights(S.healthOpen);
  if (view === 'contribute') { renderContribute(); showCtab(); }
  hideTip();
}
// Tabs under the top bar for the spaces that hold more than one page.
function renderSubnav() {
  const el = $('#subnav'), sp = spaceOf(S.view);
  if (!S.G || (sp !== 'understand' && sp !== 'contribute')) { el.classList.add('hidden'); return; }
  const tab = (id, label, on, n = '') => `<button data-sub="${id}" class="${on ? 'on' : ''}">${label}${n !== '' && n !== 0 ? `<em>${n}</em>` : ''}</button>`;
  const used = Object.values(S.G.concepts || {}).filter((c) => c.count || c.fileCount).length;
  const ch = chapterState();
  if (sp === 'understand') {
    el.innerHTML = `<div class="sub-tabs">${tab('overview', 'Guide', S.view === 'overview', ch.total ? `${ch.done}/${ch.total}` : '')}${tab('ideas', 'Ideas', S.view === 'ideas', (S.G.ideas || []).length || '')}${tab('breakdown', 'Breakdown', S.view === 'breakdown')}${tab('stack', 'Stack', S.view === 'stack')}${tab('lessons', 'Lessons', S.view === 'lessons', used || '')}${S.view === 'present' ? tab('present', 'Present', true) : ''}</div>${typeof shareMenu === 'function' ? shareMenu() : ''}`;
  } else {
    const F = S.G.findings, bad = F.cycles.length + F.broken.length;
    const good = (S.gh?.issues || []).filter((i) => i.good && !i.assigned).length;
    el.innerHTML = `<div class="sub-tabs">${tab('contribute:start', 'Start here', S.view === 'contribute' && S.ctab === 'start')}${S.gh?.github ? tab('contribute:issues', 'Issues', S.view === 'contribute' && S.ctab === 'issues', good || '') : ''}${tab('contribute:change', 'Your change', S.view === 'contribute' && S.ctab === 'change')}${tab('health', 'Health', S.view === 'health', bad || '')}</div>`;
  }
  el.classList.remove('hidden');
}
function showCtab() { $$('#contribute .ctab').forEach((x) => x.classList.toggle('hidden', x.dataset.ctab !== S.ctab)); $('#contribute').scrollTop = 0; }
$('#subnav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sub]'); if (!b) return;
  const [v, t] = b.dataset.sub.split(':');
  if (t) S.ctab = t;
  go(v);
});
$('#spaces').addEventListener('click', (e) => { const b = e.target.closest('[data-space]'); if (b) go(b.dataset.space); });
// Details sit beside the map and the code. Reading pages keep the full width until something is picked.
function syncPanel() {
  // on a phone the details are a sheet over the view: closed until something is picked
  const open = S.panelFor?.[S.view] ?? (['map', 'code'].includes(S.view) && !matchMedia('(max-width: 760px)').matches);
  $('#app').classList.toggle('no-insp', !open);
  $('#panelBtn').classList.toggle('on', open);
  $('#panelBtn').classList.toggle('hidden', !['map', 'code'].includes(S.view));
  if (S.cy && S.view === 'map') setTimeout(() => S.cy.resize(), 0);
}
function setPanel(open) { (S.panelFor ||= {})[S.view] = open; syncPanel(); }
// Older links name the former side panes; each now has its own page.
function showPane(pane) {
  if (pane === 'issues' || pane === 'changes') { S.ctab = pane === 'issues' ? 'issues' : 'change'; return go('contribute'); }
  go({ files: 'code', learn: 'lessons', insights: 'health' }[pane] || pane);
}
// Counts beside the space names.
function renderNav() {
  if (!S.G) return;
  const good = (S.gh?.issues || []).filter((i) => i.good && !i.assigned).length;
  $('#navContribute').textContent = good || '';
  $('#codeCount').textContent = S.tabs.length || '';
  renderSubnav();
}
function continueJourney() {
  const ch = chapterState();
  if (ch.next) { go('overview'); setTimeout(() => $('#g-' + ch.next.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30); return; }
  const n = nextToStudy(); if (n) gotoFn(n.p, n.fn.name);
}
function showInsp(which) {
  if (which === 'ask' && $('#app').classList.contains('no-insp')) setPanel(true);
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
  // VS Code look: chevrons for folders, a small language badge for files, indent guides.
  const guides = (depth) => Array.from({ length: depth }, (_, i) => `<i class="ig" style="left:${17 + i * 12}px"></i>`).join('');
  const walk = (node, depth) => {
    const kids = [...node.children.values()].sort((a, b) => (a.file - b.file) || a.name.localeCompare(b.name));
    for (const c of kids) {
      const pad = `padding-left:${10 + depth * 12}px`;
      if (c.file) {
        const f = S.G.files[c.path];
        const sev = f && severity(f);
        const sel = S.activeTab === c.path || (S.view !== 'code' && S.sel === c.path);
        out.push(`<div class="node ${f ? '' : 'dim'} ${sel ? 'sel' : ''} ${hits?.has(c.path) ? 'hit' : ''}" style="${pad}" data-path="${esc(c.path)}">${guides(depth)}<span class="chev"></span>${fileIcon(c.name)}<span class="name">${esc(c.name)}</span>${changeMark(c.path)}${readRing(f)}${sev ? `<span class="flag" title="${sev === 'bad' ? 'Has a problem' : 'Needs attention'}" style="background:${sevColor(sev)}"></span>` : ''}<span class="badge">${f ? '' : esc(skippedKind()[c.path] || '')}</span></div>`);
      } else {
        const n = count(c);
        const open = S.open.has(c.path);
        out.push(`<div class="node ${n ? '' : 'dim'}" style="${pad}" data-dir="${esc(c.path)}">${guides(depth)}<span class="chev ${open ? 'open' : ''}"><svg viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg></span><span class="name">${esc(c.name)}</span><span class="badge">${n || ''}</span></div>`);
        if (open) walk(c, depth + 1);
      }
    }
  };
  walk(tree, 0);
  $('#tree').innerHTML = out.join('') || '<div class="empty">No source files</div>';
}
// File type badge, coloured like the usual editor icons.
const FILE_ICONS = { js: ['JS', '#e8c547'], mjs: ['JS', '#e8c547'], cjs: ['JS', '#e8c547'], jsx: ['JSX', '#4fc1e9'], ts: ['TS', '#3b8eea'], tsx: ['TSX', '#3b8eea'], mts: ['TS', '#3b8eea'], py: ['PY', '#4b8bbe'], go: ['GO', '#00add8'], rs: ['RS', '#dea584'], java: ['JV', '#e76f00'], kt: ['KT', '#e8833a'], rb: ['RB', '#e0115f'], php: ['PHP', '#8892bf'], cs: ['C#', '#4caf7d'], c: ['C', '#659ad2'], h: ['H', '#6fa8dc'], cpp: ['C++', '#659ad2'], swift: ['SW', '#f05138'], md: ['MD', '#7aa7ff'], json: ['{}', '#cbcb41'], yml: ['YML', '#cb4b16'], yaml: ['YML', '#cb4b16'], html: ['<>', '#e44d26'], css: ['#', '#42a5f5'], sh: ['$', '#89e051'], toml: ['TML', '#9c4221'], lua: ['LUA', '#6c78ff'], dart: ['DT', '#40c4ff'] };
function fileIcon(name) { const [t, c] = FILE_ICONS[name.split('.').pop().toLowerCase()] || ['·', 'var(--text3)']; return `<span class="fi" style="color:${c}">${esc(t)}</span>`; }
$('#tree').addEventListener('click', (e) => {
  const n = e.target.closest('.node'); if (!n) return;
  if (n.dataset.dir) { S.open.has(n.dataset.dir) ? S.open.delete(n.dataset.dir) : S.open.add(n.dataset.dir); renderTree(); return; }
  openFile(n.dataset.path);
});
// Outline: the functions of the open file, in order, like the editor's outline view.
function renderOutline() {
  const el = $('#outline'); if (!el) return;
  const f = S.G.files[S.activeTab];
  $('#outlineName').textContent = f ? base(f.path) : '';
  if (!f) { el.innerHTML = '<div class="ol-empty">Open a file to see its functions.</div>'; return; }
  const fns = uniqFns(f).sort((a, b) => a.line - b.line);
  el.innerHTML = fns.length ? fns.map((fn) => { const id = `${f.path}#${fn.name}`;
    return `<div class="ol-row ${S.sel === f.path && S.fnSel === fn.name ? 'sel' : ''} ${S.local && S.local.status !== 'off' && !readBy(fn) ? 'unread' : ''}" data-ol="${esc(fn.name)}" data-goto="${esc(id)}"><span class="ok">ƒ</span><span class="name">${esc(fn.name)}</span>${studied().has(id) ? '<span class="tick" title="Understood">✓</span>' : fn.tier === 'hard' ? `<span class="r-dot" title="Worth studying" style="background:${css('--warn')}"></span>` : ''}</div>`; }).join('')
    : '<div class="ol-empty">No functions in this file.</div>';
}
$('#outline').addEventListener('click', (e) => { const r = e.target.closest('[data-ol]'); if (r) gotoFn(S.activeTab, r.dataset.ol); });
$('#showAll').addEventListener('change', (e) => { S.showAll = e.target.checked; renderTree(); });
function revealInTree(p) {
  const parts = p.split('/');
  for (let i = 1; i < parts.length; i++) S.open.add(parts.slice(0, i).join('/'));
  renderTree();
  $(`#tree .node[data-path="${CSS.escape(p)}"]`)?.scrollIntoView({ block: 'nearest' });
}

/* ---------- module notes ---------- */
function moduleNotes() {
  // First sentence of each "### module" section in the AI explanation, when present.
  if (S._notes && S._notesFor === S.knowledge) return S._notes;
  S._notes = {}; S._notesFor = S.knowledge;
  const re = /^###\s+(.+)\n+([\s\S]*?)(?=\n###\s|\n##\s|(?![\s\S]))/gm;
  let m;
  while ((m = re.exec(S.knowledge))) {
    const text = m[2].replace(/^[-*]\s+/gm, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
    S._notes[m[1].trim()] = (text.match(/^.*?[.!?](\s|$)/) || [text])[0].slice(0, 180);
  }
  return S._notes;
}
const moduleBlurb = (m) => m.llm || moduleNotes()[m.name] || m.summary || m.files.slice(0, 3).map(base).join(', ');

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
    { key: 'study', title: 'Study path', sev: '', items: studyList(), row: (x, k) => `<div class="d-link" data-goto="${esc(x.id)}"><span class="r-dot" style="background:${studied().has(x.id) ? css('--good') : css('--warn')}"></span><span class="t">${k + 1}. ${esc(x.fn.name)}</span><span class="m">${studied().has(x.id) ? 'understood' : esc(base(x.p))}</span></div>` },
    { key: 'together', title: 'Change together, no import between them', sev: '', items: F.hiddenLinks || [], row: (x) => `<div class="d-link" data-sel="${esc(x.a)}"><span class="t">${esc(base(x.a))} + ${esc(base(x.b))}</span><span class="m">${x.n} commits</span></div>` },
    { key: 'undeclared', title: 'Libraries no manifest lists', sev: 'bad', items: (S.G.deps?.libs || []).filter((l) => l.status === 'undeclared'), row: (l) => `<div class="d-link" data-open="${esc(l.uses[0]?.file || '')}" data-line="${l.uses[0]?.line || 1}"><span class="t">${esc(l.name)}</span><span class="m">${esc(l.eco)} · ${l.fileCount} files</span></div>` },
    { key: 'owner', title: 'Known by one person', sev: '', items: F.oneOwner || [], row: (x) => fileLink(x.file, `${x.owner} · ${x.impact} affected`) },
    { key: 'reading', title: 'Reading path', sev: '', items: S.G.readingOrder, row: (p) => fileLink(p, `layer ${S.G.files[p].layer}`) },
    { key: 'hubs', title: 'Most depended on', sev: '', items: F.hubs, row: (x) => fileLink(x.file, `${x.impact} affected`) },
    { key: 'placement', title: 'Cycles that moving a function would fix', sev: 'warn', items: F.placementCycles || [], row: (c) => `<div class="d-link" data-sel="${esc(c.files[0])}"><span class="t">${c.files.map(base).map(esc).join(' → ')}</span><span class="m">${esc(c.move.map((u) => u.split('#')[1] + '()').slice(0, 3).join(', '))}</span></div>` },
    { key: 'incidental', title: 'Links only through movable functions', sev: '', items: F.incidental, row: (x) => `<div class="d-link" data-sel="${esc(x.from)}"><span class="t">${esc(base(x.from))} → ${esc(base(x.to))}</span><span class="m">${esc((x.via || []).map((u) => u.split('#')[1] + '()').join(', '))}</span></div>` },
    { key: 'orphans', title: 'Orphan files', sev: '', items: F.orphans, row: (p) => fileLink(p) },
    { key: 'starter', title: 'Good first files', sev: 'good', items: F.starter, row: (p) => fileLink(p, `${S.G.files[p].loc} lines`) },
  ];
}
// What each finding means, in one line, so a newcomer knows why it matters.
const INSIGHT_WHY = {
  together: 'Files that keep changing in the same commits though neither imports the other. Change one, check the other.',
  undeclared: 'Imported in the code but not in package.json, requirements or another manifest. A fresh install will fail there.',
  broken: 'Imports that point at nothing. The code will fail where they run.',
  cycles: 'Files that need each other in a loop. Changing one can ripple back to itself.',
  hotspots: 'Complex files many others rely on. Change them with care and tests.',
  complex: 'Functions with many branches. Read them slowly.',
  untested: 'Files many others depend on, with no test touching them.',
  misplaced: 'Files that talk more to another section than to their own.',
  dead: 'Functions nothing seems to call. Check before deleting: they may be used dynamically.',
  unused: 'Exported names no file imports.',
  study: 'The functions that carry the logic, each after the ones it relies on.',
  owner: 'Files only one person has changed recently. Ask them before big changes.',
  reading: 'Every file, foundations first.',
  hubs: 'The files most of the code depends on.',
  placement: 'Loops that would disappear if one small function moved.',
  incidental: 'Links that exist only because of a helper that could live elsewhere.',
  orphans: 'Files nothing imports and that import nothing.',
  starter: 'Small files with few dependents: safe places for a first change.',
};
function renderInsights(openKey) {
  S.healthOpen = openKey || S.healthOpen;
  const sevBg = (g) => (!g.items.length ? css('--good') : g.sev === 'bad' ? css('--bad') : g.sev === 'warn' ? css('--warn') : g.sev === 'good' ? css('--good') : css('--accent'));
  const F = S.G.findings, st = S.G.stats;
  const tested = Object.values(S.G.files).filter((f) => f.tests.length).length, testShare = Math.round((tested / Math.max(1, st.logic)) * 100);
  const stat = (key, n, label, cls) => `<button class="stat ${cls}" data-hl="${key}"><b>${n}</b><span>${label}</span></button>`;
  const groups = insightGroups();
  const problems = groups.filter((g) => g.sev === 'bad' || g.sev === 'warn'), maps = groups.filter((g) => !(g.sev === 'bad' || g.sev === 'warn'));
  const grp = (g) => {
    const open = g.key === S.healthOpen || (!S.healthOpen && g.sev === 'bad' && g.items.length && g.items.length < 12);
    return `<div class="grp ${g.key === 'reading' || g.key === 'study' ? 'wide' : ''}" data-key="${g.key}"><div class="grp-h"><span class="sev" style="background:${sevBg(g)}"></span><span class="gt"><b>${g.title}</b><small>${esc(INSIGHT_WHY[g.key] || '')}</small></span><span class="n">${g.items.length}</span></div><div class="grp-b ${open && g.items.length ? '' : 'hidden'}"><div class="d-list">${g.items.slice(0, g.key === 'reading' || g.key === 'study' ? 500 : 80).map(g.row).join('')}</div></div></div>`;
  };
  $('#insights').innerHTML = `<div class="page"><div class="page-h"><div class="eyebrow"><i></i>Contribute</div><h1>Health</h1><p>Where the code is fragile, what nobody tests, and what is safe to touch. Red needs fixing, amber needs care.</p></div>
    <div class="health">${stat('cycles', F.cycles.length, 'dependency cycles', F.cycles.length ? 'bad' : 'good')}${stat('broken', F.broken.length, 'broken imports', F.broken.length ? 'bad' : 'good')}${stat('hotspots', (F.hotspots || []).length, 'hotspots', (F.hotspots || []).length ? 'warn' : 'good')}${stat('untested', `${testShare}%`, 'files with tests', testShare >= 50 ? 'good' : testShare >= 20 ? 'warn' : 'bad')}</div>
    <h2 class="sec-h">Problems and risks</h2><div class="hl-grid">${problems.map(grp).join('')}</div>
    <h2 class="sec-h">Ways through the code</h2><div class="hl-grid">${maps.map(grp).join('')}</div></div>`;
  if (openKey) $(`#insights .grp[data-key="${openKey}"]`)?.scrollIntoView({ block: 'center' });
}
function sideListClick(e) {
  const hd = e.target.closest('.grp-h'); if (hd) { hd.nextElementSibling.classList.toggle('hidden'); return; }
  const hl = e.target.closest('[data-hl]'); if (hl) { S.healthOpen = hl.dataset.hl; renderInsights(hl.dataset.hl); $(`#insights .grp[data-key="${hl.dataset.hl}"] .grp-b`)?.classList.remove('hidden'); return; }
  linkClick(e);
}
$('#insights').addEventListener('click', sideListClick);

// Shared click handling for links rendered anywhere.
function linkClick(e) {
  const t = e.target.closest('[data-sel],[data-open],[data-goto],[data-module],[data-doc],[data-issue]');
  if (!t) return false;
  if (t.dataset.sel) { S.G.files[t.dataset.sel] ? select(t.dataset.sel) : openFile(t.dataset.sel); }
  else if (t.dataset.open) openFile(t.dataset.open, t.dataset.line ? +t.dataset.line : undefined);
  else if (t.dataset.goto) { const k = t.dataset.goto.indexOf('#'); gotoFn(t.dataset.goto.slice(0, k), t.dataset.goto.slice(k + 1), t.dataset.line ? +t.dataset.line : null); }
  else if (t.dataset.module) showModule(+t.dataset.module, true);
  else if (t.dataset.doc) openDoc(t.dataset.doc);
  else if (t.dataset.issue) showIssue(+t.dataset.issue);
  return true;
}

/* ---------- guide: the repository explained in order, one step at a time ---------- */
// Outer sections (areas) group the inner ones (modules). Before areas exist, everything is one area.
const areaList = () => (S.G.areas?.length ? S.G.areas : [{ id: 0, name: 'Everything', modules: S.G.modules.map((m) => m.id), files: S.G.stats.logic, deps: [] }]);
const areaColor = (a) => modColor(a.modules[0] ?? 0);
const areaBlurb = (a) => a.llm || (S.G.areas?.length ? `${plural(a.modules.length, 'section')}: ${listJoin(a.modules.slice(0, 4).map((id) => S.G.modules[id]?.name).filter(Boolean))}.` : '');
function guideCta() {
  if (S.status.building) return `<div class="g-building"><span class="spin"></span><span id="gStage">${esc(S.buildStage || 'Reading the codebase')}</span></div>`;
  if (!S.status.ai) return `<button class="btn" data-act="settings">Add an AI key for a fuller explanation</button>`;
  if (!S.knowledge) return `<button class="btn ai big" data-act="explain">Explain with AI</button>`;
  return `<span class="pill ai">Explained by AI</span><button class="link-btn" data-act="read-explain">Full write-up</button><button class="link-btn" data-act="explain">Explain again</button>`;
}
// Chapters of the guide. Done marks are kept per repository in this browser.
function guideChapters() {
  const G = S.G, out = [{ id: 'what', title: 'What it is' }, { id: 'parts', title: 'How it is organized' }, { id: 'how', title: 'How it works' }];
  if ((G.setup?.steps || []).length) out.push({ id: 'run', title: 'Run it' });
  out.push({ id: 'read', title: 'Read the code in order' });
  if (Object.values(G.concepts || {}).some((c) => c.count || c.fileCount)) out.push({ id: 'ideas', title: 'Ideas you will meet' });
  out.push({ id: 'help', title: 'Make your first change' });
  return out;
}
const chapKey = (who = repoKey()) => `ca-chapters:${who}`;
function chaptersDone() {
  if (!S._chap) { try { S._chap = new Set(JSON.parse(localStorage.getItem(chapKey()) || '[]')); } catch { S._chap = new Set(); } }
  return S._chap;
}
function setChapter(id, on) {
  const d = chaptersDone(); on ? d.add(id) : d.delete(id);
  try { localStorage.setItem(chapKey(), JSON.stringify([...d])); } catch {}
  pushProgress('chapters');
}
function chapterState() {
  const list = guideChapters(), d = chaptersDone();
  return { list, total: list.length, done: list.filter((c) => d.has(c.id)).length, next: list.find((c) => !d.has(c.id)) || null };
}
const aiBlock = (t) => (t ? `<div class="g-md g-ai md"><div class="g-ai-tag">Written by AI from the code</div>${md(t)}</div>` : '');
const ICON = {
  walk: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.4 11 16.6 7M7.4 13l9.2 4"/></svg>',
  slides: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
  listen: '<svg viewBox="0 0 24 24"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/></svg>',
};
function renderOverview() {
  const G = S.G, st = G.stats, F = G.findings;
  const K = (t) => (S.knowledge ? knowledgeSection(t) : '');
  const langs = languages();
  const langColors = [css('--l2'), css('--l0'), css('--l4'), css('--warn'), css('--text3')];
  const desc = firstParagraph(K('What it is')) || S.gh?.meta?.description || firstParagraph(S.readme) || `${plural(st.logic, 'source file')} in ${plural(areaList().length, 'part')}.`;
  const docs = (G.docs || []).slice(0, 5);
  const body = {}, lead = {}, act = {};

  body.what = `${K('What it is') ? aiBlock(K('What it is')) : `<p class="g-text" id="ovDesc">${esc(desc)}</p>`}
    <div class="g-facts"><span class="langbar">${langs.map((l, i) => `<i style="width:${(l.share * 100).toFixed(1)}%;background:${langColors[i] || langColors[4]}"></i>`).join('')}</span>
      <span>${langs.filter((l) => l.share >= 0.01).slice(0, 3).map((l) => `${esc(l.name)} ${Math.round(l.share * 100)}%`).join(' · ')}</span>
      <span><b>${st.logic}</b> files</span><span><b>${st.functions.toLocaleString()}</b> functions</span><span><b>${st.loc.toLocaleString()}</b> lines</span>
      ${S.gh?.meta ? `<span>★ <b>${S.gh.meta.stars.toLocaleString()}</b></span>` : ''}</div>
    ${docs.length ? `<div class="g-sub">Read the project's own docs</div><div class="g-row">${docs.map((d) => `<button class="chip" data-doc="${esc(d.path)}">${esc(d.title)}</button>`).join('')}</div>` : ''}`;

  const areas = areaList();
  lead.parts = S.G.areas?.length ? `${plural(areas.length, 'area')}, each made of smaller sections. Click any of them to see its files and what it relies on.` : 'The groups of files that work together.';
  body.parts = `${aiBlock(K('How it is organized'))}
    <div class="g-areas">${areas.map((a) => `<div class="g-area" style="--ac:${areaColor(a)}">
      <button class="g-area-h" data-area="${a.id}"><i></i><b>${esc(a.name)}</b><span>${plural(a.files, 'file')}</span><em data-area-map="${a.id}">Open on map</em></button>
      ${areaBlurb(a) ? `<p>${esc(areaBlurb(a))}</p>` : ''}
      <div class="g-mods">${a.modules.map((id) => G.modules[id]).filter(Boolean).map((m) => `<div class="g-mod" data-module="${m.id}" role="button" tabindex="0"><span class="g-mod-n"><i style="background:${modColor(m.id)}"></i>${esc(m.name)}<em>${plural(m.files.length, 'file')}</em></span><span class="g-mod-s">${esc(moduleBlurb(m))}</span>${m.parts ? `<span class="g-parts">${m.parts.map((p) => esc(p.name)).join(' · ')}</span>` : ''}
        <span class="g-files">${m.files.slice().sort((x, y) => G.readingOrder.indexOf(x) - G.readingOrder.indexOf(y)).slice(0, 12).map((p) => `<button class="g-file" data-sel="${esc(p)}" title="${esc(sumOf(G.files[p]))}">${fileIcon(base(p))}<span>${esc(base(p))}</span><small>${esc(firstSent(sumOf(G.files[p])))}</small></button>`).join('')}${m.files.length > 12 ? `<span class="muted">and ${m.files.length - 12} more</span>` : ''}</span></div>`).join('')}</div>
    </div>`).join('')}</div>`;
  act.parts = `<button class="btn" data-act="map-modules">See it on the map</button>`;

  const how = K('How it works');
  const story = flowStory().steps.slice(0, 7);
  lead.how = how ? '' : 'Follow the work from where the program starts to the parts everything else relies on.';
  body.how = `${how ? aiBlock(how) : `<ol class="g-flow">${story.map((s) => `<li style="--fc:${modColor(s.m.id)}"><button class="g-flow-m" data-module="${s.m.id}">${esc(s.m.name)}</button><span>${esc(s.text)}</span></li>`).join('')}</ol>`}
    <div class="g-present"><button data-act="how">${ICON.walk}Watch the walkthrough</button><button data-act="slides">${ICON.slides}Present as slides</button><button data-act="listen">${ICON.listen}Listen to it</button></div>`;
  act.how = `<button class="btn" data-act="flow">Follow a call path</button>`;

  const setup = G.setup || { steps: [] };
  if (setup.steps.length) {
    lead.run = 'Commands found in the repository. Copy them into a terminal.';
    body.run = `<div class="card">${setup.steps.map((x) => `<div class="cmd-row"><span class="cmd-l">${esc(x.label)}</span><code>${esc(x.cmd)}</code>${x.label !== 'Needs' ? `<button class="copy" data-copy="${esc(x.cmd)}" title="Copy">Copy</button>` : ''}</div>`).join('')}</div>`;
    const needs = (G.settings || []).filter((s) => s.kind !== 'system').length;
    act.run = (setup.contributing ? `<button class="btn" data-doc="${esc(setup.contributing)}">Contributing guide</button>` : '')
      + (needs ? `<button class="btn" data-stack-tab="settings">${plural(needs, 'setting')} it reads</button>` : '')
      + ((G.deps?.libs || []).some((l) => !l.std) ? '<button class="btn" data-stack-tab="libs">What it is built with</button>' : '');
  }

  const study = studyList();
  const done = studied(), nDone = study.filter((x) => done.has(x.id)).length;
  const upNext = study.filter((x) => !done.has(x.id)).slice(0, 5);
  lead.read = study.length ? `${plural(study.length, 'function')} carry the logic. Each comes after the ones it relies on, so every step builds on the last.` : 'The files in the order they build on each other.';
  body.read = `${aiBlock(K('Where to start'))}
    ${study.length ? `<div class="progress"><div class="pbar"><i style="width:${Math.round(100 * nDone / study.length)}%"></i></div><span>${nDone ? `${nDone} of ${study.length} understood` : `${study.length} to go`}</span></div>
    <div class="card">${upNext.length ? upNext.map(({ p, fn, id }, k) => `<div class="row" data-goto="${esc(id)}"><span class="step-n">${study.findIndex((x) => x.id === id) + 1}</span><div class="r-main"><div class="r-title"><span class="mono">${esc(fn.name)}</span> <span class="muted">${esc(base(p))}</span>${k === 0 ? ' <span class="pill blue">next</span>' : ''}</div><div class="r-sub">${esc(sumOf(fn))}</div></div></div>`).join('') : '<div class="empty">Everything on the path is marked as understood.</div>'}</div>`
    : `<div class="card">${G.readingOrder.slice(0, 6).map((p, i) => `<div class="row" data-open="${esc(p)}"><span class="step-n">${i + 1}</span><div class="r-main"><div class="r-title mono">${esc(p)}</div><div class="r-sub">${esc(sumOf(G.files[p]))}</div></div></div>`).join('')}</div>`}`;
  act.read = study.length ? `<button class="btn accent" data-act="start-reading">${nDone ? 'Continue reading' : 'Start reading'}</button><button class="btn" data-insight="study">Whole path</button>` : '';

  const deep = (c) => (c.why || c.steps ? 1 : 0);
  const mentioned = (c) => (S.knowledge && S.knowledge.toLowerCase().includes(c.name.toLowerCase()) ? 1 : 0);
  const ideas = Object.entries(G.concepts || {}).filter(([, c]) => c.count || c.fileCount).sort((a, b) => mentioned(b[1]) - mentioned(a[1]) || deep(b[1]) - deep(a[1]) || (b[1].count || 0) - (a[1].count || 0)).slice(0, 14);
  if (ideas.length) {
    lead.ideas = 'Algorithms and patterns this code uses. Each one opens a short lesson with examples from this repository.';
    body.ideas = `<div class="concepts">${ideas.map(([id, c]) => `<button class="concept ${deep(c) ? 'algo' : ''}" data-concept-open="${esc(id)}" title="${esc(c.what)}">${esc(c.name)} <span class="muted">${c.count || c.fileCount}</span></button>`).join('')}</div>`;
    act.ideas = `<button class="btn" data-go-view="lessons">All lessons</button>`;
  }

  const goodIssues = (S.gh?.issues || []).filter((i) => i.good && !i.assigned).slice(0, 4);
  lead.help = goodIssues.length ? 'Open issues marked as good for newcomers.' : 'Small files few others depend on: a safe place for a first change.';
  body.help = `<div class="card">${goodIssues.length ? goodIssues.map((i) => `<div class="row" data-issue="${i.number}"><span class="r-dot" style="background:${css('--good')}"></span><div class="r-main"><div class="r-title">${esc(i.title)}</div><div class="r-sub">Good first issue #${i.number}${i.files.length ? ` · ${esc(i.files.map(base).join(', '))}` : ''}</div></div></div>`).join('')
      : F.starter.slice(0, 4).map((p) => `<div class="row" data-sel="${esc(p)}"><span class="r-dot" style="background:${css('--good')}"></span><div class="r-main"><div class="r-title">${esc(base(p))}</div><div class="r-sub">${esc(sumOf(G.files[p]) || `${G.files[p].loc} lines`)}</div></div></div>`).join('') || '<div class="empty">No small, low risk files found.</div>'}</div>
    ${K('Watch out') ? `<div class="g-sub">Watch out</div>${aiBlock(K('Watch out'))}` : ''}`;
  act.help = `<button class="btn" data-go-view="contribute">Contribute</button><button class="btn" data-go-view="health">Health</button>`;

  const ch = chapterState(), list = ch.list, dn = chaptersDone();
  const cur = ch.next;
  if (S.G.areas?.length) focusLocal(S.G.areas.filter((a) => !a.llm).map((a) => 'area:' + a.id));
  $('#overview').innerHTML = `<div class="guide">
    <nav class="g-rail">${list.map((s, i) => `<button data-gstep="${s.id}" class="${dn.has(s.id) ? 'done' : ''} ${(S.gStep || list[0].id) === s.id ? 'on' : ''}"><span class="gr-n">${i + 1}</span>${esc(s.title)}</button>`).join('')}</nav>
    <div class="g-body">
      <header class="g-hero"><div class="g-kick">Guide</div><h1>${esc(G.root)}</h1><p>${esc(desc)}</p>
        <div class="g-cta" id="gCta">${guideCta()}</div>
        <div class="g-next"><div class="np"><b>${cur ? `Chapter ${list.indexOf(cur) + 1}: ${esc(cur.title)}` : 'You finished the guide'}</b><span>${ch.done} of ${ch.total} chapters done</span><div class="pbar"><i style="width:${Math.round(100 * ch.done / ch.total)}%"></i></div></div>
          <button class="btn accent big" data-act="${cur ? 'go-next' : 'start-reading'}">${cur ? (ch.done ? 'Continue' : 'Start') : 'Keep reading code'}</button></div>
      </header>
      ${typeof changesCard === 'function' ? changesCard() : ''}
      ${list.map((s, i) => { const nx = list[i + 1]; const isDone = dn.has(s.id);
        return `<section class="g-step ${cur?.id === s.id ? 'on' : ''}" id="g-${s.id}"><div class="g-chap">Chapter ${i + 1} of ${list.length}${isDone ? '<span class="pill good">done</span>' : ''}</div><h2>${esc(s.title)}</h2>${lead[s.id] ? `<p class="g-lead">${esc(lead[s.id])}</p>` : ''}${body[s.id] || ''}
        <div class="g-foot">${act[s.id] || ''}<span class="grow"></span><button class="btn ${isDone ? 'done' : ''}" data-chap-done="${s.id}">${isDone ? 'Done' : 'Mark as done'}</button>${nx ? `<button class="btn accent" data-chap-next="${s.id}">Next: ${esc(nx.title)}</button>` : ''}</div></section>`; }).join('')}
    </div></div>`;
  renderNav();
}
// The step rail follows the reading position.
$('#overview').addEventListener('scroll', () => {
  const top = $('#overview').getBoundingClientRect().top + 140;
  const ids = guideChapters().map((c) => c.id);
  let cur = ids[0];
  for (const id of ids) { const el = $('#g-' + id); if (el && el.getBoundingClientRect().top <= top) cur = id; }
  if (cur !== S.gStep) { S.gStep = cur; $$('.g-rail button').forEach((b) => b.classList.toggle('on', b.dataset.gstep === cur)); }
}, { passive: true });
function showArea(id) {
  const a = areaList().find((x) => x.id === +id); if (!a) return;
  S.linkSel = null;
  S.modSel = null; S.sel = null; S.fnSel = null; S.areaSel = a.id;
  showInsp('details'); setPanel(true);
  const mods = a.modules.map((m) => S.G.modules[m]).filter(Boolean);
  const dep = (a.deps || []).map((d) => areaList().find((x) => x.id === d.to)).filter(Boolean);
  const usedBy = areaList().filter((x) => (x.deps || []).some((d) => d.to === a.id));
  const areaLink = (x) => `<div class="d-link" data-area="${x.id}"><span class="r-dot" style="background:${areaColor(x)};border-radius:2px"></span><span class="t">${esc(x.name)}</span><span class="m">${esc(firstSent(areaBlurb(x)))}</span></div>`;
  $('#details').innerHTML = `<div class="d-kicker"><i style="width:9px;height:9px;border-radius:3px;background:${areaColor(a)}"></i>Area</div><div class="d-title">${esc(a.name)}</div>
    ${areaBlurb(a) ? `<div class="d-sub">${esc(areaBlurb(a))}</div>` : ''}
    <div class="d-actions"><button class="btn" data-area-map="${a.id}">Open on map</button><button class="btn ai" data-act="ask-area">Ask AI</button></div>
    <div class="d-sec">Sections <span>${mods.length}</span></div><div class="d-list">${mods.map((m) => `<div class="d-link" data-module="${m.id}"><span class="r-dot" style="background:${modColor(m.id)};border-radius:2px"></span><span class="t">${esc(m.name)}</span><span class="m">${plural(m.files.length, 'file')}</span></div>`).join('')}</div>
    ${dep.length ? `<div class="d-sec">Relies on</div><div class="d-list">${dep.map(areaLink).join('')}</div>` : ''}
    ${usedBy.length ? `<div class="d-sec">Used by</div><div class="d-list">${usedBy.map(areaLink).join('')}</div>` : ''}`;
}
// Clicks shared by every reading page (guide, health, contribute, present).
function pageClick(e) {
  const hd = e.target.closest('.grp-h'); if (hd) { hd.nextElementSibling.classList.toggle('hidden'); return true; }
  const am = e.target.closest('[data-area-map]'); if (am) { e.stopPropagation(); openArea(+am.dataset.areaMap); return true; }
  const gs = e.target.closest('[data-gstep]'); if (gs) { $('#g-' + gs.dataset.gstep)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
  const cd = e.target.closest('[data-chap-done]'); if (cd) { const id = cd.dataset.chapDone; setChapter(id, !chaptersDone().has(id)); renderOverview(); return true; }
  const cn = e.target.closest('[data-chap-next]');
  if (cn) { const list = guideChapters(), i = list.findIndex((c) => c.id === cn.dataset.chapNext); setChapter(cn.dataset.chapNext, true); renderOverview(); const nx = list[i + 1]; if (nx) $('#g-' + nx.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
  const gv = e.target.closest('[data-go-view]'); if (gv) { go(gv.dataset.goView); return true; }
  const stt = e.target.closest('[data-stack-tab]'); if (stt) { S.stackTab = stt.dataset.stackTab; go('stack'); return true; }
  const ar = e.target.closest('[data-area]'); if (ar) { showArea(ar.dataset.area); return true; }
  if (e.target.closest('.g-file, .bd-name[data-sel], .bd-acts [data-goto], .bd-acts [data-open]')) return linkClick(e);
  const md0 = e.target.closest('[data-module]'); if (md0 && !e.target.closest('[data-goto]')) { showModule(+md0.dataset.module); setPanel(true); return true; }
  const st = e.target.closest('[data-insight]'); if (st) { S.healthOpen = st.dataset.insight; go('health'); return true; }
  const cp = e.target.closest('[data-copy]');
  if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => { cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1200); }); return true; }
  const po = e.target.closest('[data-pane-open]'); if (po) { showPane(po.dataset.paneOpen); return true; }
  const co = e.target.closest('[data-concept-open]'); if (co) { openLesson(co.dataset.conceptOpen); return true; }
  const a = e.target.closest('[data-act]');
  if (a) {
    const act = a.dataset.act;
    if (act === 'how') mindMap();
    if (act === 'slides') slides();
    if (act === 'listen') listen(a);
    if (act === 'download') download(`${S.G.root}-${S.knowledge ? 'explanation' : 'overview'}.md`, docText());
    if (act === 'flow') { const s = flowStarts()[0]; if (s) followFlow(s); else { setMode('flow'); go('map'); } }
    if (act === 'start-reading') { const next = nextToStudy(); if (next) gotoFn(next.p, next.fn.name); else if (S.G.readingOrder[0]) openFile(S.G.readingOrder[0]); }
    if (act === 'go-next') continueJourney();
    if (act === 'map-modules') { S.mapArea = null; S.mapModule = null; setMode('modules'); go('map'); }
    if (act === 'read-explain') openExplain();
    if (act === 'explain') generateKnowledge();
    if (act === 'settings') openSettings();
    return true;
  }
  return linkClick(e);
}
['#overview', '#present', '#contribute'].forEach((s) => $(s).addEventListener('click', pageClick));
function knowledgeSection(title) {
  // The whole section up to the next "## " heading (in multiline mode $ would stop at the first line end).
  const m = S.knowledge.match(new RegExp(`^##\\s+${title}[^\\n]*\\n+([\\s\\S]*?)(?=\\n##\\s|(?![\\s\\S]))`, 'm'));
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
  renderOverview(); renderNav();
  if (S.view === 'contribute') renderContribute();
}

/* ---------- selection & details ---------- */
function select(path, { fn = null } = {}) {
  if (S.sel !== path || S.fnSel !== fn) S.openConcept = null;
  S.sel = path; S.fnSel = fn; S.modSel = null; S.traceInfo = null; S.conceptSel = null;
  focusLocal(fn ? [`${path}#${fn}`] : fileFnIds(path));
  ensureDetail(path).then((got) => { if (got && S.sel === path && !S.detailPainted?.has(path)) { (S.detailPainted ||= new Set()).add(path); renderDetails(); } });
  setHash(fn ? { f: path, fn } : { f: path });
  showInsp('details'); setPanel(true);
  if (S.view === 'code') renderOutline();
  renderDetails();
  if ((S.mode === 'functions' || S.mode === 'calls') && S.cy && S.view === 'map') renderGraph(); else highlightGraph();
  updateFocus();
}
function renderDetails() {
  const d = $('#details');
  const G = S.G;
  if (S.modSel != null) return renderModuleDetails(G.modules[S.modSel]);
  if (S.traceInfo && !S.sel) return renderTraceDetails();
  if (S.conceptSel && !S.sel) return renderConceptDetails(S.conceptSel);
  if (!S.sel) {
    const ext = Object.entries(G.externals).sort((a, b) => b[1].length - a[1].length).slice(0, 12);
    d.innerHTML = `<div class="d-kicker">Repository</div><div class="d-title">${esc(G.root)}</div>
      <div class="d-sub">${plural(G.stats.logic, 'source file')}, ${plural(G.modules.length, 'module')}, ${plural(G.stats.layers, 'layer')}.${(() => { const sk = Object.entries(G.stats.skipped || {}).filter(([, v]) => v); return sk.length ? ` ${sk.map(([k, v]) => plural(v, `${k} file`)).join(', ')} set aside.` : ''; })()}</div>
      <div class="d-sec">Most depended on</div><div class="d-list">${G.findings.hubs.slice(0, 6).map((x) => fileLink(x.file, `${x.impact}`)).join('')}</div>
      ${ext.length ? `<div class="d-sec">Packages</div><div class="chips">${ext.map(([k, v]) => `<span class="pill">${esc(k)} <span class="muted">${v.length}</span></span>`).join('')}</div>` : ''}`;
    return;
  }
  const f = G.files[S.sel];
  if (S.fnSel) return renderFnDetails(f, f.functions.find((x) => x.name === S.fnSel));
  return renderFileDetails(f);
}
function showModule(id, focusMap = false) {
  S.modSel = id; S.sel = null; S.fnSel = null; S.trace = null; S.traceInfo = null;
  setHash({ m: id });
  showInsp('details'); setPanel(true);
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
    if (act === 'flow-fn') followFlow(`${S.sel}#${S.fnSel}`);
    if (act === 'more-concepts') findConcepts();
    if (act === 'studied') { toggleStudied(`${S.sel}#${S.fnSel}`); renderDetails(); renderNav(); if (S.view === 'overview') renderOverview(); if (S.view === 'code') renderCodeView(); return; }
    if (act === 'ask-tests-check') askAbout(`What do the tests for ${base(S.sel)} check (${S.G.files[S.sel].tests.join(', ')}), what do they not cover, and how do I run just them?`);
    if (act === 'ask-test') askAbout(`How would I test ${base(S.sel)}? Show a first test in the style of this repository's existing tests${(S.G.setup?.steps || []).find((x) => x.label === 'Test') ? ` (they run with ${(S.G.setup.steps.find((x) => x.label === 'Test')).cmd})` : ''}.`);
    if (act === 'explain-fn') explainFn(`${S.sel}#${S.fnSel}`);
    // Reading a function in a long file starts focused on it; the toggle in the code header undoes it.
    if (act === 'open-fn') { const f = S.G.files[S.sel]; const fn = f.functions.find((x) => x.name === S.fnSel); S.focus = f.loc > 150; openFile(S.sel, fn?.line); }
    if (act === 'ask-file') askAbout(S.fnSel ? `What does ${S.fnSel} in ${base(S.sel)} do, and who relies on it?` : `What is ${base(S.sel)} responsible for, and how does it fit in?`);
    if (act === 'ask-area') { const a = areaList().find((x) => x.id === S.areaSel); if (a) askAbout(`Explain the ${a.name} area: what it does, its sections, and how it connects to the rest.`); }
    if (act === 'ask-module') askAbout(`Explain the ${S.G.modules[S.modSel].name} module: what it does and how it connects to the rest.`);
    if (act === 'ask-feature') askAbout(`How does "${S.traceInfo.q}" work in this codebase? Walk through the flow.`);
    if (act === 'module-files') openModuleFiles(S.modSel);
    if (act === 'ask-issue') { const i = S.gh.issues.find((x) => x.number === S.issueSel); if (i) askAbout(planText(i, S.issuePlan || { steps: [], support: [] })); }
    return;
  }
  const gn = e.target.closest('[data-goto-next]');
  if (gn) { const k = gn.dataset.gotoNext.indexOf('#'); gotoFn(gn.dataset.gotoNext.slice(0, k), gn.dataset.gotoNext.slice(k + 1)); return; }
  const ap = e.target.closest('[data-apply]');
  if (ap) { applyConcept(`${S.sel}#${S.fnSel}`, ap.dataset.apply); return; }
  const cc = e.target.closest('[data-concept]');
  if (cc) { S.openConcept = S.openConcept === cc.dataset.concept ? null : cc.dataset.concept; if (S.issueSel && !S.sel) { const k = cc.dataset.concept; S.conceptSel = k; renderConceptDetails(k); return; } renderDetails(); return; }
  if (e.target.closest('.order li[data-goto], .term[data-goto], .rel[data-goto]')) { const t = e.target.closest('[data-goto]'); const i = t.dataset.goto.indexOf('#'); select(t.dataset.goto.slice(0, i), { fn: t.dataset.goto.slice(i + 1) }); return; }
  linkClick(e);
});
function gotoFn(path, name, line = null) {
  const fn = S.G.files[path]?.functions.find((x) => x.name === name);
  select(path, { fn: name });
  openFile(path, line || fn?.line);
}

/* ---------- map ---------- */
function setMode(mode) {
  if (mode !== 'files' || S.mode !== 'files') S.mapModule = mode === 'files' ? S.mapModule : null;
  S.mode = mode;
  $$('#graphMode button').forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
  if (S.view === 'map' || S.cy) renderGraph();
}
$('#graphMode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.mapArea = null; S.mapModule = null; setMode(b.dataset.mode); });
$('#splitBtn').addEventListener('click', () => { S.split = !S.split; renderGraph(); });
$('#typesBtn').addEventListener('click', () => { S.showTypes = !S.showTypes; $('#typesBtn').classList.toggle('on', S.showTypes); renderGraph(); });
const zoomBy = (k) => S.cy?.zoom({ level: S.cy.zoom() * k, renderedPosition: { x: S.cy.width() / 2, y: S.cy.height() / 2 } });
$('#zoomIn').addEventListener('click', () => zoomBy(1.25));
$('#zoomOut').addEventListener('click', () => zoomBy(0.8));
$('#fitBtn').addEventListener('click', () => { if (S.cy) { S.cy._moved = false; fitMap(S.cy); } });
const groupNodeId = (p) => { const f = S.G.files[p]; return S.mode === 'modules' ? 'm' + f.module : S.mode === 'layers' ? 'c' + f.comp : p; };
const mix = (hex, a) => { const n = parseInt(String(hex).replace('#', ''), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
const labelW = (s, px = 7.2) => Math.max(46, String(s).length * px + 26);
const shortFn = (n) => n.split('.').pop();
// Functions view centres on one file: the selection, else the most depended on file.
const fnFocus = () => S.sel || S.G.findings.hubs[0]?.file || Object.keys(S.G.files)[0];
const shortLine = (t, n = 60) => { t = firstSent(t).replace(/\.$/, ''); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
// A small ring in the corner of each box: empty until a model reads it, filling as it is read
// (green: the local model, teal: the cloud model).
const readImgCache = new Map();
function readImg(frac, ai) {
  if (!frac && (!S.local || S.local.status === 'off')) return undefined;
  const k = `${Math.round(frac * 12)}${ai ? 'a' : 'l'}${document.documentElement.dataset.theme || ''}`;
  if (readImgCache.has(k)) return readImgCache.get(k);
  const col = ai ? css('--ai') : css('--good'), ring = css('--text3'), r = 4.3;
  let pie = '';
  if (frac >= 0.999) pie = `<circle cx='6' cy='6' r='${r}' fill='${col}'/>`;
  else if (frac > 0) { const a = frac * 2 * Math.PI, x = 6 + r * Math.sin(a), y = 6 - r * Math.cos(a); pie = `<path d='M6 6 L6 ${(6 - r).toFixed(2)} A${r} ${r} 0 ${a > Math.PI ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z' fill='${col}'/>`; }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='12' height='12'><circle cx='6' cy='6' r='${r}' fill='none' stroke='${frac > 0 ? col : ring}' stroke-width='1.2' opacity='${frac > 0 ? 1 : 0.7}'/>${pie}</svg>`;
  const url = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  readImgCache.set(k, url);
  return url;
}
function readFrac(paths) {
  let n = 0, r = 0, ai = 0;
  for (const p of paths) { const f = S.G.files[p]; if (!f) continue; const o = readOf(f); n += o.n; r += o.r; ai += o.ai; }
  return n ? readImg(r / n, ai > r / 2) : undefined;
}
// Calls view centres on one function: the picked one, else the busiest one in the picked file,
// else where the program starts.
function callsFocus() {
  if (S.sel && S.fnSel && fnById(`${S.sel}#${S.fnSel}`)) return `${S.sel}#${S.fnSel}`;
  const has = (id) => (S.callersOf.get(id)?.length || 0) + new Set(fnById(id)?.out || []).size;
  if (S.sel && S.G.files[S.sel]) { const best = uniqFns(S.G.files[S.sel]).map((fn) => `${S.sel}#${fn.name}`).filter(has).sort((a, b) => has(b) - has(a))[0]; if (best) return best; }
  if (S.callsAt && fnById(S.callsAt)) return S.callsAt;
  return flowStarts()[0] || nextToStudy()?.id || null;
}

// Areas group sections only when that says something: several areas, most holding more than one section.
// Dashed "not explained yet" lines only mean something while a local model can explain them.
const localLive = () => ['running', 'checking', 'done'].includes(S.local?.status);
const useAreas = () => { const a = S.G.areas || []; return a.length > 1 && S.G.modules.length >= 8 && a.filter((x) => x.modules.length > 1).length >= a.length / 2; };
function graphElements() {
  const G = S.G, els = [];
  const edges = G.edges.filter((e) => S.showTypes || !e.typeOnly);
  const fileNode = (f, parent) => {
    const c = modColor(f.module), sev = severity(f), label = base(f.path);
    return { data: { id: f.path, parent, label, color: sev ? sevColor(sev) : c, bg: c, bga: 0.16, w: labelW(label) + 10, ri: readFrac([f.path]) }, classes: ['file', f.entry ? 'entry' : '', sev ? 'flagged' : ''].join(' ') };
  };
  const box = (id, label, c, fill = 0.05) => ({ data: { id, label, color: c, bg: c, bga: fill }, classes: 'box' });
  if (S.mode === 'modules') {
    const areas = useAreas() ? S.G.areas : null;
    const inArea = S.mapArea != null && areas ? areas.find((a) => a.id === S.mapArea) : null;
    if (!inArea) S.mapArea = null;
    const linked = new Set(G.modules.flatMap((m) => (m.deps.length ? [m.id, ...m.deps.map((d) => d.to)] : [])));
    // Inside one area every section shows; at the top, standalone single files stay out of the way.
    const shown = inArea ? inArea.modules.map((id) => G.modules[id]).filter(Boolean) : G.modules.filter((m) => linked.has(m.id) || m.files.length > 2);
    const shownIds = new Set(shown.map((m) => m.id));
    // Few nodes: each carries a short line on what it does, so the map reads without hovering.
    const wordy = shown.length <= 24;
    const short = (t, n = 76) => { t = firstSent(t).replace(/\.$/, ''); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
    const modNode = (m, parent) => { const c = modColor(m.id), sub = wordy ? short(moduleBlurb(m)) : '';
      return { data: { id: 'm' + m.id, parent, ri: readFrac(m.files), label: sub ? `${m.name}\n${sub}` : `${m.name}\n${plural(m.files.length, 'file')}`, title: sub ? m.name : '', sub, color: c, bg: c, bga: 0.16, w: sub ? 300 : labelW(m.name, 9.4) + 40, h: sub ? 128 : 64 + Math.min(24, Math.sqrt(m.files.length) * 3) }, classes: `module ${sub ? 'wordy svgcard' : 'bigname'}` }; };
    if (inArea) {
      const c = areaColor(inArea);
      els.push({ data: { id: 'A' + inArea.id, label: inArea.name, color: c, bg: c, bga: 0.04 }, classes: 'box area' });
      for (const m of shown) els.push(modNode(m, 'A' + inArea.id));
      const outer = new Map();
      const outNode = (aid) => { if (!outer.has(aid)) { const a = areas.find((x) => x.id === aid), c2 = areaColor(a); outer.set(aid, true); els.push({ data: { id: 'A' + aid, label: `${a.name}\n${plural(a.files, 'file')}`, color: c2, bg: c2, bga: 0.12, w: labelW(a.name, 8.4) + 30, h: 52 }, classes: 'module areanode' }); } return 'A' + aid; };
      const seen = new Set();
      for (const m of G.modules) for (const d of m.deps) {
        const a = shownIds.has(m.id), b = shownIds.has(d.to); if (!a && !b) continue;
        const s = a ? 'm' + m.id : outNode(m.area), t = b ? 'm' + d.to : outNode(G.modules[d.to].area);
        const id = s + '>' + t; if (s === t || seen.has(id)) continue; seen.add(id);
        els.push({ data: { id, source: s, target: t, color: modColor(m.id), w: Math.min(7, 1.2 + Math.log2(1 + d.weight)) }, classes: `weighted ${a && b ? '' : 'faint'} ${a && b && !G.moduleLinkNotes?.[`${m.id}>${d.to}`] ? 'unread' : ''}` });
      }
      return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 30, rankSep: 110 }, note: `${inArea.name}: ${plural(shown.length, 'section')}, other areas folded` };
    }
    if (areas) for (const a of areas) if (a.modules.some((id) => shownIds.has(id))) { const c = areaColor(a); els.push({ data: { id: 'A' + a.id, label: a.name, color: c, bg: c, bga: 0.045 }, classes: 'box area' }); }
    for (const m of shown) els.push(modNode(m, areas && m.area != null ? 'A' + m.area : undefined));
    // One line per pair of sections: two that use each other get one line with two arrow heads.
    const pairs = new Map();
    for (const m of shown) for (const d of m.deps) if (shownIds.has(d.to) && d.to !== m.id) {
      const k = m.id < d.to ? `${m.id}|${d.to}` : `${d.to}|${m.id}`, x = pairs.get(k);
      if (x) { x.both = true; x.weight += d.weight; x.read = x.read && !!G.moduleLinkNotes?.[`${m.id}>${d.to}`]; }
      else pairs.set(k, { a: m.id, b: d.to, weight: d.weight, both: false, read: !!G.moduleLinkNotes?.[`${m.id}>${d.to}`] });
    }
    for (const x of pairs.values()) els.push({ data: { id: `m${x.a}>m${x.b}`, source: 'm' + x.a, target: 'm' + x.b, color: modColor(x.a), w: Math.min(4.5, 1.2 + Math.log2(1 + x.weight) * 0.6) }, classes: `weighted ${x.both ? 'both' : ''} ${x.read || !localLive() ? '' : 'unread'}` });
    const hidden = G.modules.length - shown.length;
    // Densely linked parts read best around a circle; a chain of parts reads best left to right.
    const dense = !areas && shown.length <= 12 && pairs.size > shown.length * 1.2;
    return { els, layout: dense ? { name: 'circle', padding: 60, spacingFactor: 1.05, startAngle: -Math.PI / 2 } : { name: 'dagre', rankDir: 'LR', nodeSep: 30, rankSep: 70 }, note: `${areas ? `${plural(areas.length, 'area')} · ` : ''}${plural(shown.length, 'section')}${hidden ? ` · ${hidden} single files hidden` : ''}` };
  }
  // One module opened up: its files in full, every other module folded into one node.
  if (S.mode === 'files' && S.mapModule != null && G.modules[S.mapModule]) {
    const m = G.modules[S.mapModule], inside = new Set(m.files);
    // Helpers most of the section imports (a log, a config) would draw a line from every file:
    // they sit apart, marked shared, and their lines are left out.
    const importers = new Map();
    for (const e of edges) if (inside.has(e.from) && inside.has(e.to) && e.from !== e.to) importers.set(e.to, (importers.get(e.to) || 0) + 1);
    const shared = new Set(m.files.length >= 8 ? [...importers].filter(([, n]) => n >= Math.max(4, m.files.length * 0.35)).map(([p]) => p) : []);
    for (const p of m.files) { const n = fileNode(G.files[p]); if (shared.has(p)) n.classes += ' shared'; els.push(n); }
    const others = new Map();
    const modNode = (id) => { if (!others.has(id)) { const o = G.modules[id], c = modColor(id); others.set(id, true); els.push({ data: { id: 'm' + id, label: `${o.name}\n${plural(o.files.length, 'file')}`, color: c, bg: c, bga: 0.14, w: labelW(o.name, 8) + 20, h: 46, ri: readFrac(o.files) }, classes: 'module' }); } return 'm' + id; };
    // Links out to other sections: only the strongest two per section, so the folded ones do not fan out.
    const outCount = new Map();
    for (const e of edges) { const a = inside.has(e.from), b = inside.has(e.to); if (a === b) continue; const k = a ? `${e.from}>${G.files[e.to].module}` : `${G.files[e.from].module}>${e.to}`; outCount.set(k, (outCount.get(k) || 0) + (e.names?.length || 1)); }
    const best = new Map();
    for (const [k, n] of outCount) { const [x, y] = k.split('>'); const mod = /^\d+$/.test(y) ? y : x; (best.get(mod) || best.set(mod, []).get(mod)).push([k, n]); }
    const keepOut = new Set([...best.values()].flatMap((l) => l.sort((p, q) => q[1] - p[1]).slice(0, 2).map(([k]) => k)));
    const seen = new Set(), live = localLive();
    let hiddenLinks = 0;
    for (const e of edges) {
      const a = inside.has(e.from), b = inside.has(e.to);
      if (!a && !b) continue;
      if (a && b && shared.has(e.to)) { hiddenLinks++; continue; }
      if (a !== b && !keepOut.has(a ? `${e.from}>${G.files[e.to].module}` : `${G.files[e.from].module}>${e.to}`)) continue;
      const s = a ? e.from : modNode(G.files[e.from].module), t = b ? e.to : modNode(G.files[e.to].module);
      const id = s + '>' + t; if (s === t || seen.has(id)) continue; seen.add(id);
      els.push({ data: { id, source: s, target: t, color: modColor(G.files[e.from].module) }, classes: [e.cycle ? 'cycle' : '', e.incidental ? 'incidental' : '', a && b ? '' : 'faint', live && a && b && !G.linkNotes?.[`${e.from}>${e.to}`] ? 'unread' : ''].join(' ') });
    }
    return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 18, rankSep: 90 }, note: `${m.name}: ${plural(m.files.length, 'file')}${shared.size ? ` · ${[...shared].map(base).join(', ')} used by most of it, ${hiddenLinks} links not drawn` : ''}` };
  }
  if (S.mode === 'files') {
    const mods = new Set(Object.values(G.files).map((f) => f.module));
    for (const id of mods) { const m = G.modules[id]; if (m && m.files.length > 1) els.push(box('M' + id, m.name, modColor(id))); }
    const parentOf = (f) => (G.modules[f.module]?.files.length > 1 ? 'M' + f.module : undefined);
    for (const f of Object.values(G.files)) els.push(fileNode(f, parentOf(f)));
    if (S.split) {
      // Detachable functions used from other files become their own nodes; edges follow what is really used.
      const shown = new Set(Object.keys(G.files));
      for (const u of G.units) {
        const f = G.files[u.file], c = modColor(f.module), label = `${shortFn(u.root)}()`;
        shown.add(u.id);
        els.push({ data: { id: u.id, parent: parentOf(f), label, color: c, bg: c, bga: 0.06, w: labelW(label, 7) }, classes: 'unit' });
      }
      const at = (id) => (shown.has(id) ? id : id.split('#')[0]);
      const seen = new Set();
      for (const e of G.logicalEdges) {
        const a = at(e.from), b = at(e.to); const id = a + '>' + b;
        if (a === b || seen.has(id)) continue; seen.add(id);
        els.push({ data: { id, source: a, target: b, color: modColor(G.files[a.split('#')[0]].module) }, classes: a.includes('#') || b.includes('#') ? 'via' : '' });
      }
      return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 14, rankSep: 80 }, note: `${plural(G.units.length, 'detachable function')} split out of their files` };
    }
    for (const e of edges) els.push({ data: { id: e.from + '>' + e.to, source: e.from, target: e.to, color: modColor(G.files[e.from].module) }, classes: [e.cycle ? 'cycle' : '', e.typeOnly ? 'type' : '', e.incidental ? 'incidental' : ''].join(' ') });
    const loose = edges.filter((e) => e.incidental).length;
    return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 14, rankSep: 80 }, note: `${plural(Object.keys(G.files).length, 'file')} · ${plural(edges.length, 'link')}${loose ? ` · ${loose} only through movable functions` : ''}` };
  }
  if (S.mode === 'layers') {
    for (const c of G.comps) {
      const multi = c.files.length > 1, isCycle = multi && !c.package;
      const label = c.package ? `${dirOf(c.files[0]).split('/').pop() || 'root'} (${c.files.length})` : isCycle ? `cycle of ${c.files.length}` : base(c.files[0]);
      const col = isCycle ? css('--bad') : layerColor(c.layer);
      els.push({ data: { id: 'c' + c.id, label, color: col, bg: col, bga: 0.18, w: labelW(label), files: c.files }, classes: multi ? 'group' : '' });
    }
    const seen = new Set();
    for (const c of G.comps) for (const n of c.next) { const id = `c${c.id}>c${n}`; if (!seen.has(id)) { seen.add(id); els.push({ data: { id, source: 'c' + c.id, target: 'c' + n, color: layerColor(c.layer) } }); } }
    return { els, layout: { name: 'dagre', rankDir: 'RL', nodeSep: 10, rankSep: 90, ranker: 'longest-path' }, note: `${plural(G.stats.layers, 'layer')} · foundations on the right` };
  }
  // Every function, inside its file, inside its section; arrows are calls. Small functions that
  // call nothing and are called by nothing stay hidden unless asked for; one section can be shown alone.
  if (S.mode === 'allfns') {
    const deg = new Map();
    for (const e of G.fnEdges) if (e.from !== e.to) { deg.set(e.from, (deg.get(e.from) || 0) + 1); deg.set(e.to, (deg.get(e.to) || 0) + 1); }
    const all = [];
    for (const f of Object.values(G.files)) {
      if (S.fnScope != null && f.module !== S.fnScope) continue;
      for (const fn of uniqFns(f)) all.push({ id: `${f.path}#${fn.name}`, f, fn, d: deg.get(`${f.path}#${fn.name}`) || 0 });
    }
    let shown = S.fnSimple ? all : all.filter((x) => x.d > 0 || x.fn.tier === 'hard');
    const LIMIT = 650;
    const cut = shown.length > LIMIT;
    if (cut) shown = shown.slice().sort((a, b) => (b.fn.tier === 'hard') - (a.fn.tier === 'hard') || b.d - a.d).slice(0, LIMIT);
    const keep = new Set(shown.map((x) => x.id));
    const files = new Set(shown.map((x) => x.f.path)), mods = new Set(shown.map((x) => x.f.module));
    const sections = mods.size > 1;
    for (const id of mods) { const m = G.modules[id]; if (m && sections) els.push({ data: { id: 'M' + id, label: m.name, color: modColor(id), bg: modColor(id), bga: 0.035 }, classes: 'box section' }); }
    for (const p of files) { const f = G.files[p], c = modColor(f.module); els.push({ data: { id: 'F' + p, parent: sections ? 'M' + f.module : undefined, label: base(p), color: c, bg: c, bga: 0.07 }, classes: 'box filebox' }); }
    const callers = new Map();
    for (const e of G.fnEdges) if (e.from !== e.to) callers.set(e.to, (callers.get(e.to) || 0) + 1);
    for (const { id, f, fn } of shown) {
      const label = shortFn(fn.name), c = modColor(f.module), n = callers.get(id) || 0;
      els.push({ data: { id, parent: 'F' + f.path, label, color: fn.tier === 'hard' ? css('--warn') : c, bg: c, bga: fn.tier === 'hard' ? 0.2 : 0.12, w: labelW(label, 7.2) + Math.min(24, n * 3), tier: fn.tier }, classes: `fn2 ${fn.tier} ${f.entry && fn.exported !== false && !callers.get(id) ? 'start' : ''}` });
    }
    const seen = new Set();
    for (const e of G.fnEdges) {
      if (e.from === e.to || !keep.has(e.from) || !keep.has(e.to)) continue;
      const id = e.from + '>' + e.to; if (seen.has(id)) continue; seen.add(id);
      const same = e.from.split('#')[0] === e.to.split('#')[0];
      els.push({ data: { id, source: e.from, target: e.to, color: modColor(G.files[e.from.split('#')[0]].module) }, classes: `call ${same ? 'local' : 'cross'}` });
    }
    const hidden = all.length - shown.length;
    return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 6, rankSep: 70, edgeSep: 4 }, note: `${plural(shown.length, 'function')} in ${plural(files.size, 'file')}${hidden ? ` · ${hidden} ${cut ? 'more not shown' : 'simple ones hidden'}` : ''}` };
  }
  // One function in the middle: who calls it on the left, what it calls on the right, two steps each
  // way, the most important first. Each arrow is a call the local model explains on hover.
  if (S.mode === 'calls') {
    const center = callsFocus();
    if (!center) return { els, layout: { name: 'grid' }, note: 'No function with calls found' };
    S.callsAt = center;
    const inn = new Map(), out = new Map();
    const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
    for (const e of G.fnEdges) if (e.from !== e.to) { add(out, e.from, e.to); add(inn, e.to, e.from); }
    const weight = (id) => { const fn = fnById(id); return fn ? (fn.tier === 'hard' ? 3 : fn.tier === 'easy' ? 2 : 1) * 100 + (inn.get(id)?.size || 0) : -1; };
    const pick = (set, n, skipTrivial = false) => [...(set || [])].filter((id) => fnById(id) && (!skipTrivial || fnById(id).tier !== 'trivial')).sort((a, b) => weight(b) - weight(a)).slice(0, n);
    const keep = new Map([[center, 'center']]);
    const ups = pick(inn.get(center), 8); for (const id of ups) if (!keep.has(id)) keep.set(id, 'in');
    if (ups.length < 6) for (const u of ups) for (const id of pick(inn.get(u), 2)) if (!keep.has(id) && keep.size < 14) keep.set(id, 'in2');
    const downs = pick(out.get(center), 10); for (const id of downs) if (!keep.has(id)) keep.set(id, 'out');
    if (downs.length < 7) for (const d of downs) for (const id of pick(out.get(d), 2, true)) if (!keep.has(id) && keep.size < 26) keep.set(id, 'out2');
    const wordy = keep.size <= 18;
    for (const [id, role] of keep) {
      const fn = fnById(id), p = id.slice(0, id.indexOf('#')), c = modColor(G.files[p].module);
      const sub = wordy ? shortLine(sumOf(fn), 62) : '';
      const name = shortFn(fn.name);
      const label = sub ? `${name}  ·  ${base(p)}\n${sub}` : `${name}\n${base(p)}`;
      const b = readBy(fn);
      els.push({ data: { id, label, color: role === 'center' ? css('--text') : fn.tier === 'hard' ? css('--warn') : c, bg: c, bga: role === 'center' ? 0.24 : 0.1, w: wordy ? 230 : labelW(name, 7.4) + 14, h: wordy ? 34 + Math.ceil(Math.max(1, sub.length) / 33) * 15 : 40, ri: readImg(b ? 1 : 0, b === 'cloud') }, classes: `cfn ${role} ${fn.tier} ${wordy ? 'wordy' : ''}` });
    }
    const seen = new Set(), ask = [];
    for (const e of G.fnEdges) {
      if (e.from === e.to || !keep.has(e.from) || !keep.has(e.to)) continue;
      // Only the lines of the tree, so callers, the function and its calls stand in clean columns.
      const rf = keep.get(e.from), rt = keep.get(e.to);
      if (!(e.from === center || e.to === center || (rf === 'in2' && rt === 'in') || (rf === 'out' && rt === 'out2'))) continue;
      const id = e.from + '>' + e.to; if (seen.has(id)) continue; seen.add(id);
      const into = e.to === center || String(keep.get(e.to)).startsWith('in');
      const known = !!G.callNotes?.[id];
      if (!known) ask.push('call:' + id);
      els.push({ data: { id, source: e.from, target: e.to, color: modColor(G.files[e.from.split('#')[0]].module) }, classes: `${into ? 'cin' : 'cout'} ${known || !localLive() ? '' : 'unread'}` });
    }
    focusLocal(ask.slice(0, 24));
    const nIn = inn.get(center)?.size || 0, nOut = out.get(center)?.size || 0, hid = nIn + nOut - ups.length - downs.length;
    return { els, center, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 14, rankSep: 80 }, note: `${shortFn(fnById(center).name)}: ${plural(nIn, 'caller')}, ${plural(nOut, 'call')}${hid > 0 ? ` · ${hid} smaller ones left out` : ''}` };
  }
  // functions: one file and everything it calls or is called by, grouped in file boxes.
  const focus = fnFocus();
  const keep = new Set(G.files[focus].functions.map((fn) => `${focus}#${fn.name}`));
  for (const e of G.fnEdges) { if (e.from.startsWith(focus + '#')) keep.add(e.to); if (e.to.startsWith(focus + '#')) keep.add(e.from); }
  const filesIn = new Set([...keep].map((id) => id.split('#')[0]));
  for (const p of filesIn) { const c = modColor(G.files[p].module); els.push({ ...box('F' + p, base(p), c, p === focus ? 0.1 : 0.04), classes: `box ${p === focus ? 'focusbox' : ''}` }); }
  for (const id of keep) {
    const [p, n] = id.split('#'); const c = modColor(G.files[p].module); const fn = G.files[p].functions.find((x) => x.name === n);
    const label = shortFn(n);
    els.push({ data: { id, parent: 'F' + p, label, color: fn && fn.complexity >= 20 ? css('--bad') : c, bg: c, bga: p === focus ? 0.22 : 0.12, w: labelW(label, 7) }, classes: `fn ${S.fnSel && id === `${focus}#${S.fnSel}` ? 'me' : ''}` });
  }
  for (const e of G.fnEdges) if (keep.has(e.from) && keep.has(e.to) && e.from !== e.to) {
    const out = e.from.startsWith(focus + '#'), inn = e.to.startsWith(focus + '#');
    els.push({ data: { id: e.from + '>' + e.to, source: e.from, target: e.to, color: modColor(G.files[e.from.split('#')[0]].module) }, classes: out && inn ? 'local' : out ? 'fout' : 'fin' });
  }
  return { els, layout: { name: 'dagre', rankDir: 'LR', nodeSep: 10, rankSep: 70 }, note: `Calls in and out of ${base(focus)} · pick another file to move` };
}

/* ---------- map polish: glass nodes, routed edges, lit hover ---------- */
const hexRgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h).trim()); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const lightTheme = () => { const c = hexRgb(css('--bg')); return !!c && c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11 > 150; };
// Incoming links are rose, outgoing sky, on both themes.
const roseC = () => (lightTheme() ? '#d6456a' : '#ff9db0');
// A tint laid over the panel as one solid colour, so a line passing behind a node never shows through it.
function solidTint(hex, a) {
  const c = hexRgb(hex), b = hexRgb(css('--panel2')) || (lightTheme() ? [248, 249, 251] : [20, 24, 33]);
  if (!c) return hex;
  return '#' + c.map((v, i) => Math.round(b[i] + (v - b[i]) * a).toString(16).padStart(2, '0')).join('');
}
// Neutral glass: a little of the text colour mixed into the page colour, solid so lines never show through.
function glassFill() {
  const b = hexRgb(css('--bg')) || [10, 12, 16], t = hexRgb(css('--text')) || [230, 233, 240];
  return '#' + b.map((v, i) => Math.round(v + (t[i] - v) * 0.075).toString(16).padStart(2, '0')).join('');
}
const svgEsc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
// A Parts card drawn as an image: the name at 15px, the summary in two quiet lines, the read ring in the corner.
function svgCard(title, sub, w, h, ri) {
  const words = String(sub).split(/\s+/), lines = [''], max = Math.floor((w - 40) / 7.6);
  for (const wd of words) { const l = lines[lines.length - 1]; if ((l + ' ' + wd).trim().length <= max || !l) lines[lines.length - 1] = (l + ' ' + wd).trim(); else if (lines.length < 3) lines.push(wd); else { lines[2] = lines[2].replace(/\s*\S*$/, '') + '…'; break; } }
  const fam = "Geist, Inter, 'Segoe UI', Helvetica, Arial, sans-serif", t1 = css('--text'), t2 = css('--text2');
  const name = title.length > max - 6 ? title.slice(0, max - 7) + '…' : title;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'><text x='20' y='33' font-family="${fam}" font-size='18' font-weight='600' letter-spacing='-0.2' fill='${t1}'>${svgEsc(name)}</text>${lines.filter(Boolean).map((l, i) => `<text x='20' y='${60 + i * 20}' font-family="${fam}" font-size='14.5' fill='${t2}'>${svgEsc(l)}</text>`).join('')}${ri ? `<image href="${ri}" x='${w - 20}' y='9' width='12' height='12'/>` : ''}</svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
function polishGraph(els, layout) {
  const parts = S.mode === 'modules', drill = S.mode === 'files' && S.mapModule != null && !!S.G.modules[S.mapModule], kind = parts ? 'parts' : drill ? 'drill' : '';
  const n0 = glassFill();
  for (const el of els) {
    const d = el.data, cl = el.classes || '';
    if (d.source) { if (d.w) d.w = Math.min(3.2, 0.8 + (d.w - 1) * 0.45); if (kind) el.classes = cl + ' soft'; continue; }
    if (drill && /\bfile\b/.test(cl)) { d.w = Math.max(d.w || 0, labelW(d.label, 8.2) + 36); d.h = 40; el.classes = cl + ' big'; }
    if (drill && /\bmodule\b/.test(cl)) { d.w = (d.w || 120) + 30; d.h = 56; }
    const c = hexRgb(d.bg || d.color) ? (d.bg || d.color) : null;
    d.fill = n0;
    if (c) { const p = Math.max(1, Math.min(6, Math.round(300 / (d.w || 100))) * 1); d.g = `${c} ${c} ${n0} ${n0}`; d.gp = `0% ${p}% ${p}% 100%`; }
    else { d.g = `${n0} ${n0}`; d.gp = '0% 100%'; }
    if (/\bcenter\b/.test(cl)) { d.w = (d.w || 200) * 1.1; d.h = (d.h || 40) + 8; }
    if (/\bsvgcard\b/.test(cl)) d.ri2 = svgCard(d.title, d.sub, d.w, d.h, d.ri);
  }
  if (layout.name !== 'dagre') return { layout, kind };
  const nodeSep = kind === 'parts' ? 56 : kind === 'drill' ? 28 : (layout.nodeSep || 20) + 14;
  const rankSep = kind === 'parts' ? 64 : kind === 'drill' ? 100 : Math.max(110, (layout.rankSep || 80) + 40);
  return { layout: { ...layout, nodeSep, rankSep, edgeSep: 14 }, kind };
}
// Soft S curves between card sides: each edge leaves flat and arrives flat (control points off the straight line).
function curveEdges(cy, vertical) {
  cy.batch(() => cy.edges().forEach((e) => {
    const a = e.source().position(), b = e.target().position(), dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy, L = Math.sqrt(L2), k = 0.42;
    if (L < 1 || Math.abs(vertical ? dy : dx) < 12) return;
    e.style(vertical
      ? { 'curve-style': 'unbundled-bezier', 'control-point-distances': [(k * dx * dy) / L, -(k * dx * dy) / L], 'control-point-weights': [(k * dy * dy) / L2, (dx * dx + (1 - k) * dy * dy) / L2] }
      : { 'curve-style': 'unbundled-bezier', 'control-point-distances': [-(k * dx * dy) / L, (k * dx * dy) / L], 'control-point-weights': [(k * dx * dx) / L2, ((1 - k) * dx * dx + dy * dy) / L2] });
  }));
}
// A wide chain of cards shrinks to fit a wide panel; if running the layout top to bottom fills it better, do that.
function fitMap(cy) {
  if (!cy || cy.destroyed() || !cy.container()?.clientWidth) return;
  cy.resize(); cy.fit(undefined, S.cyPad || 40);
  const mx = S.cyMax || 1.2;
  if (cy.zoom() > mx) { cy.zoom(mx); cy.center(); }
}
function betterAxis(cy, layout) {
  const el = cy.container(), W = el.clientWidth || 1000, H = el.clientHeight || 650;
  const sc = () => { const b = cy.elements().boundingBox(); return Math.min((W - 100) / Math.max(1, b.w), (H - 100) / Math.max(1, b.h)); };
  const a = sc(); if (a >= 1.2 || cy.nodes().length > 120) return false;
  cy.layout({ ...layout, rankDir: 'TB', rankSep: 100, animate: false, fit: false }).run();
  if (sc() > a * 1.15) { fitMap(cy); return true; }
  cy.layout({ ...layout, animate: false, fit: false }).run(); fitMap(cy); return false;
}
// Edges leave a node, turn in the empty lane between two columns and enter the next one. Of the two
// turns on offer (near the source or near the target) pick the one whose long run touches fewer nodes.
function routeEdges(cy, layout) {
  const gap = (layout.rankSep || 110) / 2, leaf = cy.nodes(':childless'), box = new Map(), cols = new Map();
  leaf.forEach((n) => { const p = n.position(), b = { x: p.x, y: p.y, w: n.outerWidth(), h: n.outerHeight() }, k = Math.round(p.x / 3); box.set(n.id(), b);
    const c = cols.get(k) || { l: Infinity, r: -Infinity }; c.l = Math.min(c.l, b.x - b.w / 2); c.r = Math.max(c.r, b.x + b.w / 2); cols.set(k, c); b.col = c; });
  const all = [...box.entries()];
  const hits = (y, x1, x2, a, b) => { const lo = Math.min(x1, x2) - 3, hi = Math.max(x1, x2) + 3; let n = 0; for (const [id, q] of all) if (id !== a && id !== b && Math.abs(q.y - y) < q.h / 2 + 4 && q.x + q.w / 2 > lo && q.x - q.w / 2 < hi) n++; return n; };
  cy.batch(() => cy.edges().forEach((e) => {
    const sid = e.source().id(), tid = e.target().id(), s = box.get(sid), t = box.get(tid); if (!s || !t) return;
    const dx = t.x - s.x; if (Math.abs(dx) < 8) return;
    const dir = Math.sign(dx), exit = s.x + dir * s.w / 2, entry = t.x - dir * t.w / 2;
    const gA = dir > 0 ? s.col.r + gap : s.col.l - gap, gB = dir > 0 ? t.col.l - gap : t.col.r + gap;
    e.addClass('rt');
    if (dir * (gB - gA) < 1) { e.style('taxi-turn', '50%'); return; }
    const cA = hits(t.y, gA, entry, sid, tid), cB = hits(s.y, exit, gB, sid, tid);
    e.style('taxi-turn', cA <= cB ? `${Math.max(6, Math.abs(gA - exit))}px` : `${-Math.max(6, Math.abs(entry - gB))}px`);
  }));
}
// Hover lights one node's lines (outgoing sky, incoming rose) and dims the rest of the map.
function hoverLight(cy, n) {
  cy.$('.dim,.hnb,.h-out,.h-in,.hov').removeClass('dim hnb h-out h-in hov');
  if (n && !n.isParent()) {
    const nb = n.closedNeighborhood();
    cy.elements().not(':parent').not(nb).addClass('dim');
    nb.nodes().addClass('hnb'); n.addClass('hov');
    n.outgoers('edge').addClass('h-out'); n.incomers('edge').addClass('h-in');
  }
  kickDash(cy);
}
// The moving dash runs only on lit edges and stops by itself when none are lit.
function kickDash(cy) {
  if (!cy || cy._dash || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cy._dash = true; let off = 0, last = 0;
  const step = (t) => {
    if (S.cy !== cy || cy.destroyed()) return;
    const hot = cy.edges('.hl-out,.hl-in,.e-up,.e-down,.onpath,.h-out,.h-in,.h-edge');
    if (!hot.length) { cy._dash = false; return; }
    if (t - last > 34) { last = t; off -= 1.4; cy.batch(() => hot.style('line-dash-offset', off)); }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Entrance: nodes that were already on screen glide to their new place, new ones rise and fade in (8ms apart, 400ms cap).
function cyEnter(cy, prev) {
  if (S.view !== 'map' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const nodes = cy.nodes().not(':parent'); if (nodes.length > 450) return;
  const edges = cy.edges(), eo = edges.map((e) => Number(e.style('opacity')));
  edges.style('opacity', 0);
  let i = 0;
  nodes.forEach((n) => {
    const to = { ...n.position() }, o = prev && prev[n.id()];
    if (o) { n.position(o); n.animate({ position: to }, { duration: 420, easing: 'ease-out-cubic' }); return; }
    const d = Math.min(400, i++ * 8), a = Number(n.style('opacity'));
    n.style('opacity', 0); n.position({ x: to.x, y: to.y + 10 });
    n.delay(d).animate({ position: to, style: { opacity: a } }, { duration: 420, easing: 'ease-out-cubic', complete: () => n.removeStyle('opacity') });
  });
  edges.forEach((e, k) => e.delay(260).animate({ style: { opacity: eo[k] } }, { duration: 360, easing: 'ease-out', complete: () => e.removeStyle('opacity') }));
}

function renderGraph() {
  $$('#graphMode button').forEach((x) => x.classList.toggle('on', x.dataset.mode === (S.mode === 'files' && S.mapModule != null ? 'modules' : S.mode)));
  // Flow is a readable tree, not a graph: the canvas steps aside.
  const flow = S.mode === 'flow';
  $('#flow').classList.toggle('hidden', !flow); $('#cy').classList.toggle('hidden', flow); $('#ring').classList.add('hidden');
  $$('.map-zoom, #legend, #splitBtn, #typesBtn').forEach((x) => x.classList.toggle('hidden', flow));
  if (flow) { $('#graphNote').textContent = 'What runs, in order, from an entry point'; renderCrumbs(); renderFlow(); return; }
  $('#splitBtn').classList.toggle('hidden', S.mode !== 'files');
  $('#simpleBtn').classList.toggle('hidden', S.mode !== 'allfns'); $('#simpleBtn').classList.toggle('on', !!S.fnSimple);
  $('#fnScope').classList.toggle('hidden', S.mode !== 'allfns' || S.G.modules.length < 2);
  $('#fnScope').innerHTML = `<option value="">All sections</option>${S.G.modules.map((m) => `<option value="${m.id}" ${S.fnScope === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}`;
  $('#splitBtn').classList.toggle('on', !!S.split);
  $('#typesBtn').classList.toggle('hidden', !['files', 'layers'].includes(S.mode));
  $('.mk-opts').classList.toggle('hidden', !['files', 'allfns'].includes(S.mode));
  if (window.rgWants && rgWants()) { $('#cy').classList.add('hidden'); $('#ring').classList.remove('hidden'); renderCrumbs(); rgDraw(); return; }
  const { els, layout: layout0, note } = graphElements.last = graphElements();
  const { layout, kind } = polishGraph(els, layout0);
  $('#graphNote').textContent = note;
  renderCrumbs();
  const text = css('--text'), text2 = css('--text2'), accent = css('--accent'), bad = css('--bad'), warn = css('--warn'), good = css('--good');
  const sky = accent, rose = roseC(), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const prevPos = S.cy && S.cy.nodes ? Object.fromEntries(S.cy.nodes().not(':parent').map((n) => [n.id(), { ...n.position() }])) : null;

  S.cy?.destroy();
  S.cy = cytoscapeQuiet({
    container: $('#cy'), elements: els, minZoom: 0.05, maxZoom: 3, wheelSensitivity: 0.25,
    style: [
      // Nodes: soft glass cards. A solid tinted fill (data.fill) so lines never show through, a hair border, glow only on hover or pick.
      { selector: 'node', style: { shape: 'round-rectangle', 'corner-radius': 11, width: 'data(w)', height: 28, 'background-color': 'data(fill)', 'background-opacity': 1, 'background-fill': 'linear-gradient', 'background-gradient-direction': 'to-right', 'background-gradient-stop-colors': 'data(g)', 'background-gradient-stop-positions': 'data(gp)', 'border-width': 1, 'border-color': 'data(color)', 'border-opacity': 0.42, label: 'data(label)', color: text, 'font-size': 12, 'font-family': 'Geist, Inter, sans-serif', 'font-weight': 500, 'text-valign': 'center', 'text-halign': 'center', 'min-zoomed-font-size': 6, 'underlay-color': 'data(color)', 'underlay-opacity': 0, 'underlay-padding': 7, 'underlay-shape': 'round-rectangle', 'z-index-compare': 'manual', 'z-index': 5, 'transition-property': 'opacity, underlay-opacity', 'transition-duration': '160ms' } },
      { selector: 'node.module', style: { height: 'data(h)', 'font-size': 13, 'font-weight': 600, 'text-wrap': 'wrap', 'corner-radius': 14, 'line-height': 1.35 } },
      { selector: 'node.wordy', style: { 'text-max-width': 246, 'font-size': 14.5, 'font-weight': 500, 'line-height': 1.45, 'text-justification': 'left' } },
      { selector: 'node.areanode', style: { 'border-style': 'dashed', 'border-opacity': 0.5, 'font-weight': 600 } },
      { selector: 'node.entry, node.fn2.start', style: { 'border-color': good, 'border-width': 1.8, 'border-opacity': 1, 'font-weight': 600, 'underlay-color': good, 'underlay-opacity': 0.14, 'underlay-padding': 4 } },
      { selector: 'node.flagged', style: { 'border-width': 1.6, 'border-opacity': 0.9 } },
      { selector: 'node.unit, node.fn', style: { height: 24, 'corner-radius': 12, 'font-size': 11.5, 'font-family': 'Geist Mono, monospace' } },
      { selector: 'node.unit', style: { 'border-style': 'dashed' } },
      { selector: 'node.group', style: { 'border-width': 1.6 } },
      { selector: ':parent', style: { 'background-fill': 'solid', shape: 'round-rectangle', 'corner-radius': 16, 'background-color': 'data(bg)', 'background-opacity': 'data(bga)', 'border-color': 'data(color)', 'border-width': 1, 'border-opacity': 0.22, label: 'data(label)', 'text-valign': 'top', 'text-halign': 'center', 'text-margin-y': -4, 'font-size': 12, 'font-weight': 600, color: 'data(color)', padding: 18, 'z-index': 0, 'z-index-compare': 'manual', 'underlay-opacity': 0 } },
      { selector: ':parent.focusbox', style: { 'border-width': 1.4, 'border-opacity': 0.7 } },
      // Functions view: sections, then files, then functions; calls between them.
      { selector: ':parent.section', style: { 'border-style': 'dashed', 'border-opacity': 0.3, 'font-size': 13, padding: 24, 'text-margin-y': -6 } },
      { selector: ':parent.filebox', style: { 'font-family': 'Geist Mono, monospace', 'font-size': 11.5, 'font-weight': 500, padding: 12, 'border-opacity': 0.3, color: text2 } },
      { selector: 'node.fn2', style: { height: 24, 'corner-radius': 12, 'font-size': 11.5, 'font-family': 'Geist Mono, monospace' } },
      { selector: 'node.fn2.hard', style: { 'border-color': warn, 'border-opacity': 0.9, 'font-weight': 600 } },
      { selector: 'node.fn2.trivial', style: { 'border-style': 'dotted', color: text2 } },
      { selector: 'node[ri]', style: { 'background-image': 'data(ri)', 'background-width': 12, 'background-height': 12, 'background-position-x': '100%', 'background-position-y': 0, 'background-offset-x': -5, 'background-offset-y': 5, 'background-clip': 'none', 'background-image-containment': 'over', 'background-image-opacity': 1 } },
      { selector: 'node.svgcard', style: { label: '', 'corner-radius': 16, 'background-image': 'data(ri2)', 'background-width': '100%', 'background-height': '100%', 'background-position-x': 0, 'background-position-y': 0, 'background-offset-x': 0, 'background-offset-y': 0, 'background-clip': 'node', 'background-image-containment': 'inside' } },
      { selector: 'node.bigname', style: { 'font-size': 15, 'font-weight': 600, 'line-height': 1.5, 'corner-radius': 16 } },
      { selector: 'node.big', style: { 'font-size': 13, 'font-family': 'Geist Mono, monospace', 'font-weight': 500, 'corner-radius': 13 } },
      { selector: 'node.shared', style: { 'border-style': 'dashed', 'border-width': 1.4, 'border-opacity': 0.8 } },
      { selector: 'node.cfn', style: { height: 'data(h)', 'text-wrap': 'wrap', 'text-max-width': 210, 'font-size': 12, 'line-height': 1.4, 'font-family': 'Geist Mono, monospace', 'corner-radius': 14 } },
      { selector: 'node.cfn.wordy', style: { 'font-family': 'Geist, Inter, sans-serif', 'text-justification': 'left' } },
      { selector: 'node.cfn.center', style: { 'font-size': 13, 'font-weight': 600, 'border-width': 1.6, 'border-color': sky, 'border-opacity': 0.9, 'underlay-color': sky, 'underlay-opacity': 0.2, 'underlay-padding': 10, 'z-index': 8 } },
      { selector: 'node.cfn.in2, node.cfn.out2', style: { opacity: 0.78 } },
      { selector: 'node.cfn.tier-hard, node.cfn.hard', style: { 'border-color': warn, 'border-opacity': 0.85 } },
      // Edges: thin, faint, under the nodes, coloured by where they start. Routes are set per edge in routeEdges().
      { selector: 'edge', style: { width: 1.1, 'line-color': 'data(color)', 'target-arrow-color': 'data(color)', 'target-arrow-shape': 'triangle', 'arrow-scale': 0.7, 'curve-style': 'bezier', 'control-point-step-size': 36, opacity: 0.35, 'line-cap': 'round', 'source-endpoint': 'outside-to-node', 'target-endpoint': 'outside-to-node', 'source-distance-from-node': 4, 'target-distance-from-node': 4, 'z-index-compare': 'manual', 'z-index': 1, 'transition-property': 'opacity', 'transition-duration': '160ms' } },
      { selector: 'edge.rt', style: { 'curve-style': 'round-taxi', 'taxi-direction': 'horizontal', 'taxi-radius': 14, 'taxi-turn-min-distance': 4 } },
      { selector: 'edge.weighted', style: { width: 'data(w)', opacity: 0.4 } },
      { selector: 'edge.type', style: { 'line-style': 'dotted' } },
      { selector: 'edge.incidental, edge.via', style: { 'line-style': 'dashed', 'line-dash-pattern': [6, 5], opacity: 0.3 } },
      { selector: 'edge.faint', style: { opacity: 0.2, width: 1 } },
      { selector: 'edge.call', style: { width: 1, opacity: 0.28 } },
      { selector: 'edge.call.cross', style: { width: 1.2, opacity: 0.4 } },
      { selector: 'edge.cycle', style: { 'line-color': bad, 'target-arrow-color': bad, opacity: 0.75, width: 1.5 } },
      { selector: 'edge.fout, edge.cout', style: { 'line-color': sky, 'target-arrow-color': sky, opacity: 0.6, width: 1.3 } },
      { selector: 'edge.fin, edge.cin', style: { 'line-color': rose, 'target-arrow-color': rose, opacity: 0.6, width: 1.3 } },
      { selector: 'edge.local', style: { 'line-color': text2, 'target-arrow-color': text2, opacity: 0.25 } },
      { selector: 'edge.both', style: { 'source-arrow-shape': 'triangle', 'source-arrow-color': 'data(color)' } },
      { selector: 'edge.unread', style: { 'line-style': 'dashed', 'line-dash-pattern': [5, 5] } },
      { selector: 'edge.soft', style: { opacity: 0.15 } },
      // Picked or hovered: lit lines, outgoing sky and incoming rose, with a moving dash (static when motion is reduced).
      { selector: 'node.up', style: { 'border-color': rose, 'border-width': 1.6, 'border-opacity': 1, 'underlay-color': rose, 'underlay-opacity': 0.14, 'z-index': 9 } },
      { selector: 'node.down', style: { 'border-color': sky, 'border-width': 1.6, 'border-opacity': 1, 'underlay-color': sky, 'underlay-opacity': 0.14, 'z-index': 9 } },
      { selector: 'node.out', style: { 'border-color': sky, 'border-width': 1.6, 'border-opacity': 1 } },
      { selector: 'node.in', style: { 'border-color': rose, 'border-width': 1.6, 'border-opacity': 1 } },
      { selector: 'node.me', style: { 'border-width': 1.8, 'border-color': text, 'border-opacity': 0.95, 'underlay-color': sky, 'underlay-opacity': 0.24, 'underlay-padding': 9, 'z-index': 10 } },
      { selector: 'edge.hl-out, edge.e-down, edge.h-out', style: { 'line-color': sky, 'target-arrow-color': sky, width: 2, opacity: 1, 'line-style': calm ? 'solid' : 'dashed', 'line-dash-pattern': [9, 6], 'z-index': 3 } },
      { selector: 'edge.hl-in, edge.e-up, edge.h-in', style: { 'line-color': rose, 'target-arrow-color': rose, width: 2, opacity: 1, 'line-style': calm ? 'solid' : 'dashed', 'line-dash-pattern': [9, 6], 'z-index': 3 } },
      { selector: 'edge.h-edge', style: { width: 2.4, opacity: 1, 'line-style': calm ? 'solid' : 'dashed', 'line-dash-pattern': [9, 6], 'z-index': 4 } },
      { selector: '.onpath', style: { 'border-color': good, 'line-color': good, 'target-arrow-color': good, 'border-width': 2, 'border-opacity': 1, width: 2.6, opacity: 1, 'underlay-color': good, 'underlay-opacity': 0.16, 'line-style': calm ? 'solid' : 'dashed', 'line-dash-pattern': [9, 6] } },
      { selector: 'node.found', style: { 'background-fill': 'solid', 'background-color': warn, 'background-opacity': 0.35, 'border-color': warn, 'border-width': 2, 'border-opacity': 1, 'z-index': 11 } },
      { selector: 'node.hit', style: { 'background-fill': 'solid', 'background-color': mix(warn.startsWith('#') ? warn : '#f3b04a', 0.3), 'border-width': 2, 'border-color': warn, 'border-opacity': 1, 'z-index': 10 } },
      { selector: 'node.hov', style: { 'underlay-color': 'data(color)', 'underlay-opacity': 0.26, 'underlay-padding': 9, 'border-opacity': 0.9 } },
      { selector: '.faded', style: { opacity: 0.12 } },
      { selector: '.dim', style: { opacity: 0.08 } },
      { selector: 'edge.faded, edge.dim', style: { opacity: 0.06 } },
      { selector: 'edge.h-out, edge.h-in, edge.h-edge, node.hnb', style: { opacity: 1 } },
    ],
    layout: { animate: false, fit: true, padding: kind ? 50 : 40, ...layout },
  });
  if (layout.name === 'dagre') (kind ? curveEdges(S.cy, betterAxis(S.cy, layout)) : routeEdges(S.cy, layout));
  S.cyMax = kind ? 1.6 : 1.2; S.cyPad = kind ? 50 : 40;
  fitMap(S.cy);
  cyEnter(S.cy, prevPos);
  // The graph is fitted again once the container has its size and the enter animation is over, unless the user has moved it.
  { const cy = S.cy; cy.on('userzoom userpan', () => { cy._moved = true; });
    const again = () => { if (S.cy === cy && !cy._moved && cy.container()?.clientWidth) fitMap(cy); };
    requestAnimationFrame(again); setTimeout(again, 480); setTimeout(again, 1100); }
  S.cyFit = S.view !== 'map'; // drawn while hidden: fit it when the map is shown
  // Calls: the details beside the map follow the function in the middle.
  const ctr = graphElements.last.center;
  if (S.mode === 'calls' && ctr) { const k = ctr.indexOf('#'); if (S.sel !== ctr.slice(0, k) || S.fnSel !== ctr.slice(k + 1)) { S.sel = ctr.slice(0, k); S.fnSel = ctr.slice(k + 1); S.modSel = null; S.areaSel = null; S.linkSel = null; renderDetails(); } }
  const fileOfNode = (id) => (id.startsWith('F') && !S.G.files[id] ? id.slice(1) : id.split('#')[0]);
  S.cy.on('tap', 'node', (e) => {
    const n = e.target, id = n.id();
    // Functions view: shift click a second function to trace the calls between the two.
    if (S.mode === 'allfns' && id.includes('#') && e.originalEvent?.shiftKey && S.sel && S.fnSel) return tracePath(`${S.sel}#${S.fnSel}`, id);
    if (S.mode === 'allfns') S.fnPath = null;
    // Parts: a click steps inside (an area shows its sections, a section its files).
    if (id.startsWith('A') && (n.hasClass('area') || n.hasClass('areanode'))) return S.mode === 'modules' ? openArea(+id.slice(1)) : showArea(id.slice(1));
    if (S.mode === 'modules') return openModule(+id.slice(1));
    if (S.mapModule != null && n.hasClass('module') && /^m\d+$/.test(id)) return openModule(+id.slice(1));
    if (n.hasClass('box') && id.startsWith('M')) return showModule(+id.slice(1));
    if (S.mode === 'layers') return select(n.data('files')[0]);
    if (id.includes('#')) { const [p, fn] = id.split('#'); return select(p, { fn }); }
    select(fileOfNode(id));
  });
  S.cy.on('dbltap', 'node', (e) => {
    const n = e.target, id = n.id();
    if (n.hasClass('area') || n.hasClass('areanode')) return openArea(+id.slice(1));
    if (S.mode === 'calls' && id.includes('#')) { const [p, fn] = id.split('#'); return gotoFn(p, fn); }
    if (S.mode === 'allfns' && n.hasClass('section')) { S.fnScope = +id.slice(1); return renderGraph(); }
    if (S.mode === 'modules' || (n.hasClass('box') && id.startsWith('M')) || (S.mapModule != null && n.hasClass('module'))) return openModule(+id.slice(1));
    if (S.mode === 'layers') return openFile(n.data('files')[0]);
    if (id.includes('#')) { const [p, fn] = id.split('#'); return gotoFn(p, fn); }
    openFile(fileOfNode(id));
  });
  S.cy.on('tap', (e) => { if (e.target === S.cy) clearSelection(); });
  S.cy.on('mouseover', 'node', (e) => {
    const n = e.target, ev = e.originalEvent, id = n.id();
    if (n.hasClass('area') || n.hasClass('areanode')) { const a = areaList().find((x) => x.id === +id.slice(1)); return a && showTip(ev.clientX, ev.clientY, a.name, areaBlurb(a), `${plural(a.files, 'file')} · double click to open it`); }
    if (S.mode === 'modules' || (n.hasClass('box') && id.startsWith('M'))) { const m = S.G.modules[+id.slice(1)]; return showTip(ev.clientX, ev.clientY, m.name, moduleBlurb(m), `${plural(m.files.length, 'file')} · double click to see them`); }
    if (S.mode === 'layers' && n.data('files').length > 1) return showTip(ev.clientX, ev.clientY, n.data('label'), n.data('files').map(base).join(', '));
    if (id.includes('#')) return fnTip(ev, ...id.split('#'));
    fileTip(ev, S.mode === 'layers' ? n.data('files')[0] : fileOfNode(id));
  });
  S.cy.on('mouseover', 'edge', (e) => {
    const ev = e.originalEvent, sid = e.target.source().id(), tid = e.target.target().id();
    if (/^m\d+$/.test(sid) && /^m\d+$/.test(tid)) {
      const a = S.G.modules[+sid.slice(1)], b = S.G.modules[+tid.slice(1)], d = a.deps.find((x) => x.to === b.id);
      return showTip(ev.clientX, ev.clientY, `${a.name} → ${b.name}`, (S.G.moduleLinkNotes?.[`${a.id}>${b.id}`] || `${a.name} uses ${b.name}${d ? ` through ${plural(d.weight, 'import')}` : ''}.`) + (e.target.hasClass('both') ? `
${b.name} also uses ${a.name}.` : ''), 'Click a section to see its files');
    }
    if (sid.includes('#') && tid.includes('#')) {
      const k = `${sid}>${tid}`, a = fnById(sid), b = fnById(tid), cn = S.G.callNotes?.[k];
      if (!cn) focusLocal(['call:' + k]);
      return showTip(ev.clientX, ev.clientY, `${shortFn(a.name)} → ${shortFn(b.name)}`, cn || `${shortFn(a.name)} ${useText(a.outUse?.[tid])}. ${firstSent(sumOf(b))}`, cn ? 'Explained by the local model' : ['running', 'checking', 'done'].includes(S.local?.status) ? 'The local model is reading this call' : 'From the code');
    }
    const ed = S.G.edges.find((x) => x.from === sid && x.to === tid);
    if (!ed) { const nm = (n) => String(n.data('label') || n.id()).split('\n')[0].replace(/\s{2,}.*$/, ''); const a = e.target.source(), b = e.target.target(); return showTip(ev.clientX, ev.clientY, `${nm(a)} → ${nm(b)}`, `${nm(a)} uses ${nm(b)}.`, 'Click either end to see more'); }
    const note = S.G.linkNotes?.[`${ed.from}>${ed.to}`];
    if (!note) focusLocal(['link:' + ed.from + '>' + ed.to]);
    const said = (ed.uses || []).slice(0, 3).map((u) => `${u.from}() calls ${u.to}() and ${useText(u.how)}. ${firstSent(sumOf(fnById(`${ed.to}#${u.to}`)))}`).join('\n');
    const what = (ed.via.length && !ed.core ? `Only through ${ed.via.map((v) => shortFn(v.split('#')[1]) + '()').join(', ')}, which share nothing else with ${base(ed.to)}: moving them would remove this link.\n` : '') + (said || (ed.names.length ? `Imports ${ed.names.slice(0, 4).join(', ')}` : 'Imports it'));
    showTip(ev.clientX, ev.clientY, `${base(ed.from)} → ${base(ed.to)}`, note ? `${note}\n${what}` : what, `${ed.cycle ? 'Part of a dependency cycle · ' : ''}${note ? 'Explained by the local model' : 'Not explained yet'}`);
  });
  S.cy.on('mouseout', 'node, edge', hideTip);
  S.cy.on('mouseover', 'node', (e) => hoverLight(S.cy, e.target));
  S.cy.on('mouseout', 'node', () => hoverLight(S.cy, null));
  S.cy.on('mouseover', 'edge', (e) => { e.target.addClass('h-edge'); kickDash(S.cy); });
  S.cy.on('mouseout', 'edge', (e) => e.target.removeClass('h-edge'));
  { const mp = $('#map'); let raf = 0; const sync = () => { raf = 0; const p = S.cy.pan(); mp.style.setProperty('--px', p.x * 0.3 + 'px'); mp.style.setProperty('--py', p.y * 0.3 + 'px'); }; S.cy.on('pan', () => { if (!raf) raf = requestAnimationFrame(sync); }); sync(); }
  S.cy.on('tap', 'edge', (e) => { const ed = S.G.edges.find((x) => x.from === e.target.source().id() && x.to === e.target.target().id()); if (ed) showLink(ed); });
  renderLegend();
  highlightGraph();
}

function renderLegend() {
  const L = $('#legend');
  // The key says what colour, shape and line mean on this view, in plain words.
  const sw = (c, dash, fill = 0.25) => `<i style="background:${dash ? 'none' : mix(c, fill)};border:1.5px ${dash ? 'dashed' : 'solid'} ${c}"></i>`;
  const line = (c) => `<i style="height:0;border-top:2px solid ${c};border-radius:0"></i>`;
  const sel = `<span>${line(css('--accent'))}Sky: what the picked item uses</span><span>${line(roseC())}Rose: what uses the picked item</span>`;
  const ring = `<span><i style="width:10px;height:10px;border-radius:50%;border:1.3px solid ${css('--good')};background:conic-gradient(${css('--good')} 60%, transparent 0)"></i>Ring: how much a model has read</span><span>${line('#8b93a2').replace('solid', 'dashed')}Dashed: not explained yet</span>`;
  if (S.mode === 'modules') { L.innerHTML = `${S.G.areas?.length > 1 ? `<span>${sw('#8b93a2', false, 0.05)}Big box: an area of the program</span>` : ''}<span>${sw(modColor(0))}Card: a section, files that work together</span><span>${line('#8b93a2')}Faint line: uses. Hover to light it up</span>${sel}${ring}<span>Click a card to step inside</span>`; return; }
  if (S.mode === 'calls') { L.innerHTML = `<span>${line(roseC())}Rose: calls into the picked function</span><span>${line(css('--accent'))}Sky: calls it makes</span><span>${sw(css('--warn'))}Amber: worth studying</span>${ring}<span>Click a function to centre on it, double click to read it</span>`; return; }
  if (S.mode === 'functions') { L.innerHTML = `<span>${sw('#8b93a2', false, 0.05)}Box: a file</span><span>${line(css('--accent'))}Sky: calls out of this file</span><span>${line(roseC())}Rose: calls into this file</span><span>Pick another file to move the centre</span>`; return; }
  L.innerHTML = `<span>${sw(modColor(0))}Colour: the section a file belongs to</span><span>${sw('#8b93a2', true)}${S.split ? 'A helper that could live anywhere' : 'Dashed: linked only through a movable helper'}</span><span>${sw(css('--bad'))}Red: in a cycle or broken</span><span>${sw(css('--warn'))}Amber: complex and widely used</span><span>${sw(css('--good'), false, 0.1)}Lime ring: where the program starts</span>${sel}`;
}
function highlightGraph() { highlightGraph0(); kickDash(S.cy); }
function highlightGraph0() {
  const cy = S.cy; if (!cy) return;
  cy.elements().removeClass('faded out in hit hl-out hl-in up down e-up e-down onpath');
  if (S.mode !== 'functions') cy.nodes().removeClass('me');
  const plain = cy.elements().not(':parent');
  // Functions view: a picked function lights up who calls it (teal, upstream) and what it calls
  // (blue, downstream), four steps each way; a traced path lights up green.
  if (S.mode === 'allfns') {
    if (S.fnPath?.length) {
      plain.addClass('faded');
      S.fnPath.forEach((id, i) => { cy.getElementById(id).removeClass('faded').addClass('onpath'); if (i) cy.getElementById(S.fnPath[i - 1] + '>' + id).removeClass('faded').addClass('onpath'); });
      return;
    }
    const sel = S.sel && S.fnSel ? cy.getElementById(`${S.sel}#${S.fnSel}`) : null;
    if (sel?.length) {
      plain.addClass('faded'); sel.removeClass('faded').addClass('me');
      for (const [dir, nc, ec] of [['in', 'up', 'e-up'], ['out', 'down', 'e-down']]) {
        let front = sel;
        for (let d = 0; d < 4 && front.length; d++) {
          const ed = (dir === 'in' ? front.incomers('edge') : front.outgoers('edge')).filter((x) => !x.hasClass(ec));
          ed.removeClass('faded').addClass(ec);
          front = (dir === 'in' ? ed.sources() : ed.targets()).filter((x) => !x.hasClass(nc) && x.id() !== sel.id());
          front.removeClass('faded').addClass(nc);
        }
      }
      return;
    }
    if (S.sel) { const box = cy.getElementById('F' + S.sel); if (box.length) { plain.addClass('faded'); box.children().removeClass('faded'); box.children().connectedEdges().removeClass('faded'); box.children().neighborhood().removeClass('faded'); } }
    return;
  }
  if (S.trace && S.mode !== 'functions') {
    const ids = new Set(S.trace.files.map(groupNodeId));
    const keep = new Set([...ids, ...S.trace.closure.map(groupNodeId)]);
    plain.nodes().forEach((n) => { if (!keep.has(n.id())) n.addClass('faded'); else if (ids.has(n.id())) n.addClass('hit'); });
    cy.edges().forEach((e) => { if (!keep.has(e.source().id()) || !keep.has(e.target().id())) e.addClass('faded'); });
    return;
  }
  if (S.mode === 'functions' || S.mode === 'calls') return;
  const id = S.modSel != null ? (S.mode === 'modules' ? 'm' + S.modSel : null) : S.sel ? groupNodeId(S.sel) : null;
  if (!id) return;
  const me = cy.getElementById(id); if (!me.length) return;
  plain.addClass('faded');
  me.removeClass('faded').addClass('me');
  me.outgoers('edge').removeClass('faded').addClass('hl-out');
  me.outgoers('node').removeClass('faded').addClass('out');
  me.incomers('edge').removeClass('faded').addClass('hl-in');
  me.incomers('node').removeClass('faded').addClass('in');
}
function clearSelection() {
  S.sel = null; S.fnSel = null; S.modSel = null; S.trace = null; S.traceInfo = null;
  setHash({}); renderDetails(); highlightGraph(); renderTree(); updateFocus();
}
// Open one module on the map: its files, with everything else folded.
function openModule(id) { S.mapModule = id; S.mapArea = S.G.modules[id]?.area ?? null; S.trace = null; S.mode = 'files'; go('map'); renderGraph(); showModule(id); }
// Open one area on the map: its sections, every other area folded into one box.
function openArea(id) { S.mapArea = id; S.mapModule = null; S.trace = null; S.mode = 'modules'; go('map'); renderGraph(); showArea(id); }
// Where you are on the map: whole repo, then the area, then the section. Each step goes back up.
function renderCrumbs() {
  const el = $('#mapCrumbs'); if (!el || !S.G) return;
  const areas = useAreas() ? S.G.areas : null;
  const m = S.mode === 'files' && S.mapModule != null ? S.G.modules[S.mapModule] : null;
  const aId = m ? m.area : S.mode === 'modules' ? S.mapArea : null;
  const a = areas && aId != null ? areas.find((x) => x.id === aId) : null;
  const parts = [`<button data-crumb="top" class="${!a && !m ? 'cur' : ''}">${S.mode === 'files' && !m ? 'All files' : S.mode === 'functions' ? 'Calls' : S.mode === 'flow' ? 'Flow' : 'Whole repo'}</button>`];
  if (a && (S.mode === 'modules' || m)) parts.push(`<span class="sep">›</span><button data-crumb="area" class="${!m ? 'cur' : ''}"><i style="background:${areaColor(a)}"></i>${esc(a.name)}</button>`);
  if (m) parts.push(`<span class="sep">›</span><button class="cur"><i style="background:${modColor(m.id)}"></i>${esc(m.name)}</button>`);
  if (S.mode === 'functions') parts.push(`<span class="sep">›</span><button class="cur">${esc(base(fnFocus()))}</button>`);
  if (S.mode === 'calls' && graphElements.last?.center) { const c = graphElements.last.center; parts[0] = `<button class="cur">Calls</button>`; parts.push(`<span class="sep">›</span><button class="cur mono">${esc(shortFn(c.split('#')[1]))}<span class="muted">${esc(base(c.split('#')[0]))}</span></button>`); }
  el.innerHTML = parts.join('');
}
$('#mapCrumbs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-crumb]'); if (!b || b.classList.contains('cur')) return;
  if (b.dataset.crumb === 'top') { const to = S.mode === 'files' && S.mapModule == null ? 'files' : S.mode === 'functions' || S.mode === 'flow' ? S.mode : 'modules'; S.mapArea = null; S.mapModule = null; S.trace = null; setMode(to); }
  else { const aid = S.mapModule != null ? S.G.modules[S.mapModule].area : S.mapArea; openArea(aid); }
});
$('#keyTog').addEventListener('click', () => { $('#mapKey').classList.toggle('closed'); try { localStorage.setItem('ca-key', $('#mapKey').classList.contains('closed') ? '0' : '1'); } catch {} });
try { if (localStorage.getItem('ca-key') === '0') $('#mapKey').classList.add('closed'); } catch {}
$('#mapPng').addEventListener('click', () => { if (!S.cy) return; const a = document.createElement('a'); a.href = S.cy.png({ full: true, scale: 2, bg: css('--bg') }); a.download = `${S.G.root}-map.png`; a.click(); });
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
  if (S.G.files[path]) focusLocal([...fileFnIds(path), 'conc:' + path]);
  openTab({ id: path, title: base(path), kind: /\.(md|mdx|markdown)$/i.test(path) ? 'doc' : 'file' });
  if (S.G.files[path] && S.sel !== path) { S.sel = path; S.fnSel = null; S.modSel = null; renderDetails(); updateFocus(); }
  if (S.G.files[path]) revealInTree(path);
}
function openDoc(path) { openTab({ id: path, title: base(path), kind: 'doc' }); }
function openExplain() { openTab({ id: ':explain', title: S.knowledge ? 'Explanation' : 'Overview', kind: 'explain' }); }
function renderCodeView() {
  $('#codeCount').textContent = S.tabs.length || '';
  $('#tabs').innerHTML = S.tabs.map((t) => `<div class="tab ${t.id === S.activeTab ? 'on' : ''} ${t.kind !== 'file' ? 'doc' : ''}" data-id="${esc(t.id)}" title="${esc(t.id)}">${t.kind === 'explain' ? '<span class="fi" style="color:var(--ai)">AI</span>' : fileIcon(t.title)}${esc(t.title)}<span class="x">×</span></div>`).join('');
  const tab = S.tabs.find((t) => t.id === S.activeTab);
  const body = $('#codeBody');
  renderTree(); renderOutline();
  $('#crumbBar').innerHTML = ''; $('#edStatus').innerHTML = '';
  if (!tab) {
    // Nothing open: suggest where to begin instead of an empty editor.
    $('#codeHead').innerHTML = ''; body.className = 'scroll';
    const next = nextToStudy();
    body.innerHTML = `<div class="welcome"><h2>Start reading</h2><p>Files in the order they build on each other. Pick one, or a file in the explorer.</p>
      <div class="card">${next ? `<div class="row" data-goto="${esc(next.id)}"><span class="r-dot" style="background:${css('--warn')}"></span><div class="r-main"><div class="r-title"><span class="mono">${esc(next.fn.name)}</span> <span class="pill blue">next on your path</span></div><div class="r-sub">${esc(sumOf(next.fn))}</div></div></div>` : ''}
      ${S.G.readingOrder.slice(0, 6).map((p) => `<div class="row" data-open="${esc(p)}">${fileIcon(base(p))}<div class="r-main"><div class="r-title mono">${esc(p)}</div><div class="r-sub">${esc(sumOf(S.G.files[p]))}</div></div></div>`).join('')}</div></div>`;
    return;
  }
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
// The graph arrives without the heavy per function fields; a file's are fetched once, when it is opened or selected.
async function ensureDetail(path) {
  if (!S.lean || !S.G.files[path]) return false;
  (S.detailSeen ||= new Map());
  if (S.detailSeen.has(path)) return S.detailSeen.get(path);
  const p = (async () => {
    try {
      const d = await (await fetch('/api/file?detail=1&path=' + encodeURIComponent(path))).json();
      const fns = S.G.files[path].functions;
      (d.functions || []).forEach((x, i) => { if (fns[i]) for (const [k, v] of Object.entries(x)) if (v !== undefined && v !== null && !(k === 'tierWhy' && fns[i].tierWhy?.length)) fns[i][k] = v; });
      return true;
    } catch { S.detailSeen.delete(path); return false; }
  })();
  S.detailSeen.set(path, p);
  return p;
}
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
// Breadcrumbs like the editor: folders, the file, then the function being read.
function renderCrumbBar() {
  const path = S.activeTab, f = S.G.files[path]; if (!path || path.startsWith(':')) return;
  const segs = path.split('/');
  $('#crumbBar').innerHTML = segs.map((s, i) => i < segs.length - 1 ? `<span class="c" data-dir-open="${esc(segs.slice(0, i + 1).join('/'))}">${esc(s)}</span><span class="s">›</span>` : `${fileIcon(s)}<span>${esc(s)}</span>`).join('') + (f && S.sel === path && S.fnSel ? `<span class="s">›</span><span class="fn mono">ƒ ${esc(S.fnSel)}</span>` : '');
}
// Above the code: what the file does, which functions to read first, and the next file to open.
function fileBrief(f) {
  const path = f.path, { read } = readingOrder(f);
  const first = read.filter((x) => x.fn.tier !== 'trivial').sort((a, b) => (b.fn.tier === 'hard') - (a.fn.tier === 'hard')).slice(0, 3);
  const order = S.G.readingOrder, i = order.indexOf(path);
  const next = i >= 0 ? order.slice(i + 1).find((p) => uniqFns(S.G.files[p]).some((fn) => fn.tier !== 'trivial')) : order[0];
  const { n, r, ai } = readOf(f);
  const src = f.llm ? '<span class="src-tag local">Local</span>' : '<span class="src-tag">From the code</span>';
  const readTxt = n ? (r === n ? `All ${plural(n, 'function')} read${ai ? `, ${ai} by AI` : ''}` : `${r} of ${plural(n, 'function')} read`) : '';
  if (S.briefShut) return `<div class="brief shut"><button class="br-tog" data-act="brief" title="Show the file brief">${esc(firstSent(sumOf(f)) || base(path))}</button><span class="acts"><button class="btn" data-act="calls">Calls</button><button class="btn ai" data-act="ask">Ask AI</button></span></div>`;
  return `<div class="brief"><div class="br-main"><p>${esc(sumOf(f) || 'No summary yet.')} ${src}</p>
      <div class="br-row">${first.length ? `<span class="br-l">Read first</span>${first.map((x) => `<button class="br-fn ${x.fn.tier === 'hard' ? 'hard' : ''}" data-goto="${esc(path + '#' + x.fn.name)}">${esc(shortFn(x.fn.name))}</button>`).join('')}` : ''}
        ${next ? `<span class="br-l">Then</span><button class="br-next" data-open="${esc(next)}">${esc(base(next))} →</button>` : ''}
        ${readTxt ? `<span class="br-read">${readRing(f)}${esc(readTxt)}</span>` : ''}</div></div>
    <span class="acts">${S.fnSel && S.sel === path && f.loc > 40 ? `<button class="btn ${S.focus ? 'on' : ''}" data-act="focus" title="Show only ${esc(S.fnSel)} and what it needs from this file">${S.focus ? 'Whole file' : 'Focus'}</button>` : ''}<button class="btn" data-act="calls" title="Who calls this file's functions, and what they call">Calls</button><button class="btn ai" data-act="ask">Ask AI</button><button class="icon-btn sm" data-act="brief" title="Fold the brief"><svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg></button></span></div>`;
}
async function renderCode(path) {
  const f = S.G.files[path];
  // Breadcrumbs like the editor: folders, the file, then the function being read.
  renderCrumbBar();
  const mod = f && S.G.modules[f.module];
  $('#edStatus').innerHTML = f ? `<span>${esc(LANG_NAMES[path.split('.').pop()] || 'Text')}</span><span>${f.loc} lines</span><span>${plural(uniqFns(f).length, 'function')}</span>${mod ? `<span><span class="dot-s" style="background:${modColor(mod.id)}"></span>${esc(mod.name)}</span>` : ''}<span class="grow"></span><span>Used by ${plural(f.dependents.length, 'file')}</span>${f.tests.length ? `<span style="color:var(--good)">${plural(f.tests.length, 'test')}</span>` : ''}` : `<span>${esc(skippedKind()[path] || 'file')}</span>`;
  $('#codeHead').innerHTML = f ? fileBrief(f) : '';
  const body = $('#codeBody'); body.className = 'scroll';
  if (!S.fileCache.has(path)) body.innerHTML = '<div class="empty">Loading</div>';
  const [text] = await Promise.all([fileText(path), ensureDetail(path)]);
  if (S.activeTab !== path) return;
  const lines = highlight(text, path);
  const raw = text.split('\n');
  const fnAt = new Map((f?.functions || []).map((fn) => [fn.line, fn]));
  // Lines where an algorithm shows itself get a marker in the gutter.
  const algoAt = new Map();
  // One marker per line; when two ideas share a line, the rarer one in this repo is the one to teach.
  for (const fn of f?.functions || []) for (const [id, a] of Object.entries(fn.conceptAt || {})) { const cur = algoAt.get(a.line); if (S.G.concepts?.[id] && (!cur || S.G.concepts[id].count < S.G.concepts[cur.id].count)) algoAt.set(a.line, { id, cue: a.cue, fn: fn.name }); }
  // Focus: only the selected function and what it needs from this file; the rest folds away.
  const focus = f && S.focus && S.sel === path && S.fnSel ? focusRanges(f, S.fnSel) : null;
  const keepLine = (i) => !focus || focus.ranges.some(([a, b]) => i + 1 >= a && i + 1 <= b) || S.unfold?.has(`${path}:${i + 1}`);
  // Gaps shorter than three lines stay visible: a fold for one line is noise.
  const vis = lines.map((_, i) => keepLine(i));
  for (let i = 0; i < vis.length;) { if (vis[i]) { i++; continue; } let j = i; while (j < vis.length && !vis[j]) j++; if (j - i < 3) for (let k = i; k < j; k++) vis[k] = true; i = j; }
  const shown = (i) => vis[i];
  let hiddenRun = 0;
  const fold = (end) => { const n = hiddenRun; hiddenRun = 0; return n ? `<div class="fold" data-fold="${end - n + 1}-${end}">${n} line${n > 1 ? 's' : ''} not needed for ${esc(S.fnSel)}</div>` : ''; };
  body.innerHTML = lines.map((l, i) => {
    if (!shown(i)) { hiddenRun++; return i === lines.length - 1 ? fold(i + 1) : ''; }
    const pre = fold(i);
    let src = l || ' ';
    const fn = fnAt.get(i + 1);
    if (fn) {
      const short = fn.name.split('.').pop();
      const re = new RegExp(`(^|[^\\w$#])(${short.replace(/[$#[\]]/g, '\\$&')})(?=[^\\w$]|$)`);
      src = src.replace(re, `$1<span class="tk-fn" data-fn="${esc(fn.name)}" data-goto="${esc(path + '#' + fn.name)}">$2</span>`);
    }
    const hk = S.hints !== false ? lineHints(raw[i] || '', path) : [];
    const al = algoAt.get(i + 1);
    // Above each function, like an editor's CodeLens: how hard it is, who calls it, what it does.
    let lens = '';
    if (fn) {
      const id = `${path}#${fn.name}`, nIn = new Set(S.callersOf.get(id) || []).size;
      const ind = ((raw[i] || '').match(/^\s*/) || [''])[0].replace(/\t/g, '    ').length;
      const canExplain = S.status.ai && fn.tier !== 'trivial' && !fn.how;
      lens = `<div class="lens" style="padding-left:${70 + ind * 7.8}px"><span data-lens="${esc(fn.name)}">${(TIER[fn.tier] || TIER.easy).label}</span><i>·</i><span data-lens="${esc(fn.name)}">${nIn ? plural(nIn, 'caller') : 'no callers here'}</span>${studied().has(id) ? '<i>·</i><span style="color:var(--good)">understood</span>' : ''}<i>·</i><span class="la" data-lens-act="calls" data-fn="${esc(fn.name)}">Calls map</span>${canExplain ? `<i>·</i><span class="la ai" data-lens-act="explain" data-fn="${esc(fn.name)}">Explain</span>` : ''}${sumOf(fn) ? `<i>·</i><span class="ls" data-goto="${esc(id)}">${esc(firstSent(sumOf(fn)))}</span>` : ''}</div>`;
    }
    return `${pre}${lens}<div class="ln ${fn ? 'fnline' : ''}" data-line="${i + 1}"><span class="no">${i + 1}</span><span class="hint-g">${al ? `<i class="algo" data-algo="${esc(al.id)}" data-cue="${esc(al.cue)}" data-fn="${esc(al.fn)}"></i>` : hk.length ? `<i data-hints="${hk.join(',')}"></i>` : ''}</span><span class="src">${src}</span></div>`;
  }).join('');
  if (S.pendingLine) {
    const el = $(`#codeBody .ln[data-line="${S.pendingLine}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); }
    S.pendingLine = null;
  } else body.scrollTop = 0;
}
$('#crumbBar').addEventListener('click', (e) => { const dd = e.target.closest('[data-dir-open]'); if (dd) { const p = dd.dataset.dirOpen.split('/'); for (let k = 1; k <= p.length; k++) S.open.add(p.slice(0, k).join('/')); renderTree(); } else if (e.target.closest('.fn')) select(S.activeTab, { fn: S.fnSel }); });
$('#codeHead').addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]'); if (!a) { linkClick(e); return; }
  const path = S.activeTab;
  if (a.dataset.act === 'focus') { S.focus = !S.focus; renderCodeView(); return; }
  if (a.dataset.act === 'brief') { S.briefShut = !S.briefShut; $('#codeHead').innerHTML = fileBrief(S.G.files[path]); return; }
  if (a.dataset.act === 'calls') { if (!(S.sel === path && S.fnSel)) select(path); setMode('calls'); go('map'); return; }
  if (a.dataset.act === 'map') { const f = S.G.files[path]; if (f && S.mode === 'modules') { S.mapModule = f.module; S.mode = 'files'; } select(path); go('map'); renderGraph(); }
  if (a.dataset.act === 'details') { S.fnSel = null; select(path); }
  if (a.dataset.act === 'ask') askAbout(`What is ${base(path)} responsible for, and how does it fit in?`);
  if (a.dataset.act === 'generate') generateKnowledge();
  if (a.dataset.act === 'download') download(`${S.G.root}-${S.knowledge ? 'explanation' : 'overview'}.md`, docText());
});
$('#codeBody').addEventListener('mouseover', (e) => { const a = e.target.closest('[data-algo]'); if (a) return showTip(e.clientX, e.clientY, S.G.concepts[a.dataset.algo].name, a.dataset.cue, 'Click to learn it'); const h = e.target.closest('[data-hints]'); if (h) hintTip(e, h.dataset.hints); });
$('#codeBody').addEventListener('mouseout', (e) => { if (e.target.closest('[data-hints],[data-algo]')) hideTip(); });
$('#codeBody').addEventListener('click', (e) => {
  const an = e.target.closest('[data-algo]'); if (an) { hideTip(); select(S.activeTab, { fn: an.dataset.fn }); S.openConcept = an.dataset.algo; setPanel(true); renderDetails(); return; }
  const hn = e.target.closest('[data-hints]'); if (hn) { openHint(hn.dataset.hints); return; }
  const fd = e.target.closest('.fold');
  if (fd) { const [a, b] = fd.dataset.fold.split('-').map(Number); S.unfold ||= new Set(); for (let i = a; i <= b; i++) S.unfold.add(`${S.activeTab}:${i}`); renderCodeView(); return; }
  const t = e.target.closest('.tk-fn');
  if (t) { select(S.activeTab, { fn: t.dataset.fn }); renderCrumbBar(); return; }
  const la = e.target.closest('[data-lens-act]');
  if (la) { const fnName = la.dataset.fn; if (la.dataset.lensAct === 'explain') { select(S.activeTab, { fn: fnName }); setPanel(true); explainFn(`${S.activeTab}#${fnName}`); } else { select(S.activeTab, { fn: fnName }); setMode('calls'); go('map'); } return; }
  const ln = e.target.closest('[data-lens], .lens .ls'); if (ln) { const n = ln.dataset.lens || ln.dataset.goto.split('#').pop(); select(S.activeTab, { fn: n }); renderCrumbBar(); return; }
  const c = e.target.closest('code.link'); if (c) { openFile(c.dataset.open, c.dataset.line ? +c.dataset.line : undefined); return; }
  if (e.target.closest('.welcome') && linkClick(e)) return;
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
const tokenFor = (p) => new RegExp(`(${LINE_COMMENT(p)})|(\\/\\*[\\s\\S]*?\\*\\/|"""[\\s\\S]*?"""|'''[\\s\\S]*?''')|('(?:\\\\.|[^'\\\\\\n])*'|"(?:\\\\.|[^"\\\\\\n])*"|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(${KW})\\b|\\b(\\d[\\d_.]*)\\b|\\b([A-Z][\\w$]*)\\b|([A-Za-z_$][\\w$]*)(?=\\s*\\()`, 'g');
// Like the editor's default theme: flow words (return, if, import) apart from declarations (const, function).
const CONTROL = new Set('import from export default return if else for while do switch case break continue try catch finally throw await yield with as elif except raise pass match loop defer go select when then unless elsif rescue ensure begin end require use'.split(' '));
function highlight(src, file = '') {
  const out = []; let last = 0; let m;
  const push = (text, cls) => text.split('\n').forEach((part, i) => { if (i) out.push('\n'); if (part) out.push(cls ? `<span class="${cls}">${esc(part)}</span>` : esc(part)); });
  const T = tokenFor(file);
  while ((m = T.exec(src))) { push(src.slice(last, m.index)); push(m[0], m[1] || m[2] ? 'tk-c' : m[3] ? 'tk-s' : m[4] ? (CONTROL.has(m[4]) ? 'tk-kc' : 'tk-k') : m[5] ? 'tk-n' : m[6] ? 'tk-t' : 'tk-f'); last = T.lastIndex; }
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
  S.status.building = true; S.buildStage = 'Reading the codebase'; S.buildError = null;
  const cta = () => { const el = $('#gCta'); if (el) el.innerHTML = guideCta(); };
  cta();
  if (S.activeTab === ':explain') renderExplain();
  const body = $('#codeBody'); let text = '', stage = 'Reading the codebase';
  body.className = 'scroll doc';
  const paint = (sub = '') => { S.buildStage = stage; const g = $('#gStage'); if (g) g.textContent = stage; if (!text && S.activeTab === ':explain') body.innerHTML = `<div class="doc-wrap"><div class="empty-view" style="padding-top:16vh"><div class="mark big" style="margin:0 auto 10px;animation:pulse 1s infinite alternate"></div><b>${esc(stage)}</b><span>${esc(sub)}</span></div></div>`; };
  paint();
  await streamSSE('/api/knowledge', { force: !!S.knowledge }, {
    progress: (p) => { if (p.step === 'functions') { stage = p.n ? `Reading the hard functions · ${p.i} of ${p.n}` : 'Picking the functions worth a closer read'; pollLocal(); } else if (p.step === 'module') stage = p.error ? `${p.name}: ${p.error}` : `Explaining ${p.name} · ${p.i} of ${p.n}`; else if (p.step === 'overview') stage = 'Writing the overview'; paint(); },
    text: (t) => { text += t; if (S.activeTab === ':explain') body.innerHTML = `<div class="doc-wrap md">${md(text)}</div>`; },
    tool: (t) => paint(t.input?.path || t.input?.query || t.input?.name || ''),
    error: (m) => { S.buildError = m; body.insertAdjacentHTML('beforeend', `<p class="empty">${esc(m)}</p>`); },
  });
  S.status.building = false;
  if (S.buildError) { const el = $('#gCta'); if (el) el.innerHTML = `<div class="setup-msg bad">${esc(S.buildError)}</div>${guideCta()}`; }
  pollLocal();
  S.knowledge = (await (await fetch('/api/knowledge')).json()).text || S.knowledge;
  S._notes = null;
  const t = S.tabs.find((x) => x.id === ':explain'); if (t) t.title = 'Explanation';
  if (!S.buildError) renderOverview();
  if (S.view === 'code') renderCodeView();
  if (S.view === 'lessons') renderLearn();
  if (S.view === 'present') renderPresent();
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
const closeOmni = () => { $('#omniResults').classList.add('hidden'); $('#omni').blur(); $('#palette').classList.add('hidden'); };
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

/* ---------- present: ways to show the repository to someone, or to yourself ---------- */
function renderPresent() {
  const ai = !!S.knowledge;
  const art = {
    walk: `<svg viewBox="0 0 200 90"><g fill="none" stroke-width="2">${[[20, 45, '--l0'], [80, 20, '--l2'], [80, 70, '--l3'], [145, 45, '--l4']].map(([x, y, c]) => `<rect x="${x}" y="${y - 11}" width="44" height="22" rx="6" stroke="${css(c)}" fill="${mix(css(c).startsWith('#') ? css(c) : '#3b8cf6', 0.15)}"/>`).join('')}<path d="M64 42 80 25M64 48l16 17M124 25l21 16M124 65l21-16" stroke="${css('--text3')}"/></g></svg>`,
    slides: `<svg viewBox="0 0 200 90"><rect x="40" y="10" width="120" height="70" rx="8" fill="none" stroke="${css('--text3')}" stroke-width="2"/><rect x="54" y="26" width="70" height="8" rx="4" fill="${css('--text2')}"/><rect x="54" y="42" width="92" height="5" rx="2.5" fill="${css('--line2')}"/><rect x="54" y="53" width="80" height="5" rx="2.5" fill="${css('--line2')}"/><circle cx="92" cy="90" r="0"/></svg>`,
    listen: `<svg viewBox="0 0 200 90"><g stroke="${css('--accent')}" stroke-width="5" stroke-linecap="round">${[12, 26, 40, 22, 34, 50, 30, 18, 38, 24, 14].map((h, i) => `<path d="M${45 + i * 11} ${45 - h / 2}v${h}"/>`).join('')}</g></svg>`,
  };
  $('#present').innerHTML = `<div class="page"><div class="page-h"><h1>Present</h1><p>Show how ${esc(S.G.root)} works to someone else, or take it in without reading. ${ai ? 'Uses the AI explanation.' : 'Built from the code structure. Explain with AI on the Guide for a fuller story.'}</p></div>
    <div class="pr-cards">
      <button class="pr-card" data-act="how"><div class="pr-art">${art.walk}</div><div class="pr-body"><b>Walkthrough</b><span>A picture of the parts in the order work flows through them, step by step.</span></div></button>
      <button class="pr-card" data-act="slides"><div class="pr-art">${art.slides}</div><div class="pr-body"><b>Slides</b><span>The explanation as a deck. Arrow keys move between slides.</span></div></button>
      <button class="pr-card" data-act="listen"><div class="pr-art">${art.listen}</div><div class="pr-body"><b>Listen</b><span>Hear the overview read aloud while you look at the map.</span></div></button>
    </div>
    <div class="pr-more">${ai ? '<button class="btn" data-act="read-explain">Read the full write-up</button>' : S.status.ai ? '<button class="btn ai" data-act="explain">Explain with AI</button>' : ''}<button class="btn" data-act="download">Download as Markdown</button><button class="btn" data-act="map-png">Save the map as an image</button></div></div>`;
}
$('#present').addEventListener('click', (e) => { if (e.target.closest('[data-act="map-png"]')) { e.stopPropagation(); go('map'); setTimeout(() => $('#mapPng').click(), 400); } }, true);

/* ---------- contribute: first changes, your change, issues ---------- */
function renderContribute() {
  const G = S.G, F = G.findings;
  const next = nextToStudy();
  const starters = F.starter.slice(0, 5);
  $('#contribTop').innerHTML = `<div class="ct-cards">
    <div class="card"><div class="card-h">Good first files</div>${starters.map((p) => `<div class="row" data-sel="${esc(p)}">${fileIcon(base(p))}<div class="r-main"><div class="r-title mono">${esc(p)}</div><div class="r-sub">${esc(sumOf(G.files[p]) || `${G.files[p].loc} lines`)}</div></div></div>`).join('') || '<div class="empty">No small, low risk files found.</div>'}</div>
    <div class="card"><div class="card-h">Before you change code</div>
      ${next ? `<div class="row" data-goto="${esc(next.id)}"><span class="r-dot" style="background:${css('--warn')}"></span><div class="r-main"><div class="r-title">Read <span class="mono">${esc(next.fn.name)}</span></div><div class="r-sub">Next on your reading path</div></div></div>` : ''}
      <div class="row" data-insight="untested"><span class="r-dot" style="background:${css('--warn')}"></span><div class="r-main"><div class="r-title">${plural(F.untested.length, 'widely used file')} without tests</div><div class="r-sub">Add a test before changing them</div></div></div>
      <div class="row" data-insight="owner"><span class="r-dot" style="background:${css('--accent')}"></span><div class="r-main"><div class="r-title">Who knows which file</div><div class="r-sub">People to ask before big changes</div></div></div>
      ${(G.setup?.steps || []).find((s) => s.label === 'Test') ? `<div class="cmd-row"><span class="cmd-l">Test</span><code>${esc(G.setup.steps.find((s) => s.label === 'Test').cmd)}</code></div>` : ''}</div></div>`;
  renderChanges();
  if (S.gh?.github) renderIssues(); else $('#issues').innerHTML = '';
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
    ${changed.length ? `<div class="changes-acts"><button class="btn" id="changesShow">Show on map</button>${S.status.ai ? '<button class="btn ai" id="changesReview">Review my change</button>' : ''}</div>` : ''}
    <div class="list">${grp('Changed', css('--accent'), changed, (p) => fileLink(p, `${S.G.files[p].impact} affected`))}
    ${grp('Affected', css('--warn'), [...affected].sort((a, b) => S.G.files[b].impact - S.G.files[a].impact), (p) => fileLink(p), affected.size < 25)}
    ${grp('Tests to run', css('--good'), tests, (p) => `<div class="d-link" data-open="${esc(p)}"><span class="t">${esc(p)}</span></div>`)}</div>`;
  $('#changesReview')?.addEventListener('click', async () => {
    const { text } = await (await fetch('/api/diff')).json();
    askAbout(`Review my change before I open a pull request. Explain what it does, what it could break (these files depend on it: ${[...affected].slice(0, 15).join(', ') || 'none'}), and what tests I should run or add (existing: ${tests.join(', ') || 'none'}).

\`\`\`diff
${text || '(no diff)'}
\`\`\``);
  });
  $('#changesShow')?.addEventListener('click', () => {
    S.trace = { files: changed, closure: [...changed, ...affected] }; S.traceInfo = null;
    setMode('files'); go('map'); highlightGraph(); renderTree();
  });
}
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
/* ---------- ask AI ---------- */
function setupChat() {
  const input = $('#chatInput');
  if (!S.status.ai) { input.disabled = true; $('#chatSend').disabled = true; input.placeholder = 'Set up AI in Settings to ask'; }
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
function updateFocus() { renderChatContext(); }
function askAbout(q) {
  showInsp('ask');
  if (!S.status.ai) return;
  $('#chatInput').value = q; ask();
}
async function ask(again = null) {
  const input = $('#chatInput'); let q = again || input.value.trim();
  if (!q || S.busy || !S.status.ai) return;
  S.busy = true; input.value = ''; input.style.height = 'auto'; $('#chatSend').disabled = true;
  const log = $('#chatLog');
  if (!S.chat.length) log.innerHTML = '';
  const ctx0 = chatContext();
  log.append(h(`<div class="msg user">${ctx0.sel ? `<div class="quote">${esc(ctx0.sel.text.slice(0, 400))}</div>` : ''}${esc(q)}</div>`));
  const box = h('<div class="msg"><div class="tool">Thinking</div></div>'); log.append(box);
  log.scrollTop = log.scrollHeight;
  let text = ''; const steps = [];
  const paint = () => { box.innerHTML = steps.map((s) => `<div class="tool">${esc(s)}</div>`).join('') + md(text); log.scrollTop = log.scrollHeight; };
  const ctx = chatContext();
  const focus = ctx.sel ? null : ctx.focus;
  const fence = '`'.repeat(3);
  if (ctx.sel) q = [`About this text${ctx.sel.where ? ` from ${ctx.sel.where}` : ''}:`, fence, ctx.sel.text, fence, '', q].join('\n');
  S.chatSel = null; updateFocus();
  let meta = null;
  await streamSSE('/api/ask', { question: q, focus, history: again ? [] : S.chat, fresh: !!again }, {
    meta: (m) => { meta = { ...(meta || {}), ...m }; },
    text: (t) => { text += t; paint(); },
    tool: (t) => { steps.push(`${t.name.replace(/_/g, ' ')} ${t.input?.path || t.input?.query || t.input?.name || ''}`); paint(); },
    error: (m) => { text += `\n\n${m}`; paint(); },
  });
  // Where the answer came from: a saved answer (free) or which model wrote it.
  if (meta?.local) box.append(h(`<div class="ans-meta">Answered from the code map, no AI used. <button class="link-btn inline" data-again="${esc(q)}">Ask the AI instead</button></div>`));
  else if (meta?.cached) box.append(h(`<div class="ans-meta">Saved answer from ${esc(ago(meta.at))}, no tokens spent. <button class="link-btn inline" data-again="${esc(q)}">Ask again</button></div>`));
  else if (meta?.model && text) box.append(h(`<div class="ans-meta">${esc(meta.tier === 'local' ? `Answered on this computer by ${meta.model}` : meta.route === 'fast' ? `Short question: answered by ${meta.model}` : `Answered by ${meta.model}`)}${meta.tier === 'local' && meta.deeper ? ` <button class="link-btn inline" data-again="${esc(q)}">Go deeper</button> with the cloud model` : ''}</div>`));
  // What the answer points at becomes something to look at: its files on the map, the first one in the editor.
  const named = [...new Set([...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/:\d+(-\d+)?$/, '')).filter((p) => S.G.files[p]))];
  if (named.length) box.append(h(`<div class="ans-acts"><button class="btn" data-ans-map="${esc(named.join('|'))}">Show ${plural(named.length, 'file')} on the map</button><button class="btn" data-open="${esc(named[0])}">Open ${esc(base(named[0]))}</button></div>`));
  S.chat.push({ role: 'user', content: q }, { role: 'assistant', content: text || '(no answer)' });
  S.busy = false; $('#chatSend').disabled = false; input.focus();
  if (S.view === 'lessons') renderLearn(); // ideas the answer named get their badge
  refreshUsage();
}
$('#chatLog').addEventListener('click', (e) => {
  const a = e.target.closest('[data-again]'); if (a) return ask(a.dataset.again);
  const m = e.target.closest('[data-ans-map]');
  if (m) { const files = m.dataset.ansMap.split('|'); S.sel = null; S.fnSel = null; S.modSel = null; S.traceInfo = null; S.mapArea = null; S.mapModule = null; S.trace = { files, closure: files }; S.mode = 'files'; go('map'); renderGraph(); return; }
  const o = e.target.closest('[data-open]'); if (o) openFile(o.dataset.open);
});
// Tokens spent with the cloud models, this session and today.
async function refreshUsage() {
  try { const st = await (await fetch('/api/status')).json(); S.status.usage = st.usage; renderStatus(); } catch {}
}
const fmtTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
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

/* ---------- learning layer: how things connect, concepts, reading order ---------- */
// What a caller does with a call's result, in plain words (from the parser, no AI).
const USE_TEXT = { keeps: 'keeps the result', returns: 'returns its result', 'passes on': 'passes the result on', checks: 'checks the result', 'loops over': 'loops over the result',
  'reads from': 'reads from the result', 'builds text with': 'puts the result into text', collects: 'collects the result', runs: 'runs it for its effect', uses: 'uses it' };
const useText = (how) => [...new Set((how && how.length ? how : ['uses']).map((h) => USE_TEXT[h] || h))].join(', ');
const fnById = (id) => { const i = id.indexOf('#'); return S.G.files[id.slice(0, i)]?.functions.find((x) => x.name === id.slice(i + 1)); };
const firstSent = (t) => (String(t || '').match(/^.*?[.!?](\s|$)/) || [t || ''])[0].trim();
const uniqFns = (f) => [...new Map(f.functions.map((fn) => [fn.name, fn])).values()]; // @overload repeats a name

// Read a file the way it runs: entry functions first, then what each one calls in the same file.
function readingOrder(f) {
  const fns = uniqFns(f), byName = new Map(fns.map((fn) => [fn.name, fn]));
  const calledHere = new Map();
  for (const fn of fns) for (const t of new Set(fn.out)) if (t.startsWith(f.path + '#')) { const n = t.slice(f.path.length + 1); if (n !== fn.name && !calledHere.has(n)) calledHere.set(n, fn.name); }
  const roots = fns.filter((fn) => !calledHere.has(fn.name)).sort((a, b) => ((b.in > 0) - (a.in > 0)) || ((b.exported ? 1 : 0) - (a.exported ? 1 : 0)) || a.line - b.line);
  const order = [], seen = new Set();
  const visit = (fn, parent) => {
    if (seen.has(fn.name)) return;
    seen.add(fn.name);
    const outside = (S.callersOf.get(`${f.path}#${fn.name}`) || []).filter((c) => !c.startsWith(f.path + '#')).length;
    order.push({ fn, why: parent ? `called by ${parent}` : outside ? `used from ${plural(outside, 'other place')}` : fn.exported ? 'exported' : f.entry ? 'runs when the file starts' : 'starts here' });
    [...new Set(fn.out)].filter((t) => t.startsWith(f.path + '#')).map((t) => byName.get(t.slice(f.path.length + 1))).filter(Boolean).sort((a, b) => a.line - b.line).forEach((c) => visit(c, fn.name));
  };
  roots.forEach((r) => visit(r, null));
  fns.forEach((fn) => visit(fn, null));
  return { read: order.filter((x) => x.fn.tier !== 'trivial'), skim: order.filter((x) => x.fn.tier === 'trivial') };
}

// Terms worth looking up: standard library and package calls the code makes.
const STD = /^(JSON|Math|Object|Array|Promise|Number|String|Date|console|document|window|localStorage|sessionStorage|fetch|URL|URLSearchParams|Intl|Reflect|Symbol|structuredClone|setTimeout|setInterval|requestAnimationFrame|navigator|history|location|AbortController|AbortSignal|TextDecoder|TextEncoder|Buffer|process|fs|path|crypto|http|https|os|child_process|events|stream|zlib|util)\b/;
const NODE_MOD = /^(fs|path|crypto|http|https|os|child_process|events|stream|zlib|util|process|Buffer)\b/;
function searchTerms(fn, f) {
  const lang = f.lang || 'javascript', out = new Map();
  const pk = new Set((f.packages || []).map((p) => p.name.split('/').pop()));
  for (const a of fn.behavior?.apis || []) {
    const head = a.split('.')[0];
    if (!STD.test(a) && !pk.has(head)) continue;
    const term = a.replace(/^(\w+)\.(\w+)\..*$/, '$1.$2');
    if (out.has(term)) continue;
    const url = lang === 'python' ? `https://docs.python.org/3/search.html?q=${encodeURIComponent(term)}`
      : NODE_MOD.test(term) ? `https://nodejs.org/api/${head === 'Buffer' ? 'buffer' : head === 'process' ? 'process' : head}.html`
      : pk.has(head) ? ((f.packages || []).find((p) => p.name.split('/').pop() === head)?.url) : `https://developer.mozilla.org/en-US/search?q=${encodeURIComponent(term)}`;
    out.set(term, url);
  }
  return [...out].slice(0, 8);
}

// A concept card: what it is, where to learn it, and simpler places in this repo that use it.
const yt = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
function conceptCard(id, exclude = null) {
  const c = S.G.concepts?.[id];
  const learned = !c && (S.learned?.[id] || S.fnConcepts && Object.values(S.fnConcepts).flat().find((x) => x.name === id));
  if (!c && !learned) return '';
  // A concept the AI named that the catalog knows comes with the full offline lesson.
  const L = c || learned.lesson || { name: id, area: learned.area, what: learned.what, links: [{ title: 'Videos', url: yt(`${learned.query || id} explained`) }, { title: 'Search the web', url: `https://www.google.com/search?q=${encodeURIComponent(learned.query || id)}` }] };
  const key = L.id || id;
  const rank = { trivial: 0, easy: 1, hard: 2 };
  const examples = c ? c.fns.filter((x) => x !== exclude).map((x) => ({ x, fn: fnById(x) })).filter((e) => e.fn).sort((a, b) => rank[a.fn.tier] - rank[b.fn.tier] || (a.fn.end - a.fn.line) - (b.fn.end - b.fn.line)).slice(0, 4) : [];
  const here = exclude && fnById(exclude)?.conceptAt?.[key];
  const applied = exclude && S.applied?.[`${exclude}|${key}`];
  // "line 12" in an AI answer jumps to that line.
  const lineLinks = (t) => esc(t).replace(/\blines? (\d+)/gi, (m, n) => `<span class="link" data-goto="${esc(exclude)}" data-line="${n}">${m}</span>`);
  return `<div class="concept-card"><div class="cc-h"><b>${esc(L.name)}</b><span class="muted">${esc(L.area || '')}</span></div>
    <p>${esc(L.what)}</p>
    ${L.example ? `<div class="cc-example"><span>Example</span>${esc(L.example)}</div>` : ''}
    ${L.steps ? `<ol class="cc-steps">${L.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>${L.cost ? `<div class="cc-cost">${esc(L.cost)}</div>` : ''}` : ''}
    ${L.why ? `<div class="cc-why"><span>When you change code that uses it</span>${esc(L.why)}</div>` : ''}
    ${L.pitfalls?.length ? `<div class="cc-pit"><span>Watch out</span><ul>${L.pitfalls.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${here ? `<div class="cc-here" data-goto="${esc(exclude)}" data-line="${here.line}"><span class="mono">line ${here.line}</span><span>${esc(here.cue)}</span></div>` : ''}
    ${applied ? `<p class="cc-ai">${lineLinks(applied)}</p>` : exclude && S.status.ai && L.steps ? `<button class="link-btn" data-apply="${esc(key)}" ${S.applyBusy ? 'disabled' : ''}>${S.applyBusy === key ? 'Reading the code...' : 'Show how this function does it'}</button>` : ''}
    ${L.video ? `<a class="cc-video" href="${esc(L.video.url)}" target="_blank" rel="noopener"><span class="play"></span><span><b>${esc(L.video.title)}</b><small>${esc(L.video.author)}</small></span></a>` : ''}
    <div class="cc-links">${L.links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>`).join('')}</div>
    ${examples.length ? `<div class="cc-ex"><span>Simpler places to see it here</span>${examples.map((e) => `<div class="d-link" data-goto="${esc(e.x)}"${fnById(e.x).conceptAt?.[key] ? ` data-line="${fnById(e.x).conceptAt[key].line}"` : ''}><span class="r-dot" style="background:${tierColor(e.fn.tier)}"></span><span class="t">${esc(e.fn.name)}</span><span class="m">${esc(base(e.x.split('#')[0]))}</span></div>`).join('')}</div>` : ''}</div>`;
}
// AI: how this function carries out the concept, line by line. Remembered on the server.
async function applyConcept(fnId, key) {
  S.applyBusy = key; S.conceptSel && !S.sel ? renderConceptDetails(S.conceptSel) : renderDetails();
  const r = await postJson('/api/concepts/apply', { id: fnId, concept: key }).catch(() => ({ error: 'Could not reach the server.' }));
  S.applyBusy = null;
  if (r.error) S.explainError = r.error; else (S.applied ||= {})[`${fnId}|${key}`] = r.text;
  S.conceptSel && !S.sel ? renderConceptDetails(S.conceptSel) : renderDetails();
}
const conceptChips = (ids, extra = []) => `<div class="concepts">${ids.filter((id) => S.G.concepts?.[id]).map((id) => `<button class="concept ${S.openConcept === id ? 'on' : ''}" data-concept="${esc(id)}">${esc(S.G.concepts[id].name)}</button>`).join('')}${extra.map((c) => `<button class="concept ai ${S.openConcept === c.name ? 'on' : ''}" data-concept="${esc(c.name)}">${esc(c.name)}</button>`).join('')}</div>`;

// Function view: what it does, how it connects, what to know to read it.
// The cloud explanation of one function: steps with the lines they cover (shown under each step, so
// the write-up reads beside the code), the trap, an example, then why it matters (from the graph).
function howBlock(fn, id, f) {
  const lines = String(fn.how).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const tag = (re) => { const l = lines.find((x) => re.test(x)); return l ? l.replace(re, '').trim() : ''; };
  const why = tag(/^why it matters here:\s*/i), watch = tag(/^watch out:\s*/i), eg = tag(/^example:\s*/i);
  const steps = lines.filter((l) => !/^(why it matters here|watch out|example):/i.test(l)).map((l) => l.replace(/^\d+[.)]\s*/, ''));
  const link = (t) => esc(t).replace(/\(?\blines? (\d+)(?:\s*[-–]\s*\d+)?\)?/gi, (m, n) => `<span class="link" data-goto="${esc(id)}" data-line="${n}">${m}</span>`);
  const peek = (s) => { const m = s.match(/\blines? (\d+)(?:\s*[-–]\s*(\d+))?/i); return m ? `<pre class="how-peek" data-peek="${esc(f.path)}" data-a="${m[1]}" data-b="${m[2] || m[1]}"></pre>` : ''; };
  const stat = whyStatic(fn, id, f);
  return `<div class="how"><div class="how-h">How it works</div><ol>${steps.map((s) => `<li>${link(s)}${fn.deep ? peek(s) : ''}</li>`).join('')}</ol>
    ${watch ? `<div class="how-why"><span>Watch out</span>${link(watch)}</div>` : ''}${eg ? `<div class="how-why"><span>Example</span>${link(eg)}</div>` : ''}
    ${why || stat ? `<div class="how-why"><span>Why it matters here</span>${why ? link(why) : esc(stat)}</div>` : ''}</div>`;
}
// Why a function matters, from the graph alone: who calls it, how far a change reaches, its tests.
function whyStatic(fn, id, f) {
  const callers = new Set(S.callersOf.get(id) || []).size;
  const parts = [callers ? `${plural(callers, 'function')} call${callers === 1 ? 's' : ''} it` : fn.exported ? 'Exported, called from outside this file' : '',
    f.dependents?.length ? `a change can reach ${plural(f.dependents.length, 'file')} that use${f.dependents.length === 1 ? 's' : ''} its file` : '',
    fn.usesMutable?.length ? `it changes shared state (${fn.usesMutable.slice(0, 2).join(', ')})` : '',
    f.tests?.length ? `tested in ${base(f.tests[0])}` : 'no tests cover its file'].filter(Boolean);
  return parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.' : '';
}
// The code under each step, filled in once the file text is at hand.
async function fillPeeks() {
  const els = $$('#details .how-peek'); if (!els.length) return;
  const text = (await fileText(els[0].dataset.peek)).split(/\r?\n/);
  for (const el of els) {
    const a = +el.dataset.a, b = Math.min(+el.dataset.b, a + 3);
    const ls = text.slice(a - 1, b).filter((l) => l.trim());
    const ind = Math.min(...ls.map((l) => l.match(/^\s*/)[0].length));
    el.textContent = ls.map((l) => l.slice(ind)).join('\n') + (+el.dataset.b > b ? '\n...' : '');
    if (!ls.length) el.remove();
  }
}
// How much of a file the models have read, under its numbers.
function readMeter(f) {
  if (!S.local || S.local.status === 'off') return '';
  const { n, r, ai } = readOf(f);
  if (!n) return '';
  return `<div class="read-m"><div class="read-bar"><i style="width:${Math.round((100 * r) / n)}%"></i></div><span>${r === n ? `All ${plural(n, 'function')} read` : `${r} of ${plural(n, 'function')} read`}${ai ? `, ${ai} by AI` : ''}</span></div>`;
}
function renderFnDetails(f, fn) {
  if (!fn) { S.fnSel = null; return renderDetails(); }
  const id = `${f.path}#${fn.name}`;
  const callers = [...new Set(S.callersOf.get(id) || [])];
  const chips = [];
  const T = TIER[fn.tier] || TIER.easy;
  chips.push(`<span class="pill ${T.cls}" title="${esc((fn.tierWhy || []).join(', '))}">${T.label}</span>`);
  if (fn.exported) chips.push('<span class="pill blue">exported</span>');
  if (fn.async) chips.push('<span class="pill">async</span>');
  if (fn.usesMutable.length) chips.push('<span class="pill warn">changes shared state</span>');
  else if (fn.detachable) chips.push('<span class="pill good" title="Shares nothing else with its file: it could move without changing anything">self contained</span>');
  const calls = [...new Set(fn.out)];
  const linkRow = (x, how, dir) => { const t = fnById(x); const [p, n] = [x.slice(0, x.indexOf('#')), x.slice(x.indexOf('#') + 1)];
    return `<div class="rel" data-goto="${esc(x)}"><div class="rel-h"><span class="r-dot" style="background:${tierColor(t?.tier)}"></span><span class="mono">${esc(n)}</span>${p === f.path ? '' : `<span class="muted">${esc(base(p))}</span>`}</div><div class="rel-s">${esc(dir === 'out' ? `${fn.name} ${useText(how)}.` : `${n} ${useText(how)}.`)} ${esc(firstSent(sumOf(t)))}</div></div>`; };
  const learnedHere = S.fnConcepts?.[id] || [];
  const terms = searchTerms(fn, f);
  const hard = fn.tier !== 'trivial' && !fn.deep && S.status.ai;
  const rb = readBy(fn);
  $('#details').innerHTML = `<div class="d-kicker">Function</div><div class="d-title mono">${esc(fn.name)}<span class="muted">(${esc(fn.params)})</span></div>
    <div class="d-link" data-sel="${esc(f.path)}" style="margin:6px -8px 0"><span class="r-dot" style="background:${layerColor(f.layer)}"></span><span class="t">${esc(f.path)}</span><span class="m">lines ${fn.line} to ${fn.end}</span></div>
    <div class="d-sub">${esc(sumOf(fn))}${rb ? `<span class="src-tag ${fn.llmBy === 'cloud' ? 'ai' : 'local'}">${fn.llmBy === 'cloud' ? 'AI' : 'Qwen'}</span>` : S.local && S.local.status !== 'off' ? '<span class="src-tag">Not read yet</span>' : ''}</div>${fn.how ? howBlock(fn, `${f.path}#${fn.name}`, f) : fn.howLocal ? `<div class="how local"><div class="how-h">How it works</div>${esc(fn.howLocal)}</div>` : ''}${fn.llm ? `<div class="d-note"><span>From the code</span>${esc(fn.summary)}</div>` : ''}${fn.tier === 'hard' && fn.tierWhy?.length ? `<div class="d-note"><span>Why it is worth studying</span>${esc(fn.tierWhy.join(', '))}</div>` : ''}${fn.doc ? `<div class="d-note"><span>Comment</span>${esc(fn.doc)}</div>` : ''}
    <div class="chips">${chips.join('')}</div>
    ${fn.tier === 'hard' ? (() => { const list = studyList(), k = list.findIndex((x) => x.id === id), nx = nextToStudy(id), on = studied().has(id);
      return `<div class="path-box"><span class="muted">Study path</span><b>${k + 1} of ${list.length}</b><span class="grow"></span><button class="btn ${on ? 'on' : ''}" data-act="studied">${on ? 'Understood' : 'Mark as understood'}</button>${nx ? `<button class="btn" data-goto-next="${esc(nx.id)}" title="${esc(nx.fn.name)}">Next</button>` : ''}</div>`; })() : ''}
    <div class="d-actions"><button class="btn" data-act="open-fn">Read it</button><button class="btn" data-act="flow-fn">Follow the flow</button>${hard ? `<button class="btn ${fn.tier === 'hard' ? 'ai' : ''}" data-act="explain-fn" ${S.explaining ? 'disabled' : ''}>${S.explaining === id ? 'Reading it...' : fn.how ? 'Explain in full' : 'Explain this function'}${S.explaining === id ? '' : costTag('fn', id)}</button>` : ''}<button class="btn ${hard && fn.tier === 'hard' ? '' : 'ai'}" data-act="ask-file">Ask AI${costTag('ask')}</button></div>${S.explainError ? `<div class="setup-msg bad">${esc(S.explainError)}</div>` : ''}
    ${fn.concepts?.length || learnedHere.length ? `<div class="d-sec">To read it, know</div>${conceptChips(fn.concepts || [], learnedHere)}${S.openConcept ? conceptCard(S.openConcept, id) : ''}` : ''}
    ${S.status.ai ? `<button class="link-btn" data-act="more-concepts" ${S.conceptBusy ? 'disabled' : ''}>${S.conceptBusy ? 'Looking...' : learnedHere.length ? 'Look for more concepts' : 'Something else unclear? Find the concepts it uses'}</button>` : ''}
    ${terms.length ? `<div class="d-sec">Look up</div><div class="terms">${terms.map(([t, u]) => `<a class="term" href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join('')}</div>` : ''}
    ${calls.length ? `<div class="d-sec">It calls <span>${calls.length}</span></div><div class="rels">${calls.map((x) => linkRow(x, fn.outUse?.[x], 'out')).join('')}</div>` : ''}
    ${callers.length ? `<div class="d-sec">Called by <span>${callers.length}</span></div><div class="rels">${callers.map((x) => linkRow(x, fnById(x)?.outUse?.[id], 'in')).join('')}</div>` : ''}
    ${fn.usesState.length ? `<div class="d-sec">Shared values it uses</div><div class="chips">${fn.usesState.map((n) => `<span class="pill ${fn.usesMutable.includes(n) ? 'warn' : ''}">${esc(n)}${fn.usesMutable.includes(n) ? ' (changes it)' : ''}</span>`).join('')}</div>` : ''}`;
  fillPeeks().catch(() => {}); fillCosts();
}

// File view: what it is, the order to read it in, what to skim, what it needs from elsewhere.
function renderFileDetails(f) {
  const G = S.G, mod = G.modules[f.module];
  const cyc = G.findings.cycles.find((c) => c.includes(f.path));
  const broken = G.findings.broken.filter((b) => b.file === f.path);
  const chips = [`<span class="pill">${esc(f.role)}</span>`];
  if (mod) chips.push(`<span class="pill link" data-module="${mod.id}"><i style="width:7px;height:7px;border-radius:2px;background:${modColor(mod.id)}"></i>${esc(mod.name)}</span>`);
  if (f.entry) chips.push('<span class="pill blue">entry point</span>');
  if (cyc) chips.push(`<span class="pill bad">cycle of ${cyc.length}</span>`);
  if (broken.length) chips.push(`<span class="pill bad">${plural(broken.length, 'broken import')}</span>`);
  if (f.tests.length) chips.push(`<span class="pill good">${plural(f.tests.length, 'test')}</span>`);
  else if (f.impact >= 3) chips.push('<span class="pill warn">untested</span>');
  const { read, skim } = readingOrder(f);
  const uses = G.edges.filter((e) => e.from === f.path && !e.typeOnly);
  const usedBy = G.edges.filter((e) => e.to === f.path && !e.typeOnly);
  const edgeRow = (e, dir) => { const other = dir === 'out' ? e.to : e.from; const u = (e.uses || []).slice(0, 2).map((x) => dir === 'out' ? `${x.from} → ${x.to}: ${useText(x.how)}` : `${x.from} → ${x.to}: ${useText(x.how)}`).join(' · ');
    return `<div class="rel" data-sel="${esc(other)}"><div class="rel-h"><span class="r-dot" style="background:${modColor(G.files[other].module)}"></span><span>${esc(other)}</span></div><div class="rel-s">${esc(u || (e.names.length ? `imports ${e.names.slice(0, 4).join(', ')}` : 'imports it'))}</div></div>`; };
  const testCmd = (G.setup?.steps || []).find((s) => s.label === 'Test');
  $('#details').innerHTML = `<div class="d-kicker">File</div><div class="d-title mono">${esc(f.path)}</div>
    <div class="d-sub">${esc(sumOf(f))}</div>${f.header ? `<div class="d-note"><span>Comment</span>${esc(f.header)}</div>` : ''}
    <div class="chips">${chips.join('')}</div>
    <div class="metrics"><div><b>${f.loc}</b><span>lines</span></div><div class="${f.impact >= 10 ? 'warn' : ''}"><b>${f.impact}</b><span>files affected by a change</span></div><div class="${cxClass(f.maxComplexity)}"><b>${f.maxComplexity || 0}</b><span>max complexity</span></div></div>
    ${readMeter(f)}
    <div class="d-actions"><button class="btn" data-act="open-code">Read it</button><button class="btn ai" data-act="ask-file">Ask AI${costTag('ask')}</button></div>
    ${read.length ? `<div class="d-sec">Read in this order <span>${read.length}</span></div><ol class="order">${read.map((x, i) => `<li data-goto="${esc(f.path + '#' + x.fn.name)}"><span class="n" style="border-color:${tierColor(x.fn.tier)}">${i + 1}</span><span class="o-b"><span class="mono">${esc(x.fn.name)}</span><span class="muted"> ${esc(x.why)}</span><span class="o-s">${esc(firstSent(sumOf(x.fn)))}</span></span></li>`).join('')}</ol>` : ''}
    ${skim.length ? `<div class="d-sec">Skim <span>${skim.length}</span></div><div class="terms">${skim.map((x) => `<span class="term" data-goto="${esc(f.path + '#' + x.fn.name)}">${esc(x.fn.name)}</span>`).join('')}</div>` : ''}
    ${f.concepts?.length ? `<div class="d-sec">Concepts in this file</div>${conceptChips(f.concepts)}${S.openConcept ? conceptCard(S.openConcept) : ''}` : ''}
    ${f.owners?.length ? `<div class="d-sec">Who knows it</div><div class="terms">${f.owners.map((o) => `<span class="term" title="${o.commits} commits in the last two years">${esc(o.name)} <span class="muted">${o.commits}</span></span>`).join('')}</div>` : ''}
    ${(S.G.deps?.libs || []).some((l) => l.files.includes(f.path)) ? `<div class="d-sec">Libraries</div><div class="terms">${S.G.deps.libs.filter((l) => l.files.includes(f.path)).map((l) => `<button class="term" data-stack-lib="${esc(l.id)}" title="${esc(l.what || l.ai?.what || l.llm || (l.std ? 'Built into the language' : ''))}">${esc(l.name)}</button>`).join('')}</div>`
    : (f.packages || []).length ? `<div class="d-sec">Libraries</div><div class="terms">${f.packages.map((p) => `<a class="term" href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.kind)}">${esc(p.name)}</a>`).join('')}</div>` : ''}
    ${uses.length ? `<div class="d-sec">Uses <span>${uses.length}</span></div><div class="rels">${uses.map((e) => edgeRow(e, 'out')).join('')}</div>` : ''}
    ${usedBy.length ? `<div class="d-sec">Used by <span>${usedBy.length}</span></div><div class="rels">${usedBy.map((e) => edgeRow(e, 'in')).join('')}</div>` : ''}
    ${f.tests.length ? `<div class="d-sec">Tests</div><div class="d-list">${f.tests.map((p) => `<div class="d-link" data-open="${esc(p)}"><span class="r-dot" style="background:${css('--good')}"></span><span class="t">${esc(p)}</span></div>`).join('')}</div>${testCmd ? `<div class="cmd"><code>${esc(testCmd.cmd)}</code></div>` : ''}${S.status.ai ? '<button class="link-btn" data-act="ask-tests-check">Ask AI what these tests check</button>' : ''}` : S.status.ai ? `<div class="d-sec">Tests</div><button class="link-btn" data-act="ask-test">No tests touch this file. Ask AI how to test it</button>` : ''}
    ${broken.length ? `<div class="d-sec">Broken imports</div><div class="d-list">${broken.map((b) => `<div class="d-link" data-open="${esc(f.path)}" data-line="${b.line}"><span class="r-dot" style="background:${css('--bad')}"></span><span class="t">${esc(b.spec)}</span><span class="m">line ${b.line}</span></div>`).join('')}</div>` : ''}`;
}

// Concept view: explanation, links, every place in the repo, simplest first. Drawn in the details
// panel next to code, or as a full lesson on the Lessons page.
function renderConceptDetails(id, el = $('#details'), full = false) {
  const c = S.G.concepts?.[id];
  const rank = { trivial: 0, easy: 1, hard: 2 };
  const all = c ? c.fns.map((x) => ({ x, fn: fnById(x) })).filter((e) => e.fn).sort((a, b) => rank[a.fn.tier] - rank[b.fn.tier] || (a.fn.end - a.fn.line) - (b.fn.end - b.fn.line)) : [];
  const files = c && !all.length ? (c.files || []) : [];
  const learned = lessonsDone().has(id);
  el.innerHTML = `${full ? '' : `<div class="d-kicker">${c?.behind ? 'Behind this map' : 'Lesson'}</div>`}${conceptCard(id).replace('<div class="concept-card">', '<div class="concept-card big">')}
    ${c?.behind && !c.count && !c.fileCount ? `<div class="d-sub">CodeArch uses this to draw the map. This repository does not use it itself.</div>` : ''}
    ${full ? `<div class="lesson-acts"><button class="btn ${learned ? 'on' : 'accent'}" data-lesson-done="${esc(id)}">${learned ? 'Learned' : 'Mark as learned'}</button>${all[0] ? `<button class="btn" data-goto="${esc(all[0].x)}"${all[0].fn.conceptAt?.[id] ? ` data-line="${all[0].fn.conceptAt[id].line}"` : ''}>See the simplest example</button>` : ''}${S.status.ai ? `<button class="btn ai" data-lesson-ask="${esc(id)}">Ask AI how this repo uses it</button>` : ''}</div>` : ''}
    ${files.length ? `<div class="d-sec">Files that use it <span>${c.fileCount}</span></div><div class="d-list">${files.map((p) => `<div class="d-link" data-sel="${esc(p)}"><span class="t">${esc(base(p))}</span><span class="m">${esc(p.split('/').slice(0, -1).join('/'))}</span></div>`).join('')}</div>` : ''}
    ${all.length ? `<div class="d-sec">Where it appears here, simplest first <span>${c.count}</span></div><div class="d-list">${all.map((e) => { const at = e.fn.conceptAt?.[id]; return `<div class="d-link" data-goto="${esc(e.x)}"${at ? ` data-line="${at.line}"` : ''}><span class="r-dot" style="background:${tierColor(e.fn.tier)}"></span><span class="t">${esc(e.fn.name)}</span><span class="m">${esc(base(e.x.split('#')[0]))}${at ? `:${at.line}` : ''}</span></div>${at ? `<div class="d-cue">${esc(at.cue)}</div>` : ''}`; }).join('')}</div>` : ''}`;
}
// Lessons marked as learned, per repository, in this browser.
const lessonKey = (who = repoKey()) => `ca-lessons:${who}`;
function lessonsDone() { if (!S._lessons) { try { S._lessons = new Set(JSON.parse(localStorage.getItem(lessonKey()) || '[]')); } catch { S._lessons = new Set(); } } return S._lessons; }
function toggleLesson(id) { const d = lessonsDone(); d.has(id) ? d.delete(id) : d.add(id); try { localStorage.setItem(lessonKey(), JSON.stringify([...d])); } catch {} pushProgress('lessons'); }
// Ideas the AI named in its explanation or answers: those are the ones that matter most here.
function aiMentions() {
  const text = [S.knowledge, ...(S.chat || []).filter((m) => m.role === 'assistant').map((m) => m.content)].join('\n').toLowerCase();
  return (c) => !!text && text.includes(c.name.toLowerCase());
}
const LESSON_COLORS = { Algorithms: '--l4', 'Data structures': '--l3', Math: '--l3', Patterns: '--l2', Architecture: '--l2', Concurrency: '--l1', Systems: '--l1', Networking: '--l1', 'Distributed systems': '--l1', Compilers: '--l4', Web: '--l0', Frontend: '--l0', Databases: '--warn', Data: '--warn', 'Machine learning': '--ai', Security: '--bad', Tooling: '--text3', DevOps: '--text3', Testing: '--good', Language: '--accent', Runtime: '--accent', Graphics: '--l4' };
const AREA_ORDER = ['Algorithms', 'Data structures', 'Math', 'Patterns', 'Architecture', 'Concurrency', 'Systems', 'Networking', 'Distributed systems', 'Compilers', 'Web', 'Frontend', 'Databases', 'Data', 'Machine learning', 'Security', 'Testing', 'Tooling', 'DevOps', 'Graphics', 'Language', 'Runtime'];
const SRC_LABEL = { local: ['Checked by the local model', 'pill good'], ai: ['Named by AI', 'pill ai'] };
function openLesson(id) { S.lessonSel = id; go('lessons'); }
// Ask the local model to check the files a learner is most likely to read first.
function focusConcepts() {
  const top = Object.values(S.G.files).sort((a, b) => b.dependents.length - a.dependents.length).slice(0, 25).map((f) => 'conc:' + f.path);
  focusLocal(top);
}
async function scanConcepts() {
  S.scanBusy = true; S.scanMsg = null; renderLearn();
  const r = await postJson('/api/concepts/scan', {}).catch(() => ({ error: 'Could not reach the server.' }));
  S.scanBusy = false;
  if (r.error) S.scanMsg = { bad: true, text: r.error };
  else {
    for (const [id, c] of Object.entries(r.entries || {})) S.G.concepts[id] = { ...(S.G.concepts[id] || {}), ...c };
    await loadLearned();
    S.scanMsg = { text: `${r.cached ? 'Saved scan, no tokens spent' : `Scanned by ${r.model}`}: ${plural(r.count, 'idea')} named.` };
    refreshUsage();
  }
  renderLearn(); renderNav();
}
function renderLearn() {
  if (!S.G) return;
  const order = (a) => (AREA_ORDER.includes(a) ? AREA_ORDER.indexOf(a) : 99);
  const said = aiMentions(), done = lessonsDone();
  // Only what this repository uses. The ideas CodeArch itself uses to draw the map sit apart, folded.
  const used = Object.entries(S.G.concepts || {}).filter(([, c]) => c.count || c.fileCount);
  const behind = Object.entries(S.G.concepts || {}).filter(([, c]) => c.behind && !c.count && !c.fileCount);
  const learned = Object.entries(S.learned || {}).filter(([, c]) => !c.files || c.files.some((p) => S.G.files[p]));
  const libs = Object.entries(S.G.libraries || {});
  const f = S.lessonFilter || 'all';
  const areas = [...new Set(used.map(([, c]) => c.area))].sort((a, b) => order(a) - order(b));
  const pick = used.filter(([, c]) => f === 'all' || (f === 'ai' ? said(c) || (c.src || []).includes('ai') : f === 'local' ? (c.src || []).includes('local') : c.area === f))
    .sort((a, b) => order(a[1].area) - order(b[1].area) || (said(b[1]) - said(a[1])) || (b[1].fileCount || 0) - (a[1].fileCount || 0));
  const groups = {};
  for (const e of f === 'libs' ? [] : pick) (groups[e[1].area] ||= []).push(e);
  const icon = (name, col) => `<span class="ls-ic" style="--lc:${col}">${esc(String(name).replace(/[^A-Za-z0-9]/g, '').slice(0, 2))}</span>`;
  const badges = (c) => (c.src || []).filter((s) => SRC_LABEL[s]).map((s) => `<span class="${SRC_LABEL[s][1]}" title="${SRC_LABEL[s][0]}">${s === 'ai' ? 'AI' : 'local'}</span>`).join('') + (said(c) && !(c.src || []).includes('ai') ? '<span class="pill ai">AI mentions it</span>' : '');
  const row = ([id, c]) => `<div class="ls-row ${S.lessonSel === id ? 'on' : ''}" data-lesson="${esc(id)}">${icon(c.name, css(LESSON_COLORS[c.area] || '--accent'))}<div class="r-main"><div class="r-title">${esc(c.name)}${badges(c)}</div><div class="r-sub">${esc(c.what)}</div></div>${done.has(id) ? '<span class="tick" title="Learned">✓</span>' : `<span class="r-num" title="files">${c.fileCount || c.count}</span>`}</div>`;
  const libRow = ([id, l]) => `<div class="ls-row ${S.lessonSel === 'lib:' + id ? 'on' : ''}" data-lesson="lib:${esc(id)}">${icon(l.name, css('--text2'))}<div class="r-main"><div class="r-title">${esc(l.name)}<span class="pill">${esc(l.category)}</span></div><div class="r-sub">${esc(l.what)}</div></div><span class="r-num">${l.fileCount}</span></div>`;
  const nDone = used.filter(([id]) => done.has(id)).length;
  const L = S.local || {};
  const checking = ['running', 'checking'].includes(L.status) ? `<div class="d-wait"><span class="spin"></span>The local model is checking which ideas the files really use</div>` : '';
  const scan = S.status.ai ? `<button class="btn ai" data-act="scan" ${S.scanBusy ? 'disabled' : ''}>${S.scanBusy ? '<span class="spin"></span>Reading the repository' : 'Find more with AI'}</button>` : '';
  $('#learnList').innerHTML = `<div class="ls-h"><h1>Lessons</h1><p>${used.length ? `${plural(used.length, 'idea')} and ${plural(libs.length, 'library')} this repository uses${S.kb ? `, from a catalog of ${S.kb.concepts.toLocaleString()} ideas and ${S.kb.libraries.toLocaleString()} libraries` : ''}. ${nDone ? `${nDone} learned.` : ''}` : 'No known ideas found in this code yet.'}</p>
    ${checking}<div class="lesson-acts" style="margin:0 0 12px">${scan}</div>${S.scanMsg ? `<div class="setup-msg ${S.scanMsg.bad ? 'bad' : 'good'}" style="margin:-4px 0 12px">${esc(S.scanMsg.text)}</div>` : ''}
    <div class="ls-filter"><button data-lf="all" class="${f === 'all' ? 'on' : ''}">All</button>${libs.length ? `<button data-lf="libs" class="${f === 'libs' ? 'on' : ''}">Libraries</button>` : ''}${used.some(([, c]) => (c.src || []).includes('local')) ? `<button data-lf="local" class="${f === 'local' ? 'on' : ''}">Checked locally</button>` : ''}${S.knowledge || used.some(([, c]) => (c.src || []).includes('ai')) ? `<button data-lf="ai" class="${f === 'ai' ? 'on' : ''}">From AI</button>` : ''}${areas.map((a) => `<button data-lf="${esc(a)}" class="${f === a ? 'on' : ''}">${esc(a)}</button>`).join('')}</div></div>
    ${Object.entries(groups).map(([area, items]) => `<div class="learn-h"><span>${esc(area)}</span><span>${items.length}</span></div>${items.map(row).join('')}`).join('')}
    ${(f === 'all' || f === 'libs') && libs.length ? `<div class="learn-h"><span>Libraries</span><span>${libs.length}</span></div>${libs.map(libRow).join('')}` : ''}
    ${!Object.keys(groups).length && f !== 'libs' && f !== 'all' ? '<div class="empty">Nothing in this filter.</div>' : ''}
    ${learned.length && (f === 'all' || f === 'ai') ? `<div class="learn-h"><span>Found with AI</span><span>${learned.length}</span></div>${learned.map(([n, c]) => `<div class="ls-row ${S.lessonSel === n ? 'on' : ''}" data-lesson="${esc(n)}">${icon('AI', css('--ai'))}<div class="r-main"><div class="r-title">${esc(n)}</div><div class="r-sub">${esc(c.what)}</div></div></div>`).join('')}` : ''}
    ${behind.length ? `<details class="ls-behind"><summary>How CodeArch drew this map (${behind.length})</summary>${behind.map(row).join('')}</details>` : ''}`;
  if (!S.lessonSel && pick[0]) { S.lessonSel = pick[0][0]; renderLesson(); }
}
function renderLesson() {
  const el = $('#lesson'); if (!el) return;
  if (!S.lessonSel) { el.innerHTML = '<div class="empty-view" style="padding-top:20vh"><b>Pick a lesson</b><span>Choose an idea on the left.</span></div>'; return; }
  el.innerHTML = '<div class="lesson"></div>';
  const host = $('#lesson .lesson');
  if (S.lessonSel.startsWith('lib:')) renderLibrary(S.lessonSel.slice(4), host);
  else {
    renderConceptDetails(S.lessonSel, host, true);
    const c = S.G.concepts?.[S.lessonSel];
    if (c?.aiWhy) host.querySelector('.concept-card')?.insertAdjacentHTML('afterend', `<div class="cc-ai" style="margin-top:12px"><b>In this repository:</b> ${esc(c.aiWhy)}</div>`);
  }
  el.scrollTop = 0;
}
// A library: what it is, its docs, the ideas it brings, and the files that import it.
function renderLibrary(id, host) {
  const l = S.G.libraries?.[id]; if (!l) { host.innerHTML = '<div class="empty">Unknown library</div>'; return; }
  const ideas = (l.concepts || []).filter((c) => S.G.concepts?.[c]);
  host.innerHTML = `<div class="concept-card big"><div class="cc-h"><b>${esc(l.name)}</b><span class="muted">${esc(l.category)} · ${esc(l.eco)}</span></div><p>${esc(l.what)}</p>
    <div class="cc-links">${l.docs ? `<a href="${esc(l.docs)}" target="_blank" rel="noopener">Official docs</a>` : ''}<a href="https://www.youtube.com/results?search_query=${encodeURIComponent(l.name + ' tutorial')}" target="_blank" rel="noopener">Videos</a></div></div>
    ${S.status.ai ? `<div class="lesson-acts"><button class="btn ai" data-lib-ask="${esc(id)}">Ask AI how this repo uses it</button></div>` : ''}
    ${ideas.length ? `<div class="d-sec">Ideas it brings</div><div class="concepts">${ideas.map((c) => `<button class="concept" data-lesson-go="${esc(c)}">${esc(S.G.concepts[c].name)}</button>`).join('')}</div>` : ''}
    <div class="d-sec">Files that import it <span>${l.fileCount}</span></div><div class="d-list">${l.files.map((p) => `<div class="d-link" data-open="${esc(p)}"><span class="t">${esc(p)}</span></div>`).join('')}</div>`;
}
$('#learnList').addEventListener('click', (e) => {
  const lf = e.target.closest('[data-lf]'); if (lf) { S.lessonFilter = lf.dataset.lf; renderLearn(); return; }
  if (e.target.closest('[data-act="scan"]')) { scanConcepts(); return; }
  const r = e.target.closest('[data-lesson]'); if (!r) return;
  S.lessonSel = r.dataset.lesson; renderLearn(); renderLesson();
});
$('#lesson').addEventListener('click', (e) => {
  const d = e.target.closest('[data-lesson-done]'); if (d) { toggleLesson(d.dataset.lessonDone); renderLearn(); renderLesson(); return; }
  const g = e.target.closest('[data-lesson-go]'); if (g) { S.lessonSel = g.dataset.lessonGo; renderLearn(); renderLesson(); return; }
  const q = e.target.closest('[data-lesson-ask]'); if (q) { const c = S.G.concepts[q.dataset.lessonAsk] || { name: q.dataset.lessonAsk }; askAbout(`How does this repository use ${c.name}? Show where, and explain it simply with one example from the code.`); return; }
  const lq = e.target.closest('[data-lib-ask]'); if (lq) { const l = S.G.libraries[lq.dataset.libAsk]; askAbout(`How does this repository use ${l.name}? Which files, what for, and what should a newcomer know about it?`); return; }
  linkClick(e);
});
async function loadLearned() { try { S.learned = await (await fetch('/api/concepts/learned')).json(); } catch { S.learned = {}; } }
async function findConcepts() {
  const id = `${S.sel}#${S.fnSel}`, fn = fnById(id);
  S.conceptBusy = true; renderDetails();
  const r = await postJson('/api/concepts/explain', { id, known: (fn.concepts || []).map((c) => S.G.concepts[c]?.name).filter(Boolean) }).catch(() => ({ error: 'Could not reach the server.' }));
  S.conceptBusy = false;
  if (r.error) S.explainError = r.error;
  else { (S.fnConcepts ||= {})[id] = r.concepts; for (const c of r.concepts) (S.learned ||= {})[c.name] = c; if (r.concepts[0]) S.openConcept = r.concepts[0].name; }
  renderDetails(); renderLearn();
}

// Program flow: what runs when, as a story you can unfold, starting from an entry point.
function flowStarts() {
  const out = [];
  for (const f of Object.values(S.G.files)) if (f.entry) for (const fn of uniqFns(f)) if (new Set(fn.out).size) out.push(`${f.path}#${fn.name}`);
  // Where the program really starts: entry files highest in the layers first, then the busiest function.
  const L = (id) => S.G.files[id.slice(0, id.indexOf('#'))].layer;
  return out.sort((a, b) => L(b) - L(a) || new Set(fnById(b).out).size - new Set(fnById(a).out).size).slice(0, 16);
}
function renderFlow() {
  const host = $('#flow');
  const starts = flowStarts();
  const start = S.flowStart && fnById(S.flowStart) ? S.flowStart : starts[0];
  if (!start) { host.innerHTML = '<div class="empty-view" style="padding-top:20vh"><b>No entry point with calls</b></div>'; return; }
  S.flowStart = start;
  S.flowOpen ||= new Set([start]);
  const row = (id, depth, how, path) => {
    const fn = fnById(id); if (!fn) return '';
    const p = id.slice(0, id.indexOf('#'));
    const kids = [...new Set(fn.out)].filter((c) => c !== id && fnById(c));
    const shown = kids.filter((c) => fnById(c).tier !== 'trivial');
    const simple = kids.length - shown.length;
    const loop = path.includes(id);
    const open = !loop && S.flowOpen.has(id + '@' + depth) || (depth === 0);
    const head = `<div class="fl-row" style="--d:${depth};--c:${modColor(S.G.files[p].module)}"><button class="fl-tog ${shown.length && !loop ? '' : 'leaf'}" data-flow-tog="${esc(id + '@' + depth)}">${shown.length && !loop ? (open ? '▾' : '▸') : '·'}</button>
      <span class="fl-main" data-goto="${esc(id)}"><span class="fl-name mono">${esc(fn.name)}</span><span class="fl-file" style="color:${modColor(S.G.files[p].module)}">${esc(base(p))}</span>${how ? `<span class="fl-how">${esc(useText(how))}</span>` : ''}${loop ? '<span class="fl-how">back to an earlier step</span>' : ''}
      <span class="fl-sum">${esc(firstSent(sumOf(fn)))}</span></span>${simple ? `<span class="fl-simple">+${simple} simple</span>` : ''}</div>`;
    if (!open || loop || depth > 7) return head;
    return head + shown.map((c) => row(c, depth + 1, fn.outUse?.[c], [...path, id])).join('');
  };
  host.innerHTML = `<div class="fl-bar"><span class="muted">Start from</span><div class="field-s"><select id="flowStart">${[...new Set([start, ...starts])].map((s) => `<option value="${esc(s)}" ${s === start ? 'selected' : ''}>${esc(fnById(s).name)} · ${esc(base(s.split('#')[0]))}</option>`).join('')}</select></div>
    <button class="chip-btn" id="flowAll">Unfold two levels</button><span class="grow"></span><span class="muted">Click a name to read it</span></div><div class="fl-tree">${row(start, 0, null, [])}</div>`;
}
$('#flow').addEventListener('click', (e) => {
  const t = e.target.closest('[data-flow-tog]');
  if (t) { const k = t.dataset.flowTog; S.flowOpen.has(k) ? S.flowOpen.delete(k) : S.flowOpen.add(k); renderFlow(); return; }
  if (e.target.id === 'flowAll') {
    const walk = (id, d, path) => { if (d > 1 || path.includes(id)) return; S.flowOpen.add(id + '@' + d); for (const c of new Set(fnById(id)?.out || [])) if (fnById(c) && fnById(c).tier !== 'trivial') walk(c, d + 1, [...path, id]); };
    walk(S.flowStart, 0, []); renderFlow(); return;
  }
  const g = e.target.closest('[data-goto]'); if (g) { const [p, n] = [g.dataset.goto.slice(0, g.dataset.goto.indexOf('#')), g.dataset.goto.slice(g.dataset.goto.indexOf('#') + 1)]; select(p, { fn: n }); }
});
$('#flow').addEventListener('change', (e) => { if (e.target.id === 'flowStart') { S.flowStart = e.target.value; S.flowOpen = new Set(); renderFlow(); } });
function followFlow(id) { S.flowStart = id; S.flowOpen = new Set(); setMode('flow'); go('map'); }

// Issue: an offline reading plan from the issue text, then the option to hand it to the AI.
async function issuePlan(i) {
  const hits = await (await fetch('/api/search?q=' + encodeURIComponent(`${i.title} ${(i.body || '').slice(0, 600)}`))).json();
  const core = hits.filter((h) => h.role === 'core').slice(0, 4), support = hits.filter((h) => h.role !== 'core').slice(0, 3);
  const words = new Set(`${i.title} ${i.body || ''}`.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []);
  const steps = core.map((h) => {
    const f = S.G.files[h.file];
    const fns = uniqFns(f).filter((fn) => fn.name.toLowerCase().split(/[^a-z0-9]+|(?=[A-Z])/).some((w) => words.has(w.toLowerCase())) || (h.why || '').includes(fn.name)).slice(0, 4);
    const pick = fns.length ? fns : uniqFns(f).filter((fn) => fn.tier === 'hard').slice(0, 2);
    return { file: h.file, why: h.why, fns: pick, tests: f.tests };
  });
  const concepts = [...new Set(steps.flatMap((s) => s.fns.flatMap((fn) => fn.concepts || [])))].slice(0, 6);
  return { steps, support: support.map((h) => h.file), concepts };
}
function planText(i, plan) {
  return `GitHub issue #${i.number}: ${i.title}\n\n${(i.body || '').slice(0, 1500)}\n\nOffline reading plan:\n${plan.steps.map((s, k) => `${k + 1}. ${s.file}${s.fns.length ? ` (functions: ${s.fns.map((f) => f.name).join(', ')})` : ''}`).join('\n')}${plan.support.length ? `\nAlso related: ${plan.support.join(', ')}` : ''}\n\nExplain what the issue asks for, which code to change and how, and how to test the change.`;
}
async function showIssue(n) {
  const i = S.gh?.issues.find((x) => x.number === n); if (!i) return;
  S.sel = null; S.modSel = null; S.traceInfo = null; S.issueSel = n;
  showInsp('details'); setPanel(true);
  $('#details').innerHTML = `<div class="d-kicker">Issue #${i.number}</div><div class="d-title">${esc(i.title)}</div><div class="empty">Reading the issue</div>`;
  const plan = S.issuePlan = await issuePlan(i);
  const files = [...plan.steps.map((s) => s.file), ...plan.support];
  S.trace = files.length ? { files: plan.steps.map((s) => s.file), closure: files } : null;
  highlightGraph(); renderTree();
  const testCmd = (S.G.setup?.steps || []).find((s) => s.label === 'Test');
  $('#details').innerHTML = `<div class="d-kicker">Issue #${i.number}</div><div class="d-title">${esc(i.title)}</div>
    <div class="chips">${i.good ? '<span class="pill good">good first issue</span>' : ''}${i.assigned ? '<span class="pill">assigned</span>' : '<span class="pill blue">unassigned</span>'}${i.labels.filter((l) => !(i.good && /good/i.test(l.name))).slice(0, 4).map((l) => `<span class="pill">${esc(l.name)}</span>`).join('')}</div>
    ${i.body ? `<div class="d-note issue-body"><span>The issue</span>${esc(i.body.slice(0, 600))}${i.body.length > 600 ? '...' : ''}</div>` : ''}
    <div class="d-actions"><a class="btn" href="${esc(i.url)}" target="_blank" rel="noopener">Open on GitHub</a>${S.status.ai ? '<button class="btn ai" data-act="ask-issue">Explain it with this plan</button>' : ''}</div>
    <div class="d-sec">Reading plan</div>
    ${plan.steps.length ? `<ol class="order">${plan.steps.map((s, k) => `<li data-sel="${esc(s.file)}"><span class="n">${k + 1}</span><span class="o-b"><span>${esc(s.file)}</span><span class="o-s">${esc(firstSent(sumOf(S.G.files[s.file])))}</span>${s.fns.length ? `<span class="o-fns">${s.fns.map((fn) => `<span class="term" data-goto="${esc(s.file + '#' + fn.name)}">${esc(fn.name)}</span>`).join('')}</span>` : ''}</span></li>`).join('')}</ol>` : '<div class="empty">No strong match in the code. Try Ask AI.</div>'}
    ${plan.support.length ? `<div class="d-sec">Also related</div><div class="d-list">${plan.support.map((p) => fileLink(p)).join('')}</div>` : ''}
    ${plan.concepts.length ? `<div class="d-sec">Concepts you may need</div>${conceptChips(plan.concepts)}` : ''}
    ${plan.steps.some((s) => s.tests.length) ? `<div class="d-sec">Tests to run</div><div class="d-list">${[...new Set(plan.steps.flatMap((s) => s.tests))].map((p) => `<div class="d-link" data-open="${esc(p)}"><span class="r-dot" style="background:${css('--good')}"></span><span class="t">${esc(p)}</span></div>`).join('')}</div>${testCmd ? `<div class="cmd"><code>${esc(testCmd.cmd)}</code></div>` : ''}` : ''}`;
}

// A link between two files, in plain words: who calls what, and what they do with the result.
function showLink(ed) {
  S.areaSel = null; S.sel = null; S.fnSel = null; S.modSel = null; S.conceptSel = null;
  const key = `${ed.from}>${ed.to}`; S.linkSel = key;
  const note = S.G.linkNotes?.[key];
  if (!note) focusLocal(['link:' + key]);
  showInsp('details'); setPanel(true);
  const rows = (ed.uses || []).map((u) => { const t = fnById(`${ed.to}#${u.to}`);
    return `<div class="rel" data-goto="${esc(ed.to + '#' + u.to)}"><div class="rel-h"><span class="mono">${esc(u.from)}</span><span class="muted">calls</span><span class="mono">${esc(u.to)}</span></div><div class="rel-s">${esc(`and ${useText(u.how)}.`)} ${esc(firstSent(sumOf(t)))}</div></div>`; }).join('');
  $('#details').innerHTML = `<div class="d-kicker">Link</div><div class="d-title"><span class="mono">${esc(base(ed.from))}</span> <span class="muted">uses</span> <span class="mono">${esc(base(ed.to))}</span></div>
    <div class="d-sub">${note ? esc(note) : esc(firstSent(sumOf(S.G.files[ed.to])))}</div>${!note && ['running', 'checking'].includes(S.local?.status) ? '<div class="d-wait"><span class="spin"></span>The local model is reading why</div>' : ''}
    <div class="chips">${ed.cycle ? '<span class="pill bad">part of a cycle</span>' : ''}${ed.typeOnly ? '<span class="pill">types only</span>' : ''}${ed.via.length && !ed.core ? '<span class="pill good">only through movable functions</span>' : ''}</div>
    ${ed.via.length && !ed.core ? `<div class="d-note"><span>Why it is loose</span>${esc(`${ed.via.map((v) => v.split('#')[1] + '()').join(', ')} share nothing else with ${base(ed.to)}. Moving ${ed.via.length > 1 ? 'them' : 'it'} would remove this link.`)}</div>` : ''}
    ${rows ? `<div class="d-sec">Calls</div><div class="rels">${rows}</div>` : `<div class="d-sec">Imports</div><div class="terms">${ed.names.map((n) => `<span class="term">${esc(n)}</span>`).join('') || '<span class="muted">the whole module</span>'}</div>`}
    <div class="d-list" style="margin-top:14px">${fileLink(ed.from)}${fileLink(ed.to)}</div>`;
}

// Focus: in a long file, show the selected function and only what it needs from the same file.
function focusRanges(f, fnName) {
  const byName = new Map(f.functions.map((fn) => [fn.name, fn]));
  const keep = new Set([fnName]), q = [fnName];
  for (let i = 0; i < q.length && keep.size < 12; i++) for (const t of new Set(byName.get(q[i])?.out || [])) if (t.startsWith(f.path + '#')) { const n = t.slice(f.path.length + 1); if (!keep.has(n) && byName.has(n)) { keep.add(n); q.push(n); } }
  const ranges = [...keep].map((n) => byName.get(n)).filter(Boolean).map((fn) => [fn.line, fn.end || fn.line]);
  const state = new Set([...keep].flatMap((n) => byName.get(n)?.usesState || []));
  for (const s of state) if (f.state[s]) ranges.push([f.state[s].line, f.state[s].line]);
  for (const imp of f.imports) ranges.push([imp.line, imp.line]);
  return { ranges, kept: keep.size };
}

/* ---------- reading hints: what a line's syntax means, for someone new to the language ---------- */
const MDN = (p) => `https://developer.mozilla.org/en-US/docs/Web/JavaScript/${p}`;
const HINTS = {
  arrow: { label: 'Arrow function', what: '(a, b) => ... is a short way to write a function; it often goes straight into another call.', url: MDN('Reference/Functions/Arrow_functions') },
  async: { concept: 'async', label: 'async / await', what: 'await pauses this function until the slow work is done, without blocking the rest of the program.', url: 'https://javascript.info/async-await' },
  optional: { concept: 'optional-chaining', label: 'Optional chaining', what: 'a?.b reads b only when a exists; otherwise the result is undefined instead of an error.', url: 'https://javascript.info/optional-chaining' },
  nullish: { label: 'Default with ??', what: 'a ?? b means: use a, unless it is null or undefined, then use b.', url: MDN('Reference/Operators/Nullish_coalescing') },
  spread: { concept: 'spread', label: 'Spread', what: '...x copies the items of a list or the fields of an object into a new one.', url: MDN('Reference/Operators/Spread_syntax') },
  destructure: { concept: 'destructuring', label: 'Destructuring', what: 'const { a, b } = obj takes fields out of an object into variables in one line.', url: 'https://javascript.info/destructuring-assignment' },
  template: { concept: 'template', label: 'Template literal', what: 'Backtick text where ${...} inserts a value.', url: MDN('Reference/Template_literals') },
  arraymeth: { concept: 'array-methods', label: 'Array method', what: 'map makes a new list, filter keeps some items, reduce combines them into one value; each takes a small function.', url: 'https://javascript.info/array-methods' },
  mapset: { concept: 'lookup-map', label: 'Map or Set', what: 'A Map looks values up by key; a Set keeps unique values and answers "is it in there?" fast.', url: 'https://javascript.info/map-set' },
  trycatch: { concept: 'try-catch', label: 'try / catch', what: 'Runs code that may fail; catch decides what happens if it does.', url: 'https://javascript.info/try-catch' },
  json: { concept: 'json', label: 'JSON', what: 'JSON.parse turns text into data; JSON.stringify turns data into text.', url: 'https://javascript.info/json' },
  require: { label: 'CommonJS import', what: 'require loads another file or package and gives back what it exports.', url: 'https://nodejs.org/api/modules.html' },
  esm: { label: 'ES module import or export', what: 'import pulls names from another file; export makes names available to other files.', url: 'https://javascript.info/modules-intro' },
  cjsexport: { label: 'module.exports', what: 'What this file hands to the files that require it.', url: 'https://nodejs.org/api/modules.html#moduleexports' },
  promise: { concept: 'promise', label: 'Promise', what: 'A value that arrives later; .then or await reads it when ready.', url: 'https://javascript.info/promise-basics' },
  timer: { concept: 'timers', label: 'Timer', what: 'setTimeout runs a function later; setInterval runs it again and again.', url: 'https://javascript.info/settimeout-setinterval' },
  event: { concept: 'events', label: 'Event listener', what: 'Runs the given function every time the event happens.', url: 'https://javascript.info/introduction-browser-events' },
  fetch: { concept: 'network', label: 'fetch', what: 'Sends an HTTP request and gives back the response (a Promise).', url: 'https://javascript.info/fetch' },
  env: { concept: 'env', label: 'Environment variable', what: 'process.env holds settings given to the program from outside, like keys and ports.', url: 'https://nodejs.org/en/learn/command-line/how-to-read-environment-variables-from-nodejs' },
  regex: { concept: 'regex', label: 'Regular expression', what: '/.../ is a text pattern used to find, check or replace text. Paste it into regex101 to see what it matches.', url: 'https://regex101.com/' },
  klass: { concept: 'class', label: 'Class', what: 'A blueprint for objects that bundle data with the functions that work on it.', url: 'https://javascript.info/classes' },
  generator: { concept: 'generator', label: 'Generator', what: 'yield hands out one value and pauses until the next one is asked for.', url: 'https://javascript.info/generators' },
  ternary: { label: 'Conditional expression', what: 'cond ? a : b gives a when cond is true, else b.', url: MDN('Reference/Operators/Conditional_operator') },
  pycomp: { label: 'List comprehension', what: '[x for x in items if ...] builds a new list from another in one line.', url: 'https://docs.python.org/3/tutorial/datastructures.html#list-comprehensions' },
  pywith: { label: 'with statement', what: 'Opens something (a file, a lock) and makes sure it is closed afterwards.', url: 'https://docs.python.org/3/reference/compound_stmts.html#the-with-statement' },
  pydeco: { label: 'Decorator', what: '@name wraps the function below it with extra behaviour.', url: 'https://docs.python.org/3/glossary.html#term-decorator' },
  pylambda: { label: 'lambda', what: 'A small function without a name, written in one line.', url: 'https://docs.python.org/3/tutorial/controlflow.html#lambda-expressions' },
  pyfstr: { label: 'f-string', what: 'f"...{x}..." inserts values into text.', url: 'https://docs.python.org/3/tutorial/inputoutput.html#formatted-string-literals' },
};
const HINT_RULES = {
  js: [['async', /\bawait\b|\basync\b/], ['arrow', /=>/], ['optional', /\?\.[\w[(]/], ['nullish', /\?\?/], ['spread', /\.\.\.[\w[{(]/], ['destructure', /\b(const|let|var)\s*[{[]/],
    ['template', /\$\{/], ['arraymeth', /\.(map|filter|reduce|flatMap|some|every|find)\(/], ['mapset', /new (Map|Set|WeakMap)\b/], ['trycatch', /\btry\s*\{|\bcatch\s*[({]/], ['json', /JSON\.(parse|stringify)/],
    ['require', /\brequire\(/], ['esm', /^\s*(import|export)\b/], ['cjsexport', /module\.exports|^\s*exports\./], ['promise', /new Promise\b|\.then\(|Promise\.(all|race|allSettled)/], ['timer', /\bset(Timeout|Interval)\(/],
    ['event', /\.(addEventListener|on|once)\(['"]/], ['fetch', /\bfetch\(/], ['env', /process\.env/], ['regex', /(^|[=(,:!&|?{};\s])\/(?![/*])(?:\\.|[^/\n\\])+\/[gimsuy]*/], ['klass', /\bclass\s+\w/], ['generator', /function\s*\*|\byield\b/], ['ternary', /[^?]\?\s[^:]+\s:\s/]],
  py: [['pycomp', /\[[^\]]+\bfor\b[^\]]+\bin\b/], ['pywith', /^\s*(async\s+)?with\s/], ['pydeco', /^\s*@\w/], ['pylambda', /\blambda\b/], ['pyfstr', /\bf["']/], ['async', /\bawait\b|\basync\s+def\b/], ['json', /\bjson\.(loads|dumps|load|dump)\b/], ['regex', /\bre\.(match|search|sub|findall|compile)\b/], ['klass', /^\s*class\s+\w/], ['generator', /\byield\b/]],
};
// Hints for one line of code, skipping comment lines; at most three so the gutter stays calm.
function lineHints(text, path) {
  const rules = /\.(py|pyi)$/.test(path) ? HINT_RULES.py : /\.(m?[jt]sx?|cjs|cts|mts)$/.test(path) ? HINT_RULES.js : null;
  if (!rules || /^\s*(\/\/|#|\*|\/\*)/.test(text)) return [];
  return rules.filter(([, re]) => re.test(text)).map(([k]) => k).slice(0, 3);
}
function hintTip(ev, keys) {
  const hs = keys.split(',').map((k) => HINTS[k]).filter(Boolean);
  showTip(ev.clientX, ev.clientY, hs.map((h) => h.label).join(' · '), hs.map((h) => h.what).join('\n'), 'Click to learn more');
}
function openHint(keys) {
  const k = keys.split(',')[0], h = HINTS[k];
  if (h.concept && S.G.concepts?.[h.concept]) { S.conceptSel = h.concept; S.sel = null; S.fnSel = null; showInsp('details'); setPanel(true); renderConceptDetails(h.concept); return; }
  window.open(h.url, '_blank', 'noopener');
}

/* ---------- tooltip ---------- */
const tip = $('#tip');
function showTip(x, y, title, body, meta = '') {
  tip.innerHTML = `<b>${esc(title)}</b>${body ? `<span>${esc(body)}</span>` : ''}${meta ? `<small>${esc(meta)}</small>` : ''}`;
  tip.classList.remove('hidden');
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(x + 14, innerWidth - r.width - 8) + 'px';
  tip.style.top = Math.min(y + 14, innerHeight - r.height - 8) + 'px';
}
const hideTip = () => tip.classList.add('hidden');
// Every mention of a file or function, anywhere, explains itself on hover with its local summary.
function fileTip(ev, p) {
  const f = S.G.files[p]; if (!f) return hideTip();
  showTip(ev.clientX, ev.clientY, f.path, sumOf(f), [S.G.modules[f.module]?.name, `layer ${f.layer}`, f.dependents.length ? `used by ${plural(f.dependents.length, 'file')}` : ''].filter(Boolean).join(' · '));
}
function fnTip(ev, p, name) {
  const fn = S.G.files[p]?.functions.find((x) => x.name === name); if (!fn) return hideTip();
  if (fn.tier !== 'trivial' && !fn.llm) focusLocal([`${p}#${name}`]);
  showTip(ev.clientX, ev.clientY, `${fn.name}(${fn.params})`, sumOf(fn), `${(TIER[fn.tier] || TIER.easy).label} · ${base(p)}:${fn.line} · ${byLabel(fn)}`);
}
document.addEventListener('mouseover', (e) => {
  // The map views own their tips (ring, rivers, story diagram); leave those alone.
  if (!S.G || e.target.closest('#cy, #ring, #river, #callriver, .st-dsvg, .mx-card')) return;
  const el = e.target.closest('[data-goto],[data-sel],[data-path],[data-open]');
  if (!el) return hideTip();
  if (el.dataset.goto) return fnTip(e, ...el.dataset.goto.split('#'));
  const p = el.dataset.sel || el.dataset.path || el.dataset.open;
  if (S.G.files[p]) fileTip(e, p); else hideTip();
});

/* ---------- presentation: mind map, slides, listen, theme ---------- */
function openOverlay(html) { $('#overlayBody').innerHTML = html; $('#overlay').classList.remove('hidden'); }
function closeOverlay() { if (speechSynthesis.speaking) speechSynthesis.cancel(); $('#overlay').classList.add('hidden'); $('#overlayBody').innerHTML = ''; document.removeEventListener('keydown', slideKeys); }
$('#overlayClose').addEventListener('click', closeOverlay);
$('.tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'theme') return toggleTheme();
  if (act === 'settings') return openSettings();
  if (act === 'panel') return setPanel($('#app').classList.contains('no-insp'));
  if (act === 'ask') return showInsp('ask');
});
$('.insp-tabs').addEventListener('click', (e) => { if (e.target.closest('[data-act="close-panel"]')) setPanel(false); });
function toggleTheme() {
  const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('ca-theme', next); } catch {}
  if (S.G) { renderTree(); renderOverview(); renderStatus(); renderDetails(); if (S.cy) renderGraph(); go(S.view); }
}
// "How it works": modules in the order work flows through them, from where the program starts
// down to the foundations, each told in plain words. Local by default, AI notes when available.
function flowStory() {
  const G = S.G, mods = G.modules;
  const usedBy = new Map(mods.map((m) => [m.id, []]));
  for (const m of mods) for (const d of m.deps) usedBy.get(d.to).push(m.id);
  const hasEntry = (m) => m.files.some((p) => G.files[p].entry);
  // Start where the program starts: modules holding entry points that call into others first,
  // then whatever is still unreached, highest layer first. Every module lands on the path once.
  const top = (m) => Math.max(...m.files.map((p) => G.files[p].layer));
  const seeds = mods.slice().sort((a, b) => (hasEntry(b) && b.deps.length ? 1 : 0) - (hasEntry(a) && a.deps.length ? 1 : 0) || usedBy.get(a.id).length - usedBy.get(b.id).length || b.deps.length - a.deps.length || top(b) - top(a));
  const starts = [];
  const order = [], seen = new Set();
  for (const s0 of seeds) {
    if (seen.has(s0.id)) continue;
    if (s0.files.length < 2 && !s0.deps.length && !usedBy.get(s0.id).length && !hasEntry(s0)) continue;
    starts.push(s0); seen.add(s0.id);
    const q = [s0.id];
    for (let i = 0; i < q.length; i++) {
      order.push(mods[q[i]]);
      for (const d of mods[q[i]].deps.slice().sort((a, b) => b.weight - a.weight)) if (!seen.has(d.to)) { seen.add(d.to); q.push(d.to); }
    }
  }
  const rest = [];
  // What actually crosses each module edge: the functions called most.
  const crossing = new Map();
  for (const e of G.fnEdges) {
    const [pa] = e.from.split('#'), [pb, fn] = e.to.split('#');
    const a = G.files[pa]?.module, b = G.files[pb]?.module;
    if (a == null || b == null || a === b) continue;
    const k = a + '>' + b; if (!crossing.has(k)) crossing.set(k, new Map());
    const m = crossing.get(k); const n = shortFn(fn); m.set(n, (m.get(n) || 0) + 1);
  }
  const via = (a, b) => [...(crossing.get(a + '>' + b) || new Map())].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([n]) => n);
  const blurb = (m) => moduleBlurb(m).replace(/Starts at .+?\.(?=\s|$)\s?/, ''); // the lead already says where it starts
  const names = (ids) => listJoin(ids.map((id) => mods[id].name));
  const steps = order.map((m, i) => {
    const entry = m.files.find((p) => G.files[p].entry);
    const lead = i === 0 ? `Everything starts here${entry ? `, in ${base(entry)}` : ''}.` : starts.some((s) => s.id === m.id) ? (entry ? `A separate starting point, ${base(entry)}.` : 'A separate part.') : '';
    const next = m.deps.map((d) => d.to);
    const hand = next.length ? `It hands work to ${names(next)}${via(m.id, next[0]).length ? `, for example through ${via(m.id, next[0]).map((x) => x + '()').join(' and ')}` : ''}.` : usedBy.get(m.id).length > 1 ? `A foundation: ${usedBy.get(m.id).length} other parts rely on it, and it relies on nothing here.` : 'It does its job without calling other parts.';
    return { m, text: [lead, blurb(m), hand].filter(Boolean).join(' ') };
  });
  return { steps, rest, via };
}
const listJoin = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// For each step of the story: the functions to read first there, and the ideas it relies on.
function stepExtras(m) {
  const fns = m.files.flatMap((p) => uniqFns(S.G.files[p]).map((fn) => ({ id: `${p}#${fn.name}`, fn })))
    .filter((x) => x.fn.tier !== 'trivial').sort((a, b) => (b.fn.in || 0) - (a.fn.in || 0) || (b.fn.tier === 'hard') - (a.fn.tier === 'hard')).slice(0, 3);
  const tally = {};
  for (const p of m.files) for (const c of S.G.files[p].concepts || []) tally[c] = (tally[c] || 0) + 1;
  const ideas = Object.entries(tally).filter(([c]) => !['callback', 'template', 'optional-chaining', 'spread', 'destructuring', 'array-methods'].includes(c)).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => S.G.concepts[c]?.name).filter(Boolean);
  return `${fns.length ? `<div class="fs-more"><span class="muted">Start with</span>${fns.map((x) => `<span class="term" data-goto="${esc(x.id)}">${esc(x.fn.name)}</span>`).join('')}</div>` : ''}${ideas.length ? `<div class="fs-more"><span class="muted">Ideas</span>${ideas.map((n) => `<span class="fs-idea">${esc(n)}</span>`).join('')}</div>` : ''}`;
}
function mindMap() {
  const { steps, rest, via } = flowStory();
  const shown = new Set(steps.map((s) => s.m.id));
  openOverlay(`<div class="flow">
    <div class="flow-graph"><div id="flowCy"></div></div>
    <aside class="flow-side scroll">
      <h2>How ${esc(S.G.root)} works</h2>
      <p class="muted">${S.knowledge ? 'From the AI explanation.' : 'Built from the code structure, no AI.'} Follow the numbers.</p>
      <ol class="flow-steps">${steps.map((s, i) => `<li data-m="${s.m.id}"><span class="n" style="background:${modColor(s.m.id)}">${i + 1}</span><div><b>${esc(s.m.name)}</b><p>${esc(s.text)}</p>${stepExtras(s.m)}</div></li>`).join('')}</ol>
      ${rest.length ? `<p class="muted">Also here, not on the main path: ${esc(listJoin(rest.map((m) => m.name)))}.</p>` : ''}
      <div class="flow-acts"><button class="btn" id="flowListen">Listen</button><button class="btn" id="flowPng">Download image</button></div>
    </aside></div>`);
  const text = css('--text'), text2 = css('--text2'), bg = css('--bg');
  const els = [];
  steps.forEach((s, i) => {
    const c = modColor(s.m.id);
    const sub = moduleBlurb(s.m).replace(/\s+/g, ' ');
    const short = sub.length > 90 ? sub.slice(0, 88).replace(/\s+\S*$/, '').replace(/[.,;:]+$/, '') + '...' : sub;
    const label = `${i + 1}. ${s.m.name}\n${short}`;
    const lines = 1 + Math.ceil(short.length / 30);
    els.push({ data: { id: 'f' + s.m.id, label, color: c, bg: c, bga: 0.16, h: 26 + lines * 16 } });
  });
  for (const s of steps) for (const d of s.m.deps) if (shown.has(d.to)) {
    els.push({ data: { id: `f${s.m.id}>f${d.to}`, source: 'f' + s.m.id, target: 'f' + d.to, color: modColor(s.m.id), label: via(s.m.id, d.to).map((x) => x + '()').join('\n'), w: Math.min(5, 1.2 + Math.log2(1 + d.weight)) } });
  }
  const fcy = cytoscapeQuiet({
    container: $('#flowCy'), elements: els, minZoom: 0.2, maxZoom: 1.25, wheelSensitivity: 0.25,
    style: [
      { selector: 'node', style: { shape: 'round-rectangle', width: 230, height: 'data(h)', 'background-color': 'data(bg)', 'background-opacity': 'data(bga)', 'border-width': 2, 'border-color': 'data(color)', label: 'data(label)', 'text-wrap': 'wrap', 'text-max-width': 206, 'text-valign': 'center', 'text-halign': 'center', color: text, 'font-size': 12, 'line-height': 1.4, 'font-family': 'Geist, Inter, sans-serif' } },
      { selector: 'edge', style: { width: 'data(w)', 'line-color': 'data(color)', 'target-arrow-color': 'data(color)', 'target-arrow-shape': 'triangle', 'curve-style': 'bezier', opacity: 0.75, 'font-size': 10.5, 'font-family': 'Geist Mono, monospace', color: text2, 'text-wrap': 'wrap', 'text-background-color': bg, 'text-background-opacity': 1, 'text-background-padding': 3, 'text-background-shape': 'round-rectangle' } },
      { selector: 'edge.lbl', style: { label: 'data(label)', 'z-index': 20 } },
      { selector: '.dim', style: { opacity: 0.15 } },
      { selector: 'node.on', style: { 'border-width': 3.5 } },
    ],
    layout: { name: 'dagre', rankDir: 'LR', nodeSep: 30, rankSep: 110, animate: false, padding: 40 },
  });
  const focus = (id) => {
    fcy.elements().removeClass('dim on lbl');
    $$('.flow-steps li').forEach((li) => li.classList.toggle('on', +li.dataset.m === id));
    if (id == null) return;
    const n = fcy.getElementById('f' + id);
    fcy.elements().addClass('dim'); n.closedNeighborhood().removeClass('dim'); n.addClass('on'); n.connectedEdges().addClass('lbl');
    $(`.flow-steps li[data-m="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  fcy.on('tap', 'node', (e) => focus(+e.target.id().slice(1)));
  fcy.on('tap', (e) => { if (e.target === fcy) focus(null); });
  fcy.on('dbltap', 'node', (e) => { closeOverlay(); showModule(+e.target.id().slice(1), true); });
  $('.flow-steps').addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) { closeOverlay(); const k = g.dataset.goto.indexOf('#'); select(g.dataset.goto.slice(0, k), { fn: g.dataset.goto.slice(k + 1) }); go('code'); gotoFn(g.dataset.goto.slice(0, k), g.dataset.goto.slice(k + 1)); return; } const li = e.target.closest('li'); if (li) { focus(+li.dataset.m); fcy.animate({ center: { eles: fcy.getElementById('f' + li.dataset.m) } }, { duration: 250 }); } });
  $('#flowPng').addEventListener('click', () => { const a = document.createElement('a'); a.href = fcy.png({ full: true, scale: 2, bg }); a.download = `${S.G.root}-how-it-works.png`; a.click(); });
  $('#flowListen').addEventListener('click', () => {
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    steps.forEach((s, i) => { const u = new SpeechSynthesisUtterance(`Step ${i + 1}. ${s.m.name}. ${s.text.replace(/\(\)/g, '')}`); u.onstart = () => focus(s.m.id); speechSynthesis.speak(u); });
  });
}
function panZoom(svg, W, H) {
  let vb = [0, 0, W, H], drag = null;
  const set = () => svg.setAttribute('viewBox', vb.join(' '));
  svg.addEventListener('wheel', (e) => { e.preventDefault(); const k = e.deltaY > 0 ? 1.1 : 0.9; const r = svg.getBoundingClientRect(); const px = vb[0] + (e.clientX - r.left) / r.width * vb[2], py = vb[1] + (e.clientY - r.top) / r.height * vb[3]; vb = [px - (px - vb[0]) * k, py - (py - vb[1]) * k, vb[2] * k, vb[3] * k]; set(); }, { passive: false });
  svg.addEventListener('mousedown', (e) => { drag = [e.clientX, e.clientY]; });
  svg.addEventListener('mouseup', () => { drag = null; }); svg.addEventListener('mouseleave', () => { drag = null; }); // on the svg, not the window: one more window listener per render piled up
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
  if (!$('#slideHost')) { document.removeEventListener('keydown', slideKeys); return; } // the slides were closed: stop taking the arrow keys
  if (e.key === 'ArrowRight' || e.key === ' ') slideIdx = Math.min(slideList.length - 1, slideIdx + 1);
  else if (e.key === 'ArrowLeft') slideIdx = Math.max(0, slideIdx - 1);
  else return;
  e.preventDefault(); paintSlide();
}
function paintSlide() {
  const s = slideList[slideIdx];
  $('#slideHost').innerHTML = `<div class="slide">${s.kicker && s.kicker !== s.h ? `<div class="kicker">${esc(s.kicker)}</div>` : ''}${s.first ? `<h1>${esc(s.h)}</h1>` : `<h2>${esc(s.h)}</h2>`}<div class="md">${md(s.body)}</div></div><div class="slide-nav">${slideList.map((_, i) => `<i class="${i === slideIdx ? 'on' : ''}"></i>`).join('')}</div>`;
}
function listen(btn = document.createElement('i')) {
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
  if (e.target.closest?.('input, textarea, select') || !S.G) return;
  if (e.key === '/') { e.preventDefault(); openPalette(); }
  if (e.key === 'Escape') { if (!$('#overlay').classList.contains('hidden')) closeOverlay(); else clearSelection(); }
  if (!$('#overlay').classList.contains('hidden')) return;
  const k = +e.key, sp = Object.keys(SPACES); if (k >= 1 && k <= sp.length && !e.ctrlKey && !e.metaKey && !e.altKey) go(sp[k - 1]);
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

// Started once every script has loaded: the files after this one add to and replace parts of it, and boot must see them all.
// After every deferred script has run (firstrun.js, boot.js and the views load after this file): a fast
// server answer must not reach the home screen before them. app.js is itself deferred, so DOMContentLoaded is
// always still ahead here.
if (document.readyState === 'complete') boot(); else document.addEventListener('DOMContentLoaded', () => boot(), { once: true });

// The header wraps to two rows on narrow screens: the app area below takes what is left.
if ('ResizeObserver' in window && $('#top')) new ResizeObserver(([e]) => document.documentElement.style.setProperty('--top-h', Math.ceil(e.target.getBoundingClientRect().height) + 'px')).observe($('#top'));
