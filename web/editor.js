/* Open in editor: any file or function link can open in the user's editor, at its line.
   A small button follows the pointer over links, E opens the selected (or hovered) item, and Settings holds
   the choice. Editors with a link scheme open straight from the browser; "system default" and the command
   line option go through the server. Prefix: ed. */
const ED = {
  list: [['vscode', 'VS Code'], ['cursor', 'Cursor'], ['windsurf', 'Windsurf'], ['zed', 'Zed'], ['jetbrains', 'JetBrains'], ['sublime', 'Sublime Text'], ['system', 'System default']],
  found: null, schemes: null, hover: null, timer: 0,
};
const edGet = () => { try { return localStorage.getItem('ca-editor') || ''; } catch { return ''; } };
const edSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };
const edCli = () => edGet() && (() => { try { return localStorage.getItem('ca-editor-cli') === '1'; } catch { return false; } })();
// What is used: the saved choice, else the first editor found on this computer, else VS Code.
const edChoice = () => edGet() || ED.found?.[0]?.id || 'vscode';
const edLabel = (id) => (ED.list.find((x) => x[0] === id) || [id, id])[1];
fetch('/api/editor').then((r) => r.json()).then((d) => { ED.found = d.found || []; ED.schemes = d.schemes; ED.platform = d.platform; }).catch(() => { ED.found = []; });

function edAbs(rel) {
  const root = (S.status?.repo || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return root ? `${root}/${rel}` : '';
}
function edToast(text, bad) {
  let t = $('#edToast'); if (!t) { t = document.createElement('div'); t.id = 'edToast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.className = bad ? 'bad' : ''; t.textContent = text; t.classList.add('show');
  clearTimeout(edToast.t); edToast.t = setTimeout(() => t.classList.remove('show'), bad ? 4200 : 1800);
}
function edUrl(ed, abs, line) {
  const sc = (ED.schemes || { vscode: 'vscode', cursor: 'cursor', windsurf: 'windsurf', sublime: 'subl', jetbrains: 'idea' })[ed];
  const p = abs.replace(/\\/g, '/'), enc = encodeURI(p.startsWith('/') ? p : '/' + p);
  if (ed === 'jetbrains') return `idea://open?file=${encodeURIComponent(p)}&line=${line}`;
  if (ed === 'sublime') return `subl://open?url=${encodeURIComponent('file://' + (p.startsWith('/') ? '' : '/') + p)}&line=${line}`;
  if (ed === 'zed') return `zed://file${enc}:${line}`;
  return `${sc}://file${enc}:${line}`;
}
async function edOpen(path, line) {
  if (!path || !S.G?.files?.[path] && !S.G?.tree?.includes?.(path)) { if (!path) return; }
  line = Math.max(1, Math.floor(Number(line)) || 1);
  const ed = edChoice();
  if (ed === 'system' || edCli()) {
    const r = await postJson('/api/editor/open', { editor: ed, file: path, line }).catch(() => ({ error: 'Could not reach CodeArch.' }));
    return edToast(r.error || (r.revealed ? `Showed ${base(path)} in its folder` : `Opened ${base(path)} in ${ed === 'system' ? 'your default app' : edLabel(ed)}`), !!r.error);
  }
  const abs = edAbs(path); if (!abs) return edToast('The repository location is not known yet.', true);
  const a = document.createElement('a'); a.href = edUrl(ed, abs, line); a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  edToast(`Opening ${base(path)}:${line} in ${edLabel(ed)}`);
}
// Where a link or row points: a file, and a line when it names a function.
function edTarget(el) {
  if (!el || !S.G) return null;
  const fnLine = (p, n) => S.G.files[p]?.functions?.find((x) => x.name === n)?.line || 1;
  const id = (v) => { const i = v.indexOf('#'); return i < 0 ? { p: v, n: null } : { p: v.slice(0, i), n: v.slice(i + 1) }; };
  const d = el.dataset;
  const pick = d.goto || d.stGo || d.fn || d.cxFn || d.ixFn || d.dep;
  if (pick && S.G.files[id(pick).p]) { const { p, n } = id(pick); return { p, line: d.line ? +d.line : n ? fnLine(p, n) : 1 }; }
  const pf = d.sel || d.open || d.stFile || d.ixFile || d.cxFile || d.f || d.file;
  if (pf && S.G.files[pf]) return { p: pf, line: 1 };
  const dd = el.closest('.dd-item[data-i]');
  if (dd && typeof omniItems !== 'undefined') {
    const it = omniItems[+dd.dataset.i]; if (!it) return null;
    if (['Functions', 'By meaning', 'Files'].includes(it.head)) { const p = String(it.sub).split(' · ')[0]; if (S.G.files[p]) return { p, line: it.head === 'Files' ? 1 : fnLine(p, it.title) }; }
  }
  return null;
}
const ED_SEL = '[data-goto],[data-sel],[data-open],[data-st-go],[data-st-file],[data-ix-file],[data-fn],[data-cx-fn],[data-cx-file],.dd-item[data-i],.g-file,[data-f]';
function edBtn() {
  let b = $('#edHover'); if (b) return b;
  b = document.createElement('button'); b.id = 'edHover'; b.type = 'button'; b.className = 'hidden'; b.title = 'Open in editor (E)';
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg><span>Open in editor</span>';
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const t = ED.hover && edTarget(ED.hover); edHide(); if (t) edOpen(t.p, t.line); });
  b.addEventListener('mouseenter', () => clearTimeout(ED.timer)); b.addEventListener('mouseleave', () => edHide());
  document.body.appendChild(b); return b;
}
function edHide() { clearTimeout(ED.timer); ED.hover = null; $('#edHover')?.classList.add('hidden'); }
document.addEventListener('mouseover', (e) => {
  if (!S.G) return;
  const el = e.target.closest?.(ED_SEL);
  if (!el || el.closest('#edHover')) return;
  if (el === ED.hover) { clearTimeout(ED.timer); return; }
  if (!edTarget(el)) return edHide();
  clearTimeout(ED.timer);
  ED.timer = setTimeout(() => {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
    ED.hover = el; const b = edBtn(); b.classList.remove('hidden');
    const w = b.offsetWidth || 120;
    b.style.top = Math.max(4, Math.min(innerHeight - 34, r.top + r.height / 2 - 13)) + 'px';
    b.style.left = Math.max(4, Math.min(innerWidth - w - 6, r.right - w - 6)) + 'px';
  }, 420);
}, true);
document.addEventListener('mouseout', (e) => { const el = e.target.closest?.(ED_SEL); if (el && el === ED.hover && !(e.relatedTarget && e.relatedTarget.closest?.('#edHover'))) { clearTimeout(ED.timer); ED.timer = setTimeout(edHide, 160); } }, true);
document.addEventListener('scroll', () => { if (ED.hover) edHide(); }, true);
// E opens what the pointer is over, else the selected function or file.
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'e' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !S.G) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (!$('#sheet').classList.contains('hidden') || !$('#palette').classList.contains('hidden')) return;
  let t = ED.hover ? edTarget(ED.hover) : null;
  if (!t) { const over = [...document.querySelectorAll(':hover')].reverse().find((x) => x.matches?.(ED_SEL)); t = over ? edTarget(over) : null; }
  if (!t && S.sel && S.G.files[S.sel]) t = { p: S.sel, line: S.fnSel ? S.G.files[S.sel].functions.find((x) => x.name === S.fnSel)?.line || 1 : 1 };
  if (!t) return;
  e.preventDefault(); edOpen(t.p, t.line);
});
// Palette: open what is selected.
{
  const pa = paletteActions;
  paletteActions = function () {
    const out = pa();
    if (S.sel && S.G.files[S.sel]) {
      const fn = S.fnSel ? S.G.files[S.sel].functions.find((x) => x.name === S.fnSel) : null, at = out.findIndex((x) => x.head === 'Pages');
      out.splice(at < 0 ? out.length : at, 0, { head: 'Actions', title: 'Open in editor', sub: `${edLabel(edChoice())} · ${base(S.sel)}${fn ? ':' + fn.line : ''}`, go: () => edOpen(S.sel, fn?.line || 1) });
    }
    return out;
  };
}

/* Settings: a small section, drawn by settings.js through edSettingsSection and kept current here. */
function edSettingsSection() {
  const cur = edChoice(), found = ED.found || [], hasCli = cur !== 'system' && found.some((f) => f.id === cur);
  return `<section class="sh-sec" id="edSec"><div class="sh-t"><b>Editor</b><span>Where file and function links open. Press <kbd>E</kbd> on any item.</span></div>
    <label class="sh-l" for="edPick">Open files in</label>
    <select class="sh-in" id="edPick" data-ed-set="editor">${ED.list.map(([id, n]) => `<option value="${id}" ${id === cur ? 'selected' : ''}>${n}${found.some((f) => f.id === id) ? ' (found)' : ''}</option>`).join('')}</select>
    ${hasCli ? `<label class="st-check"><input type="checkbox" id="edCli" data-ed-set="cli" ${edCli() ? 'checked' : ''}><span>Use its command line tool <em>instead of a link</em></span></label>` : ''}
    <div class="sh-hint">${cur === 'system' ? 'The file opens in whatever app your computer uses for it.' : found.some((f) => f.id === cur) ? `${edLabel(cur)} was found on this computer.` : `Links open ${edLabel(cur)} if it is installed; the browser may ask once to allow it.`}</div>
  </section>`;
}
document.addEventListener('change', (e) => {
  const t = e.target.closest?.('[data-ed-set]'); if (!t) return;
  if (t.dataset.edSet === 'editor') { edSet('ca-editor', t.value); edSet('ca-editor-cli', ''); }
  if (t.dataset.edSet === 'cli') edSet('ca-editor-cli', t.checked ? '1' : '');
  const sec = $('#edSec'); if (sec) sec.outerHTML = edSettingsSection();
  if (typeof frRefresh === 'function') frRefresh();
});
