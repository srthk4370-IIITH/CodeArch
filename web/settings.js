/* Settings sheet: privacy, cloud AI, local model, GitHub, appearance, data, about. Every control applies
   at once (the server reloads its provider config), so there is no Save button. Loaded after shell.js.
   Keys are only ever shown as the last four characters. Prefix: st. */
(() => {
  const THEMES = [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']];
  const PNAME = { anthropic: 'Anthropic', openai: 'OpenAI' };
  const PURL = { anthropic: ['https://console.anthropic.com/settings/keys', 'sk-ant-...'], openai: ['https://platform.openai.com/api-keys', 'sk-...'] };
  const BUDGET_NAME = { 200000: 'Light', 600000: 'Standard', 1500000: 'Deep', 3000000: 'Max' };
  const tok = (n) => (n >= 1e6 ? `${n / 1e6}M` : `${n / 1e3}k`);
  const lsGet = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const lsSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };

  function setTheme(t) {
    lsSet('ca-theme', t === 'system' ? '' : t);
    if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
    if (S.G) { renderTree(); renderOverview(); renderStatus(); renderDetails(); if (S.cy) renderGraph(); go(S.view); }
  }
  function setMotion(m) {
    lsSet('ca-motion', m === 'reduce' ? 'reduce' : '');
    if (m === 'reduce') document.documentElement.dataset.motion = 'reduce'; else delete document.documentElement.dataset.motion;
  }

  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(0, Math.round((n || 0) / 1024)) + ' KB');
  openSettings = async function (first = false) {
    const sheet = $('#sheet'), card = $('#setupCard');
    const W = { s: null, ol: null, models: {}, busy: {}, msg: {}, draft: {}, recent: [], clearRepo: '', confirm: '', freed: null, first, copied: '' };
    const close = async () => {
      sheet.classList.add('hidden'); S.firstRun = false;
      if (first) postJson('/api/settings/save', { setupDone: true }).catch(() => {});
      try { S.setupInfo = await (await fetch('/api/setup')).json(); S.status = { ...(S.status || {}), ...(await (await fetch('/api/status')).json()) }; } catch {}
      renderModels();
    };
    const load = async () => {
      W.s = await (await fetch('/api/settings')).json();
      paint();
    };
    const loadOllama = async () => { W.ol = { pending: true }; paint(); W.ol = await postJson('/api/settings/ollama', {}).catch(() => ({ up: false, models: [], embed: {} })); paint(); };
    const loadModels = async (p) => {
      if (!W.s.keys[p].set || W.models[p]) return;
      W.busy[p] = 'models'; paint();
      const r = await postJson('/api/settings/test', { provider: p }).catch(() => ({ ok: false }));
      W.busy[p] = ''; if (r.ok) W.models[p] = r.models; paint();
    };
    // One change, applied now.
    const save = async (patch, note) => {
      const r = await postJson('/api/settings/save', patch).catch(() => ({ error: 'Could not reach CodeArch' }));
      if (r.error) { W.msg.top = { bad: true, text: r.error }; paint(); return false; }
      W.s = r; if (note) W.msg.top = { text: note };
      return true;
    };
    function field(id) { return card.querySelector('#' + id); }
    function paint() {
      const s = W.s; if (!s) { card.innerHTML = '<div class="st-wait"><span class="spin"></span>Loading settings</div>'; return; }
      const keep = { top: card.scrollTop, id: document.activeElement?.id || '' };
      const act = s.provider && PNAME[s.provider] ? s.provider : s.active || 'anthropic';
      const k = s.keys[act], ml = W.models[act];
      const lc = s.local, ol = W.ol;
      const seg = (name, items, cur) => `<div class="seg wide" data-seg="${name}">${items.map(([v, t]) => `<button data-v="${v}" class="${cur === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
      const msg = (key) => (W.msg[key] ? `<div class="setup-msg ${W.msg[key].bad ? 'bad' : 'good'}">${esc(W.msg[key].text)}</div>` : '');
      const keyRow = (p, label, ph, url) => {
        const kk = s.keys[p], busy = W.busy[p];
        return `<label class="sh-l" for="stKey-${p}">${label} ${kk.set ? `<span class="st-key"><i class="m-dot on"></i>saved, ends in <b class="mono">${esc(kk.last4)}</b>${kk.source === 'env' ? ' <em>from your .env file</em>' : ''}</span>` : `<a href="${url}" target="_blank" rel="noopener">get one</a>`}</label>
          <div class="sh-row"><input class="sh-in mono" id="stKey-${p}" type="password" autocomplete="off" spellcheck="false" placeholder="${kk.set ? 'Paste a new key to replace it' : ph}" value="${esc(W.draft[p] || '')}"><button class="btn" data-a="key-save" data-p="${p}" ${busy ? 'disabled' : ''}>${busy === 'save' ? 'Checking' : kk.set ? 'Replace' : 'Save'}</button></div>
          ${kk.set ? `<div class="st-acts"><button class="link-btn" data-a="key-test" data-p="${p}" ${busy ? 'disabled' : ''}>${busy === 'test' ? 'Testing' : 'Test the saved key'}</button>${kk.source === 'settings' ? `<button class="link-btn bad" data-a="key-remove" data-p="${p}">Remove</button>` : '<span class="muted">Remove it in your .env file</span>'}</div>` : ''}${msg('k-' + p)}`;
      };
      const models = (id, cur, list, blank) => `<select class="sh-in" id="${id}"><option value="">${blank}</option>${[...new Set([...(cur ? [cur] : []), ...(list || [])])].map((m) => `<option value="${esc(m)}" ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>`;
      const installed = ol?.models || [];
      const localLine = !ol || ol.pending ? '<span class="spin"></span>Looking for the local server' : lc.off ? '<span class="m-dot off"></span>Local model is off' : ol.up ? `<span class="m-dot on"></span>Running at ${esc(lc.url)}, ${installed.length ? plural(installed.length, 'model') + ' installed' : 'no models installed'}` : `<span class="m-dot off"></span>Nothing answers at ${esc(lc.url)}`;
      const emb = ol?.embed;
      const cmd = (c) => `<div class="st-cmd"><code>${esc(c)}</code><button class="link-btn" data-a="copy" data-c="${esc(c)}">${W.copied === c ? 'Copied' : 'Copy'}</button></div>`;
      const repos = W.recent;
      card.innerHTML = `<div class="sh-h"><div><div class="eyebrow"><i></i>${W.first ? 'Welcome' : 'Settings'}</div><h2>${W.first ? 'Set up CodeArch' : 'Settings'}</h2>${W.first ? '<p class="st-sub">Everything here is optional. CodeArch works on this computer with no key at all.</p>' : ''}</div><button class="icon-btn" data-a="close" title="Close" aria-label="Close settings"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      ${msg('top')}
      <section class="sh-sec st-priv"><div class="st-line"><div class="sh-t"><b>Use local only</b><span>Never send code to the cloud. Cloud AI stays off, even with a key saved. Maps, search and the local model keep working.${lc.remote ? ' Your local model is on another machine, so code still goes to it.' : ''}</span></div><label class="st-sw"><input type="checkbox" id="stLocalOnly" ${s.localOnly ? 'checked' : ''}><i></i></label></div></section>
      <section class="sh-sec ${s.localOnly ? 'st-dim' : ''}"><div class="sh-t"><b>Cloud AI</b><span>Writes full explanations and answers questions. Your code is sent to this provider only when you ask for an explanation.</span></div>
        ${seg('provider', [['anthropic', `Anthropic${s.keys.anthropic.set ? ' <i class="m-dot on"></i>' : ''}`], ['openai', `OpenAI${s.keys.openai.set ? ' <i class="m-dot on"></i>' : ''}`]], act)}
        ${keyRow(act, 'API key', PURL[act][1], PURL[act][0])}
        ${k.set ? `<div class="sh-two"><div><label class="sh-l" for="stModel">Main model <span class="muted">explanations and questions</span></label>${models('stModel', s.model, ml, 'Automatic')}</div>
          <div><label class="sh-l" for="stFast">Fast model <span class="muted">bulk summaries</span></label>${models('stFast', s.fastModel, ml, 'Automatic')}</div></div>
          ${W.busy[act] === 'models' ? '<div class="sh-hint"><span class="spin"></span>Loading models</div>' : !ml ? '<button class="link-btn" data-a="models">Load the list of models</button>' : ''}
          <label class="sh-l" for="stBudget">Spending cap per explanation run</label>
          <select class="sh-in" id="stBudget">${s.budgets.map((b) => `<option value="${b}" ${b === s.budget ? 'selected' : ''}>${BUDGET_NAME[b] || ''} (${tok(b)} tokens)</option>`).join('')}${s.budgets.includes(s.budget) ? '' : `<option value="${s.budget}" selected>Custom (${tok(s.budget)} tokens)</option>`}</select>
          <div class="sh-hint">A run stops when it reaches the cap. Re-runs reuse saved explanations and cost nothing.</div>` : ''}
      </section>
      <section class="sh-sec"><div class="sh-t"><b>${lc.remote ? 'Local model on another machine' : 'Local model'}</b><span>${lc.remote ? 'Reads every function through a server at another address, so code leaves this computer for it. Use it only if you trust that machine.' : 'Reads every function on this computer, for free. Works with Ollama or any OpenAI compatible server.'}</span></div>
        <div class="sh-status">${localLine}<button class="link-btn" data-a="detect">Check again</button></div>
        <label class="st-check"><input type="checkbox" id="stLocalOn" ${lc.off ? '' : 'checked'}><span>Use a local model</span></label>
        ${lc.off ? '' : `<label class="sh-l" for="stLocalModel">Model</label>${models('stLocalModel', lc.model, installed, 'Pick automatically')}
        ${ol && !ol.pending && !installed.length ? `<div class="sh-hint">No model installed yet. Install one:${cmd(ol.installCmd)}</div>` : ''}
        <div class="st-embed"><span class="m-dot ${emb?.installed ? 'on' : 'off'}"></span><div><b>Search by meaning</b>${!ol || ol.pending ? '' : emb?.installed ? `<span class="muted"> ${esc(emb.model)} is installed</span>` : '<span class="muted"> needs an embedding model. Without it, search still works by keywords.</span>'}${ol && !ol.pending && !emb?.installed ? cmd(emb?.installCmd || 'ollama pull nomic-embed-text') : ''}</div></div>
        <label class="sh-l" for="stUrl">Server address</label><input class="sh-in mono" id="stUrl" value="${esc(lc.url)}" spellcheck="false">
        <label class="st-check"><input type="checkbox" id="stBg" ${lc.background ? 'checked' : ''}><span>Read the whole repository on its own <em>off: only what you open</em></span></label>
        <label class="st-check"><input type="checkbox" id="stSweep" ${lc.sweep === 'all' ? 'checked' : ''}><span>Read every function, not only the key ones <em>off: the most used functions first, the rest when you open them</em></span></label>
        <div class="sh-two"><div><label class="sh-l" for="stDevice">Run on</label><select class="sh-in" id="stDevice"><option value="auto" ${lc.device !== 'cpu' ? 'selected' : ''}>GPU when free</option><option value="cpu" ${lc.device === 'cpu' ? 'selected' : ''}>CPU only</option></select></div>
          <div><label class="sh-l" for="stBusy">When the GPU is busy</label><select class="sh-in" id="stBusy">${[['cpu', 'Use the CPU'], ['ask', 'Ask me'], ['skip', 'Skip'], ['gpu', 'Use it anyway']].map(([v, t]) => `<option value="${v}" ${lc.gpuBusy === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div></div>`}
      </section>
      ${typeof edSettingsSection === 'function' ? edSettingsSection() : ''}
      <section class="sh-sec"><div class="sh-t"><b>GitHub</b><span>Optional. Private repositories and fewer rate limits.</span></div>${keyRow('github', 'Token', 'github_pat_...', 'https://github.com/settings/tokens')}</section>
      <section class="sh-sec"><div class="sh-t"><b>Appearance</b></div>
        <label class="sh-l">Theme</label>${seg('theme', THEMES, lsGet('ca-theme', 'system'))}
        <label class="sh-l">Motion</label>${seg('motion', [['', 'Normal'], ['reduce', 'Reduce motion']], lsGet('ca-motion', ''))}
        ${lsGet('ca-motion', '') !== (document.documentElement.dataset.motion || '') ? '<div class="sh-hint">Reload the page to apply it everywhere.</div>' : ''}
      </section>
      <section class="sh-sec"><div class="sh-t"><b>Data</b><span>Analysis stays on this computer. Per repository, CodeArch keeps notes in a <span class="mono">.codearch</span> folder inside it, and rebuildable caches in <span class="mono">${esc(s.home)}</span>. Settings are saved in <span class="mono">${esc(s.file)}</span>.</span></div>
        ${s.storage ? `<div class="sh-hint">${s.storage.repo ? `This repo: <b>${kb(s.storage.repo.saved)}</b> saved with it, <b>${kb(s.storage.repo.cache)}</b> cache. ` : ''}All projects: <b>${kb(s.storage.cacheTotal)}</b> cache${s.storage.projects ? ` in ${plural(s.storage.projects, 'project')}` : ''}. What is saved with a repository is its model explanations and answers; the cache can always be rebuilt.</div>
        <div class="st-acts">${s.storage.repo ? `<button class="link-btn ${W.confirm === 'cache' ? 'bad' : ''}" data-a="clear-kind" data-k="cache">${W.confirm === 'cache' ? 'Click again: clear this repo cache' : 'Clear this repo cache'}</button> <button class="link-btn ${W.confirm === 'answers' ? 'bad' : ''}" data-a="clear-kind" data-k="answers">${W.confirm === 'answers' ? 'Click again: clear saved answers' : 'Clear saved answers'}</button> ` : ''}<button class="link-btn ${W.confirm === 'all-cache' ? 'bad' : ''}" data-a="clear-kind" data-k="all-cache">${W.confirm === 'all-cache' ? 'Click again: clear every cache' : 'Clear every project cache'}</button></div>` : ''}
        ${repos.length ? `<label class="sh-l" for="stRepo">Clear saved analysis and answers for</label><div class="sh-row"><select class="sh-in" id="stRepo">${repos.map((r) => `<option value="${esc(r.root)}" ${r.root === W.clearRepo ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select><button class="btn ${W.confirm === 'repo' ? 'danger' : ''}" data-a="clear-repo">${W.confirm === 'repo' ? 'Click again to clear' : 'Clear'}</button></div>
        ${W.freed != null ? `<div class="setup-msg good">${W.freed ? `Removed ${plural(W.freed, 'saved file')}. It is rebuilt next time you open it.` : 'Nothing was saved for it.'}</div>` : ''}` : '<div class="sh-hint">No repositories opened yet.</div>'}
        <div class="st-acts">${W.missing ? `<button class="link-btn" data-a="clear-missing">Clear ${W.missing} moved or deleted</button> ` : ''}<button class="link-btn ${W.confirm === 'recent' ? 'bad' : ''}" data-a="clear-recent" ${repos.length ? '' : 'disabled'}>${W.confirm === 'recent' ? 'Click again to clear the list' : 'Clear the recent list'}</button></div>
      </section>
      <section class="sh-sec"><div class="sh-t"><b>Diagnostics</b><span>Checks Ollama, models, keys, memory, disk and the cache. The same checks run with <span class="mono">codearch doctor</span>.</span></div>
        ${DOC.r || DOC.loading ? docHtml() : '<div class="st-acts"><button class="btn" data-doc="reload">Run the health check</button></div>'}
      </section>
      <section class="sh-sec"><div class="sh-t"><b>About</b></div>
        <div class="st-about"><span>CodeArch <b class="mono">${esc(s.version)}</b></span> <button class="link-btn" data-fr-open>Run first-time setup again</button> <a class="link-btn" href="/diag.html" target="_blank" rel="noopener">Diagnostics</a><p>Your code is read on this computer. It goes to a cloud provider only when a key is saved, local only is off, and you ask for an AI explanation or answer. Keys are kept in your user folder and are never shown in full.</p></div>
      </section>
      <div class="sh-foot"><span class="grow"></span><button class="btn primary" data-a="close">Done</button></div>`;
      card.scrollTop = keep.top;
      if (keep.id) { const el = field(keep.id); if (el && el.focus) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } }
    }

    // A key: test it first, keep it only if the provider accepts it.
    async function saveKey(p) {
      const el = field('stKey-' + p), v = (el?.value || '').trim();
      if (!v) { W.msg['k-' + p] = { bad: true, text: 'Paste the key first.' }; return paint(); }
      W.busy[p] = 'save'; paint();
      let ok = true, list = null;
      if (p === 'github') { const r = await postJson('/api/setup/verify', { kind: 'github', key: v }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' })); if (!r.ok) { ok = false; W.msg['k-' + p] = { bad: true, text: r.error || 'GitHub rejected this token.' }; } }
      else { const r = await postJson('/api/settings/test', { provider: p, key: v }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' })); if (!r.ok) { ok = false; W.msg['k-' + p] = { bad: true, text: r.error }; } else list = r; }
      if (ok) {
        const patch = { keys: { [p]: v } };
        if (p !== 'github') { patch.provider = p; if (!W.s.model || !/claude/i.test(W.s.model) === (p === 'anthropic')) patch.model = list.model || ''; }
        const saved = await save(patch);
        if (saved) { W.draft[p] = ''; if (list) W.models[p] = list.models; W.msg['k-' + p] = { text: 'Key works and is saved.' }; }
      }
      W.busy[p] = ''; paint();
    }

    card.onclick = async (e) => {
      const seg = e.target.closest('[data-seg] button');
      if (seg) {
        const name = seg.parentElement.dataset.seg, v = seg.dataset.v;
        if (name === 'theme') { setTheme(v); return paint(); }
        if (name === 'motion') { setMotion(v); return paint(); }
        if (name === 'provider') { if (await save({ provider: v })) { W.msg.top = null; paint(); loadModels(v); } return; }
      }
      const dc = e.target.closest('[data-doc]'); if (dc) { DOC.paint = paint; await docClick(dc); return; }
      const a = e.target.closest('[data-a]'); if (!a) return;
      const act = a.dataset.a, p = a.dataset.p;
      if (act === 'close') return close();
      if (act === 'detect') return loadOllama();
      if (act === 'models') return loadModels(W.s.provider || W.s.active);
      if (act === 'key-save') { W.draft[p] = field('stKey-' + p)?.value || ''; return saveKey(p); }
      if (act === 'key-test') {
        W.busy[p] = 'test'; W.msg['k-' + p] = null; paint();
        const r = p === 'github' ? await postJson('/api/setup/verify', { kind: 'github', key: '' }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' })) : await postJson('/api/settings/test', { provider: p }).catch(() => ({ ok: false, error: 'Could not reach CodeArch' }));
        W.busy[p] = ''; W.msg['k-' + p] = r.ok ? { text: 'The saved key works.' } : { bad: true, text: r.error || 'It was rejected.' };
        if (r.ok && r.models) W.models[p] = r.models;
        return paint();
      }
      if (act === 'key-remove') { if (await save({ keys: { [p]: '' } }, '')) { delete W.models[p]; W.msg['k-' + p] = { text: 'Key removed.' }; paint(); } return; }
      if (act === 'copy') { try { await navigator.clipboard.writeText(a.dataset.c); W.copied = a.dataset.c; paint(); setTimeout(() => { W.copied = ''; paint(); }, 1400); } catch {} return; }
      if (act === 'clear-repo') {
        if (W.confirm !== 'repo') { W.confirm = 'repo'; W.freed = null; paint(); return; }
        const root = field('stRepo')?.value; W.confirm = '';
        const r = await postJson('/api/settings/clear', { what: 'repo', root }).catch(() => ({ error: 'Could not reach CodeArch' }));
        W.freed = r.error ? null : r.freed; if (r.error) W.msg.top = { bad: true, text: r.error }; return paint();
      }
      if (act === 'clear-kind') {
        const k = a.dataset.k;
        if (W.confirm !== k) { W.confirm = k; paint(); return; }
        W.confirm = '';
        const r = await postJson('/api/settings/clear', { what: k }).catch(() => ({ error: 'Could not reach CodeArch' }));
        if (r.error) W.msg.top = { bad: true, text: r.error }; else { if (r.storage) W.s.storage = r.storage; W.msg.top = { text: `Removed ${plural(r.files || 0, 'file')} (${kb(r.bytes || 0)}).` }; }
        return paint();
      }
      if (act === 'clear-missing') {
        const r = await postJson('/api/settings/clear', { what: 'missing' }).catch(() => ({}));
        W.missing = 0; W.msg.top = { text: r.removed ? 'Removed ' + plural(r.removed, 'entry') + ' from the recent list.' : 'Nothing to clear.' }; paint();
        if (!S.G) showHome(); return;
      }
      if (act === 'clear-recent') {
        if (W.confirm !== 'recent') { W.confirm = 'recent'; paint(); return; }
        W.confirm = ''; await postJson('/api/settings/clear', { what: 'recent' }).catch(() => {}); W.recent = []; paint();
        if (!S.G) showHome();
      }
    };
    card.onchange = async (e) => {
      const id = e.target.id, v = e.target.value;
      W.msg.top = null; W.confirm = '';
      const apply = async (patch, then) => { if (await save(patch)) { if (then) await then(); } paint(); };
      if (id === 'stLocalOnly') return apply({ localOnly: e.target.checked }, () => { S.status.ai = false; });
      if (id === 'stModel') return apply({ model: v });
      if (id === 'stFast') return apply({ fastModel: v });
      if (id === 'stBudget') return apply({ budget: Number(v) });
      if (id === 'stLocalOn') return apply({ local: { off: !e.target.checked } }, loadOllama);
      if (id === 'stLocalModel') return apply({ local: { model: v } });
      if (id === 'stBg') return apply({ local: { background: e.target.checked } });
      if (id === 'stSweep') return apply({ local: { sweep: e.target.checked ? 'all' : 'top' } });
      if (id === 'stDevice') return apply({ local: { device: v } });
      if (id === 'stBusy') return apply({ local: { gpuBusy: v } });
      if (id === 'stUrl') return apply({ local: { url: v } }, loadOllama);
      if (id === 'stRepo') { W.clearRepo = v; W.freed = null; }
    };
    card.onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      const m = /^stKey-(\w+)$/.exec(e.target.id || '');
      if (m) { e.preventDefault(); W.draft[m[1]] = e.target.value; saveKey(m[1]); }
      else if (e.target.id === 'stUrl') { e.preventDefault(); e.target.blur(); }
    };
    sheet.onclick = (e) => { if (e.target === sheet) close(); };
    sheet.classList.remove('hidden');
    paint();
    DOC.paint = paint;
    try { const all = await (await fetch('/api/recent?all=1')).json(); W.recent = all.filter((r) => !r.missing); W.missing = all.length - W.recent.length; } catch {}
    await load();
    loadOllama();
    if (!W.s.localOnly) loadModels(W.s.provider || W.s.active);
  };
  // Escape closes it the way Done does (shell.js already hides the sheet).
})();
