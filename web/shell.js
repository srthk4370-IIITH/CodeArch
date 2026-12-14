/* CodeArch shell: the models pill and its panel, settings, the search palette, and the card that
   explains a call when you hover it in the code. Loaded last; uses app.js helpers. */

/* ---------- models: what has read the code, in one pill ---------- */
// How much of the repository the models have read: functions, file links and call sites.
function coverage() {
  const G = S.G; if (!G) return null;
  let n = 0, r = 0, ai = 0;
  for (const f of Object.values(G.files)) for (const fn of uniqFns(f)) { if (fn.tier === 'trivial') continue; n++; const b = readBy(fn); if (b) r++; if (b === 'cloud') ai++; }
  const links = G.edges.filter((e) => !e.typeOnly && e.from !== e.to).length;
  const linksRead = Object.keys(G.linkNotes || {}).length;
  return { n, r, ai, links, linksRead: Math.min(linksRead, links), calls: Object.keys(G.callNotes || {}).length };
}
function localState() {
  const L = S.local || {};
  // While it runs, the job's own progress: the background read covers the key functions only (the rest when
  // opened), so coverage of every function would sit near a third until it ends.
  const cv = S.G ? coverage() : null, pct = L.total ? Math.min(100, Math.floor((100 * L.done) / L.total)) : cv?.n ? Math.floor((100 * cv.r) / cv.n) : 0;
  if (L.status === 'running' && L.paused) return { cls: 'warn', text: L.paused === 'memory' ? 'Paused, low memory' : L.paused === 'away' ? 'Paused while CodeArch is not open' : 'Paused, laptop busy' };
  if (L.status === 'running' && L.background === false) return { cls: 'on', text: 'Reads what you open' };
  if (L.status === 'running') return { cls: 'busy', text: pct >= 100 ? 'Reading links' : `Reading ${pct}%` };
  if (L.status === 'checking') return { cls: 'busy', text: 'Starting' };
  if (L.status === 'done') return { cls: 'on', text: 'All read' };
  if (L.status === 'gpu-busy') return { cls: 'warn', text: 'GPU busy' };
  if (L.status === 'error') return { cls: 'bad', text: 'Stopped' };
  if (L.status === 'off') return { cls: 'off', text: 'Local off' };
  return { cls: 'off', text: 'Models' };
}
function renderModels() {
  if (!S.G) {
    // Home: whether a cloud key is saved, from the setup info.
    const i = S.setupInfo, b = $('#homeModels'); if (!b) return;
    if (!i) { fetch('/api/setup').then((r) => r.json()).then((x) => { S.setupInfo = x; renderModels(); }).catch(() => {}); return; }
    const ai = i.has.anthropic || i.has.openai;
    b.querySelector('.m-dot').className = `m-dot ${ai ? 'on' : 'off'}`;
    b.querySelector('span').textContent = ai ? `${i.provider === 'openai' ? 'OpenAI' : 'Anthropic'} ready` : 'Add an AI key';
    return;
  }
  const st = localState();
  $('#modelsBtn .m-dot').className = `m-dot ${st.cls}`;
  $('#modelsLabel').textContent = st.text;
  if (S.activityOpen) renderActivity();
}
const fmtK = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n || 0));
// The panel under the pill: the local model, what it covered, the cloud model and its tokens, what was just written.
// Why the read waits for memory, in numbers, and the two ways out: run anyway, or a smaller model.
const fmtMB = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(0, Math.round(mb || 0))} MB`);
function memNote(L) {
  const m = L.mem; if (!m) return '';
  const d = m.degraded && m.degraded.why === 'memory' ? `<p class="mp-note">Switched to ${esc(m.degraded.to)} to use less memory.</p>` : '';
  if (L.paused !== 'memory') return d;
  // The panel is redrawn on every poll: a running install or switch keeps its label (S.memBusy).
  const small = S.memBusy ? `<button class="btn" disabled>${esc(S.memBusy)}</button>` : m.usingSmall ? '' : m.smallInstalled ? `<button class="btn" data-mp="small">Use the smaller model</button>` : `<button class="btn" data-mp="install-small">Install ${esc(m.small)} (0.5 GB)</button>`;
  return `${d}<p class="mp-note">Waiting for memory: ${fmtMB(m.freeMB)} free${m.modelMB ? `, the model holds ${fmtMB(m.modelMB)}` : ''}${m.unloaded ? ' (unloaded until there is room)' : ''}. ${esc(m.reason ? m.reason[0].toUpperCase() + m.reason.slice(1) + '.' : '')} It goes on by itself above ${fmtMB(m.resumeMB)} free.</p>${typeof m.lean === 'string' ? `<p class="mp-note muted">${esc(m.lean)}</p>` : ''}<div class="mp-acts"><button class="btn" data-mp="override">Run anyway</button>${small}</div>`;
}
renderActivity = function () {
  const el = $('#activity'); if (!el) return;
  el.classList.toggle('hidden', !S.activityOpen);
  if (!S.activityOpen || !S.G) return;
  const L = S.local || {}, st = localState(), cv = coverage();
  const bar = (a, b) => `<div class="mp-bar"><i style="width:${b ? Math.round((100 * a) / b) : 0}%"></i></div>`;
  const now = (L.now || []).map((id) => (id.startsWith('call:') ? `why ${id.slice(5).split('>').map((x) => x.split('#')[1]).join(' calls ')}` : id.includes('#') ? `${id.split('#')[1]} in ${base(id.split('#')[0])}` : id.startsWith('conc:') ? `ideas in ${base(id.slice(5))}` : id.startsWith('link:') ? `why ${id.slice(5).split('>').map(base).join(' uses ')}` : id.startsWith('mlink:') ? 'how two parts connect' : id.startsWith('area:') ? 'what an area does' : id)).slice(0, 2);
  const u = S.status.usage?.today, ai = S.status.ai;
  const off = L.status === 'off' || L.status === 'error';
  el.innerHTML = `<div class="mp-sec"><div class="mp-h"><span class="m-dot ${st.cls}"></span><b>Local model</b><span class="muted">${esc(L.model || '')}${L.device ? ` · ${esc(L.device)}` : ''}${L.speed ? ` · ${L.speed} tok/s` : ''}</span></div>
      ${off ? `<p class="mp-note">${esc(L.status === 'error' ? L.error || 'It stopped.' : L.reason === 'off' ? 'Turned off in Settings.' : `${L.reason || 'Not found'} at ${L.url || 'localhost:11434'}.`)}</p><div class="mp-acts"><button class="btn" data-mp="start">Try again</button><button class="btn" data-mp="settings">Settings</button></div>`
      : `${L.note ? `<p class="mp-note">${esc(L.note)}</p>` : ''}${memNote(L)}${now.length ? `<div class="mp-now"><span class="spin"></span>Reading ${now.map(esc).join(', ')}</div>` : ''}
      <div class="mp-row"><span>Functions</span>${bar(cv.r, cv.n)}<em>${cv.r} of ${cv.n}</em></div>
      <div class="mp-row"><span>File links</span>${bar(cv.linksRead, cv.links)}<em>${cv.linksRead} of ${cv.links}</em></div>
      ${cv.calls ? `<div class="mp-row"><span>Calls</span><em class="solo">${cv.calls} explained</em></div>` : ''}
      ${S.activeTab && S.G.files[S.activeTab] && S.view === 'code' ? `<div class="mp-acts"><button class="btn" data-mp="file">Read ${esc(base(S.activeTab))} next</button></div>` : ''}`}
    </div>
    <div class="mp-sec"><div class="mp-h"><span class="m-dot ${ai ? 'ai' : 'off'}"></span><b>Cloud AI</b><span class="muted">${ai ? esc(S.status.provider) + (S.status.model && S.status.model !== 'auto' ? ` · ${esc(S.status.model)}` : '') : 'No key'}</span></div>
      ${ai ? `<div class="mp-row"><span>Today</span><em class="solo">${u && (u.input || u.output) ? `${fmtK(u.input + u.output)} tokens, ${u.calls} requests${u.cached ? `, ${fmtK(u.cached)} from cache` : ''}` : 'Nothing spent yet'}</em></div>${cv.ai ? `<div class="mp-row"><span>Written</span><em class="solo">${plural(cv.ai, 'function')} explained</em></div>` : ''}`
      : '<div class="mp-acts"><button class="btn" data-mp="settings">Add a key</button></div>'}
    </div>
    ${S.localRecent?.length ? `<div class="mp-sec"><div class="mp-sub">Just written</div><div class="ac-list">${S.localRecent.slice(0, 6).map((x) => `<div class="ac-item" ${x.kind === 'fn' ? `data-goto="${esc(x.id)}"` : x.kind === 'file' || x.kind === 'conc' ? `data-sel="${esc(x.id)}"` : ''}><span class="ac-k">${KIND_WORD[x.kind] || x.kind}</span><b>${esc(nameOf(x))}</b><span>${esc(x.text || (x.items || []).map((y) => S.G.concepts[y.id]?.name || y.id).join(', '))}</span></div>`).join('')}</div></div>` : ''}
    <div class="mp-foot"><button class="link-btn" data-mp="settings">Models and keys</button></div>`;
};
KIND_WORD.call = 'Call';
const shNameOf0 = nameOf;
nameOf = function (u) { return u.kind === 'call' ? u.id.split('>').map((x) => x.split('#')[1]).join(' → ') : shNameOf0(u); };
$('#modelsBtn').addEventListener('click', (e) => { e.stopPropagation(); S.activityOpen = !S.activityOpen; renderActivity(); });
document.addEventListener('click', (e) => { if (S.activityOpen && !e.target.closest('#activity, #modelsBtn')) { S.activityOpen = false; renderActivity(); } });
$('#activity').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-mp]'); if (!b) return;
  e.stopPropagation();
  if (b.dataset.mp === 'settings') { S.activityOpen = false; renderActivity(); openSettings(); }
  if (b.dataset.mp === 'file') { focusLocal([...fileFnIds(S.activeTab), 'conc:' + S.activeTab]); b.textContent = 'Asked'; }
  if (b.dataset.mp === 'override') { b.disabled = true; await postJson('/api/local/action', { action: 'override' }).catch(() => {}); pollLocal(); }
  if ((b.dataset.mp === 'small' || b.dataset.mp === 'install-small') && !S.memBusy) {
    const show = (t) => { S.memBusy = t; renderActivity(); };
    const done = (t) => { show(t); setTimeout(() => { S.memBusy = null; renderActivity(); }, 4000); };
    if (b.dataset.mp === 'install-small') {
      show('Installing, about 0.5 GB');
      const r = await fetch('/api/firstrun/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: [S.local?.mem?.small || 'qwen3:0.6b'] }) }).then((x) => x.text()).catch(() => 'event: fail');
      if (/event: fail/.test(r)) return done('Install failed');
    }
    show('Switching');
    const r = await postJson('/api/local/action', { action: 'small' }).catch(() => null);
    done(r?.ok ? 'Switched' : 'Could not switch');
    pollLocal();
  }
  if (b.dataset.mp === 'start') { await postJson('/api/local/start', {}).catch(() => {}); S.localSeq = 0; S.local = { status: 'checking' }; renderModels(); pollLocal(); }
}, true);

/* ---------- settings: cloud AI, local model, GitHub, in one sheet ---------- */
async function openSettings(first = false) {
  const info = S.setupInfo = await (await fetch('/api/setup')).json();
  const W = { provider: info.has.anthropic || !info.has.openai ? info.provider : 'openai', key: '', models: null, model: info.model && info.model !== 'auto' ? info.model : '', gh: '', clearGh: false, msg: null, ghMsg: null, local: { ...info.local }, detect: null, busy: false };
  if (!info.has.anthropic && !info.has.openai && !first) W.provider = info.provider;
  const sheet = $('#sheet'), card = $('#setupCard');
  const close = () => { sheet.classList.add('hidden'); S.firstRun = false; };
  const P = { anthropic: { name: 'Anthropic', url: 'https://console.anthropic.com/settings/keys', ph: 'sk-ant-...' }, openai: { name: 'OpenAI', url: 'https://platform.openai.com/api-keys', ph: 'sk-...' }, none: { name: 'None' } };
  const detect = async () => { W.detect = { pending: true }; paint(); W.detect = await postJson('/api/setup/local', {}).catch(() => ({ ok: false, reason: 'Could not reach CodeArch' })); paint(); };
  function paint() {
    const p = P[W.provider], saved = W.provider !== 'none' && info.has[W.provider];
    const d = W.detect, lc = W.local;
    const installed = d?.models || [];
    const localLine = !d || d.pending ? '<span class="spin"></span>Looking for a local model' : d.ok ? `<span class="m-dot on"></span>${esc(d.model)} found at ${esc(d.url)}${d.serving === 'ours' ? ' <span class="muted">(started by CodeArch)</span>' : ''}` : `<span class="m-dot off"></span>${esc(d.serving === 'missing' ? 'Ollama is not installed' : d.reason || 'Not found')}${d.url ? ` at ${esc(d.url)}` : ''}`;
    card.innerHTML = `<div class="sh-h"><div><div class="eyebrow"><i></i>Settings</div><h2>Models and keys</h2></div><button class="icon-btn" data-a="close" title="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <section class="sh-sec"><div class="sh-t"><b>Cloud AI</b><span>Writes full explanations and answers questions. Maps, search and the local model work without it.</span></div>
        <div class="seg wide">${['anthropic', 'openai', 'none'].map((k) => `<button data-p="${k}" class="${W.provider === k ? 'on' : ''}">${P[k].name}${k !== 'none' && info.has[k] ? ' <i class="m-dot on"></i>' : ''}</button>`).join('')}</div>
        ${W.provider === 'none' ? '' : `<label class="sh-l" for="wKey">API key ${saved ? '<span class="muted">saved, paste a new one to replace it</span>' : `<a href="${p.url}" target="_blank" rel="noopener">get one</a>`}</label>
        <div class="sh-row"><input class="sh-in mono" id="wKey" type="password" autocomplete="off" spellcheck="false" placeholder="${saved ? '••••••••••••' : p.ph}" value="${esc(W.key)}"><button class="btn" data-a="verify" ${W.busy ? 'disabled' : ''}>${W.busy ? 'Checking' : 'Verify'}</button></div>
        ${W.models ? `<label class="sh-l" for="wModel">Model</label><select class="sh-in" id="wModel">${W.models.map((m) => `<option ${m === W.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>` : ''}
        ${W.msg ? `<div class="setup-msg ${W.msg.bad ? 'bad' : 'good'}">${esc(W.msg.text)}</div>` : ''}`}
      </section>
      <section class="sh-sec"><div class="sh-t"><b>Local model</b><span>Reads every function on this computer for free, and explains links and calls. Ollama or any OpenAI compatible server.</span></div>
        <div class="sh-status">${localLine}<button class="link-btn" data-a="detect">Check again</button></div>
        <label class="sh-check"><input type="checkbox" id="wLocalOn" ${lc.off ? '' : 'checked'}><span>Use a local model</span></label>
        ${lc.off ? '' : `<label class="sh-l" for="wLocalModel">Model</label><select class="sh-in" id="wLocalModel"><option value="">Pick automatically</option>${[...new Set([...installed, ...(lc.model ? [lc.model] : [])])].map((m) => `<option value="${esc(m)}" ${m === lc.model ? 'selected' : ''}>${esc(m)}${d && !d.pending && !installed.includes(m) ? ' (not installed)' : ''}</option>`).join('')}</select>
        ${!installed.length && d && !d.pending ? `<div class="sh-hint">Install one: <code>ollama pull ${esc(info.local.ladder?.[0]?.id || 'qwen3:1.7b')}</code>${info.local.ladder?.length ? ` <span class="muted">(${esc(info.local.ladder[0].size)}; ${esc(info.local.ladder[2]?.id || '')} for a CPU)</span>` : ''}</div>` : ''}
        <label class="sh-check"><input type="checkbox" id="wBg" ${lc.background ? 'checked' : ''}><span>Read the whole repository on its own <em>off: only what you open</em></span></label>
        <div class="sh-two"><div><label class="sh-l" for="wDevice">Run on</label><select class="sh-in" id="wDevice"><option value="auto" ${lc.device !== 'cpu' ? 'selected' : ''}>GPU when free</option><option value="cpu" ${lc.device === 'cpu' ? 'selected' : ''}>CPU only</option></select></div>
          <div><label class="sh-l" for="wBusy">When the GPU is busy</label><select class="sh-in" id="wBusy">${[['cpu', 'Use the CPU'], ['ask', 'Ask me'], ['skip', 'Skip'], ['gpu', 'Use it anyway']].map(([v, t]) => `<option value="${v}" ${lc.gpuBusy === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div></div>
        <label class="sh-l" for="wUrl">Server address</label><input class="sh-in mono" id="wUrl" value="${esc(lc.url || '')}" spellcheck="false">`}
      </section>
      <section class="sh-sec"><div class="sh-t"><b>GitHub</b><span>Optional. Private repositories, more issues, no rate limits.</span></div>
        <div class="sh-row"><input class="sh-in mono" id="wGh" type="password" autocomplete="off" spellcheck="false" placeholder="${info.has.github ? '••••••••••••' : 'github_pat_...'}" value="${esc(W.gh)}" ${W.clearGh ? 'disabled' : ''}>${info.has.github ? `<button class="btn" data-a="clear-gh">${W.clearGh ? 'Keep it' : 'Remove'}</button>` : ''}</div>
        ${W.ghMsg ? `<div class="setup-msg ${W.ghMsg.bad ? 'bad' : 'good'}">${esc(W.ghMsg.text)}</div>` : ''}
      </section>
      <div class="sh-foot"><span class="grow"></span><button class="btn" data-a="close">Cancel</button><button class="btn primary" data-a="save">Save</button></div>`;
  }
  const read = () => {
    const v = (id) => $('#' + id)?.value;
    if ($('#wKey')) W.key = v('wKey').trim();
    if ($('#wModel')) W.model = v('wModel');
    if ($('#wGh') && !W.clearGh) W.gh = v('wGh').trim();
    if ($('#wLocalOn')) W.local.off = !$('#wLocalOn').checked;
    if ($('#wLocalModel')) W.local.model = v('wLocalModel');
    if ($('#wBg')) W.local.background = $('#wBg').checked;
    if ($('#wDevice')) W.local.device = v('wDevice');
    if ($('#wBusy')) W.local.gpuBusy = v('wBusy');
    if ($('#wUrl')) W.local.url = v('wUrl').trim();
  };
  async function verify() {
    if (!W.key && !info.has[W.provider]) { W.msg = { bad: true, text: 'Paste your key first.' }; return paint(); }
    W.busy = true; paint();
    const r = await postJson('/api/setup/verify', { kind: W.provider, key: W.key }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' }));
    W.busy = false;
    if (!r.ok) W.msg = { bad: true, text: r.error }; else { W.models = r.models; W.model = W.model && r.models.includes(W.model) ? W.model : r.model; W.msg = { text: 'Key works.' }; }
    paint();
  }
  async function save() {
    read();
    if (W.key && !W.models && W.provider !== 'none') { await verify(); if (!W.models) return; }
    if (W.gh) {
      const r = await postJson('/api/setup/verify', { kind: 'github', key: W.gh }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' }));
      if (!r.ok) { W.ghMsg = { bad: true, text: r.error }; return paint(); }
    }
    const b = { githubToken: W.gh, clearGithub: W.clearGh };
    if (W.provider !== 'none') { b.provider = W.provider; if (W.model) b.model = W.model; if (W.key) b[W.provider === 'openai' ? 'openaiKey' : 'anthropicKey'] = W.key; }
    const changedLocal = ['url', 'model', 'off', 'background', 'device', 'gpuBusy'].some((k) => W.local[k] !== info.local[k]);
    if (changedLocal) b.local = W.local;
    const r = await postJson('/api/setup/save', b).catch(() => ({ error: 'Could not reach CodeArch' }));
    if (r.error) { W.msg = { bad: true, text: r.error }; return paint(); }
    const cloudChanged = !!(W.key || (W.model && W.model !== info.model) || W.provider !== info.provider);
    S.setupInfo = r; close();
    if (!S.G) return renderModels();
    if (cloudChanged) return location.reload();
    if (changedLocal) { S.localSeq = 0; S.local = { status: 'checking' }; renderModels(); setTimeout(pollLocal, 400); }
  }
  card.onclick = (e) => {
    const c = e.target.closest('[data-p]');
    if (c) { read(); W.provider = c.dataset.p; W.models = null; W.key = ''; W.msg = null; return paint(); }
    const a = e.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'close') return close();
    if (k === 'verify') { read(); return verify(); }
    if (k === 'detect') { read(); return detect(); }
    if (k === 'clear-gh') { read(); W.clearGh = !W.clearGh; W.gh = ''; return paint(); }
    if (k === 'save') return save();
  };
  card.onchange = (e) => { if (e.target.id === 'wLocalOn') { read(); paint(); } };
  card.oninput = (e) => { if (e.target.id === 'wKey' && W.models) { W.models = null; W.msg = null; } };
  card.onkeydown = (e) => { if (e.key === 'Enter' && e.target.matches('input[type=password], input.sh-in')) { e.preventDefault(); if (e.target.id === 'wKey') { read(); verify(); } else save(); } };
  sheet.onclick = (e) => { if (e.target === sheet) close(); };
  sheet.classList.remove('hidden');
  paint();
  detect();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').classList.contains('hidden')) { $('#sheet').classList.add('hidden'); S.firstRun = false; } });

/* ---------- search palette ---------- */
function openPalette() {
  if (!S.G) return;
  $('#palette').classList.remove('hidden');
  const o = $('#omni'); o.focus(); o.select(); runOmni();
}
$('#searchBtn').addEventListener('click', openPalette);
$('#palette').addEventListener('mousedown', (e) => { if (e.target.id === 'palette') closeOmni(); });


/* ---------- calls explained where they happen ---------- */
// Hovering a call in the code: what the called function does (instant, from what is already read),
// why it is called here (the local model, asked on first hover and kept), and a way to go deeper.
const hc = $('#hoverCard');
let hcTimer = null, hcHide = null;
function callAt(path, line, name) {
  const f = S.G.files[path]; if (!f) return null;
  const host = f.functions.filter((fn) => fn.line <= line && (fn.end || fn.line) >= line).sort((a, b) => (a.end - a.line) - (b.end - b.line))[0];
  if (!host) return null;
  const callee = [...new Set(host.out || [])].find((c) => shortFn(c.split('#')[1]) === name);
  return callee ? { caller: `${path}#${host.name}`, callee, host } : null;
}
function paintCall(c) {
  const fn = fnById(c.callee); if (!fn) return;
  const [p] = c.callee.split('#');
  const key = `${c.caller}>${c.callee}`;
  const note = S.G.callNotes?.[key];
  const L = S.local || {};
  const reading = !note && ['running', 'checking', 'done'].includes(L.status);
  if (reading) focusLocal(['call:' + key]);
  const use = c.host.outUse?.[c.callee];
  const src = fn.llmBy === 'cloud' ? '<span class="src-tag ai">AI</span>' : fn.llm ? '<span class="src-tag local">Local</span>' : '<span class="src-tag">From the code</span>';
  const deep = S.status.ai && fn.tier !== 'trivial' && !fn.how;
  hc.innerHTML = `<div class="hc-h"><span class="mono">${esc(fn.name)}<span class="muted">(${esc(fn.params || '')})</span></span>${src}</div>
    <p>${esc(sumOf(fn) || 'No summary yet.')}</p>
    <div class="hc-why"><span>Why it is called here</span>${note ? `${esc(note)}<i class="src-tag local">Local</i>` : reading ? `<em><span class="spin"></span>The local model is reading this call</em>` : esc(`${c.host.name} ${useText(use)}.`)}</div>
    ${fn.how ? `<div class="hc-why"><span>How it works</span>${esc(firstSent(String(fn.how).split(/\n+/)[0].replace(/^\d+[.)]\s*/, '')))}</div>` : fn.howLocal ? `<div class="hc-why"><span>How it works</span>${esc(firstSent(fn.howLocal))}</div>` : ''}
    <div class="hc-meta">${esc(base(p))}:${fn.line} · ${esc((TIER[fn.tier] || TIER.easy).label)}</div>
    <div class="hc-acts"><button class="btn" data-hc="go">Go to it</button><button class="btn" data-hc="calls">Calls map</button>${deep ? `<button class="btn ai" data-hc="deep">Explain fully${costTag('fn', c.callee)}</button>` : ''}</div>`;
  hc.dataset.key = key; hc.dataset.callee = c.callee;
  fillCosts();
}
function placeCard(x, y) {
  hc.classList.remove('hidden');
  const r = hc.getBoundingClientRect();
  hc.style.left = Math.max(8, Math.min(x - 20, innerWidth - r.width - 12)) + 'px';
  hc.style.top = (y + 18 + r.height > innerHeight ? y - r.height - 10 : y + 18) + 'px';
}
const hideCard = () => { hc.classList.add('hidden'); hc.dataset.key = ''; };
$('#codeBody').addEventListener('mouseover', (e) => {
  const t = e.target.closest('.tk-f'); if (!t) return;
  const ln = +t.closest('.ln')?.dataset.line; const c = ln && callAt(S.activeTab, ln, t.textContent);
  if (!c) return;
  clearTimeout(hcHide); clearTimeout(hcTimer);
  t.classList.add('tk-call');
  hcTimer = setTimeout(() => { hideTip(); paintCall(c); const r = t.getBoundingClientRect(); placeCard(r.left, r.top); S.hcCall = c; }, 280);
});
$('#codeBody').addEventListener('mouseout', (e) => { if (e.target.closest('.tk-f')) { clearTimeout(hcTimer); hcHide = setTimeout(hideCard, 260); } });
hc.addEventListener('mouseenter', () => clearTimeout(hcHide));
hc.addEventListener('mouseleave', () => { hcHide = setTimeout(hideCard, 200); });
hc.addEventListener('click', (e) => {
  const b = e.target.closest('[data-hc]'); if (!b) return;
  const id = hc.dataset.callee, k = id.indexOf('#');
  if (b.dataset.hc === 'go') { hideCard(); gotoFn(id.slice(0, k), id.slice(k + 1)); }
  if (b.dataset.hc === 'calls') { hideCard(); select(id.slice(0, k), { fn: id.slice(k + 1) }); setMode('calls'); go('map'); }
  if (b.dataset.hc === 'deep') { b.disabled = true; b.textContent = 'Reading it...'; explainFn(id).then(() => { if (hc.dataset.callee === id && S.hcCall) paintCall(S.hcCall); }); }
});
// Calls in the code are underlined once their target is known, so they read as links.
const shRenderCode0 = renderCode;
renderCode = async function (path) {
  await shRenderCode0(path);
  const f = S.G.files[path]; if (!f || S.activeTab !== path) return;
  const names = new Set(f.functions.flatMap((fn) => (fn.out || []).map((c) => shortFn(c.split('#')[1]))));
  for (const t of $$('#codeBody .tk-f')) if (names.has(t.textContent)) t.classList.add('tk-call');
};
// Notes for calls arrive with the other local updates.
const shApply0 = applyUpdates;
applyUpdates = function (list) {
  for (const u of list || []) if (u.kind === 'call' && u.text) (S.G.callNotes ||= {})[u.id] = u.text;
  const r = shApply0(list);
  if ((list || []).some((u) => u.kind === 'call' && u.id === hc.dataset.key) && S.hcCall) paintCall(S.hcCall);
  if ((list || []).some((u) => u.kind === 'call') && S.mode === 'calls' && S.view === 'map' && S.cy) S.cy.edges().forEach((e) => { const k = e.id(); if (S.G.callNotes?.[k]) e.removeClass('unread'); });
  if (list?.length) renderModels();
  return r;
};
// Picking a function asks the local model why it makes each of its calls, so hovers are ready.
const shSelect0 = select;
select = function (path, opts = {}) {
  shSelect0(path, opts);
  if (opts.fn) { const id = `${path}#${opts.fn}`, fn = fnById(id); if (fn) focusLocal([...new Set(fn.out || [])].filter((c) => !S.G.callNotes?.[`${id}>${c}`]).slice(0, 8).map((c) => `call:${id}>${c}`)); }
};
