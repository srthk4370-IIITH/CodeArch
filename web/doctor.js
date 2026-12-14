/* Health check: rows with green, amber or red, a one line fix and a button where one helps. Used by the first-run
   card and Settings > Diagnostics. One shared state (DOC); the host sets DOC.paint to redraw itself. Prefix: doc. */
const DOC = { r: null, loading: false, busy: '', msg: null, consent: false, inst: null, copied: '', paint: () => {}, poll: null };
const docDot = { ok: 'on', warn: 'warn', bad: 'bad' };

async function docLoad(cloud = true) {
  DOC.loading = true; DOC.paint();
  try { DOC.r = await (await fetch('/api/doctor' + (cloud ? '' : '?cloud=0'))).json(); } catch { DOC.msg = { bad: true, text: 'Could not run the checks.' }; }
  DOC.loading = false; DOC.paint();
  return DOC.r;
}
function docStopPoll() { if (DOC.poll) { clearInterval(DOC.poll); DOC.poll = null; } }
// macOS and Linux: Ollama is installed by hand; check every few seconds until it answers.
function docStartPoll() {
  if (DOC.poll) return; let n = 0;
  DOC.poll = setInterval(async () => {
    if (++n > 100 || !document.body.contains(document.querySelector('[data-doc-root]'))) return docStopPoll();
    try { const r = await (await fetch('/api/doctor?cloud=0')).json(); const o = r.rows.find((x) => x.id === 'ollama'); if (o?.status === 'ok') { DOC.r = r; docStopPoll(); DOC.paint(); } } catch {}
  }, 4000);
}
const docCopy = (c) => `<div class="st-cmd"><code>${esc(c)}</code><button class="link-btn" data-doc="copy" data-c="${esc(c)}">${DOC.copied === c ? 'Copied' : 'Copy'}</button></div>`;

// The install panel for a missing Ollama.
function docInstallHtml() {
  const p = DOC.r?.install; if (!p) return '';
  if (DOC.inst?.running) {
    const i = DOC.inst, label = { download: 'Downloading the installer', verify: 'Checking the signature', install: 'Installing Ollama', 'install-window': 'Follow the installer window', detect: 'Looking for Ollama' }[i.phase] || 'Working';
    return `<div class="fr-line"><span class="spin"></span>${label}${i.pct != null ? ` ${i.pct}%` : ''}</div><div class="fr-bar"><i style="width:${i.pct ?? 6}%"></i></div>`;
  }
  if (p.auto) return `${DOC.inst?.error ? `<div class="setup-msg bad">${esc(DOC.inst.error)}</div>` : ''}
    ${DOC.consent ? `<p class="fr-p">${esc(p.note)} It checks the installer is signed by Ollama first. Nothing runs until you click.</p><div class="fr-acts"><button class="btn primary" data-doc="install-go">Download and install</button><button class="link-btn" data-doc="install-no">Cancel</button></div>`
      : '<div class="fr-acts"><button class="btn" data-doc="install-ask">Install Ollama</button></div>'}`;
  docStartPoll();
  return `<p class="fr-p">${esc(p.note)}</p>${docCopy(p.command)}<div class="fr-acts"><a class="btn" href="${esc(p.link)}" target="_blank" rel="noopener">Open the download page</a></div><div class="fr-line"><span class="spin"></span>Waiting for Ollama to appear</div>`;
}
function docHtml({ compact = false } = {}) {
  const r = DOC.r;
  if (!r) return `<div class="fr-line" data-doc-root><span class="spin"></span>Checking this computer</div>`;
  const label = { ok: 'Fine', warn: 'Note', bad: 'Needs attention' };
  const rows = r.rows.map((x) => {
    const act = { 'install-ollama': ['Install', 'install-open'], 'pull-model': ['Install model', 'pull-model'], 'pull-embed': ['Install', 'pull-embed'], recheck: ['Check again', 'reload'], 'open-settings': ['Settings', 'settings'] }[x.action];
    const busy = DOC.busy === x.action;
    return `<li class="doc-row ${x.status}"><i class="m-dot ${docDot[x.status]}" title="${label[x.status]}"></i><div class="doc-t"><b>${esc(x.label)}</b><span>${esc(x.detail)}</span>${x.fix && x.status !== 'ok' ? `<em>${esc(x.fix)}</em>` : ''}</div>${act && x.status !== 'ok' ? `<button class="link-btn" data-doc="${act[1]}" ${DOC.busy ? 'disabled' : ''}>${busy ? 'Working' : act[0]}</button>` : ''}</li>`;
  }).join('');
  const needInstall = DOC.consent || DOC.inst || DOC.poll;
  const pull = DOC.pull;
  return `<div data-doc-root>
    <div class="doc-hw">${esc(r.hardware.recommended.text)}</div>
    <ul class="doc-rows">${rows}</ul>
    ${pull ? `<div class="fr-line"><span class="spin"></span>Downloading ${esc(pull.model || '')}${pull.pct != null ? ` ${pull.pct}%` : ''}</div><div class="fr-bar"><i style="width:${pull.pct ?? 6}%"></i></div>` : ''}
    ${DOC.msg ? `<div class="setup-msg ${DOC.msg.bad ? 'bad' : 'good'}">${esc(DOC.msg.text)}</div>` : ''}
    ${needInstall ? `<div class="doc-inst">${docInstallHtml()}</div>` : ''}
    <div class="doc-foot"><span>Node ${esc(r.versions.node)}, CodeArch ${esc(r.versions.codearch)}, Ollama ${esc(r.versions.ollama || 'not running')}</span><button class="link-btn" data-doc="reload" ${DOC.loading ? 'disabled' : ''}>${DOC.loading ? 'Checking' : 'Check again'}</button></div></div>`;
}
async function docPull(models) {
  DOC.pull = { model: models[0], pct: null }; DOC.msg = null; DOC.paint();
  let fail = '';
  await streamSSE('/api/firstrun/pull', { models }, {
    progress: (d) => { DOC.pull = { model: d.model, pct: d.pct }; DOC.paint(); },
    fail: (d) => { fail = d.error; }, done: (d) => { if (!d.ok) fail = (d.failed || []).map((x) => `${x.model}: ${x.error}`).join(' '); }, error: (m) => { fail = m; },
  });
  DOC.pull = null; DOC.msg = fail ? { bad: true, text: fail } : { text: 'Installed.' };
  await docLoad(false);
}
async function docInstall() {
  DOC.consent = false; DOC.inst = { running: true, phase: 'download', pct: 0 }; DOC.paint();
  let fail = '', ok = false;
  await streamSSE('/api/firstrun/ollama-install', { consent: true }, {
    progress: (d) => { DOC.inst = { running: true, phase: d.phase, pct: d.pct }; DOC.paint(); },
    fail: (d) => { fail = d.error; }, done: () => { ok = true; }, error: (m) => { fail = m; },
  });
  DOC.inst = ok ? null : { error: fail || 'The install did not finish.' };
  if (ok) DOC.msg = { text: 'Ollama is installed.' };
  await docLoad(false);
}
// Returns true when it handled the click. Hosts call it for any [data-doc] element.
async function docClick(a) {
  const k = a.dataset.doc;
  if (k === 'reload') { DOC.msg = null; await docLoad(true); return true; }
  if (k === 'install-open' || k === 'install-ask') { DOC.consent = !!DOC.r?.install?.auto; DOC.inst = null; DOC.paint(); if (!DOC.consent) docStartPoll(); return true; }
  if (k === 'install-no') { DOC.consent = false; DOC.paint(); return true; }
  if (k === 'install-go') { await docInstall(); return true; }
  if (k === 'pull-model') { await docPull([DOC.r?.hardware?.recommended?.model || 'qwen3:1.7b']); return true; }
  if (k === 'pull-embed') { await docPull(['nomic-embed-text']); return true; }
  if (k === 'settings') { $('#sheet')?.classList.add('hidden'); if (typeof openSettings === 'function') openSettings(); return true; }
  if (k === 'copy') { try { await navigator.clipboard.writeText(a.dataset.c); DOC.copied = a.dataset.c; DOC.paint(); setTimeout(() => { DOC.copied = ''; DOC.paint(); }, 1400); } catch {} return true; }
  return false;
}
