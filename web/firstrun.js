/* First run, on the home screen: a compact four step card (mode, editor, health check, first repository). 1) how explanations work (local models, cloud
   AI or both), 2) which editor opens files, 3) open the first repository. Skippable, and reopened from
   Settings ("Run first-time setup again"). It replaces the old setup window. Prefix: fr. */
const FR = { models: {}, step: 1, mode: 'local', ol: null, s: null, pull: null, key: '', provider: 'anthropic', msg: null, busy: '', open: false };
const frDone = () => { try { return localStorage.getItem('ca-fr') === '1'; } catch { return false; } };
const frMark = () => { try { localStorage.setItem('ca-fr', '1'); } catch {} postJson('/api/settings/save', { setupDone: true }).catch(() => {}); };
const FR_SIZES = { 'qwen3:0.6b': '0.5 GB', 'qwen3:1.7b': '1.4 GB', 'qwen3:4b': '2.5 GB' };
// The reading model is the one that fits this computer (hardware check), not a fixed one.
const frRec = () => DOC.r?.hardware?.recommended?.model || 'qwen3:1.7b';
const frModels = () => [[frRec(), 'Reads and explains every function', FR_SIZES[frRec()] || '1.4 GB'], ['nomic-embed-text', 'Finds code by meaning', '270 MB']];
const FR_SAMPLES = [['sindresorhus/p-limit', 'Tiny, about 5 files'], ['tj/commander.js', 'A command line library']];

async function frShow(force) {
  if (!force && (frDone() || !S.firstRun)) return;
  const home = $('#home'); if (!home) return;
  let host = $('#frCard');
  if (!host) { host = document.createElement('section'); host.id = 'frCard'; host.setAttribute('aria-label', 'First time setup'); $('#homeRecent').after(host); host.addEventListener('click', frClick); host.addEventListener('change', frChange); host.addEventListener('input', (e) => { if (e.target.id === 'frKey') FR.key = e.target.value; }); host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'frKey') { e.preventDefault(); frSaveKey(); } }); }
  FR.open = true; FR.step = 1; host.classList.remove('hidden'); document.body.classList.add('fr-on');
  try { FR.s = await (await fetch('/api/settings')).json(); FR.provider = FR.s.provider || FR.s.active || 'anthropic'; FR.mode = FR.s.localOnly ? 'local' : FR.s.local?.off ? 'cloud' : (FR.s.keys.anthropic.set || FR.s.keys.openai.set) ? 'both' : 'local'; } catch {}
  DOC.paint = frPaint; docLoad(false); frPaint(); frOllama();
}
async function frOllama() { FR.ol = { pending: true }; frPaint(); FR.ol = await postJson('/api/settings/ollama', {}).catch(() => ({ up: false, models: [], embed: {} })); frPaint(); }
function frHide(mark) { docStopPoll(); FR.open = false; document.body.classList.remove('fr-on'); $('#frCard')?.classList.add('hidden'); if (mark) frMark(); }

// Install panel for the "Ollama is not running" box: only when it is not installed, or an install is under way.
function docInstallHtmlOrAsk() {
  const need = DOC.r?.rows.find((x) => x.id === 'ollama')?.action === 'install-ollama';
  return need || DOC.consent || DOC.inst || DOC.poll ? docInstallHtml() : '';
}
// After a key works: the provider's real models for the main and the fast pick.
function frPickers(set) {
  const list = FR.models[FR.provider]; if (!set || !list?.length) return '';
  const cur = FR.s?.model || '', fast = FR.s?.fastModel || '';
  const opts = (c, blank) => '<option value="">' + blank + '</option>' + [...new Set([...(c ? [c] : []), ...list])].map((m) => '<option value="' + esc(m) + '"' + (m === c ? ' selected' : '') + '>' + esc(m) + '</option>').join('');
  return '<div class="fr-pick"><label>Main model<select class="sh-in" id="frModel">' + opts(cur, 'Automatic') + '</select></label><label>Fast model<select class="sh-in" id="frFast">' + opts(fast, 'Automatic') + '</select></label></div>';
}
function frLocalBody() {
  const ol = FR.ol, p = FR.pull;
  const have = new Set([...(ol?.models || []), ...(!ol?.up ? ol?.engine?.models || [] : [])].map((m) => m.replace(/:latest$/, ''))); const hasM = (n) => have.has(n.replace(/:latest$/, '')) || (n === 'nomic-embed-text' && ol?.embed?.installed);
  const need = frModels().filter(([n]) => !hasM(n));
  if (!ol || ol.pending) return '<div class="fr-line"><span class="spin"></span>Looking for Ollama on this computer</div>';
  if (!ol.up && ol.engine?.ready && (DOC.eng?.running || need.some(([n]) => !ol.engine.models.includes(n)))) return `<div class="fr-line"><i class="m-dot on"></i>The built-in engine runs the models. Ollama is not needed.</div><div class="doc-inst" data-doc-root>${DOC.eng?.running || DOC.eng?.error ? docEngineHtml() : `<p class="fr-p">Still to download: ${need.filter(([n]) => !ol.engine.models.includes(n)).map(([n]) => esc(n)).join(', ')}.</p>${docEngineHtml()}`}</div>`;
  if (!ol.up && ol.engine?.ready) return '<div class="fr-line"><i class="m-dot on"></i>The built-in engine is ready. Nothing leaves this computer.</div>';
  if (!ol.up) return `<div class="fr-line"><i class="m-dot off"></i>Ollama is not running.</div><p class="fr-p">CodeArch can run the models itself with its built-in engine: a one time download, no install. If Ollama is installed, start it and check again: it is used first.</p><div class="doc-inst" data-doc-root>${docEngineHtml()}</div>${DOC.r && !DOC.eng?.running && docInstallHtmlOrAsk() && (DOC.consent || DOC.inst || DOC.poll) ? `<div class="doc-inst" data-doc-root>${docInstallHtmlOrAsk()}</div>` : ''}<div class="fr-acts"><button class="btn" data-fr="recheck">Check again</button>${DOC.r && !DOC.eng?.running && !(DOC.consent || DOC.inst || DOC.poll) ? '<button class="link-btn" data-doc="install-open">Install Ollama instead</button>' : ''}</div>`;
  if (p && p.running) return `<div class="fr-line"><span class="spin"></span>Downloading ${esc(p.model || '')}${p.pct != null ? ` ${p.pct}%` : ''}</div><div class="fr-bar"><i style="width:${p.pct ?? 6}%"></i></div><p class="fr-p">${esc(p.status || '')}</p>`;
  if (!need.length) return '<div class="fr-line"><i class="m-dot on"></i>Both models are installed. Nothing leaves this computer.</div>';
  return `<div class="fr-line"><i class="m-dot on"></i>Ollama is running.</div>
    ${DOC.r ? `<p class="fr-p">${esc(DOC.r.hardware.recommended.text)}</p>` : ''}
    <ul class="fr-models">${need.map(([n, d, sz]) => `<li><b class="mono">${esc(n)}</b><span>${esc(d)}</span><em>${sz}</em></li>`).join('')}</ul>
    ${p?.error ? `<div class="setup-msg bad">${esc(p.error)}</div>` : ''}
    <p class="fr-p">Clicking install downloads ${need.length === 1 ? 'this model' : 'these models'} through Ollama, about ${need.length === 2 ? '1.7 GB' : need[0][2]} in total, and stores ${need.length === 1 ? 'it' : 'them'} on this computer. Nothing about your code is sent anywhere.</p>
    <div class="fr-acts"><button class="btn primary" data-fr="install">Install ${need.length === 1 ? 'the model' : 'models'}</button></div>`;
}
function frCloudBody() {
  const s = FR.s, set = s?.keys?.[FR.provider]?.set;
  return `<div class="seg wide" data-fr-seg>${[['anthropic', 'Anthropic'], ['openai', 'OpenAI']].map(([k, n]) => `<button data-fr-prov="${k}" class="${FR.provider === k ? 'on' : ''}">${n}</button>`).join('')}</div>
    ${set ? `<div class="fr-line"><i class="m-dot on"></i>A key is saved, ends in <b class="mono">${esc(s.keys[FR.provider].last4)}</b>.</div>` : ''}
    <div class="sh-row"><input class="sh-in mono" id="frKey" type="password" autocomplete="off" spellcheck="false" placeholder="${set ? 'Paste a new key to replace it' : FR.provider === 'openai' ? 'sk-...' : 'sk-ant-...'}" value="${esc(FR.key)}"><button class="btn" data-fr="key" ${FR.busy === 'key' ? 'disabled' : ''}>${FR.busy === 'key' ? 'Testing' : 'Test and save'}</button></div>
    ${frPickers(set)}
    ${FR.msg ? `<div class="setup-msg ${FR.msg.bad ? 'bad' : 'good'}">${esc(FR.msg.text)}</div>` : ''}
    <p class="fr-p">Selected code is sent to ${FR.provider === 'openai' ? 'OpenAI' : 'Anthropic'} to write explanations. The key stays on this computer.</p>`;
}
function frPaint() {
  const host = $('#frCard'); if (!host || !FR.open) return;
  const st = FR.step, dots = [1, 2, 3, 4].map((n) => `<button class="fr-dot ${n === st ? 'on' : n < st ? 'done' : ''}" data-fr-step="${n}" aria-label="Step ${n}" ${n === st ? 'aria-current="step"' : ''}><span>${n < st ? '' : n}</span></button>`).join('<i></i>');
  let body = '';
  if (st === 1) {
    body = `<h3>How should explanations work?</h3><div class="fr-modes" role="radiogroup">${[['local', 'Local only', 'Free and private'], ['cloud', 'Cloud AI', 'Best writing, needs a key'], ['both', 'Both', 'Local first, cloud for hard parts']].map(([k, t, d]) => `<button role="radio" aria-checked="${FR.mode === k}" class="${FR.mode === k ? 'on' : ''}" data-fr-mode="${k}"><b>${t}</b><span>${d}</span></button>`).join('')}</div>
      ${FR.mode !== 'cloud' ? `<div class="fr-box"><div class="fr-bh">Local models</div>${frLocalBody()}</div>` : ''}
      ${FR.mode !== 'local' ? `<div class="fr-box"><div class="fr-bh">Cloud AI</div>${frCloudBody()}</div>` : ''}`;
  } else if (st === 2) {
    const found = ED.found || [], cur = edChoice();
    body = `<h3>Which editor do you use?</h3><p class="fr-p">File and function links open here, at the right line.${found.length ? ` Found on this computer: ${found.map((f) => esc(f.label)).join(', ')}.` : ''}</p>
      <div class="fr-eds">${ED.list.map(([id, n]) => `<button class="${id === cur ? 'on' : ''}" data-fr-ed="${id}">${n}${found.some((f) => f.id === id) ? '<i class="m-dot on"></i>' : ''}</button>`).join('')}</div>`;
  } else if (st === 3) {
    body = '<h3>Health check</h3><p class="fr-p">Everything CodeArch needs, and a fix for anything that is missing. You can run this again from Settings.</p>' + docHtml();
  } else {
    body = `<h3>Open your first repository</h3><p class="fr-p">Type a GitHub link or folder above, or try a small one.</p>
      <div class="fr-samples">${FR_SAMPLES.map(([t, d]) => `<button data-fr-sample="${esc(t)}"><b class="mono">${esc(t)}</b><span>${esc(d)}</span></button>`).join('')}</div>`;
  }
  const nextLabel = st === 4 ? 'Done' : 'Continue';
  host.innerHTML = `<div class="fr-head"><div class="fr-steps">${dots}</div><span class="fr-ey">First time setup</span><span class="grow"></span><button class="link-btn" data-fr="skip">Skip</button></div>
    <div class="fr-body">${body}</div>
    <div class="fr-foot">${st > 1 ? '<button class="link-btn" data-fr="back">Back</button>' : ''}<span class="grow"></span><button class="btn primary" data-fr="next" ${FR.pull?.running ? 'disabled' : ''}>${nextLabel}</button></div>`;
}
async function frApplyMode() {
  const m = FR.mode;
  await postJson('/api/settings/save', { localOnly: m === 'local', local: { off: m === 'cloud' } }).catch(() => {});
  try { S.setupInfo = await (await fetch('/api/setup')).json(); if (typeof renderModels === 'function') renderModels(); } catch {}
}
async function frSaveKey() {
  const v = (FR.key || '').trim(); if (!v) { FR.msg = { bad: true, text: 'Paste the key first.' }; return frPaint(); }
  FR.busy = 'key'; FR.msg = null; frPaint();
  const r = await postJson('/api/settings/test', { provider: FR.provider, key: v }).catch(() => ({ ok: false, error: 'Could not reach CodeArch.' }));
  if (r.ok) {
    const saved = await postJson('/api/settings/save', { keys: { [FR.provider]: v }, provider: FR.provider, model: r.model || '' }).catch(() => ({ error: 'Could not save.' }));
    if (saved.error) FR.msg = { bad: true, text: saved.error }; else { FR.models[FR.provider] = r.models || []; FR.s = saved; FR.key = ''; FR.msg = { text: 'The key works and is saved.' }; }
  } else FR.msg = { bad: true, text: r.error || 'The provider rejected that key.' };
  FR.busy = ''; frPaint();
}
async function frInstall() {
  FR.pull = { running: true, status: 'Starting', pct: null }; frPaint();
  const need = frModels().map((m) => m[0]).filter((n) => !((FR.ol?.models || []).some((x) => x.replace(/:latest$/, '') === n) || (n === 'nomic-embed-text' && FR.ol?.embed?.installed)));
  let fail = '';
  await streamSSE('/api/firstrun/pull', { models: need }, {
    progress: (d) => { FR.pull = { running: true, model: d.model, status: d.status, pct: d.pct }; frPaint(); },
    fail: (d) => { fail = d.error; },
    done: (d) => { if (!d.ok) fail = (d.failed || []).map((x) => `${x.model}: ${x.error}`).join(' '); },
    error: (m) => { fail = m; },
  });
  FR.pull = fail ? { error: fail } : null;
  await frOllama();
  if (!fail) postJson('/api/settings/ollama', {}).catch(() => {});
}
function frClick(e) {
  const t = e.target;
  const dc = t.closest('[data-doc]'); if (dc) { DOC.paint = frPaint; docClick(dc); return; }
  const m = t.closest('[data-fr-mode]'); if (m) { FR.mode = m.dataset.frMode; FR.msg = null; return frPaint(); }
  const pv = t.closest('[data-fr-prov]'); if (pv) { FR.provider = pv.dataset.frProv; FR.msg = null; FR.key = ''; return frPaint(); }
  const ed = t.closest('[data-fr-ed]'); if (ed) { edSet('ca-editor', ed.dataset.frEd); edSet('ca-editor-cli', ''); return frPaint(); }
  const sm = t.closest('[data-fr-sample]'); if (sm) { frHide(true); return openTarget(sm.dataset.frSample); }
  const stp = t.closest('[data-fr-step]'); if (stp && !FR.pull?.running) { FR.step = +stp.dataset.frStep; return frPaint(); }
  const a = t.closest('[data-fr]'); if (!a) return;
  const k = a.dataset.fr;
  if (k === 'skip') return frHide(true);
  if (k === 'back') { FR.step = Math.max(1, FR.step - 1); return frPaint(); }
  if (k === 'recheck') return frOllama();
  if (k === 'install') return frInstall();
  if (k === 'key') return frSaveKey();
  if (k === 'next') {
    if (FR.step === 1) { frApplyMode(); FR.step = 2; if (!edGet() && ED.found?.[0]) edSet('ca-editor', ED.found[0].id); return frPaint(); }
    if (FR.step === 2) { FR.step = 3; DOC.paint = frPaint; docLoad(true); return frPaint(); }
    if (FR.step === 3) { FR.step = 4; return frPaint(); }
    frHide(true); $('#homeInput')?.focus();
  }
}
async function frChange(e) {
  const id = e.target.id; if (id !== 'frModel' && id !== 'frFast') return;
  const saved = await postJson('/api/settings/save', id === 'frModel' ? { model: e.target.value } : { fastModel: e.target.value }).catch(() => null);
  if (saved && !saved.error) FR.s = saved;
}
function frRefresh() { if (FR.open && $('#frCard')) frPaint(); }
// Settings: reopen it.
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-fr-open]')) return;
  $('#sheet')?.classList.add('hidden');
  if (S.G) { try { sessionStorage.setItem('ca-fr-again', '1'); } catch {} location.href = '/?home=1'; return; }
  frShow(true);
});
{ let again = false; try { again = sessionStorage.getItem('ca-fr-again') === '1'; sessionStorage.removeItem('ca-fr-again'); } catch {} if (again) setTimeout(() => frShow(true), 500); }

// codearch --setup opens the page with ?setup=1: show the setup card even after it was finished once.
if (new URLSearchParams(location.search).get('setup') === '1') { const go = () => setTimeout(() => frShow(true), 300); if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else go(); }
