/* ---------- command palette: the top search finds anything and runs actions (Ctrl K or /) ---------- */
// Match quality: name starts with the query, a word in it does, it contains it, or its letters appear in order.
function fuzzy(name, q) {
  const n = String(name).toLowerCase();
  if (!q) return 0;
  if (n === q) return 100;
  if (n.startsWith(q)) return 80 - Math.min(20, n.length - q.length);
  if (String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 60;
  if (n.includes(q)) return 45;
  let i = 0; for (const c of n) if (c === q[i]) i++;
  return i === q.length && q.length >= 3 ? 20 - Math.min(15, n.length - q.length) / 2 : -1;
}
const PAGES = () => [['overview', 'Guide'], ['breakdown', 'Breakdown'], ['map', 'Map'], ['code', 'Code'], ['lessons', 'Lessons'], ['stack', 'Stack'], ['present', 'Present'], ['contribute', 'Contribute'], ['health', 'Health']].map(([id, name]) => ({ id, name }))
  .filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);

// Things to do with what is open now, then pages: shown before anything is typed.
function paletteActions() {
  const out = [];
  const fn = S.sel && S.fnSel ? S.G.files[S.sel]?.functions.find((x) => x.name === S.fnSel) : null;
  if (fn) {
    const id = `${S.sel}#${fn.name}`;
    if (S.status?.ai && !fn.deep && fn.tier !== 'trivial') out.push({ head: 'Actions', title: 'Explain this function', sub: fn.name, go: () => explainFn(id) });
    if (S.status?.ai) out.push({ head: 'Actions', title: 'Ask AI about this function', sub: fn.name, go: () => askAbout(`Explain ${fn.name} in ${S.sel}: what it does, how, and why it matters here.`) });
    out.push({ head: 'Actions', title: 'Read its code', sub: `${base(S.sel)}:${fn.line}`, go: () => gotoFn(S.sel, fn.name) });
  } else if (S.sel && S.G.files[S.sel]) {
    if (S.status?.ai) out.push({ head: 'Actions', title: 'Ask AI about this file', sub: S.sel, go: () => askAbout(`Explain ${S.sel}: what it is for, how it works and how it connects to the rest.`) });
    out.push({ head: 'Actions', title: 'Open its code', sub: S.sel, go: () => openFile(S.sel) });
  }
  const nx = typeof nextToStudy === 'function' ? nextToStudy() : null;
  if (nx) out.push({ head: 'Actions', title: 'Next function to study', sub: `${nx.fn.name} in ${base(nx.p)}`, go: () => gotoFn(nx.p, nx.fn.name) });
  if (S.status?.ai) out.push({ head: 'Actions', title: 'Ask AI a question', sub: 'About the whole project', go: () => { showInsp('ask'); $('#chatInput')?.focus(); } });
  out.push({ head: 'Actions', title: 'Switch light or dark', sub: 'Theme', go: () => toggleTheme() });
  for (const p of PAGES()) out.push({ head: 'Pages', title: p.name, sub: 'Page', go: () => go(p.id) });
  return out;
}

// Everything that matches what is typed, best first within each group.
function paletteFind(q) {
  const ql = q.toLowerCase(), G = S.G, out = [];
  // Letters-in-order matches only for names (functions, files); other groups need the word itself.
  const top = (list, n, min = 45) => list.map((x) => ({ ...x, score: fuzzy(x.key, ql) })).filter((x) => x.score >= min).sort((a, b) => b.score - a.score).slice(0, n);
  const fns = [];
  for (const f of Object.values(G.files)) for (const fn of uniqFns(f)) if (fn.tier !== 'trivial' || fn.name.toLowerCase().includes(ql)) fns.push({ key: fn.name, f, fn });
  for (const x of top(fns, 7, 0)) out.push({ head: 'Functions', title: x.fn.name, sub: `${x.f.path}${sumOf(x.fn) ? ' · ' + firstSent(sumOf(x.fn)) : ''}`, go: () => gotoFn(x.f.path, x.fn.name) });
  for (const x of top(Object.keys(G.files).map((p) => ({ key: base(p), p })), 5, 0)) out.push({ head: 'Files', title: base(x.p), sub: x.p, go: () => select(x.p) });
  for (const x of top(Object.entries(G.concepts || {}).map(([id, c]) => ({ key: c.name || id, id, c })), 4)) out.push({ head: 'Ideas', title: x.c.name || x.id, sub: x.c.area || 'Lesson', go: () => openLesson(x.id) });
  for (const x of top((G.deps?.libs || []).map((l) => ({ key: l.name, l })), 4)) out.push({ head: 'Libraries', title: x.l.name, sub: x.l.what || x.l.ai?.what || x.l.llm || (x.l.std ? 'Built into the language' : x.l.eco), go: () => { S.stackTab = 'libs'; S.libOpen = x.l.id; S.stackLibFilter = 'all'; go('stack'); } });
  for (const x of top((G.settings || []).map((s) => ({ key: s.name, s })), 3)) out.push({ head: 'Settings', title: x.s.name, sub: x.s.uses?.[0] ? `read in ${x.s.uses[0].file}` : 'Setting', go: () => { S.stackTab = 'settings'; go('stack'); } });
  for (const x of top((G.ways || []).map((w) => ({ key: w.path || w.name, w })), 4)) out.push({ head: 'Ways in', title: `${x.w.method ? x.w.method + ' ' : ''}${x.w.path || x.w.name}`, sub: `${x.w.file}:${x.w.line}${x.w.fn ? ' · ' + x.w.fn : ''}`, go: () => (x.w.fn ? gotoFn(x.w.file, x.w.fn) : select(x.w.file)) });
  for (const x of top(G.modules.map((m) => ({ key: m.name, m })), 3)) out.push({ head: 'Modules', title: x.m.name, sub: plural(x.m.files.length, 'file'), go: () => showModule(x.m.id, true) });
  for (const x of top(PAGES().map((p) => ({ key: p.name, p })), 2)) out.push({ head: 'Pages', title: x.p.name, sub: 'Page', go: () => go(x.p.id) });
  for (const a of paletteActions().filter((a) => a.head === 'Actions' && fuzzy(a.title, ql) >= 45)) out.push(a);
  return out;
}

// Functions whose meaning matches a question, from the local embedding model (empty when there is none).
async function meaningSearch(q) {
  const r = await (await fetch('/api/meaning?q=' + encodeURIComponent(q))).json();
  S.meaningOff = !!r.off;
  const res = r.results || [], best = res[0]?.score || 0;
  // Scores differ by model: keep the close runners up of a clear best match.
  return res.filter((x) => x.score >= 0.2 && x.score >= best - 0.12);
}

runOmni = async function () {
  const q = $('#omni').value.trim();
  if (!S.G) return;
  if (!q) { omniItems = paletteActions(); omniIdx = 0; paintOmni(); return; }
  omniItems = paletteFind(q);
  omniIdx = 0; paintOmni();
  // The feature trace and meaning search ask the server; they join the list when they answer.
  const asked = q;
  const [hits, meaning] = await Promise.all([
    fetch('/api/search?q=' + encodeURIComponent(q)).then((r) => r.json()).catch(() => []),
    typeof meaningSearch === 'function' && q.split(/\s+/).length >= 2 ? meaningSearch(q).catch(() => []) : Promise.resolve([]),
  ]);
  if ($('#omni').value.trim() !== asked) return;
  const lead = [];
  if (hits.length) lead.push({ head: 'Feature', title: `Trace “${q}”`, sub: `${plural(hits.filter((x) => x.role === 'core').length, 'core file')}, ${hits.filter((x) => x.role !== 'core').length} supporting`, go: () => traceFeature(q, hits) });
  const seen = new Set(omniItems.filter((x) => x.head === 'Functions').map((x) => x.title + '|' + x.sub.split(' · ')[0]));
  for (const m of meaning.slice(0, 6)) if (!seen.has(m.name + '|' + m.file)) lead.push({ head: 'By meaning', title: m.name, sub: `${m.file}${m.text ? ' · ' + firstSent(m.text) : ''}`, go: () => gotoFn(m.file, m.name) });
  if (lead.length) { omniItems = [...lead, ...omniItems]; paintOmni(); }
};
$('#omni').addEventListener('focus', () => { if (!$('#omni').value) runOmni(); });
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
});
{ const k = $('#searchBtn kbd'); if (k) k.textContent = /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K'; }
$('#omni').placeholder = 'Search anything or run a command';
