/* Explain a change: pick uncommitted work, a branch, a commit range or a pull request; the panel says what it
   touches and what reaches it, and the map holds the changed items in sky blue and the affected ones dimmer.
   Opens from the palette, the Map toolbar, the Code explorer, and `codearch <repo> --diff main`. Prefix: cx. */
S.cx = { open: false, tab: 'working', refs: null, res: null, busy: false, err: '', ai: '', aiBusy: false, spec: null, picks: {} };
const cxTabs = [['working', 'Uncommitted'], ['branch', 'Branch'], ['range', 'Commits'], ['pr', 'Pull request']];
const cxSum = (id) => { const fn = typeof fnById === 'function' ? fnById(id) : null; return fn ? (typeof sumOf === 'function' ? sumOf(fn) : fn.summary) || '' : ''; };
const cxOne = (t, n = 150) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); const m = /^(.+?[.!?])(\s|$)/.exec(s); const f = m ? m[1] : s; return f.length > n ? f.slice(0, n - 1) + '…' : f; };

function cxEnsurePanel() {
  let p = $('#cxPanel'); if (p) return p;
  p = document.createElement('aside'); p.id = 'cxPanel'; p.className = 'cx-panel hidden'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Explain a change');
  document.body.appendChild(p);
  p.addEventListener('click', cxClick); p.addEventListener('change', cxChange); p.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'cxPr') { e.preventDefault(); cxRun({ kind: 'pr', pr: e.target.value }); } });
  p.addEventListener('toggle', (e) => { if (e.target.classList?.contains('cx-pickd')) S.cx.pickOpen = e.target.open; }, true);
  p.addEventListener('mouseover', cxHover); p.addEventListener('mouseout', (e) => { if (e.target.closest('[data-cx-ids]')) cxUnhover(); });
  return p;
}
async function cxOpen(spec) {
  const p = cxEnsurePanel(); S.cx.open = true; p.classList.remove('hidden'); document.body.classList.add('cx-on');
  if (!S.cx.refs) { try { S.cx.refs = await (await fetch('/api/change/refs')).json(); } catch { S.cx.refs = { git: false }; } }
  const r = S.cx.refs;
  if (spec) { S.cx.tab = spec.kind === 'against' ? 'branch' : spec.kind; return cxRun(spec); }
  if (!S.cx.res) {
    // Start with what is most likely wanted: your uncommitted work, else this branch against the main one.
    if (r.git && r.dirty) { S.cx.tab = 'working'; return cxRun({ kind: 'working' }); }
    if (r.git && r.base && r.current && !r.base.endsWith('/' + r.current) && r.base !== r.current) { S.cx.tab = 'branch'; return cxRun({ kind: 'branch', branch: r.current, base: r.base }); }
  }
  cxPaint();
}
function cxClose() { S.cx.open = false; $('#cxPanel')?.classList.add('hidden'); document.body.classList.remove('cx-on'); cxClear(); }
function cxClear() { if (rg?.ask?.key === 'change') { rg.ask = null; if (typeof rgHighlight === 'function') rgHighlight(); } }

async function cxRun(spec) {
  S.cx.busy = true; S.cx.err = ''; S.cx.ai = ''; S.cx.spec = spec; cxPaint();
  let r; try { r = await postJson('/api/change', spec); } catch { r = { error: 'Could not reach CodeArch.' }; }
  S.cx.busy = false;
  if (!r || r.error) { S.cx.err = r?.error || 'That did not work.'; S.cx.res = null; cxClear(); return cxPaint(); }
  S.cx.res = r; cxPaint(); cxShow();
}
function cxSets() {
  const r = S.cx.res; if (!r) return null;
  return { chg: new Set(r.changed), aff: new Set(r.affected.map((a) => a.id)), cf: new Set(r.files.filter((f) => f.inGraph).map((f) => f.path)), af: new Set(r.affectedFiles) };
}
// Hold the highlight on the ring: changed and affected items; the lines show who reaches whom.
function cxShow() {
  const sets = cxSets(); if (!sets) return;
  if (S.view !== 'map') go('map');
  mxEnsureRing();
  if (S.sel) clearSelection();
  if (S.cx.res.changed.length && S.mode !== 'allfns' && !S.cx.modePicked) { S.cx.modePicked = true; setMode('allfns'); }
  const m = (L) => (L.fn ? sets.chg.has(L.id) || sets.aff.has(L.id) : sets.cf.has(L.path) || sets.af.has(L.path));
  rg.ask = { key: 'change', match: m };
  requestAnimationFrame(() => requestAnimationFrame(() => {
    rgHighlight();
    const leaves = rg.leaves.filter((L) => (L.fn ? sets.chg.has(L.id) : sets.cf.has(L.path)));
    if (leaves.length) rgGlideTo(leaves.length > 40 ? rg.leaves.filter(rg.ask.match) : leaves, { maxK: 1.4, pad: 0.7, left: 420 });
  }));
}
// Colour the ring dots after every highlight pass: changed in sky, affected dimmer.
{
  const base_ = rgApply;
  rgApply = function () {
    base_();
    if (rg.ask?.key !== 'change' || !S.cx.open) { for (const L of rg.leaves) L.g?.classList.remove('cx-c', 'cx-a'); return; }
    const s = cxSets(); if (!s) return;
    for (const L of rg.leaves) {
      const c = L.fn ? s.chg.has(L.id) : s.cf.has(L.path), a = !c && (L.fn ? s.aff.has(L.id) : s.af.has(L.path));
      L.g.classList.toggle('cx-c', c); L.g.classList.toggle('cx-a', a);
    }
  };
}
function cxHover(e) {
  const t = e.target.closest('[data-cx-ids]'); if (!t || !rgVisible?.()) return;
  const ids = new Set(t.dataset.cxIds.split('|')); const set = new Set(rg.leaves.filter((L) => (L.fn ? ids.has(L.id) : ids.has(L.path))).map((L) => L.i));
  if (set.size) rgSetHover({ key: 'cx' + t.dataset.cxIds.slice(0, 40), set });
}
function cxUnhover() { if (typeof rgSetHover === 'function') rgSetHover(null); }

const cxAiHtml = (t) => esc(t).split(/\n{2,}/).join('</p><p>').replace(/`([^`]+)`/g, '<code>$1</code>');
function cxPicker() {
  const c = S.cx, r = c.refs || {}, tab = c.tab;
  const seg = `<div class="seg wide cx-seg" role="tablist">${cxTabs.map(([k, t]) => `<button role="tab" aria-selected="${k === tab}" data-cx-tab="${k}" class="${k === tab ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  if (!r.git && tab !== 'pr') return seg + `<p class="cx-note">This folder is not a git repository, so there is nothing to compare. A pull request on GitHub can still be explained.</p>`;
  let body = '';
  const opts = (list, cur) => list.map((b) => `<option value="${esc(b)}" ${b === cur ? 'selected' : ''}>${esc(b)}</option>`).join('');
  if (tab === 'working') body = `<p class="cx-note">${r.dirty ? `${plural(r.dirty, 'file')} with changes that are not committed yet.` : 'Nothing uncommitted right now.'}</p><button class="btn primary" data-cx-go="working" ${c.busy ? 'disabled' : ''}>Explain these changes</button>`;
  if (tab === 'branch') {
    const br = c.picks.branch || r.current, bs = c.picks.base || r.base || '';
    body = `<div class="cx-row"><label for="cxBranch">Branch</label><select id="cxBranch" class="sh-in">${opts(r.branches || [], br)}</select></div>
      <div class="cx-row"><label for="cxBase">Compared with</label><select id="cxBase" class="sh-in">${opts([...new Set([...(bs ? [bs] : []), ...(r.branches || [])])], bs)}</select></div>
      <button class="btn primary" data-cx-go="branch" ${c.busy ? 'disabled' : ''}>Explain this branch</button>`;
  }
  if (tab === 'range') {
    const from = c.picks.from || (r.commits || [])[Math.min(4, (r.commits || []).length - 1)]?.sha || '';
    body = `<div class="cx-row"><label for="cxFrom">Everything after</label><select id="cxFrom" class="sh-in">${(r.commits || []).map((m) => `<option value="${esc(m.sha)}" ${m.sha === from ? 'selected' : ''}>${esc(m.sha)} ${esc(cxOne(m.subject, 52))}</option>`).join('')}</select></div>
      <div class="cx-row"><label for="cxTo">Up to</label><select id="cxTo" class="sh-in"><option value="HEAD">The latest commit</option>${(r.commits || []).map((m) => `<option value="${esc(m.sha)}" ${m.sha === c.picks.to ? 'selected' : ''}>${esc(m.sha)} ${esc(cxOne(m.subject, 40))}</option>`).join('')}</select></div>
      <button class="btn primary" data-cx-go="range" ${c.busy || !(r.commits || []).length ? 'disabled' : ''}>Explain these commits</button>`;
  }
  if (tab === 'pr') body = `<div class="cx-row"><label for="cxPr">Number or GitHub address</label><input id="cxPr" class="sh-in mono" placeholder="${r.github ? '123 or https://github.com/' + esc(r.github.owner) + '/' + esc(r.github.repo) + '/pull/123' : 'https://github.com/owner/repo/pull/123'}" value="${esc(c.picks.pr || '')}" spellcheck="false" autocomplete="off"></div>
      <button class="btn primary" data-cx-go="pr" ${c.busy ? 'disabled' : ''}>Explain this pull request</button>
      <p class="cx-note">${r.github ? 'Fetched from the origin remote' : 'Read from GitHub'}${r.hasToken ? ', using your saved token' : '. Add a token in Settings for private repositories'}.</p>`;
  return seg + `<div class="cx-pick">${body}</div>`;
}
function cxResult() {
  const c = S.cx, r = c.res; if (!r) return '';
  const aff = new Map(); for (const a of r.affected) { const p = a.id.slice(0, a.id.indexOf('#')); const gm = S.G.files[p]?.module; const nm = S.G.modules[gm]?.name || 'Other'; if (!aff.has(nm)) aff.set(nm, []); aff.get(nm).push(a); }
  const bySec = new Map(); for (const f of r.files) { if (!bySec.has(f.section)) bySec.set(f.section, []); bySec.get(f.section).push(f); }
  const stat = (n, w) => `<span class="cx-stat"><b>${n}</b>${w}</span>`;
  const risks = r.risks.length ? `<div class="cx-risks">${r.risks.map((k) => `<div class="cx-risk ${k.kind === 'entry' ? 'entry' : k.level === 'bad' ? 'bad' : ''}" ${k.files ? `data-cx-ids="${esc(k.files.join('|'))}"` : k.ids ? `data-cx-ids="${esc(k.ids.join('|'))}"` : ''}><i></i><span>${esc(k.text)}</span></div>`).join('')}</div>` : '';
  const sec = [...bySec].map(([name, files]) => {
    const n = files.reduce((a, f) => a + f.fns.length, 0), reach = aff.get(name)?.length || 0;
    return `<section class="cx-sec"><div class="cx-sh"><b>${esc(name)}</b><span>${n ? plural(n, 'function') + ' changed' : plural(files.length, 'file')}${reach ? `, ${reach} reached` : ''}</span></div>
      ${files.map((f) => `<div class="cx-file">
        <button class="cx-fh" data-cx-file="${esc(f.path)}" data-cx-ids="${esc(f.path)}" title="${esc(f.path)}"><span class="cx-st ${f.status}">${{ A: 'new', D: 'gone', R: 'moved', M: 'edited' }[f.status] || 'edited'}</span><b>${esc(base(f.path))}</b>${f.entry ? '<em class="cx-entry" title="An entry point: where the program starts">entry</em>' : ''}<small>${esc(dirOf(f.path))}</small><span class="cx-lines"><i>+${f.added}</i> <u>-${f.removed}</u></span></button>
        ${f.fns.length ? `<ul class="cx-fns">${f.fns.slice(0, 12).map((x) => { const note = cxOne(cxSum(x.id) || x.summary, 140); return `<li><button data-cx-fn="${esc(x.id)}" data-cx-ids="${esc(x.id)}"><span class="mono">${esc(x.name)}</span>${x.callers ? `<em>${plural(x.callers, 'caller')}</em>` : ''}${note ? `<span class="cx-note-t">${esc(note)}</span>` : ''}</button></li>`; }).join('')}${f.fns.length > 12 ? `<li class="cx-more">and ${f.fns.length - 12} more</li>` : ''}</ul>` : f.inGraph ? `<p class="cx-quiet">${f.status === 'D' ? 'Removed.' : 'No function bodies changed.'}</p>` : `<p class="cx-quiet">Not part of the analysed code (config, docs or assets).</p>`}</div>`).join('')}
    </section>`;
  }).join('');
  const reachEl = r.affected.length ? `<details class="cx-reach"><summary>Reaches ${plural(r.affected.length, 'other function')}</summary>${[...aff].map(([nm, list]) => `<div class="cx-rs"><b>${esc(nm)}</b>${list.slice(0, 10).map((a) => `<button data-cx-fn="${esc(a.id)}" data-cx-ids="${esc(a.id)}"><span class="mono">${esc(a.id.slice(a.id.indexOf('#') + 1))}</span><em>${esc(base(a.id.slice(0, a.id.indexOf('#'))))}${a.depth > 1 ? ', one step removed' : ', calls it'}</em></button>`).join('')}${list.length > 10 ? `<span class="cx-more">and ${list.length - 10} more</span>` : ''}</div>`).join('')}</details>` : '';
  const aiOk = S.status?.ai;
  const ai = c.ai ? `<div class="cx-ai"><div class="cx-ai-h"><b>In plain words</b>${c.aiBusy ? '<span class="spin"></span>' : ''}</div><p>${cxAiHtml(c.ai)}</p></div>` : '';
  return `<div class="cx-res">
    ${r.pr?.error ? `<p class="cx-note">${esc(r.pr.error)}</p>` : ''}
    <h3 class="cx-title">${esc(r.label)}</h3>
    <p class="cx-summary">${esc(r.summary)}</p>
    <div class="cx-stats">${stat(r.stats.files, 'files')}${stat(r.stats.functions, 'functions')}${stat(r.stats.affected, 'reached')}<span class="cx-stat"><b class="cx-add">+${r.stats.added}</b><b class="cx-del">-${r.stats.removed}</b></span></div>
    ${risks}
    ${r.files.length ? `<div class="cx-acts">${aiOk ? `<button class="btn ai" data-cx-ai ${c.aiBusy ? 'disabled' : ''}>${c.aiBusy ? 'Explaining' : c.ai ? 'Explain again' : 'Explain this change with AI'}</button>` : ''}<button class="btn" data-cx-md="copy">${c.copied ? 'Copied' : 'Copy as PR description'}</button><button class="btn" data-cx-md="save">Save as Markdown</button></div>` : ''}
    ${ai}${sec}${reachEl}
    <p class="cx-legend"><i class="c"></i>changed <i class="a"></i>reached by it, on the map</p></div>`;
}
function cxPaint() {
  const p = cxEnsurePanel(), c = S.cx;
  const keep = p.querySelector('.cx-body')?.scrollTop || 0;
  p.innerHTML = `<div class="cx-head"><div><div class="eyebrow"><i></i>Changes</div><h2>Explain a change</h2></div><button class="icon-btn sm" data-cx-close title="Close (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div class="cx-body scroll">${c.res && !c.busy ? `<details class="cx-pickd" ${c.pickOpen ? 'open' : ''}><summary>Choose another change</summary>${cxPicker()}</details>` : cxPicker()}${c.busy ? '<div class="cx-busy"><span class="spin"></span>Reading the changes</div>' : ''}${c.err ? `<div class="setup-msg bad">${esc(c.err)}</div>` : ''}${c.busy ? '' : cxResult()}</div>`;
  p.querySelector('.cx-body').scrollTop = keep;
}
function cxClick(e) {
  const t = e.target;
  if (t.closest('[data-cx-close]')) return cxClose();
  const tab = t.closest('[data-cx-tab]'); if (tab) { S.cx.tab = tab.dataset.cxTab; return cxPaint(); }
  const go_ = t.closest('[data-cx-go]');
  if (go_) {
    const k = go_.dataset.cxGo, v = (id) => $('#' + id, $('#cxPanel'))?.value || '';
    if (k === 'working') return cxRun({ kind: 'working' });
    if (k === 'branch') { S.cx.picks.branch = v('cxBranch'); S.cx.picks.base = v('cxBase'); return cxRun({ kind: 'branch', branch: S.cx.picks.branch, base: S.cx.picks.base }); }
    if (k === 'range') { S.cx.picks.from = v('cxFrom'); S.cx.picks.to = v('cxTo'); return cxRun({ kind: 'range', from: S.cx.picks.from, to: S.cx.picks.to }); }
    if (k === 'pr') { S.cx.picks.pr = v('cxPr'); return cxRun({ kind: 'pr', pr: S.cx.picks.pr }); }
  }
  const fn = t.closest('[data-cx-fn]'); if (fn) { const id = fn.dataset.cxFn, i = id.indexOf('#'); return gotoFn(id.slice(0, i), id.slice(i + 1)); }
  const fl = t.closest('[data-cx-file]'); if (fl) { const p = fl.dataset.cxFile; return S.G.files[p] ? select(p) : undefined; }
  if (t.closest('[data-cx-ai]')) return cxExplainAi();
  const md = t.closest('[data-cx-md]'); if (md) return cxMarkdown(md.dataset.cxMd);
}
function cxChange(e) { const id = e.target.id; if (id === 'cxBranch') S.cx.picks.branch = e.target.value; if (id === 'cxBase') S.cx.picks.base = e.target.value; if (id === 'cxFrom') S.cx.picks.from = e.target.value; if (id === 'cxTo') S.cx.picks.to = e.target.value; }

// A short, cited plain-words explanation from the AI already set up; the diff is the context.
async function cxExplainAi() {
  const c = S.cx, r = c.res; if (!r || c.aiBusy) return;
  c.aiBusy = true; c.ai = ''; cxPaint();
  const names = r.files.map((f) => `${f.path}${f.fns.length ? ` (${f.fns.slice(0, 6).map((x) => x.name).join(', ')})` : ''}`).slice(0, 25).join('\n');
  const q = `Explain this code change in plain words, in at most 120 words. Say what it does and why it might matter, then what could break. Name the files and functions you rely on in backticks. Do not invent anything the diff does not show.\n\nChange: ${r.label}\n${r.summary}\n\nFiles:\n${names}\n\nDiff (cut):\n\`\`\`diff\n${r.diffText.slice(0, 7000)}\n\`\`\``;
  await streamSSE('/api/ask', { question: q, focus: null, history: [], fresh: true }, {
    text: (t) => { c.ai += t; const el = $('#cxPanel .cx-ai p'); if (el) el.innerHTML = cxAiHtml(c.ai); else cxPaint(); },
    error: (m) => { c.ai += `\n${m}`; },
  });
  c.aiBusy = false; cxPaint();
}
async function cxMarkdown(how) {
  const r = S.cx.res; if (!r) return;
  const slim = { ...r, diffText: '', aiNote: S.cx.ai, files: r.files.map((f) => ({ ...f, fns: f.fns.map((x) => ({ ...x, summary: cxSum(x.id) || x.summary })) })) };
  const out = await postJson('/api/export', { kind: 'change', change: slim }).catch(() => null);
  if (!out || out.error) return;
  if (how === 'copy') { try { await navigator.clipboard.writeText(out.text); S.cx.copied = true; cxPaint(); setTimeout(() => { S.cx.copied = false; cxPaint(); }, 1500); } catch {} return; }
  exDownload(out.name, out.text, out.mime);
}

// Entry points.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.cx.open && !e.defaultPrevented && $('#palette').classList.contains('hidden') && $('#sheet').classList.contains('hidden')) cxClose(); });
{
  const mapTop = $('#map .map-top'), find = mapTop?.querySelector('.map-find');
  if (find) { const b = document.createElement('button'); b.className = 'chip-btn cx-btn'; b.id = 'cxBtn'; b.title = 'Explain a change: what it touches and what reaches it'; b.textContent = 'Changes'; find.after(b); b.onclick = () => (S.cx.open ? cxClose() : cxOpen()); }
  const exh = $('#explorer .ex-h'); if (exh) { const b = document.createElement('button'); b.className = 'ex-chg'; b.title = 'Explain a change: a branch, commits, a pull request or uncommitted work'; b.textContent = 'Changes'; exh.insertBefore(b, exh.querySelector('label')); b.onclick = () => (S.cx.open ? cxClose() : cxOpen()); }
}
{
  const pa = paletteActions;
  paletteActions = function () {
    const out = pa();
    const at = out.findIndex((x) => x.head === 'Pages');
    out.splice(at < 0 ? out.length : at, 0,
      { head: 'Actions', title: 'Explain a change', sub: 'Branch, commits, pull request or uncommitted work', go: () => cxOpen() },
      { head: 'Actions', title: 'Explain my uncommitted changes', sub: 'What they touch and what reaches them', go: () => { S.cx.tab = 'working'; cxOpen({ kind: 'working' }); } });
    return out;
  };
}
// codearch <repo> --diff main arrives here as ?diff=main (kept for the page that opens the repository).
function cxFromCli() {
  let d = null; try { d = sessionStorage.getItem('ca-diff'); sessionStorage.removeItem('ca-diff'); } catch {}
  if (!d) return;
  setTimeout(() => cxOpen(d === 'auto' ? { kind: 'against' } : { kind: 'against', base: d }), 600);
}

// `codearch <repo> --diff main` opens http://.../?repo=<repo>&diff=main on the home screen: open that repository, then explain the change.
{
  const q = new URLSearchParams(location.search);
  if (q.has('diff') && q.get('repo')) { try { sessionStorage.setItem('ca-diff', q.get('diff')); } catch {} setTimeout(() => openTarget(q.get('repo')), 700); }
}
