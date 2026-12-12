/* Stack: what the project is built with and how it is set up, found from its own files.
   Libraries (manifests joined with imports), the settings it reads, the ways into the program,
   its project files, and its own vocabulary. Plus: ideas the catalog's words suggest ("possibly
   used") in Lessons, and per file the libraries, settings and files that change with it. */

const STACK_TABS = [['libs', 'Libraries'], ['settings', 'Settings'], ['ways', 'Ways in'], ['files', 'Project files'], ['words', 'Words']];
const LIB_STATUS = {
  undeclared: ['Not in any manifest', 'bad', 'Imported in the code but no manifest lists it. A fresh install fails here.'],
  unused: ['Not imported', '', 'Listed in a manifest but no code imports it. A tool, a plugin, types, or left over.'],
  elsewhere: ['Used outside imports', '', ''],
};
const KIND_TAG = { secret: ['secret', 'bad'], address: ['address', ''], port: ['port', ''], logging: ['logging', ''], mode: ['mode', ''], path: ['path', ''], limit: ['limit', ''], system: ['system', ''], option: ['option', ''] };

function stackCounts() {
  const G = S.G, d = G.deps || { libs: [] };
  const libs = d.libs.filter((l) => !l.std), std = d.libs.filter((l) => l.std);
  return { libs, std, settings: (G.settings || []).filter((s) => s.kind !== 'system'), system: (G.settings || []).filter((s) => s.kind === 'system'), ways: G.ways || [], files: G.projectFiles || [], words: G.glossary || [] };
}
const libWhat = (l) => (l.what ? [l.what, l.whatFrom === 'package' ? 'From its package' : 'From the catalog'] : l.ai?.what ? [l.ai.what, 'AI'] : l.llm ? [l.llm, 'Qwen'] : ['', '']);
const ecoIcon = (l) => `<span class="ls-ic" style="--lc:${css(l.std ? '--text3' : l.status === 'undeclared' ? '--bad' : '--accent')}">${esc(String(l.name).replace(/^@/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 2))}</span>`;

function renderStack() {
  if (!S.G) return;
  const el = $('#stack'); if (!el) return;
  const c = stackCounts(), tab = S.stackTab || 'libs';
  const n = { libs: c.libs.length, settings: c.settings.length, ways: c.ways.length, files: c.files.length, words: c.words.length };
  const L = S.local || {};
  const qwenLibs = (L.now || []).some((id) => id.startsWith('lib:'));
  const head = `<div class="page-h"><h1>Stack</h1><p>What this project is built with and how it is set up, read from its own files.</p></div>
    <div class="stk-stats">${STACK_TABS.map(([k, t]) => `<button class="stk-stat ${tab === k ? 'on' : ''}" data-stk="${k}"><b>${n[k]}</b><span>${t}</span></button>`).join('')}</div>`;
  let body = '';
  if (tab === 'libs') body = stackLibs(c, qwenLibs);
  if (tab === 'settings') body = stackSettings(c);
  if (tab === 'ways') body = stackWays(c);
  if (tab === 'files') body = stackFiles(c);
  if (tab === 'words') body = stackWords(c);
  el.innerHTML = `<div class="page">${head}${body}</div>`;
  fillCosts();
  if (tab === 'libs') focusLocal(c.libs.filter((l) => !libWhat(l)[0] && l.fileCount).slice(0, 12).map((l) => 'lib:' + l.id));
}

function stackLibs(c, qwenLibs) {
  const f = S.stackLibFilter || 'all';
  const attention = c.libs.filter((l) => l.status === 'undeclared' || l.status === 'unused');
  const sets = { all: c.libs, runtime: c.libs.filter((l) => !l.dev), dev: c.libs.filter((l) => l.dev), attention, std: c.std };
  const list = sets[f] || c.libs;
  const ecos = [...new Set(list.map((l) => l.eco))];
  const names = S.G.deps?.ecosystems || {};
  const chip = (k, t) => (sets[k].length || k === 'all' ? `<button data-slf="${k}" class="${f === k ? 'on' : ''}">${t} <i>${sets[k].length}</i></button>` : '');
  const missing = c.libs.filter((l) => !libWhat(l)[0]).length;
  const acts = `<div class="stk-acts">${S.status.ai ? `<button class="btn ai" data-stk-act="describe" ${S.libBusy ? 'disabled' : ''}>${S.libBusy ? '<span class="spin"></span>Reading the libraries' : `Explain with AI${costTag('libs')}`}</button>` : ''}
    ${qwenLibs ? '<span class="d-wait"><span class="spin"></span>Qwen is describing libraries the catalog does not know</span>' : missing ? `<span class="muted">${plural(missing, 'library')} without a description yet</span>` : ''}
    ${S.libMsg ? `<span class="setup-msg ${S.libMsg.bad ? 'bad' : 'good'}">${esc(S.libMsg.text)}</span>` : ''}</div>`;
  const manifests = (S.G.deps?.manifests || []).filter((m) => m.count);
  const row = (l) => {
    const [what, from] = libWhat(l), st = LIB_STATUS[l.status], open = S.libOpen === l.id;
    return `<div class="stk-lib ${open ? 'open' : ''}"><div class="stk-row" data-lib="${esc(l.id)}">${ecoIcon(l)}<div class="r-main"><div class="r-title">${esc(l.name)}${l.version ? `<span class="ver">${esc(l.version)}</span>` : ''}${l.dev ? '<span class="pill">dev</span>' : ''}${st ? `<span class="pill ${st[1]}">${st[0]}</span>` : ''}</div>
      <div class="r-sub">${what ? esc(what) : '<span class="muted">No description yet</span>'}${from && from !== 'From the catalog' ? ` <span class="src-tag ${from === 'AI' ? 'ai' : from === 'Qwen' ? 'local' : ''}">${from}</span>` : ''}</div></div>
      <span class="r-num" title="files that import it">${l.fileCount || ''}</span></div>${open ? libDetail(l) : ''}</div>`;
  };
  return `${acts}<div class="ls-filter">${chip('all', 'All')}${chip('runtime', 'Runtime')}${chip('dev', 'Development')}${chip('attention', 'Needs a look')}${chip('std', 'Built in')}</div>
    ${manifests.length ? `<div class="stk-man">Declared in ${manifests.map((m) => `<button class="lnk" data-open="${esc(m.path)}">${esc(m.path)}</button>`).join(', ')}</div>` : '<div class="stk-man">No manifest found. Libraries come from the imports alone.</div>'}
    ${list.length ? ecos.map((e) => `${ecos.length > 1 ? `<div class="learn-h"><span>${esc(names[e] || e)}</span><span>${list.filter((l) => l.eco === e).length}</span></div>` : ''}${list.filter((l) => l.eco === e).map(row).join('')}`).join('') : '<div class="empty">Nothing here.</div>'}`;
}
function libDetail(l) {
  const ideas = [...new Set([...(l.concepts || []), ...(l.aiConcepts || [])])].filter((id) => S.G.concepts?.[id]);
  const st = LIB_STATUS[l.status];
  return `<div class="stk-detail">
    ${l.ai?.usedFor ? `<div class="cc-ai"><b>Here:</b> ${esc(l.ai.usedFor)}</div>` : ''}
    ${st?.[2] ? `<p class="muted">${esc(st[2])}</p>` : ''}
    ${l.elsewhere ? `<p class="muted">Not imported in code, but named in ${esc(l.elsewhere.how)}: <button class="lnk" data-open="${esc(l.elsewhere.file)}" ${l.elsewhere.line ? `data-line="${l.elsewhere.line}"` : ''}>${esc(l.elsewhere.file)}${l.elsewhere.line ? ':' + l.elsewhere.line : ''}</button></p>` : ''}
    ${l.names.length ? (() => { const g = l.ai?.names || {}, glossed = l.names.filter((x) => g[x]), rest = l.names.filter((x) => !g[x]);
      return `<div class="d-sec">What the code takes from it</div>${glossed.length ? `<div class="stk-gloss">${glossed.map((x) => `<code>${esc(x)}</code><span>${esc(g[x])}</span>`).join('')}</div>` : ''}${rest.length ? `<div class="terms">${rest.map((x) => `<code class="term">${esc(x)}</code>`).join('')}</div>` : ''}`; })() : ''}
    ${ideas.length ? `<div class="d-sec">Ideas to know</div><div class="concepts">${ideas.map((id) => `<button class="concept" data-concept-open="${esc(id)}">${esc(S.G.concepts[id].name)}</button>`).join('')}</div>` : ''}
    ${l.uses.length ? `<div class="d-sec">Where it is imported <span>${l.fileCount}</span></div><div class="d-list">${l.uses.map((u) => `<div class="d-link" data-open="${esc(u.file)}" data-line="${u.line}"><span class="t">${esc(u.file)}</span><span class="m">line ${u.line}</span></div>`).join('')}${l.fileCount > l.uses.length ? `<div class="muted" style="padding:4px 8px;font-size:12px">and ${l.fileCount - l.uses.length} more</div>` : ''}</div>` : ''}
    <div class="stk-links">${l.manifests.map((m) => `<button class="lnk" data-open="${esc(m)}">${esc(m)}</button>`).join('')}${l.docs ? `<a href="${esc(l.docs)}" target="_blank" rel="noopener">Docs</a>` : ''}${l.registry && l.registry !== l.docs ? `<a href="${esc(l.registry)}" target="_blank" rel="noopener">Package page</a>` : ''}${l.installed ? `<span class="muted">installed ${esc(l.installed)}</span>` : ''}
      ${S.status.ai ? `<button class="btn ai sm" data-stk-ask="${esc(l.id)}">Ask AI how it is used</button>` : ''}${l.lib ? `<button class="btn sm" data-lib-lesson="${esc(l.lib)}">Lesson</button>` : ''}</div></div>`;
}

function stackSettings(c) {
  const tree = S.G.tree || [];
  const example = tree.find((p) => /(^|\/)(\.env\.(example|sample|template)|example\.env)$/i.test(p) && !p.includes('/'));
  const undocumented = c.settings.filter((s) => !s.documented);
  const row = (s) => `<div class="stk-set"><div class="ss-h"><code>${esc(s.name)}</code><span class="pill ${KIND_TAG[s.kind]?.[1] || ''}">${esc(KIND_TAG[s.kind]?.[0] || s.kind)}</span>
      ${s.documented ? `<button class="lnk ok" data-open="${esc(s.documented.file)}" data-line="${s.documented.line}">in ${esc(base(s.documented.file))}</button>` : '<span class="pill warn" title="No example file or doc mentions it">undocumented</span>'}
      ${s.example ? `<span class="ss-ex">e.g. <code>${esc(s.example)}</code></span>` : ''}</div>
    <div class="ss-uses">${s.uses.map((u) => `<button class="lnk" data-open="${esc(u.file)}" data-line="${u.line}">${esc(base(u.file))}:${u.line}</button>`).join('')}</div></div>`;
  if (!c.settings.length && !c.system.length) return '<div class="empty-view"><b>No settings read</b><span>The code reads no environment variables.</span></div>';
  return `${example ? `<div class="card cmd-card"><div class="cmd-row"><span class="cmd-l">Start</span><code>cp ${esc(example)} .env</code><button class="copy" data-copy="cp ${esc(example)} .env">Copy</button></div></div>` : ''}
    ${undocumented.length ? `<p class="stk-note">${plural(undocumented.length, 'setting')} no example file or doc mentions. Ask the maintainers or read where it is used.</p>` : ''}
    <div class="stk-sets">${c.settings.map(row).join('')}</div>
    ${c.system.length ? `<details class="ls-behind"><summary>From the system (${c.system.length})</summary><div class="stk-sets">${c.system.map(row).join('')}</div></details>` : ''}`;
}

function stackWays(c) {
  if (!c.ways.length) return '<div class="empty-view"><b>No routes or commands found</b><span>No web routes, command line commands or installed binaries were found.</span></div>';
  const groups = [['route', 'Web routes'], ['command', 'Commands'], ['option', 'Command line options'], ['bin', 'Installed commands']];
  const line = (w) => `<div class="d-link way" ${w.fn && S.G.files[w.file]?.functions.some((f) => f.name === w.fn) ? `data-goto="${esc(w.file + '#' + w.fn)}"` : `data-open="${esc(w.file)}" data-line="${w.line}"`}>
    ${w.kind === 'route' ? `<span class="mth m-${esc((w.method || 'ANY').toLowerCase())}">${esc(w.method || 'ANY')}</span><code class="t">${esc(w.path || '/')}</code>` : `<code class="t">${esc(w.name)}</code>`}
    <span class="m">${w.fn ? `${esc(w.fn)} · ` : ''}${esc(base(w.file))}:${w.line}</span></div>`;
  return `${groups.map(([k, t]) => { const xs = c.ways.filter((w) => w.kind === k); return xs.length ? `<h2 class="sec-h">${t} <span class="muted">${xs.length}</span></h2><div class="card d-list">${xs.map(line).join('')}</div>` : ''; }).join('')}
    ${S.status.ai ? `<div class="stk-acts"><button class="btn ai" data-stk-act="ways-ask">Ask AI to walk through one request</button></div>` : ''}`;
}

function stackFiles(c) {
  if (!c.files.length) return '<div class="empty-view"><b>No project files</b><span>No known config or tooling files.</span></div>';
  return `<div class="card d-list">${c.files.map((f) => `<div class="d-link" data-open="${esc(f.file)}"><span class="t mono">${esc(f.file)}</span><span class="m wrap">${esc(f.what)}</span></div>`).join('')}</div>`;
}

function stackWords(c) {
  if (!c.words.length) return '<div class="empty-view"><b>No shared words</b><span>No names repeat across files.</span></div>';
  const sel = S.wordSel && c.words.find((w) => w.word === S.wordSel);
  const exp = S.wordDefs || {};
  return `<p class="stk-note">The project's own vocabulary: words its names share across files. Know these and the code reads faster.</p>
    ${S.status.ai ? `<div class="stk-acts"><button class="btn ai" data-stk-act="words-ask">Explain these words with AI</button></div>` : ''}
    <div class="words">${c.words.map((w) => `<button class="word ${sel === w ? 'on' : ''}" data-word="${esc(w.word)}">${esc(w.word)}<i>${w.fileCount}</i></button>`).join('')}</div>
    ${sel ? `<div class="card word-card"><div class="cc-h"><b>${esc(sel.word)}</b><span class="muted">in ${plural(sel.fileCount, 'file')}</span></div>
      ${exp[sel.word] ? `<p>${esc(exp[sel.word])}</p>` : ''}
      ${sel.defined ? `<p>Defined by ${sel.defined.fn ? `<button class="lnk" data-goto="${esc(sel.defined.file + '#' + sel.defined.fn)}">${esc(sel.defined.fn)}</button> in ` : ''}<button class="lnk" data-sel="${esc(sel.defined.file)}">${esc(sel.defined.file)}</button></p>` : ''}
      <div class="d-sec">Names using it</div><div class="terms">${sel.forms.map((x) => `<code class="term">${esc(x)}</code>`).join('')}</div>
      <div class="d-sec">Files</div><div class="d-list">${sel.files.map((p) => `<div class="d-link" data-sel="${esc(p)}"><span class="t">${esc(p)}</span></div>`).join('')}</div></div>` : ''}`;
}

$('#stack').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-stk]'); if (t) { S.stackTab = t.dataset.stk; renderStack(); return; }
  const f = e.target.closest('[data-slf]'); if (f) { S.stackLibFilter = f.dataset.slf; renderStack(); return; }
  const r = e.target.closest('[data-lib]'); if (r) { S.libOpen = S.libOpen === r.dataset.lib ? null : r.dataset.lib; renderStack(); return; }
  const w = e.target.closest('[data-word]'); if (w) { S.wordSel = S.wordSel === w.dataset.word ? null : w.dataset.word; renderStack(); return; }
  const ll = e.target.closest('[data-lib-lesson]'); if (ll) { S.lessonSel = 'lib:' + ll.dataset.libLesson; go('lessons'); return; }
  const q = e.target.closest('[data-stk-ask]');
  if (q) { const l = S.G.deps.libs.find((x) => x.id === q.dataset.stkAsk); askAbout(`How does this repository use the library ${l.name}? It imports ${l.names.slice(0, 8).join(', ') || 'it'} in ${l.files.slice(0, 5).join(', ') || 'no file directly'}. What should a newcomer know to change that code?`); return; }
  const a = e.target.closest('[data-stk-act]');
  if (a) {
    const act = a.dataset.stkAct;
    if (act === 'describe') describeLibs();
    if (act === 'ways-ask') { const r0 = (S.G.ways || []).find((x) => x.kind === 'route') || S.G.ways[0]; askAbout(`Walk me through what happens when ${r0.kind === 'route' ? `a ${r0.method} request to ${r0.path} arrives` : `someone runs the ${r0.name} command`}: which functions run, in order, and which files they live in.`); }
    if (act === 'words-ask') { const ws = (S.G.glossary || []).slice(0, 25).map((x) => `${x.word} (${x.forms.slice(0, 3).join(', ')})`); askAbout(`Explain the vocabulary of this repository in a short glossary, one line per word, in the meaning this code gives it: ${ws.join('; ')}.`); }
    return;
  }
  if (pageClick(e)) return;
  linkClick(e);
});

async function describeLibs() {
  S.libBusy = true; S.libMsg = null; renderStack();
  const r = await postJson('/api/deps/describe', {}).catch(() => ({ error: 'Could not reach the server.' }));
  S.libBusy = false; S.costs.delete('libs|');
  if (r.error) S.libMsg = { bad: true, text: r.error };
  else {
    for (const [id, v] of Object.entries(r.libs || {})) { const l = S.G.deps.libs.find((x) => x.id === id); if (l) { l.ai = v.ai; l.aiConcepts = v.aiConcepts; } }
    for (const [id, c] of Object.entries(r.entries || {})) S.G.concepts[id] = { ...(S.G.concepts[id] || {}), ...c };
    S.libMsg = { text: `${r.cached ? 'Loaded saved notes' : 'Explained'} for ${plural(Object.keys(r.libs || {}).length, 'library')}${Object.keys(r.entries || {}).length ? `, ${plural(Object.keys(r.entries).length, 'idea')} added to Lessons` : ''}.` };
    renderNav();
  }
  renderStack();
}

/* ---------- live updates from the local model: concept checks and library notes ---------- */
const _applyStack = applyUpdates;
applyUpdates = function (list) {
  let libs = false;
  for (const u of list) {
    if (u.kind === 'check') {
      const pe = (S.G.possible || []).find((x) => x.id === u.id);
      if (pe) pe.checked = u.ok ? { ok: true, file: u.file, line: u.line } : { ok: false };
      for (const [id, c] of Object.entries(u.entries || {})) S.G.concepts[id] = { ...(S.G.concepts[id] || {}), ...c };
      S.conceptsChanged = true;
    }
    if (u.kind === 'lib') { const l = (S.G.deps?.libs || []).find((x) => x.id === u.id); if (l) { l.llm = u.text || null; libs = true; } }
  }
  _applyStack(list);
  if (libs && S.view === 'stack') { clearTimeout(S.stackTimer); S.stackTimer = setTimeout(renderStack, 400); }
};
if (typeof KIND_WORD === 'object') Object.assign(KIND_WORD, { check: 'Checked idea', lib: 'Library' });

/* ---------- Lessons: ideas the code's words suggest, with the lines behind them ---------- */
const _renderLearnStack = renderLearn;
renderLearn = function () {
  _renderLearnStack();
  const f = S.lessonFilter || 'all';
  const poss = (S.G.possible || []).filter((p) => !p.checked?.ok && !S.G.concepts?.[p.id]?.fileCount);
  if (!poss.length || !(f === 'all' || f === 'possible')) return;
  const open = poss.filter((p) => !p.checked), no = poss.filter((p) => p.checked && !p.checked.ok);
  const now = (S.local?.now || []).filter((id) => id.startsWith('check:')).map((id) => id.slice(6));
  const row = (p) => `<div class="ls-row ${S.lessonSel === 'poss:' + p.id ? 'on' : ''}" data-lesson="poss:${esc(p.id)}"><span class="ls-ic" style="--lc:${css('--text3')}">?</span><div class="r-main"><div class="r-title">${esc(p.name)}${now.includes(p.id) ? '<span class="pill good"><span class="spin"></span>Qwen checking</span>' : ''}</div><div class="r-sub">${esc(p.what)}</div></div><span class="r-num" title="files">${p.files.length}</span></div>`;
  const html = `${open.length ? `<div class="learn-h"><span>Possibly used</span><span>${open.length}</span></div>${open.slice(0, 8).map(row).join('')}${open.length > 8 ? `<details class="ls-behind"><summary>${open.length - 8} more possibly used</summary>${open.slice(8).map(row).join('')}</details>` : ''}` : ''}
    ${no.length ? `<details class="ls-behind"><summary>Qwen did not name these (${no.length})</summary>${no.map(row).join('')}</details>` : ''}`;
  const behind = $('#learnList .ls-behind:last-of-type');
  if (behind && /How CodeArch/.test(behind.textContent)) behind.insertAdjacentHTML('beforebegin', html); else $('#learnList').insertAdjacentHTML('beforeend', html);
};
const _renderLessonStack = renderLesson;
renderLesson = function () {
  if (!S.lessonSel?.startsWith('poss:')) return _renderLessonStack();
  const id = S.lessonSel.slice(5), p = (S.G.possible || []).find((x) => x.id === id);
  const el = $('#lesson'); if (!p) { el.innerHTML = ''; return; }
  const verdict = p.checked ? (p.checked.ok ? 'Qwen confirmed it.' : 'Qwen read the functions holding these words and did not name this idea.') : (S.local?.now || []).includes('check:' + id) ? 'Qwen is checking these lines now.' : 'Not checked yet.';
  el.innerHTML = `<div class="lesson"><div class="concept-card big"><div class="cc-h"><b>${esc(p.name)}</b><span class="muted">${esc(p.area || '')}</span></div><p>${esc(p.what)}</p>
    <div class="cc-links"><a href="https://www.youtube.com/results?search_query=${encodeURIComponent(p.name + ' explained')}" target="_blank" rel="noopener">Videos</a><a href="https://www.google.com/search?q=${encodeURIComponent(p.name)}" target="_blank" rel="noopener">Search</a></div></div>
    <div class="d-sec">Why it might be used</div><p class="muted" style="margin:0 0 8px">Words in these lines match it. ${esc(verdict)}</p><div id="possEvidence"><div class="muted">Reading the lines</div></div>
    <div class="lesson-acts">${!p.checked && S.local && ['running', 'done', 'checking'].includes(S.local.status) ? `<button class="btn" data-poss-check="${esc(id)}">Check with Qwen</button>` : ''}${S.status.ai ? `<button class="btn ai" data-poss-ask="${esc(id)}">Ask AI if it is used</button>` : ''}</div></div>`;
  fetch('/api/concepts/evidence?id=' + encodeURIComponent(id)).then((r) => r.json()).then((d) => {
    const box = $('#possEvidence'); if (!box || S.lessonSel !== 'poss:' + id) return;
    S.possEvidence = d.files || [];
    box.innerHTML = (d.files || []).map((f) => `<div class="ev"><button class="lnk" data-open="${esc(f.file)}" data-line="${f.lines[0]?.n || 1}">${esc(f.file)}</button><pre class="ev-code">${f.lines.map((l) => `<span data-open="${esc(f.file)}" data-line="${l.n}"><i>${l.n}</i>${esc(l.text)}</span>`).join('\n')}</pre></div>`).join('') || '<div class="muted">No lines to show.</div>';
  }).catch(() => {});
};
$('#lesson').addEventListener('click', (e) => {
  const c = e.target.closest('[data-poss-check]'); if (c) { focusLocal(['check:' + c.dataset.possCheck]); c.textContent = 'Asked'; c.disabled = true; return; }
  const a = e.target.closest('[data-poss-ask]');
  if (a) {
    const p = S.G.possible.find((x) => x.id === a.dataset.possAsk);
    const ev = (S.possEvidence || []).map((f) => `${f.file}:\n${f.lines.map((l) => `${l.n}: ${l.text}`).join('\n')}`).join('\n\n');
    askAbout(`Does this repository really use ${p.name}? These lines made a keyword search suggest it:\n\n${ev}\n\nAnswer yes or no first, then explain where and how, or why not.`);
  }
}, true);

/* ---------- file details: libraries, settings, files that change with it ---------- */
const _fileDetailsStack = renderFileDetails;
renderFileDetails = function (f) {
  _fileDetailsStack(f);
  const extra = [];
  if (f.together?.length) extra.push(`<div class="d-sec">Usually changes with <span>${f.together.length}</span></div><div class="d-list">${f.together.map((t) => `<div class="d-link" data-sel="${esc(t.file)}"><span class="t">${esc(t.file)}</span><span class="m">${t.n} of ${t.of} commits${f.deps.includes(t.file) || S.G.files[t.file]?.deps?.includes(f.path) ? '' : ' · no import'}</span></div>`).join('')}</div>`);
  if (f.env?.length) extra.push(`<div class="d-sec">Settings it reads</div><div class="d-list">${[...new Map(f.env.map((e) => [e.name, e])).values()].map((e) => `<div class="d-link" data-open="${esc(f.path)}" data-line="${e.line}"><code class="t">${esc(e.name)}</code><span class="m">line ${e.line}</span></div>`).join('')}</div>`);
  const ways = (S.G.ways || []).filter((w) => w.file === f.path && w.kind !== 'bin');
  if (ways.length) extra.push(`<div class="d-sec">Ways in <span>${ways.length}</span></div><div class="d-list">${ways.slice(0, 20).map((w) => `<div class="d-link way" data-open="${esc(f.path)}" data-line="${w.line}">${w.kind === 'route' ? `<span class="mth m-${esc((w.method || 'any').toLowerCase())}">${esc(w.method || 'ANY')}</span><code class="t">${esc(w.path)}</code>` : `<code class="t">${esc(w.name)}</code>`}<span class="m">line ${w.line}</span></div>`).join('')}</div>`);
  if (!extra.length) return;
  const hist = $('#details .d-sec:last-of-type');
  const at = [...$$('#details .d-sec')].find((x) => /Recent changes/.test(x.textContent));
  if (at) at.insertAdjacentHTML('beforebegin', extra.join('')); else if (hist) $('#details').insertAdjacentHTML('beforeend', extra.join(''));
  else $('#details').insertAdjacentHTML('beforeend', extra.join(''));
};
$('#details').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stack-lib]'); if (!b) return;
  S.stackTab = 'libs'; S.libOpen = b.dataset.stackLib; S.stackLibFilter = 'all'; go('stack');
  setTimeout(() => $('#stack .stk-lib.open')?.scrollIntoView({ block: 'center' }), 30);
});

/* ---------- nav count ---------- */
const _renderNavStack = renderNav;
renderNav = function () {
  _renderNavStack();
  const n = (S.G?.deps?.libs || []).filter((l) => !l.std).length, bad = (S.G?.deps?.libs || []).filter((l) => l.status === 'undeclared').length;
  const el = $('#navStack'); if (el) { el.textContent = n || ''; el.className = bad ? 'bad' : ''; el.title = bad ? `${plural(bad, 'library')} no manifest lists` : ''; }
};
if (S.G) renderNav();

// Every details view shows what its AI buttons cost.
{ const rd = renderDetails; renderDetails = function (...a) { const r = rd.apply(this, a); fillCosts(); return r; }; }
