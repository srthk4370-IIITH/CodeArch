/* CodeArch: the project broken down level by level, asking AI about selected text, the chat's
   context, what the local model is doing, notes and bookmarks, and a first contribution checklist.
   Loaded after app.js and uses its helpers ($, esc, S, sumOf, focusLocal...). */

/* ---------- breakdown: project > goals > use cases > files > functions ---------- */
const BD_KIND = ['Project', 'Goal', 'Use case', 'File', 'Function'];
// Who wrote an explanation, shown next to it.
const bySrc = { ai: ['AI', 'pill ai'], local: ['Qwen', 'pill good'], code: ['From the code', 'pill'] };
function srcOf(kind, x) {
  if (kind === 'Project') return S.knowledge ? 'ai' : 'code';
  if (kind === 'Function') return x.llmBy === 'cloud' ? 'ai' : x.llm ? 'local' : 'code';
  if (kind === 'Use case') return x.llm ? 'local' : moduleNotes()[x.name] ? 'ai' : 'code';
  return x.llm ? 'local' : 'code';
}
// What the local model is reading now: function ids, and the files, sections and areas they sit in.
function readingNow() {
  const now = new Set(S.local?.now || []);
  const files = new Set(), mods = new Set();
  for (const id of now) {
    const p = id.startsWith('conc:') ? id.slice(5) : id.includes('#') ? id.slice(0, id.indexOf('#')) : null;
    if (p && S.G.files[p]) { files.add(p); mods.add(S.G.files[p].module); }
  }
  return { now, files, mods };
}
function renderBreakdown() {
  if (!S.G) return;
  const G = S.G, q = (S.bdQuery || '').toLowerCase().trim();
  S.bdOpen ||= new Set(['P', ...areaList().map((a) => 'A' + a.id)]);
  const R = readingNow(), running = ['running', 'checking'].includes(S.local?.status);
  const match = (...t) => !q || t.some((x) => String(x || '').toLowerCase().includes(q));
  const desc = firstParagraph(knowledgeSection('What it is')) || S.gh?.meta?.description || firstParagraph(S.readme) || `${plural(G.stats.logic, 'file')} of code.`;
  const tag = (kind, x) => { const s = bySrc[srcOf(kind, x)]; return `<span class="${s[1]}">${s[0]}</span>`; };
  const busy = (on, waiting) => (on ? '<span class="bd-now"><span class="spin"></span>Qwen is reading</span>' : waiting && running ? '<span class="bd-wait">waiting for Qwen</span>' : '');
  const row = (key, depth, kind, name, text, extra, kids, attrs = '') => {
    const open = q ? true : S.bdOpen.has(key);
    return `<div class="bd-node d${depth}" data-bd="${esc(key)}"><div class="bd-row">${kids ? `<button class="bd-tog ${open ? 'open' : ''}" data-bd-tog="${esc(key)}"><svg viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg></button>` : '<span class="bd-tog leaf"></span>'}
      <span class="bd-kind k${depth}">${kind}</span><span class="bd-name" ${attrs}>${esc(name)}</span>${extra}</div>
      <div class="bd-text">${text ? esc(text) : '<span class="muted">No explanation yet.</span>'}</div>${kids && open ? `<div class="bd-kids">${kids()}</div>` : ''}</div>`;
  };
  const fnRow = (f, fn) => { const id = `${f.path}#${fn.name}`;
    return match(fn.name, sumOf(fn), f.path) ? row(id, 4, 'Function', `${fn.name}(${fn.params || ''})`, sumOf(fn), `${tag('Function', fn)}${fn.tier === 'hard' ? '<span class="pill warn">worth studying</span>' : ''}${studied().has(id) ? '<span class="tick">✓</span>' : ''}${busy(R.now.has(id), !fn.llm && fn.tier !== 'trivial')}<span class="bd-acts"><button data-goto="${esc(id)}">Read</button><button data-bd-ask="fn:${esc(id)}">Ask AI</button>${noteBtn(id)}</span>`, null) : ''; };
  const fileRow = (p) => { const f = G.files[p], fns = uniqFns(f).sort((a, b) => a.line - b.line);
    const inner = fns.map((fn) => fnRow(f, fn)).join('');
    if (!match(p, sumOf(f)) && !inner) return '';
    return row('F' + p, 3, 'File', p, sumOf(f), `${tag('File', f)}<span class="bd-count">${plural(fns.length, 'function')}</span>${busy(R.files.has(p), !f.llm)}<span class="bd-acts"><button data-open="${esc(p)}">Open</button><button data-bd-ask="file:${esc(p)}">Ask AI</button>${S.local && !f.llm ? `<button data-bd-read="${esc(p)}">Ask Qwen</button>` : ''}${noteBtn(p)}</span>`, fns.length ? () => inner : null, `data-sel="${esc(p)}"`); };
  const modRow = (m) => { const files = m.files.slice().sort((a, b) => G.readingOrder.indexOf(a) - G.readingOrder.indexOf(b));
    const inner = files.map(fileRow).join('');
    if (!match(m.name, moduleBlurb(m)) && !inner) return '';
    return row('M' + m.id, 2, 'Use case', m.name, moduleBlurb(m), `${tag('Use case', m)}<span class="bd-count">${plural(m.files.length, 'file')}</span>${busy(R.mods.has(m.id), false)}<span class="bd-acts"><button data-module="${m.id}">Details</button><button data-bd-ask="mod:${m.id}">Ask AI</button></span>`, () => inner); };
  const areaRow = (a) => { const inner = a.modules.map((id) => G.modules[id]).filter(Boolean).map(modRow).join('');
    if (!match(a.name, areaBlurb(a)) && !inner) return '';
    return row('A' + a.id, 1, 'Goal', a.name, areaBlurb(a), `${tag('Goal', a)}<span class="bd-count">${plural(a.modules.length, 'use case')}, ${plural(a.files, 'file')}</span><span class="bd-acts"><button data-area-map="${a.id}">Map</button><button data-bd-ask="area:${a.id}">Ask AI</button></span>`, () => inner); };
  const nFn = Object.values(G.files).reduce((n, f) => n + uniqFns(f).length, 0);
  const explained = Object.values(G.files).reduce((n, f) => n + uniqFns(f).filter((fn) => fn.llm).length, 0);
  const now = [...R.now].find((id) => id.includes('#'));
  $('#breakdown').innerHTML = `<div class="page"><div class="page-h"><h1>Breakdown</h1><p>The whole project from its purpose down to every function. Each line says what it does and who wrote that.</p></div>
    <div class="bd-bar"><input id="bdSearch" placeholder="Filter by name or what it does" value="${esc(S.bdQuery || '')}" spellcheck="false"><button class="btn" data-bd-all="open">Expand all</button><button class="btn" data-bd-all="close">Collapse</button><span class="grow"></span>
      <span class="bd-stat">${explained} of ${nFn} functions explained by a model${running ? ` · ${now ? `Qwen is reading <b>${esc(now.split('#')[1])}</b>` : 'Qwen is working'}` : ''}</span></div>
    <div class="bd-legend"><span>${BD_KIND.map((k, i) => `<span class="bd-kind k${i}">${k}</span>`).join('<i>›</i>')}</span><span><span class="pill ai">AI</span> cloud model <span class="pill good">Qwen</span> local model <span class="pill">From the code</span> facts read from the code</span></div>
    <div class="bd-tree">${row('P', 0, 'Project', G.root, desc, `${tag('Project', null)}<span class="bd-count">${plural(areaList().length, 'goal')}, ${plural(G.stats.logic, 'file')}, ${plural(nFn, 'function')}</span>`, () => areaList().map(areaRow).join('') || '<div class="empty">Nothing matches.</div>')}</div></div>`;
  const s = $('#bdSearch'); if (S.bdFocus) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }

}
$('#breakdown').addEventListener('input', (e) => { if (e.target.id !== 'bdSearch') return; S.bdQuery = e.target.value; S.bdFocus = true; clearTimeout(S.bdT); S.bdT = setTimeout(() => { renderBreakdown(); S.bdFocus = false; }, 160); });
$('#breakdown').addEventListener('click', (e) => {
  const t = e.target.closest('[data-bd-tog]');
  if (t) { const k = t.dataset.bdTog; S.bdOpen.has(k) ? S.bdOpen.delete(k) : S.bdOpen.add(k); renderBreakdown(); return; }
  const all = e.target.closest('[data-bd-all]');
  if (all) { if (all.dataset.bdAll === 'open') { S.bdOpen = new Set(['P', ...areaList().map((a) => 'A' + a.id), ...S.G.modules.map((m) => 'M' + m.id), ...Object.keys(S.G.files).map((p) => 'F' + p)]); } else S.bdOpen = new Set(['P']); renderBreakdown(); return; }
  const rd = e.target.closest('[data-bd-read]'); if (rd) { focusLocal([...fileFnIds(rd.dataset.bdRead), 'conc:' + rd.dataset.bdRead]); rd.textContent = 'Asked'; return; }
  const ak = e.target.closest('[data-bd-ask]'); if (ak) { askWith(ak.dataset.bdAsk); return; }
  const nb = e.target.closest('[data-note-open]'); if (nb) { openNote(nb.dataset.noteOpen); return; }
  pageClick(e);
});
// Ask AI with one thing as the context: a function, a file, a use case, a goal.
function askWith(ref) {
  const i = ref.indexOf(':'), kind = ref.slice(0, i), key = ref.slice(i + 1);
  S.chatSel = null;
  if (kind === 'fn') { const k = key.indexOf('#'); S.chatCtx = { file: key.slice(0, k), fn: key.slice(k + 1) }; }
  else if (kind === 'file') S.chatCtx = { file: key, fn: null };
  else if (kind === 'mod') { const m = S.G.modules[+key]; S.chatCtx = { file: m.hub || m.files[0], fn: null, label: `${m.name} use case` }; }
  else if (kind === 'area') { const a = areaList().find((x) => x.id === +key); S.chatCtx = { file: S.G.modules[a.modules[0]]?.hub, fn: null, label: `${a.name} goal` }; }
  S.chatNoCtx = false;
  showInsp('ask'); setPanel(true); renderChatContext();
  const what = S.chatCtx.label || (S.chatCtx.fn ? `${S.chatCtx.fn} in ${base(S.chatCtx.file)}` : base(S.chatCtx.file));
  $('#chatInput').placeholder = `Ask about ${what}`;
  $('#chatInput').focus();
}

/* ---------- the chat's context: one file (or function), or the selected text ---------- */
function chatContext() {
  if (S.chatSel) return { sel: S.chatSel };
  if (S.chatNoCtx) return { focus: null };
  if (S.chatCtx) return { focus: { file: S.chatCtx.file, fn: S.chatCtx.fn }, label: S.chatCtx.label };
  const focus = S.modSel != null ? { file: S.G.modules[S.modSel].hub, fn: null } : S.sel ? { file: S.sel, fn: S.fnSel } : S.activeTab && S.G.files[S.activeTab] ? { file: S.activeTab, fn: null } : null;
  return { focus, label: S.modSel != null ? `${S.G.modules[S.modSel].name} use case` : null };
}
function renderChatContext() {
  const el = $('#chatFocus'); if (!el || !S.G) return;
  const c = chatContext();
  let chip = '';
  if (c.sel) chip = `<span class="ctx-chip sel" title="${esc(c.sel.text.slice(0, 400))}"><b>Selected text</b>${c.sel.where ? ` from ${esc(c.sel.where)}` : ''}<button data-ctx-x="sel" title="Remove">×</button></span>`;
  else if (c.focus?.file) chip = `<span class="ctx-chip"><b>${c.label ? esc(c.label) : c.focus.fn ? `${esc(c.focus.fn)}()` : 'File'}</b> ${c.label ? '' : esc(base(c.focus.file))}<button data-ctx-x="file" title="Ask without it">×</button></span>`;
  el.innerHTML = chip ? `<span class="ctx-l">Context</span>${chip}` : `<span class="ctx-l">Context: the whole project</span>${S.chatNoCtx && (S.sel || S.activeTab) ? '<button class="link-btn inline" data-ctx-x="back">Use the open file</button>' : ''}`;
}
$('#chatFocus').addEventListener('click', (e) => {
  const x = e.target.closest('[data-ctx-x]'); if (!x) return;
  if (x.dataset.ctxX === 'sel') S.chatSel = null;
  else if (x.dataset.ctxX === 'file') { S.chatCtx = null; S.chatNoCtx = true; }
  else { S.chatNoCtx = false; }
  $('#chatInput').placeholder = 'Ask about this codebase';
  renderChatContext();
});
// Picking something new makes it the context again.
const _select = select;
select = function (path, opts) { S.chatCtx = null; S.chatNoCtx = false; return _select(path, opts); };

/* ---------- select any text, then explain it, ask about it, or keep a note ---------- */
const selBox = $('#selAsk');
function currentSelection() {
  const s = getSelection(); if (!s || s.isCollapsed) return null;
  const text = s.toString().trim(); if (text.length < 3) return null;
  const node = s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement;
  if (!node || node.closest('input, textarea, #chatForm, #selAsk, #activity, .ls-filter')) return null;
  if (!node.closest('#main, #details, #chatLog')) return null;
  // Where it came from: lines of a file in the editor, else the page or panel it sits in.
  let where = '';
  const ln = (n) => n?.closest?.('.ln')?.dataset.line;
  if (node.closest('#codeBody') && S.activeTab && !S.activeTab.startsWith(':')) {
    const a = ln(node), b = ln(s.focusNode?.nodeType === 1 ? s.focusNode : s.focusNode?.parentElement);
    where = `${S.activeTab}${a ? `, lines ${Math.min(a, b || a)} to ${Math.max(a, b || a)}` : ''}`;
  } else if (node.closest('#details')) where = $('#details .d-title')?.textContent.trim() || 'the details panel';
  else if (node.closest('#chatLog')) where = 'an AI answer';
  else where = ({ overview: 'the guide', breakdown: 'the breakdown', lessons: 'a lesson', health: 'the health page', contribute: 'the contribute page' })[S.view] || '';
  return { text: text.slice(0, 4000), where, rect: s.getRangeAt(0).getBoundingClientRect() };
}
document.addEventListener('mouseup', (e) => {
  if (e.target.closest('#selAsk')) return;
  setTimeout(() => {
    const c = currentSelection();
    if (!c || !S.G) { selBox.classList.add('hidden'); return; }
    S.pendingSel = c;
    selBox.querySelector('[data-sel-act="explain"]').disabled = selBox.querySelector('[data-sel-act="ask"]').disabled = !S.status.ai;
    selBox.classList.remove('hidden');
    const r = c.rect, w = selBox.offsetWidth;
    selBox.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    selBox.style.top = (r.top > 60 ? r.top - 44 : r.bottom + 8) + 'px';
  }, 10);
});
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#selAsk')) selBox.classList.add('hidden'); });
selBox.addEventListener('click', (e) => {
  const b = e.target.closest('[data-sel-act]'); if (!b || !S.pendingSel) return;
  const c = S.pendingSel; selBox.classList.add('hidden');
  if (b.dataset.selAct === 'note') { addNote({ key: 'sel:' + Date.now(), title: c.where || 'Selected text', quote: c.text }); return; }
  S.chatSel = { text: c.text, where: c.where };
  showInsp('ask'); setPanel(true); renderChatContext();
  if (b.dataset.selAct === 'explain') { $('#chatInput').value = 'Explain this in simple words: what it does and why it is here.'; ask(); }
  else { $('#chatInput').placeholder = 'Ask about the selected text'; $('#chatInput').focus(); }
});

/* ---------- what the local model is doing ---------- */
S.localRecent = [];
const _apply = applyUpdates;
applyUpdates = function (list) {
  for (const u of list || []) if (u.text || (u.items && u.items.length)) S.localRecent.unshift(u);
  S.localRecent.length = Math.min(S.localRecent.length, 30);
  return _apply(list);
};
function toggleActivity() { S.activityOpen = !S.activityOpen; renderActivity(); }
const KIND_WORD = { fn: 'Function', file: 'File', mod: 'Use case', area: 'Goal', link: 'Link', mlink: 'Link between use cases', conc: 'Ideas' };
function nameOf(u) {
  if (u.kind === 'fn') return u.id.split('#')[1];
  if (u.kind === 'file' || u.kind === 'conc') return base(u.id);
  if (u.kind === 'mod') return S.G.modules[+u.id]?.name || u.id;
  if (u.kind === 'area') return areaList().find((a) => a.id === +u.id)?.name || u.id;
  if (u.kind === 'link') return u.id.split('>').map(base).join(' → ');
  if (u.kind === 'mlink') return u.id.split('>').map((x) => S.G.modules[+x]?.name || x).join(' → ');
  return u.id;
}
function renderActivity() {
  const el = $('#activity'); if (!el) return;
  el.classList.toggle('hidden', !S.activityOpen);
  if (!S.activityOpen || !S.G) return;
  const L = S.local || {};
  const now = (L.now || []).map((id) => (id.includes('#') ? `${id.split('#')[1]} in ${base(id.split('#')[0])}` : id.startsWith('conc:') ? `ideas in ${base(id.slice(5))}` : id.startsWith('link:') ? `why ${id.slice(5).split('>').map(base).join(' uses ')}` : id)).slice(0, 2);
  const pct = L.total ? Math.round(100 * L.done / L.total) : 0;
  el.innerHTML = `<div class="ac-h"><b>${esc(L.model || 'Local model')}</b><span class="muted">${esc([L.device, L.speed ? `${L.speed} tokens/s` : ''].filter(Boolean).join(' · '))}</span><button class="icon-btn sm" data-ac="close" title="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div class="ac-now">${now.length ? `<span class="spin"></span><span>Reading ${now.map(esc).join(', ')}</span>` : L.status === 'running' ? '<span class="muted">Waiting for something to read. Open a file and it reads that first.</span>' : `<span class="muted">${esc(L.status === 'done' ? 'Finished reading everything it was asked to.' : L.status || 'Not running')}</span>`}</div>
    ${L.total ? `<div class="progress" style="margin:8px 0 4px"><div class="pbar"><i style="width:${pct}%"></i></div><span>${L.done} of ${L.total} functions</span></div>` : ''}
    ${L.queued ? `<div class="muted" style="font-size:12px">${L.queued} more asked for</div>` : ''}
    ${S.activeTab && S.G.files[S.activeTab] ? `<button class="btn" data-ac="file" style="margin:8px 0 2px">Read ${esc(base(S.activeTab))} next</button>` : ''}
    <div class="ac-sub">Just written</div>
    <div class="ac-list">${S.localRecent.slice(0, 10).map((u) => `<div class="ac-item" ${u.kind === 'fn' ? `data-goto="${esc(u.id)}"` : u.kind === 'file' || u.kind === 'conc' ? `data-sel="${esc(u.id)}"` : ''}><span class="ac-k">${KIND_WORD[u.kind] || u.kind}</span><b>${esc(nameOf(u))}</b><span>${esc(u.text || (u.items || []).map((x) => S.G.concepts[x.id]?.name || x.id).join(', '))}</span></div>`).join('') || '<div class="muted" style="font-size:12.5px">Nothing yet.</div>'}</div>`;
}
$('#activity').addEventListener('click', (e) => {
  const a = e.target.closest('[data-ac]');
  if (a?.dataset.ac === 'close') { S.activityOpen = false; renderActivity(); return; }
  if (a?.dataset.ac === 'file') { focusLocal([...fileFnIds(S.activeTab), 'conc:' + S.activeTab]); a.textContent = 'Asked'; return; }
  linkClick(e);
});

/* ---------- notes and bookmarks, kept per repository in this browser ---------- */
const notesKey = () => `ca-notes:${repoKey()}`;
function notes() { if (!S._notes2) { try { S._notes2 = JSON.parse(localStorage.getItem(notesKey()) || '{}'); } catch { S._notes2 = {}; } } return S._notes2; }
function saveNotes() { try { localStorage.setItem(notesKey(), JSON.stringify(notes())); } catch {} pushProgress('notes'); }
const noteBtn = (key) => `<button data-note-open="${esc(key)}" class="${notes()[key] ? 'on' : ''}">${notes()[key] ? 'Note ✓' : 'Note'}</button>`;
function addNote(n) { notes()[n.key] = { ...n, text: n.text || '', at: new Date().toISOString() }; saveNotes(); openNote(n.key); }
// A note opens in the details panel: what it is about, the quote, a text box.
function openNote(key) {
  const N = notes();
  if (!N[key]) { const isFn = key.includes('#'); N[key] = { key, title: isFn ? key.split('#')[1] + '()' : key, text: '', at: new Date().toISOString() }; saveNotes(); }
  const n = N[key];
  S.sel = null; S.fnSel = null; S.modSel = null;
  showInsp('details'); setPanel(true);
  $('#details').innerHTML = `<div class="d-kicker">Your note</div><div class="d-title">${esc(n.title)}</div>
    ${n.quote ? `<div class="d-note" style="margin-top:10px;white-space:pre-wrap">${esc(n.quote)}</div>` : ''}
    <textarea class="note-box" id="noteText" placeholder="What did you learn, what is unclear, what to ask?">${esc(n.text)}</textarea>
    <div class="d-actions">${S.G.files[key.split('#')[0]] ? `<button class="btn" data-note-go="${esc(key)}">Go to it</button>` : ''}<button class="btn" data-note-del="${esc(key)}">Delete note</button><span class="muted" id="noteSaved" style="font-size:12px;align-self:center"></span></div>`;
  $('#noteText').focus();
}
$('#details').addEventListener('input', (e) => { if (e.target.id !== 'noteText') return; const k = Object.keys(notes()).find((x) => notes()[x].title === $('#details .d-title').textContent && $('#noteText')) || null; const key = S.noteOpen || k; if (!key) return; notes()[key].text = e.target.value; notes()[key].at = new Date().toISOString(); saveNotes(); $('#noteSaved').textContent = 'Saved'; });
const _openNote = openNote;
openNote = function (key) { S.noteOpen = key; return _openNote(key); };
$('#details').addEventListener('click', (e) => {
  const g = e.target.closest('[data-note-go]'); if (g) { const k = g.dataset.noteGo; e.stopPropagation(); if (k.includes('#')) gotoFn(k.split('#')[0], k.split('#')[1]); else openFile(k); return; }
  const d = e.target.closest('[data-note-del]'); if (d) { e.stopPropagation(); delete notes()[d.dataset.noteDel]; saveNotes(); S.noteOpen = null; renderDetails(); if (S.view === 'contribute') renderContribute(); return; }
  const o = e.target.closest('[data-note-open]'); if (o) { e.stopPropagation(); openNote(o.dataset.noteOpen); }
}, true);
// Files and functions get a Note button in their details.
for (const name of ['renderFileDetails', 'renderFnDetails']) {
  const orig = window[name];
  window[name] = function (f, fn) {
    orig(f, fn); S.noteOpen = null;
    const key = fn ? `${f.path}#${fn.name}` : f.path;
    $('#details .d-actions')?.insertAdjacentHTML('beforeend', `<button class="btn ${notes()[key] ? 'on' : ''}" data-note-open="${esc(key)}">${notes()[key] ? 'Your note' : 'Add a note'}</button>`);
  };
}
renderFileDetails = window.renderFileDetails; renderFnDetails = window.renderFnDetails;

/* ---------- contribute: a first contribution checklist and your notes ---------- */
const checkKey = () => `ca-check:${repoKey()}`;
function checks() { try { return new Set(JSON.parse(localStorage.getItem(checkKey()) || '[]')); } catch { return new Set(); } }
function contribSteps() {
  const G = S.G, st = G.setup?.steps || [];
  const cmd = (label) => st.find((x) => x.label === label)?.cmd;
  const gh = S.gh?.meta;
  return [
    { id: 'read', title: 'Read the guide and the parts you will touch', sub: 'The Guide and Breakdown pages, then the files themselves.', go: 'overview' },
    gh || S.status.github ? { id: 'fork', title: 'Fork the repository and clone your fork', sub: 'On GitHub, press Fork, then clone it to your computer.' } : null,
    cmd('Install') ? { id: 'install', title: 'Install the dependencies', code: cmd('Install') } : null,
    cmd('Run') || cmd('Start') ? { id: 'run', title: 'Run it once before changing anything', code: cmd('Run') || cmd('Start') } : null,
    cmd('Test') ? { id: 'test', title: 'Run the tests and see them pass', code: cmd('Test') } : null,
    { id: 'issue', title: 'Pick something small', sub: 'A good first issue, or one of the good first files below.' },
    { id: 'branch', title: 'Make a branch for your change', code: 'git checkout -b my-first-change' },
    { id: 'change', title: 'Make the change, then check what it affects', sub: 'The Your change tab lists the files it affects and the tests to run.' },
    { id: 'commit', title: 'Commit with a clear message', code: 'git commit -am "Short summary of the change"' },
    { id: 'pr', title: 'Open a pull request', sub: G.setup?.contributing ? 'Follow the contributing guide.' : 'Explain what changed and why, and how you tested it.', doc: G.setup?.contributing },
  ].filter(Boolean);
}
const _renderContribute = renderContribute;
renderContribute = function () {
  _renderContribute();
  const done = checks(), steps = contribSteps();
  const N = Object.values(notes()).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  $('#contribTop').insertAdjacentHTML('afterbegin', `<p class="ck-count">${steps.filter((s) => done.has(s.id)).length} of ${steps.length} steps done</p>
    <div class="card checklist">${steps.map((s, i) => `<label class="ck ${done.has(s.id) ? 'on' : ''}"><input type="checkbox" data-ck="${s.id}" ${done.has(s.id) ? 'checked' : ''}><span class="ck-n">${i + 1}</span><span class="ck-b"><b>${esc(s.title)}</b>${s.sub ? `<span>${esc(s.sub)}</span>` : ''}${s.code ? `<code>${esc(s.code)}</code>` : ''}${s.doc ? `<button class="link-btn inline" data-doc="${esc(s.doc)}">Contributing guide</button>` : ''}</span></label>`).join('')}</div>
    <h2 class="sec-h">Your notes</h2>
    <div class="card">${N.length ? N.map((n) => `<div class="row" data-note-open="${esc(n.key)}"><span class="r-dot" style="background:var(--accent)"></span><div class="r-main"><div class="r-title">${esc(n.title)}</div><div class="r-sub">${esc(n.text || n.quote || 'Empty note')}</div></div><span class="r-num">${esc(ago(n.at))}</span></div>`).join('') : '<div class="empty">Select any text and choose "Add a note", or use Add a note on a file or function.</div>'}</div>
    <h2 class="sec-h">Places to start</h2>`);
};
$('#contribute').addEventListener('change', (e) => {
  const c = e.target.closest('[data-ck]'); if (!c) return;
  const d = checks(); c.checked ? d.add(c.dataset.ck) : d.delete(c.dataset.ck);
  try { localStorage.setItem(checkKey(), JSON.stringify([...d])); } catch {}
  pushProgress('checks');
  renderContribute();
});
$('#contribute').addEventListener('click', (e) => { const n = e.target.closest('[data-note-open]'); if (n) { e.stopPropagation(); openNote(n.dataset.noteOpen); } }, true);
