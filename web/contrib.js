/* CodeArch: the function map's tools (find, trace a call path, scope), what a change to a function
   reaches, a file's history and TODOs, the house style, reading an error, and drafting a pull request.
   Loaded after app.js and explore.js and uses their helpers. */

/* ---------- function map ---------- */
$('#simpleBtn').addEventListener('click', () => { S.fnSimple = !S.fnSimple; renderGraph(); });
$('#fnScope').addEventListener('change', (e) => { S.fnScope = e.target.value === '' ? null : +e.target.value; S.fnPath = null; renderGraph(); });
// Open the function map on one function, its call chain lit up.
function showOnFnMap(p, fn) {
  S.mode = 'allfns'; S.fnPath = null;
  if (S.fnScope != null && S.G.files[p]?.module !== S.fnScope) S.fnScope = null;
  go('map'); renderGraph(); select(p, { fn });
  const n = S.cy?.getElementById(`${p}#${fn}`);
  if (n?.length) S.cy.animate({ center: { eles: n }, zoom: Math.max(S.cy.zoom(), 1) }, { duration: 300 });
}
// Calls from one function to another: shortest chain of calls, either direction.
function callPath(from, to) {
  const out = new Map();
  for (const e of S.G.fnEdges) if (e.from !== e.to) (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e.to);
  const bfs = (a, b) => {
    const prev = new Map([[a, null]]), q = [a];
    for (let i = 0; i < q.length; i++) { const x = q[i]; if (x === b) break; for (const y of out.get(x) || []) if (!prev.has(y)) { prev.set(y, x); q.push(y); } }
    if (!prev.has(b)) return null;
    const path = []; for (let x = b; x; x = prev.get(x)) path.unshift(x); return path;
  };
  return bfs(from, to) || bfs(to, from);
}
function tracePath(from, to) {
  const path = callPath(from, to);
  S.fnPath = path;
  if (S.mode !== 'allfns') { S.mode = 'allfns'; go('map'); renderGraph(); } else highlightGraph();
  showInsp('details'); setPanel(true);
  const nm = (id) => id.split('#')[1];
  $('#details').innerHTML = `<div class="d-kicker">Call path</div><div class="d-title"><span class="mono">${esc(nm(from))}</span> <span class="muted">and</span> <span class="mono">${esc(nm(to))}</span></div>
    ${path ? `<div class="d-sub">${path[0] === from ? '' : 'The other way round: '}${plural(path.length - 1, 'call')} lead from one to the other. Green on the map.</div>
      <ol class="order">${path.map((id, i) => { const f = fnById(id); return `<li data-goto="${esc(id)}"><span class="n" style="border-color:${css('--good')}">${i + 1}</span><span class="o-b"><span class="mono">${esc(nm(id))}</span><span class="muted"> ${esc(base(id.split('#')[0]))}</span><span class="o-s">${esc(firstSent(sumOf(f)))}</span></span></li>`; }).join('')}</ol>`
      : '<div class="d-sub">Neither one reaches the other through calls this analysis can see. They may connect through events, callbacks or data instead.</div>'}
    <div class="d-actions"><button class="btn" data-act="clear-path">Clear the path</button>${S.status.ai && path ? '<button class="btn ai" data-act="ask-path">Ask AI to walk through it</button>' : ''}</div>`;
  S.pathAsk = path;
}
$('#details').addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  if (a.dataset.act === 'clear-path') { S.fnPath = null; highlightGraph(); renderDetails(); e.stopPropagation(); }
  if (a.dataset.act === 'ask-path' && S.pathAsk) { e.stopPropagation(); askAbout(`Walk me through this chain of calls, step by step, and what data passes along it: ${S.pathAsk.map((id) => `${id.split('#')[1]} (${id.split('#')[0]})`).join(' -> ')}`); }
  if (a.dataset.act === 'fn-map') { e.stopPropagation(); showOnFnMap(S.sel, S.fnSel); }
}, true);
// Find on the map: matching nodes glow, the first comes into view. Enter cycles through them.
$('#mapFind').addEventListener('input', () => { S.findIdx = 0; findOnMap(); });
$('#mapFind').addEventListener('keydown', (e) => { if (e.key === 'Enter') { S.findIdx = (S.findIdx || 0) + 1; findOnMap(); } if (e.key === 'Escape') { e.target.value = ''; findOnMap(); e.target.blur(); } });
function findOnMap() {
  const cy = S.cy; if (!cy) return;
  cy.nodes().removeClass('found');
  const q = $('#mapFind').value.trim().toLowerCase(); if (!q) return;
  const hits = cy.nodes().not(':parent').filter((n) => String(n.data('label') || '').toLowerCase().includes(q) || n.id().toLowerCase().includes(q));
  hits.addClass('found');
  if (hits.length) { const n = hits[(S.findIdx || 0) % hits.length]; cy.animate({ center: { eles: n }, zoom: Math.max(cy.zoom(), 1.1) }, { duration: 250 }); }
}
const _legend = renderLegend;
renderLegend = function () {
  if (S.mode !== 'allfns') return _legend();
  const sw = (c, extra = '') => `<i style="background:${mix(c, 0.2)};border:1.5px ${extra || 'solid'} ${c}"></i>`;
  const line = (c) => `<i style="height:0;border-top:2px solid ${c};border-radius:0"></i>`;
  $('#legend').innerHTML = `<span>Boxes: sections, then files. Inside: functions</span><span>${sw(css('--warn'))}Amber: worth studying</span><span>${sw(css('--good'))}Green border: where a run starts</span><span>${line(css('--ai'))}Who calls the picked function</span><span>${line(css('--accent'))}What it calls</span><span>Shift click a second function to trace the calls between them</span><span>Double click a section to show it alone</span>`;
};
const _crumbs = renderCrumbs;
renderCrumbs = function () {
  if (S.mode !== 'allfns') return _crumbs();
  const m = S.fnScope != null ? S.G.modules[S.fnScope] : null;
  $('#mapCrumbs').innerHTML = `<button data-fncrumb="all" class="${m ? '' : 'cur'}">All functions</button>${m ? `<span class="sep">›</span><button class="cur"><i style="background:${modColor(m.id)}"></i>${esc(m.name)}</button>` : ''}`;
};
$('#mapCrumbs').addEventListener('click', (e) => { if (e.target.closest('[data-fncrumb]')) { S.fnScope = null; S.fnPath = null; renderGraph(); e.stopPropagation(); } }, true);

/* ---------- function details: what a change reaches, and a call path ---------- */
function reach(id) {
  const callers = new Map();
  for (const e of S.G.fnEdges) if (e.from !== e.to) (callers.get(e.to) || callers.set(e.to, []).get(e.to)).push(e.from);
  const seen = new Set([id]), q = [id];
  for (let i = 0; i < q.length; i++) for (const c of callers.get(q[i]) || []) if (!seen.has(c)) { seen.add(c); q.push(c); }
  seen.delete(id);
  const direct = new Set(callers.get(id) || []);
  const files = new Set([...seen].map((x) => x.split('#')[0]));
  files.add(id.split('#')[0]);
  const tests = [...new Set([...files].flatMap((p) => S.G.files[p]?.tests || []))];
  return { direct: direct.size, all: seen.size, files: [...files], tests };
}
const _fnDetails = renderFnDetails;
renderFnDetails = function (f, fn) {
  _fnDetails(f, fn);
  if (!fn) return;
  const id = `${f.path}#${fn.name}`, r = reach(id);
  const risk = r.all >= 15 || r.files.length >= 6 ? ['bad', 'Handle with care'] : r.all >= 4 ? ['warn', 'Check the callers'] : ['good', 'Safe to change'];
  const testCmd = (S.G.setup?.steps || []).find((s) => s.label === 'Test');
  const names = Object.values(S.G.files).flatMap((g) => uniqFns(g).map((x) => `${g.path}#${x.name}`)).filter((x) => x !== id);
  $('#details .d-actions')?.insertAdjacentHTML('beforeend', `<button class="btn" data-act="fn-map">Show on the function map</button>`);
  const box = `<div class="impact ${risk[0]}"><div class="im-h"><span class="pill ${risk[0]}">${risk[1]}</span><b>If you change it</b></div>
    <div class="im-n"><span><b>${r.direct}</b> direct ${r.direct === 1 ? 'caller' : 'callers'}</span><span><b>${r.all}</b> functions reach it</span><span><b>${r.files.length}</b> ${r.files.length === 1 ? 'file' : 'files'} affected</span></div>
    ${r.tests.length ? `<div class="im-t">Tests to run: ${r.tests.slice(0, 6).map((p) => `<span class="term" data-open="${esc(p)}">${esc(base(p))}</span>`).join(' ')}${testCmd ? ` <code>${esc(testCmd.cmd)}</code>` : ''}</div>` : `<div class="im-t muted">No test touches these files. Consider adding one before you change it.</div>`}</div>
    <div class="d-sec">Trace a call path</div><div class="path-find"><input list="fnList" id="pathTo" placeholder="Pick another function" spellcheck="false"><datalist id="fnList">${names.slice(0, 3000).map((x) => `<option value="${esc(x.split('#')[1])} · ${esc(x.split('#')[0])}">`).join('')}</datalist><button class="btn" data-path-go>Trace</button></div>`;
  const at = $('#details .chips');
  if (at) at.insertAdjacentHTML('afterend', box); else $('#details').insertAdjacentHTML('beforeend', box);
};
$('#details').addEventListener('click', (e) => {
  const b = e.target.closest('[data-path-go]'); if (!b) return;
  const v = $('#pathTo').value; const [n, p] = v.split(' · ');
  if (p && S.G.files[p]) tracePath(`${S.sel}#${S.fnSel}`, `${p}#${n}`);
});
$('#details').addEventListener('keydown', (e) => { if (e.target.id === 'pathTo' && e.key === 'Enter') $('[data-path-go]')?.click(); });

/* ---------- file details: recent changes, TODOs, how it is written ---------- */
const historyCache = new Map();
const _fileDetails = renderFileDetails;
renderFileDetails = function (f) {
  _fileDetails(f);
  const extra = [];
  if (f.todos?.length) extra.push(`<div class="d-sec">Left to do <span>${f.todos.length}</span></div><div class="d-list">${f.todos.map((t) => `<div class="d-link" data-open="${esc(f.path)}" data-line="${t.line}"><span class="pill ${t.tag === 'FIXME' || t.tag === 'BUG' ? 'bad' : 'warn'}">${t.tag}</span><span class="t">${esc(t.text || '(no text)')}</span><span class="m">line ${t.line}</span></div>`).join('')}</div>`);
  if (f.style?.indent) extra.push(`<div class="d-sec">How it is written</div><div class="terms">${[f.style.indent, f.style.quotes && `${f.style.quotes} quotes`, f.style.semicolons && (f.style.semicolons === 'yes' ? 'semicolons' : 'no semicolons')].filter(Boolean).map((x) => `<span class="term">${esc(x)}</span>`).join('')}</div>`);
  extra.push('<div class="d-sec">Recent changes</div><div id="fileHistory" class="d-list"><div class="muted" style="font-size:12.5px;padding:0 8px">Reading git history</div></div>');
  $('#details').insertAdjacentHTML('beforeend', extra.join(''));
  const paint = (c) => { const el = $('#fileHistory'); if (!el || S.sel !== f.path) return; el.innerHTML = c.length ? c.map((x) => `<div class="hist"><code>${esc(x.sha)}</code><span class="t">${esc(x.subject)}</span><span class="m">${esc(x.who)}, ${esc(x.when)}</span></div>`).join('') : '<div class="muted" style="font-size:12.5px;padding:0 8px">No git history for this file.</div>'; };
  if (historyCache.has(f.path)) paint(historyCache.get(f.path));
  else fetch('/api/history?path=' + encodeURIComponent(f.path)).then((r) => r.json()).then((d) => { historyCache.set(f.path, d.commits || []); paint(d.commits || []); }).catch(() => paint([]));
};

/* ---------- contribute: TODOs, house style, an error, a pull request ---------- */
function houseStyle() {
  const files = Object.values(S.G.files), vote = (k) => { const t = {}; for (const f of files) { const v = f.style?.[k]; if (v) t[v] = (t[v] || 0) + (f.loc || 1); } return Object.entries(t).sort((a, b) => b[1] - a[1])[0]?.[0]; };
  const fns = files.flatMap((f) => uniqFns(f).map((x) => x.name.split('.').pop()));
  const camel = fns.filter((n) => /^[a-z]+[A-Z]/.test(n)).length, snake = fns.filter((n) => /^[a-z]+_[a-z]/.test(n)).length;
  const tree = S.G.tree || [];
  const has = (re) => tree.filter((p) => re.test(p.split('/').pop()));
  const tools = [
    ...has(/^\.eslintrc|^eslint\.config/).map(() => 'ESLint'), ...has(/^\.prettierrc|^prettier\.config/).map(() => 'Prettier'), ...has(/^\.editorconfig$/).map(() => 'EditorConfig'),
    ...has(/^biome\.jsonc?$/).map(() => 'Biome'), ...has(/^ruff\.toml$|^\.ruff\.toml$/).map(() => 'Ruff'), ...has(/^\.flake8$|^setup\.cfg$/).map(() => 'Flake8 or setup.cfg'),
    ...has(/^\.rubocop\.yml$/).map(() => 'RuboCop'), ...has(/^rustfmt\.toml$|^\.rustfmt\.toml$/).map(() => 'rustfmt'), ...has(/^\.golangci\.ya?ml$/).map(() => 'golangci-lint'), ...has(/^tsconfig\.json$/).map(() => 'TypeScript config'),
  ];
  const lint = (S.G.setup?.steps || []).filter((s) => /lint|format|check/i.test(s.label + ' ' + s.cmd));
  return { indent: vote('indent'), quotes: vote('quotes'), semi: vote('semicolons'), naming: camel + snake < 5 ? null : camel > snake * 2 ? 'camelCase' : snake > camel * 2 ? 'snake_case' : 'mixed', tools: [...new Set(tools)], lint };
}
function errorFrames(text) {
  const paths = Object.keys(S.G.files), frames = [];
  const res = [/File "([^"]+)", line (\d+)(?:, in ([\w.<>]+))?/g, /at (?:([\w.$<>\[\] ]+) \()?((?:[A-Za-z]:)?[^\s():]+\.\w+):(\d+)(?::\d+)?\)?/g, /((?:[A-Za-z]:)?[\w./\\-]+\.\w{1,5}):(\d+)(?::\d+)?/g];
  for (const re of res) for (const m of text.matchAll(re)) {
    const [file, line, fn] = re === res[0] ? [m[1], m[2], m[3]] : re === res[1] ? [m[2], m[3], m[1]] : [m[1], m[2], null];
    const norm = file.replace(/\\/g, '/');
    const p = paths.find((x) => norm === x || norm.endsWith('/' + x));
    if (p && !frames.some((f) => f.p === p && f.line === +line)) frames.push({ p, line: +line, fn: fn && fn.trim(), inFn: S.G.files[p].functions.find((x) => +line >= x.line && +line <= (x.end || x.line)) });
  }
  return frames.slice(0, 15);
}
const _contrib2 = renderContribute;
renderContribute = function () {
  _contrib2();
  const todos = Object.values(S.G.files).flatMap((f) => (f.todos || []).map((t) => ({ ...t, p: f.path }))).sort((a, b) => (a.tag === 'FIXME' || a.tag === 'BUG' ? -1 : 0) - (b.tag === 'FIXME' || b.tag === 'BUG' ? -1 : 0));
  const st = houseStyle();
  const rule = (k, v) => (v ? `<div class="cmd-row"><span class="cmd-l">${k}</span><span>${esc(v)}</span></div>` : '');
  $('#contribTop').insertAdjacentHTML('beforeend', `
    <h2 class="sec-h">Got an error?</h2>
    <div class="card err-card"><textarea id="errText" placeholder="Paste an error message or stack trace. CodeArch finds the files and functions it points at."></textarea>
      <div class="d-actions" style="margin:8px 0 2px"><button class="btn" id="errFind">Find it in the code</button>${S.status.ai ? '<button class="btn ai" id="errAsk">Ask AI what went wrong</button>' : ''}</div><div id="errOut"></div></div>
    <h2 class="sec-h">Match the house style</h2>
    <div class="card">${rule('Indent', st.indent)}${rule('Quotes', st.quotes && `${st.quotes} quotes`)}${rule('Semicolons', st.semi && (st.semi === 'yes' ? 'yes, at line ends' : 'no'))}${rule('Names', st.naming && `${st.naming} for functions`)}${rule('Tools', st.tools.join(', '))}
      ${st.lint.map((s) => `<div class="cmd-row"><span class="cmd-l">${esc(s.label)}</span><code>${esc(s.cmd)}</code><button class="copy" data-copy="${esc(s.cmd)}">Copy</button></div>`).join('')}
      ${!st.indent && !st.tools.length ? '<div class="empty">Not enough code to tell.</div>' : ''}</div>
    <h2 class="sec-h">Small tasks left in the code <span class="muted" style="font-size:13px;font-weight:400">${todos.length ? `${todos.length} TODO and FIXME notes` : ''}</span></h2>
    <div class="card">${todos.length ? todos.slice(0, 40).map((t) => `<div class="row" data-open="${esc(t.p)}" data-line="${t.line}"><span class="pill ${t.tag === 'FIXME' || t.tag === 'BUG' ? 'bad' : 'warn'}">${t.tag}</span><div class="r-main"><div class="r-title">${esc(t.text || '(no text)')}</div><div class="r-sub mono">${esc(t.p)}:${t.line}</div></div></div>`).join('') : '<div class="empty">No TODO or FIXME notes in the code.</div>'}</div>`);
};
$('#contribute').addEventListener('click', (e) => {
  if (e.target.id === 'errFind' || e.target.id === 'errAsk') {
    const text = $('#errText').value.trim(); if (!text) return;
    const fr = errorFrames(text);
    $('#errOut').innerHTML = fr.length ? `<div class="d-sec">It points at</div><ol class="order">${fr.map((f, i) => `<li data-open="${esc(f.p)}" data-line="${f.line}"><span class="n">${i + 1}</span><span class="o-b"><span class="mono">${esc(f.p)}:${f.line}</span>${f.inFn ? `<span class="muted"> in ${esc(f.inFn.name)}</span><span class="o-s">${esc(firstSent(sumOf(f.inFn)))}</span>` : ''}</span></li>`).join('')}</ol>` : '<div class="muted" style="padding:6px 2px">No file of this repository appears in it.</div>';
    if (e.target.id === 'errAsk') askAbout(`I got this error. Explain what went wrong in simple words, where in this repository it comes from, and how to fix it.\n\n${text.slice(0, 4000)}${fr.length ? `\n\nFrames in this repository: ${fr.map((f) => `${f.p}:${f.line}${f.inFn ? ` (${f.inFn.name})` : ''}`).join(', ')}` : ''}`);
  }
});
// Your change: draft the pull request description from the diff.
const _changes = renderChanges;
renderChanges = async function () {
  await _changes();
  const acts = $('#changes .changes-acts');
  if (acts && S.status.ai && !$('#prDraft')) {
    acts.insertAdjacentHTML('beforeend', '<button class="btn ai" id="prDraft">Draft my pull request</button>');
    $('#prDraft').addEventListener('click', async () => {
      const { text } = await (await fetch('/api/diff')).json();
      const fence = '`'.repeat(3);
      askAbout(['Write a pull request description for my change, ready to paste: a short title, what changed and why, how I tested it, and anything reviewers should check. Plain language.', '', fence + 'diff', text || '(no diff)', fence].join('\n'));
    });
  }
};
