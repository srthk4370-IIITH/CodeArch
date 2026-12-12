// CodeArch lab: three proofs for a browser-only CodeArch.
//  1. a local model in the browser (WebGPU, WebLLM) next to Ollama, on real CodeArch prompts
//  2. folder access and writing .codearch into the folder
//  3. parsing with web-tree-sitter in a worker
import { TASKS, FN_SCHEMA } from './tasks.js';

const $ = (id) => document.getElementById(id);
const now = () => performance.now();
const sec = (ms) => (ms == null ? 'n/a' : ms < 995 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 9950 ? 2 : 1)} s`);
const mb = (b) => (b == null ? 'n/a' : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dot = (id, state) => { $(id).className = 'dot ' + (state || ''); };
const avg = (xs) => { xs = xs.filter((x) => x != null && isFinite(x)); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };

/* ---------- IndexedDB: last results, the folder handle ---------- */
const db = (() => {
  let p;
  const open = () => (p ||= new Promise((ok, fail) => {
    const r = indexedDB.open('codearch-lab', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
  }));
  const tx = async (mode, fn) => { const d = await open(); return new Promise((ok, fail) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = () => fail(t.error); }); };
  return { get: (k) => tx('readonly', (s) => s.get(k)).catch(() => undefined), set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => {}) };
})();

/* ---------- shared state ---------- */
const results = { at: null, browser: navigator.userAgent, gpu: null, runs: {}, folder: null, parse: null };
const save = async () => { results.at = new Date().toISOString(); await db.set('results', JSON.parse(JSON.stringify(results))); $('saved').textContent = `Saved in this browser at ${new Date(results.at).toLocaleTimeString()}.`; };
let stopFlag = false, busy = false;

/* ============================================================
   1. Model in the browser
   ============================================================ */
const MODELS = {
  small: { label: 'Small', id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', fallback: 'Qwen3-0.6B-q4f16_1-MLC' },
  big: { label: 'Big', id: 'Qwen3-1.7B-q4f16_1-MLC', fallback: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC' },
};
let lib = null;
const webllm = async () => (lib ||= await import('../vendor/web-llm/web-llm.min.js'));
const ollama = { url: 'http://127.0.0.1:11434', ok: false, models: [], model: '' };

async function checkGpu() {
  const info = $('gpuInfo');
  const g = { webgpu: !!navigator.gpu, adapter: null, f16: false };
  if (!g.webgpu) { info.innerHTML = '<span>WebGPU <b>not available</b> (use Chrome or Edge, version 113 or newer)</span>'; dot('d1', 'bad'); results.gpu = g; return g; }
  try {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) throw new Error('no adapter');
    const i = a.info || (a.requestAdapterInfo ? await a.requestAdapterInfo() : {});
    g.adapter = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description };
    g.f16 = a.features.has('shader-f16');
    g.maxBuffer = a.limits.maxBufferSize; g.maxStorage = a.limits.maxStorageBufferBindingSize;
    const name = [i.vendor, i.architecture, i.device || i.description].filter(Boolean).join(' ') || 'unknown adapter';
    info.innerHTML = `<span>WebGPU <b>yes</b></span><span>Adapter <b>${esc(name)}</b></span><span>shader-f16 <b style="color:var(--${g.f16 ? 'ok' : 'bad'})">${g.f16 ? 'yes' : 'no'}</b></span><span>Max buffer <b>${mb(g.maxBuffer)}</b></span>`;
    dot('d1', g.f16 ? '' : 'warn');
    if (!g.f16) info.innerHTML += '<span class="dim">The q4f16 models need shader-f16. Without it use the q4f32 builds.</span>';
  } catch (e) { g.error = String(e.message || e); info.innerHTML = `<span>WebGPU <b>on, but no adapter</b> (${esc(g.error)})</span>`; dot('d1', 'bad'); }
  results.gpu = g; return g;
}

async function resolveModels() {
  const { prebuiltAppConfig } = await webllm();
  for (const m of Object.values(MODELS)) {
    let rec = prebuiltAppConfig.model_list.find((x) => x.model_id === m.id);
    if (!rec) { m.id = m.fallback; rec = prebuiltAppConfig.model_list.find((x) => x.model_id === m.id); m.usedFallback = true; }
    m.vram = rec && rec.vram_required_MB;
  }
}

async function renderModels() {
  const box = $('models'); box.innerHTML = '';
  for (const [key, m] of Object.entries(MODELS)) {
    let cached = false;
    try { cached = await (await webllm()).hasModelInCache(m.id); } catch {}
    m.cached = cached;
    const d = document.createElement('div'); d.className = 'model';
    d.innerHTML = `<div class="name">${m.label}<span class="tag ${cached ? 'ok' : ''}">${cached ? 'downloaded' : 'not downloaded'}</span></div>
      <div class="id">${esc(m.id)}${m.usedFallback ? ' (fallback)' : ''}</div>
      <div class="dim small">Needs about ${m.vram ? Math.round(m.vram) + ' MB' : 'n/a'} of graphics memory</div>
      <div class="row"><button class="small" data-rm="${key}" ${cached ? '' : 'disabled'}>Remove downloaded model</button></div>`;
    box.appendChild(d);
  }
  box.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => {
    const m = MODELS[b.dataset.rm]; b.disabled = true;
    try { await (await webllm()).deleteModelAllInfoInCache(m.id); } catch (e) { $('progText').textContent = `Could not remove: ${e.message || e}`; }
    await renderModels(); await showCache();
  });
}

async function showCache() {
  let keys = []; try { keys = (await caches.keys()).filter((k) => /webllm/i.test(k)); } catch {}
  let est = null; try { est = await navigator.storage.estimate(); } catch {}
  $('cacheInfo').textContent = `Models are kept in the browser Cache API${keys.length ? ` (${keys.join(', ')})` : ''}. This site uses ${est ? mb(est.usage) + ' of ' + mb(est.quota) : 'n/a'}.`;
}

async function checkOllama() {
  const box = $('ollama');
  try {
    const r = await fetch(`${ollama.url}/api/tags`, { signal: AbortSignal.timeout(2500) });
    const tags = (await r.json()).models || [];
    ollama.models = tags.map((t) => t.name).filter((n) => !/embed|minilm|bge-|arctic|rerank|whisper/i.test(n));
    if (!ollama.models.length) throw new Error('no models installed');
    const ladder = ['qwen3:1.7b', 'qwen3.5:0.8b', 'qwen3:0.6b'];
    ollama.model = ladder.map((l) => ollama.models.find((n) => n.replace(/:latest$/, '') === l)).find(Boolean) || ollama.models[0];
    ollama.ok = true;
    box.innerHTML = `<span class="tag ok">Ollama found</span><span class="dim small">model</span><select id="ollamaModel">${ollama.models.map((n) => `<option ${n === ollama.model ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    $('ollamaModel').onchange = (e) => { ollama.model = e.target.value; };
  } catch (e) {
    ollama.ok = false;
    const cors = e && (e.name === 'TypeError');
    box.innerHTML = `<span class="tag bad">Ollama not reachable</span><span class="dim small">${cors ? 'It is not running, or the browser blocked the call (set OLLAMA_ORIGINS to allow this page).' : esc(e.message || e)}</span>`;
    $('runOllama').disabled = true;
  }
}

/* ----- checks on answers ----- */
const unthink = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*<\/think>/, '').trim();
const words = (t) => String(t).trim().split(/\s+/).filter(Boolean).length;
// Same idea as invented() in src/local.js: code-like names in the answer must exist in what the model was shown.
function inventedNames(text, shown, callees = []) {
  const known = new Set([...(String(shown).match(/[A-Za-z_$][\w$]*/g) || []), ...callees]);
  const names = [...String(text).matchAll(/`([^`]+)`|\b([a-z]+[A-Z][\w$]*|[a-z]+_[a-z_]+)\b|\b([A-Za-z_$][\w$]*)\(\)/g)].map((m) => (m[1] || m[2] || m[3] || '').replace(/\(\)$/, '').split('.').pop());
  return [...new Set(names.filter((n) => n && !known.has(n)))];
}
const lenient = (raw) => { try { return JSON.parse(raw); } catch { const m = String(raw).match(/\{[\s\S]*\}/); if (m) try { return JSON.parse(m[0]); } catch {} } return null; };
function check(task, raw) {
  const text = unthink(raw);
  const c = {};
  let sentence = text;
  if (task.kind === 'fn') {
    let o = null; try { o = JSON.parse(text); } catch {}
    c.json = !!(o && typeof o.purpose === 'string' && ['easy', 'hard'].includes(o.difficulty));
    const l = o || lenient(text); sentence = (l && l.purpose) || text;
    const w = words(sentence); c.length = w >= 5 && w <= 40;
  } else {
    const w = words(sentence); c.length = w >= 5 && w <= 35 && /^calls it to\b/i.test(sentence.trim());
  }
  const bad = inventedNames(sentence, task.user + '\n' + (task.code || ''), task.callees || []);
  c.names = bad.length === 0; c.invented = bad;
  const keys = Object.keys(c).filter((k) => typeof c[k] === 'boolean');
  c.passed = keys.filter((k) => c[k]).length; c.total = keys.length;
  return c;
}

/* ----- runs ----- */
const progress = (text, frac) => { $('progText').textContent = text || ''; $('bar').hidden = frac == null; if (frac != null) $('barFill').style.width = `${Math.round(frac * 100)}%`; };
const messages = (t) => [{ role: 'system', content: t.system }, { role: 'user', content: t.user }];

async function runWebLLM(key) {
  const m = MODELS[key];
  const run = { kind: 'webllm', label: m.label, modelId: m.id, cachedBefore: !!m.cached, tasks: [] };
  const { CreateWebWorkerMLCEngine } = await webllm();
  const worker = new Worker('./llm-worker.js', { type: 'module' });
  let engine;
  try {
    const t0 = now();
    progress(`${m.label}: starting`, 0);
    engine = await CreateWebWorkerMLCEngine(worker, m.id, { initProgressCallback: (r) => progress(`${m.label}: ${r.text}`, r.progress) });
    run.loadMs = now() - t0;
    progress(`${m.label}: warming up`, null);
    const w0 = now();
    await engine.chat.completions.create({ messages: [{ role: 'user', content: 'Say OK.' }], max_tokens: 4, temperature: 0, extra_body: { enable_thinking: false } });
    run.warmMs = now() - w0;
    for (const t of TASKS) {
      if (stopFlag) break;
      progress(`${m.label}: ${t.title}`, null);
      const s0 = now(); let first = null, text = '', usage = null, chunks = 0;
      const stream = await engine.chat.completions.create({
        messages: messages(t), temperature: 0, max_tokens: t.kind === 'fn' ? 160 : 90, stream: true, stream_options: { include_usage: true },
        ...(t.kind === 'fn' ? { response_format: { type: 'json_object', schema: JSON.stringify(FN_SCHEMA) } } : {}),
        extra_body: { enable_thinking: false },
      });
      for await (const ch of stream) {
        const d = ch.choices && ch.choices[0] && ch.choices[0].delta && ch.choices[0].delta.content;
        if (d) { if (first == null) first = now(); text += d; chunks++; }
        if (ch.usage) usage = ch.usage;
      }
      const end = now(); const tokens = (usage && usage.completion_tokens) || chunks;
      run.tasks.push({ id: t.id, answer: unthink(text), ttftMs: first == null ? null : first - s0, totalMs: end - s0, tokens, tps: first != null && tokens > 1 && end > first ? (tokens - 1) / ((end - first) / 1000) : null, check: check(t, text) });
    }
    try { await engine.unload(); } catch {}
  } finally { worker.terminate(); }
  return run;
}

async function runOllama() {
  const model = ollama.model;
  const run = { kind: 'ollama', label: 'Ollama', modelId: model, tasks: [] };
  const chat = async (body) => {
    const r = await fetch(`${ollama.url}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true, think: false, keep_alive: '5m', ...body }) });
    if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '', first = null, last = null;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; const o = JSON.parse(line); const d = o.message && o.message.content; if (d) { if (first == null) first = now(); text += d; } if (o.done) last = o; }
    }
    return { text, first, last };
  };
  progress('Ollama: loading the model', null);
  const t0 = now();
  const w = await chat({ messages: [{ role: 'user', content: 'Say OK.' }], options: { temperature: 0, num_predict: 4, num_ctx: 4096 } });
  run.loadMs = now() - t0; run.loadMsReported = w.last && w.last.load_duration ? w.last.load_duration / 1e6 : null;
  for (const t of TASKS) {
    if (stopFlag) break;
    progress(`Ollama: ${t.title}`, null);
    const s0 = now();
    const r = await chat({ messages: messages(t), ...(t.kind === 'fn' ? { format: FN_SCHEMA } : {}), options: { temperature: 0, num_predict: t.kind === 'fn' ? 160 : 90, num_ctx: 4096 } });
    const end = now(); const l = r.last || {};
    run.tasks.push({ id: t.id, answer: unthink(r.text), ttftMs: r.first == null ? null : r.first - s0, totalMs: end - s0, tokens: l.eval_count || null, tps: l.eval_count && l.eval_duration ? l.eval_count / (l.eval_duration / 1e9) : null, check: check(t, r.text) });
  }
  return run;
}

const summarize = (run) => {
  const ts = run.tasks;
  run.summary = { ttftMs: avg(ts.map((t) => t.ttftMs)), tps: avg(ts.map((t) => t.tps)), totalMs: ts.reduce((a, t) => a + t.totalMs, 0), passed: ts.reduce((a, t) => a + t.check.passed, 0), checks: ts.reduce((a, t) => a + t.check.total, 0) };
  return run;
};

async function lock(fn) {
  if (busy) return; busy = true; stopFlag = false; delete results.lastError;
  document.querySelectorAll('#s1 button').forEach((b) => { if (b.id !== 'stop' && b.id !== 'copyAll') b.disabled = true; });
  $('stop').hidden = false; dot('d1', 'busy');
  try { await fn(); dot('d1', 'ok'); }
  catch (e) { console.error(e); progress(`Failed: ${e && e.message || e}`, null); dot('d1', 'bad'); results.lastError = String(e && e.message || e); }
  finally {
    busy = false; $('stop').hidden = true; document.querySelectorAll('#s1 button').forEach((b) => { b.disabled = false; });
    $('runOllama').disabled = !ollama.ok;
    await renderModels(); await showCache(); renderResults(); await save();
  }
}
const doModel = (key) => async () => { results.runs[key] = summarize(await runWebLLM(key)); renderResults(); await save(); };
const doOllama = async () => { results.runs.ollama = summarize(await runOllama()); renderResults(); await save(); };

/* ----- results table and side by side answers ----- */
function renderResults() {
  const keys = ['small', 'big', 'ollama'].filter((k) => results.runs[k]);
  const tbl = $('res'), box = $('answers');
  if (!keys.length) { tbl.innerHTML = ''; box.innerHTML = ''; return; }
  const col = (k) => results.runs[k];
  const row = (name, f) => `<tr><td class="k">${name}</td>${keys.map((k) => `<td class="n">${f(col(k)) ?? 'n/a'}</td>`).join('')}</tr>`;
  tbl.innerHTML = `<tr><th></th>${keys.map((k) => `<th class="n">${esc(col(k).label)}</th>`).join('')}</tr>` +
    row('Model', (r) => esc(r.modelId)) +
    row('Downloaded before', (r) => (r.kind === 'ollama' ? 'local' : r.cachedBefore ? 'yes' : 'no, download included'))+
    row('Load time', (r) => sec(r.loadMs)) +
    row('Warm up', (r) => (r.warmMs == null ? null : sec(r.warmMs))) +
    row('Time to first token (avg)', (r) => sec(r.summary.ttftMs)) +
    row('Tokens per second (avg)', (r) => (r.summary.tps == null ? null : r.summary.tps.toFixed(1))) +
    row(`Total, ${TASKS.length} tasks`, (r) => sec(r.summary.totalMs)) +
    row('Automatic checks passed', (r) => `${r.summary.passed} of ${r.summary.checks}`);
  box.innerHTML = TASKS.map((t) => `<div class="ans-task"><h3>${esc(t.title)}</h3><div class="ans-grid">${keys.map((k) => {
    const a = col(k).tasks.find((x) => x.id === t.id);
    if (!a) return `<div class="ans"><div class="who">${esc(col(k).label)}</div><div class="dim">not run</div></div>`;
    const c = a.check; const chip = (n, ok) => (ok == null ? '' : `<span class="chip ${ok ? 'ok' : 'bad'}">${n}</span>`);
    return `<div class="ans"><div class="who">${esc(col(k).label)}</div><div class="text">${esc(a.answer || '(empty)')}</div>
      <div class="chips">${chip('valid JSON', c.json)}${chip('length', c.length)}${chip(c.invented.length ? 'invented: ' + esc(c.invented.join(', ')) : 'names exist', c.names)}</div>
      <div class="meta">first token ${sec(a.ttftMs)} · ${a.tps == null ? 'n/a' : a.tps.toFixed(1)} tok/s · ${sec(a.totalMs)}</div></div>`;
  }).join('')}</div></div>`).join('');
}

/* ============================================================
   2. Folder access
   ============================================================ */
const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.gradle', '.idea', '.cache', 'coverage', '.codearch', '.turbo', '.parcel-cache', 'Pods', 'DerivedData']);
const GRAMMAR = { js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx', py: 'python', go: 'go', java: 'java', rs: 'rust', c: 'c', h: 'c' };
const extOf = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : '(none)'; };
let folder = null; // { name, files: [{ path, ext, size, file | handle }], writable, root }

async function walkHandle(dir, prefix, out) {
  const entries = [];
  for await (const [name, h] of dir.entries()) entries.push([name, h]);
  const files = [];
  for (const [name, h] of entries) {
    if (h.kind === 'directory') { if (!SKIP.has(name)) await walkHandle(h, `${prefix}${name}/`, out); }
    else files.push([name, h]);
  }
  for (let i = 0; i < files.length; i += 48) {
    await Promise.all(files.slice(i, i + 48).map(async ([name, h]) => { try { const f = await h.getFile(); out.push({ path: prefix + name, ext: extOf(name), size: f.size, handle: h }); } catch {} }));
  }
}

async function scanFolder(source, name, writable, root) {
  dot('d2', 'busy'); $('walkStats').innerHTML = ''; $('exts').innerHTML = ''; $('writeNote').textContent = ''; $('writeNote').className = 'note';
  const t0 = now(); const files = [];
  if (source.kind === 'handle') await walkHandle(source.handle, '', files);
  else for (const f of source.files) {
    const rel = f.webkitRelativePath || f.name; const parts = rel.split('/').slice(1);
    if (parts.slice(0, -1).some((p) => SKIP.has(p))) continue;
    files.push({ path: parts.join('/'), ext: extOf(f.name), size: f.size, file: f });
  }
  const ms = now() - t0;
  const byExt = {}; let bytes = 0;
  for (const f of files) { byExt[f.ext] = (byExt[f.ext] || 0) + 1; bytes += f.size; }
  folder = { name, files, writable, root };
  results.folder = { name, files: files.length, bytes, ms, filesPerSec: files.length / (ms / 1000), byExt, writable };
  $('walkStats').innerHTML = `<span>Folder <b>${esc(name)}</b></span><span>Files <b>${files.length.toLocaleString()}</b></span><span>Total <b>${mb(bytes)}</b></span><span>Walk <b>${sec(ms)}</b></span><span>Speed <b>${Math.round(files.length / (ms / 1000)).toLocaleString()} files/s</b></span>`;
  $('exts').innerHTML = Object.entries(byExt).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([e, n]) => `<span>${esc(e)} ${n}</span>`).join('');
  $('sub2').textContent = `${files.length.toLocaleString()} files in ${sec(ms)}`;
  $('parse').disabled = false; $('parseNote').textContent = 'Ready.';
  if (writable) await writeTest(); else {
    $('writeNote').className = 'note warn'; $('writeNote').textContent = 'Read only. Saving into the folder needs Chrome or Edge.'; dot('d2', 'warn');
  }
  await save();
}

async function writeTest() {
  const note = $('writeNote'); const t0 = now();
  try {
    const dir = await folder.root.getDirectoryHandle('.codearch', { create: true });
    const fh = await dir.getFileHandle('browser-test.json', { create: true });
    const body = { tool: 'codearch', at: new Date().toISOString(), files: folder.files.length };
    const w = await fh.createWritable(); await w.write(JSON.stringify(body, null, 2)); await w.close();
    const back = JSON.parse(await (await (await dir.getFileHandle('browser-test.json')).getFile()).text());
    const ok = back.tool === body.tool && back.at === body.at && back.files === body.files;
    results.folder.write = { ok, ms: now() - t0, path: '.codearch/browser-test.json' };
    note.className = `note ${ok ? 'ok' : 'bad'}`; note.textContent = ok ? `Wrote and read back .codearch/browser-test.json in ${sec(now() - t0)}.` : 'Wrote the file but the read back did not match.';
    dot('d2', ok ? 'ok' : 'bad');
  } catch (e) {
    results.folder.write = { ok: false, error: String(e.message || e) };
    note.className = 'note bad'; note.textContent = `Could not write into the folder: ${e.message || e}`; dot('d2', 'bad');
  }
}

async function showStorage(persistAsk) {
  let persisted = null, est = null;
  try { if (persistAsk) persisted = await navigator.storage.persist(); else persisted = await navigator.storage.persisted(); } catch {}
  try { est = await navigator.storage.estimate(); } catch {}
  results.storage = { persisted, usage: est && est.usage, quota: est && est.quota };
  $('storageInfo').innerHTML = `<span>Kept across restarts <b>${persisted == null ? 'n/a' : persisted ? 'yes' : 'not guaranteed'}</b></span><span>Used <b>${est ? mb(est.usage) : 'n/a'}</b></span><span>Available <b>${est ? mb(est.quota) : 'n/a'}</b></span>`;
}

async function openHandle(handle) {
  const perm = await handle.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') { $('writeNote').className = 'note bad'; $('writeNote').textContent = 'Permission was not given.'; dot('d2', 'bad'); return; }
  await scanFolder({ kind: 'handle', handle }, handle.name, true, handle);
}

async function pickFolder() {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'codearch-lab' });
    await db.set('dirHandle', handle);
    showStorage(true);
    await openHandle(handle);
    showReopen(handle);
  } catch (e) { if (e && e.name !== 'AbortError') { $('writeNote').className = 'note bad'; $('writeNote').textContent = String(e.message || e); dot('d2', 'bad'); } }
}
function showReopen(handle) {
  const b = $('reopen'); b.hidden = false; b.textContent = `Reopen ${handle.name}`;
  b.onclick = async () => { try { await openHandle(handle); } catch (e) { $('writeNote').className = 'note bad'; $('writeNote').textContent = String(e.message || e); } };
}

async function initFolder() {
  const can = 'showDirectoryPicker' in window;
  if (can) {
    $('fsNote').textContent = 'The folder stays on this computer. Nothing is uploaded.';
    $('pick').onclick = pickFolder;
    const h = await db.get('dirHandle');
    if (h) { showReopen(h); try { const q = await h.queryPermission({ mode: 'readwrite' }); $('fsNote').textContent += q === 'granted' ? ` Access to ${h.name} is still allowed.` : ` ${h.name} was opened before, click Reopen to allow it again.`; } catch {} }
  } else {
    $('pick').hidden = true; $('fallbackLabel').hidden = false;
    $('fsNote').textContent = 'This browser cannot save into a folder. Reading works; saving into the folder needs Chrome or Edge.';
    dot('d2', 'warn');
    $('fallback').onchange = async (e) => {
      const fs = [...e.target.files]; if (!fs.length) return;
      showStorage(true);
      await scanFolder({ kind: 'files', files: fs }, (fs[0].webkitRelativePath || '').split('/')[0] || 'folder', false, null);
    };
  }
  $('parse').disabled = true;
  showStorage(false);
}

/* ============================================================
   3. Parsing in a worker
   ============================================================ */
let tsWorker = null;
const callWorker = (msg) => new Promise((ok, fail) => {
  const id = Math.random();
  const on = ({ data }) => { if (data.id !== id && data.type !== 'ready') return; tsWorker.removeEventListener('message', on); data.type === 'error' ? fail(new Error(data.message)) : ok(data); };
  tsWorker.addEventListener('message', on); tsWorker.postMessage({ ...msg, id });
});

async function parseFolder() {
  if (!folder) return;
  const btn = $('parse'); btn.disabled = true; dot('d3', 'busy'); $('langs').innerHTML = '';
  try {
    const targets = folder.files.filter((f) => GRAMMAR[f.ext] && f.size <= 1e6);
    if (!targets.length) { $('parseNote').textContent = 'No JavaScript, TypeScript, Python, Go, Java, Rust or C files in this folder.'; dot('d3', 'warn'); return; }
    $('parseNote').textContent = 'Starting the parser.';
    tsWorker?.terminate(); tsWorker = new Worker('./ts-worker.js', { type: 'module' });
    const ready = await callWorker({ type: 'init' });
    const per = {}; const loaded = []; let readMs = 0, parseMs = 0, errors = 0, done = 0;
    const t0 = now();
    for (let i = 0; i < targets.length; i += 40) {
      const batch = targets.slice(i, i + 40); const r0 = now();
      const files = (await Promise.all(batch.map(async (f) => { try { const file = f.file || await f.handle.getFile(); return { grammar: GRAMMAR[f.ext], text: await file.text() }; } catch { errors++; return null; } }))).filter(Boolean);
      readMs += now() - r0;
      const r = await callWorker({ type: 'parse', files });
      parseMs += r.ms; errors += r.errors; loaded.push(...r.loaded);
      for (const [g, o] of Object.entries(r.out)) { const p = (per[g] ||= { files: 0, fns: 0, bytes: 0, broken: 0 }); for (const k in o) p[k] += o[k]; }
      done += batch.length;
      $('parseNote').textContent = `Parsing ${done} of ${targets.length}`;
    }
    const wall = now() - t0;
    const parsed = Object.values(per).reduce((a, p) => a + p.files, 0), fns = Object.values(per).reduce((a, p) => a + p.fns, 0);
    results.parse = { files: parsed, functions: fns, errors, wallMs: wall, readMs, parseMs, filesPerSecWall: parsed / (wall / 1000), filesPerSecParse: parsed / (parseMs / 1000), initMs: ready.ms, runtimeBytes: ready.bytes, grammars: loaded, byLang: per };
    $('parseNote').textContent = '';
    $('parseStats').innerHTML = `<span>Files <b>${parsed.toLocaleString()}</b></span><span>Functions <b>${fns.toLocaleString()}</b></span><span>Total <b>${sec(wall)}</b></span><span>Speed <b>${Math.round(parsed / (wall / 1000)).toLocaleString()} files/s</b></span><span>Parsing only <b>${Math.round(parsed / (parseMs / 1000)).toLocaleString()} files/s</b></span><span>Reading <b>${sec(readMs)}</b></span><span>Start up <b>${sec(ready.ms)}</b></span><span>Errors <b>${errors}</b></span>`;
    const gl = Object.fromEntries(loaded.map((l) => [l.grammar, l]));
    $('langs').innerHTML = '<tr><th>Language</th><th class="n">Files</th><th class="n">Functions</th><th class="n">With syntax errors</th><th class="n">Grammar size</th><th class="n">Grammar load</th></tr>' +
      Object.entries(per).sort((a, b) => b[1].fns - a[1].fns).map(([g, p]) => `<tr><td class="k">${g}</td><td class="n">${p.files}</td><td class="n">${p.fns.toLocaleString()}</td><td class="n">${p.broken}</td><td class="n">${gl[g] ? mb(gl[g].bytes) : ''}</td><td class="n">${gl[g] ? sec(gl[g].ms) : ''}</td></tr>`).join('');
    $('sub3').textContent = `${Math.round(parsed / (wall / 1000))} files/s`;
    dot('d3', errors ? 'warn' : 'ok');
    await save();
  } catch (e) { console.error(e); $('parseNote').textContent = `Failed: ${e.message || e}`; $('parseNote').className = 'note bad'; dot('d3', 'bad'); }
  finally { btn.disabled = false; }
}

/* ============================================================
   start
   ============================================================ */
function copyAll() {
  const text = JSON.stringify(results, null, 2);
  const done = () => { $('copyAll').textContent = 'Copied'; setTimeout(() => { $('copyAll').textContent = 'Copy results as JSON'; }, 1500); };
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(done, () => { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); done(); });
}

async function start() {
  $('copyAll').onclick = copyAll;
  $('stop').onclick = () => { stopFlag = true; };
  $('runSmall').onclick = () => lock(doModel('small'));
  $('runBig').onclick = () => lock(doModel('big'));
  $('runOllama').onclick = () => lock(doOllama);
  $('runAll').onclick = () => lock(async () => { await doModel('small')(); if (!stopFlag) await doModel('big')(); if (!stopFlag && ollama.ok) await doOllama(); });
  $('parse').onclick = parseFolder;
  const saved = await db.get('results');
  if (saved) {
    Object.assign(results, saved, { browser: navigator.userAgent });
    $('saved').textContent = `Showing results saved at ${new Date(saved.at).toLocaleString()}.`;
    renderResults();
    if (saved.parse) { $('parseNote').textContent = 'Last run:'; $('sub3').textContent = `${Math.round(saved.parse.filesPerSecWall)} files/s`; dot('d3', 'ok'); }
  }
  await initFolder();
  const g = await checkGpu();
  if (!g.webgpu || !g.adapter) { for (const id of ['runSmall', 'runBig', 'runAll']) $(id).disabled = true; }
  try { await resolveModels(); await renderModels(); } catch (e) { $('models').textContent = `Could not load the model list: ${e.message || e}`; dot('d1', 'bad'); }
  await showCache();
  await checkOllama();
  if (g.webgpu && g.adapter && Object.keys(results.runs).length) dot('d1', 'ok');
  $('sub1').textContent = 'WebLLM 0.2.89';
  // Test hook: lets a script hand in a directory handle without the picker (for example one from the origin private file system).
  window.__lab = { results, useHandle: (h) => scanFolder({ kind: 'handle', handle: h }, h.name || 'folder', true, h), parse: parseFolder, runModel: (k) => lock(doModel(k)), runOllama: () => lock(doOllama) };
}
start().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre style="color:#ff453a;padding:20px">${esc(e.stack || e)}</pre>`); });
