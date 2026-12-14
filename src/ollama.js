// Ollama lifecycle. If the local model is on and Ollama is not running, start it (only when the
// binary is installed); when CodeArch quits, unload the models it loaded itself and stop Ollama only
// if CodeArch started it. An Ollama that was already running (tray app, service) is never killed, and a
// model it already had loaded for someone else stays loaded.
// An Ollama CodeArch starts runs lean: flash attention, an 8 bit KV cache (half the context memory) and
// a small prompt cache. Ollama's llama-server keeps the state of past prompts in system memory, up to
// 8 GB by default (--cache-ram, env LLAMA_ARG_CACHE_RAM); a pass that sends hundreds of different prompts
// fills it, which is what used to leave the machine "memory full" with the model on the GPU.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const S = { child: null, startedByUs: false, serving: null, model: null, url: null, installed: false, models: new Map(), privateUrl: null, privateFor: null }; // models: name -> { ours }
// Replaceable in tests.
const impl = { spawn, spawnSync, fetch: (...a) => fetch(...a), find: findBinary, killSync: killTree, freePort };

// A free local port for CodeArch's own Ollama, 11435 and up first (easy to recognise), else any.
function freePort() {
  const net = require('net');
  const tryPort = (port) => new Promise((ok) => { const s = net.createServer(); s.once('error', () => ok(null)); s.listen(port, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  return (async () => { for (let p = 11435; p < 11450; p++) { const got = await tryPort(p); if (got) return got; } return tryPort(0); })();
}

const isLocal = (url) => { try { return ['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'].includes(new URL(url).hostname); } catch { return false; } };
const portOf = (url) => { try { return new URL(url).port || '11434'; } catch { return '11434'; } };

async function up(url, ms = 1500) {
  try { const r = await impl.fetch(url + '/api/version', { signal: AbortSignal.timeout(ms) }); return r.ok; } catch { return false; }
}

function findBinary(env = process.env) {
  const name = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  const cand = [];
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter)) if (d) cand.push(path.join(d, name));
  if (process.platform === 'win32' && env.LOCALAPPDATA) cand.push(path.join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
  if (process.platform === 'darwin') cand.push('/Applications/Ollama.app/Contents/Resources/ollama');
  cand.push('/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/usr/bin/ollama');
  return cand.find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }) || null;
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === 'win32') impl.spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGTERM');
  } catch {}
}

// Returns 'already' (someone else's is running and CodeArch uses it), 'private' (someone else's is running,
// CodeArch runs its own lean one beside it), 'ours' (started now or earlier by us), 'missing' (not installed),
// 'down' (installed but did not come up), 'remote' (not a local address) or 'off'.
//
// Private: an Ollama the person started (tray app, service) runs with its own settings, and on recent
// versions its llama-server keeps up to 8 GB of past prompts in system memory: a pass that sends hundreds
// of prompts fills it. CodeArch then starts its own `ollama serve` on a side port (same binary, same
// downloaded models), lean, used only by CodeArch and stopped when it quits; the person's Ollama is never
// touched. CODEARCH_OLLAMA_PRIVATE=off uses theirs instead (the memory governor then reloads the model
// when its prompt cache grows).
let pending = null;
function ensure(url, opts) { return (pending ||= doEnsure(url, opts).finally(() => { pending = null; })); }
async function doEnsure(url, { enabled = true, wait = 45000 } = {}) { // a fresh Ollama can take 20 to 40 s to answer while it looks at the GPUs
  S.url = url;
  if (!enabled || process.env.CODEARCH_OLLAMA_MANAGE === 'off') return (S.serving = 'off');
  if (!isLocal(url)) return (S.serving = 'remote');
  if (S.privateUrl && (S.child || S.sharedPrivate) && (url === S.privateUrl || url === S.privateFor)) { if (await up(S.privateUrl)) return (S.serving = 'private'); stopOurs(); }
  if (await up(url)) {
    if (S.startedByUs && S.child) return (S.serving = 'ours');
    const share = require('./share');
    // started by another CodeArch on this machine: already lean, use it as it is
    if (share.read('ollama')?.url === url) return (S.serving = 'already');
    // another CodeArch already runs a private one beside this Ollama: use that one too
    const priv = share.read('ollama-private');
    if (priv?.for === url && await up(priv.url)) { S.privateUrl = priv.url; S.privateFor = url; S.sharedPrivate = true; return (S.serving = 'private'); }
    if (process.env.CODEARCH_OLLAMA_PRIVATE !== 'off') {
      const bin = impl.find();
      S.installed = !!bin;
      const port = bin ? await impl.freePort() : null;
      if (port) {
        const purl = `http://127.0.0.1:${port}`;
        if (await serve(bin, purl, wait)) { S.privateUrl = purl; S.privateFor = url; share.write('ollama-private', { url: purl, for: url }); return (S.serving = 'private'); }
      }
    }
    return (S.serving = 'already');
  }
  const bin = impl.find();
  S.installed = !!bin;
  if (!bin) return (S.serving = 'missing');
  const ok = await serve(bin, url, wait);
  if (ok) require('./share').write('ollama', { url });
  return (S.serving = ok ? 'ours' : 'down');
}
// Starts `ollama serve` on the url's port, lean, and waits for it. Never leaves a stray process.
async function serve(bin, url, wait) {
  try {
    const child = impl.spawn(bin, ['serve'], { detached: false, windowsHide: true, stdio: 'ignore', env: leanEnv(url) });
    let failed = false;
    child.on?.('error', () => { failed = true; });
    child.on?.('exit', () => { if (S.child === child) { S.child = null; S.startedByUs = false; S.privateUrl = null; S.privateFor = null; } });
    S.child = child; S.startedByUs = true;
    const end = Date.now() + wait;
    while (Date.now() < end && !failed) { if (await up(url, 800)) return true; await new Promise((r) => setTimeout(r, 400)); }
    impl.killSync(child); S.child = null; S.startedByUs = false;
  } catch { S.child = null; S.startedByUs = false; }
  return false;
}
// The address CodeArch's requests go to: its private Ollama when one runs for this address.
const route = (url) => (S.privateUrl && (S.child || S.sharedPrivate) && S.privateFor === url ? S.privateUrl : url);

// The environment Ollama is started with: same port, flash attention and a q8_0 KV cache unless the
// person set their own.
function leanEnv(url, env = process.env) {
  return { ...env, OLLAMA_HOST: `127.0.0.1:${portOf(url)}`, OLLAMA_FLASH_ATTENTION: env.OLLAMA_FLASH_ATTENTION ?? '1', OLLAMA_KV_CACHE_TYPE: env.OLLAMA_KV_CACHE_TYPE ?? 'q8_0', LLAMA_ARG_CACHE_RAM: env.LLAMA_ARG_CACHE_RAM ?? '256' };
}

const norm = (m) => String(m || '').replace(/:latest$/, '');
async function loadedNow(url) {
  try { const r = await impl.fetch(url + '/api/ps', { signal: AbortSignal.timeout(2000) }); if (!r.ok) return null; return ((await r.json()).models || []).map((m) => norm(m.name || m.model)); } catch { return null; }
}
// Remember a model CodeArch is about to use. It counts as ours (to unload) unless the server already
// had it loaded before CodeArch first used it: then someone else is using it too.
async function use(url, model) {
  S.url = url; S.model = model;
  if (!model || S.models.has(norm(model))) return;
  const rec = { ours: true }; S.models.set(norm(model), rec);
  const now = await loadedNow(url);
  if (now && now.includes(norm(model))) rec.ours = false;
}
const weLoaded = (model) => !!S.models.get(norm(model))?.ours;
// Frees the memory of a model CodeArch loaded (keep_alive 0). Returns whether it asked.
async function unload(url, model) {
  if (!weLoaded(model) || !isLocal(url)) return false;
  try { await impl.fetch(url + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(3000) }); } catch {}
  return true;
}
// Work to finish before quitting (save what the local job read). Each runs once, errors ignored.
const quitHooks = new Set();
const onQuit = (fn) => { quitHooks.add(fn); return () => quitHooks.delete(fn); };

let closing = null;
async function shutdown() {
  if (closing) return closing;
  closing = (async () => {
    for (const fn of [...quitHooks]) { try { fn(); } catch {} }
    if (S.url && isLocal(S.url) && !(S.startedByUs && S.child)) await Promise.all([...S.models.keys()].map((m) => unload(S.url, m))); // our own Ollama is stopped below, which frees all
    stopOurs();
  })().finally(() => { closing = null; });
  return closing;
}

// Only ever a process we spawned.
function stopOurs() {
  if (S.startedByUs && S.child) { impl.killSync(S.child); const share = require('./share'); share.clear('ollama'); share.clear('ollama-private'); }
  S.child = null; S.startedByUs = false; S.privateUrl = null; S.privateFor = null; S.sharedPrivate = false;
}

let installed = false;
function install() {
  if (installed) return; installed = true;
  const quit = (code) => () => { shutdown().finally(() => process.exit(code)); setTimeout(() => process.exit(code), 4000).unref(); };
  process.on('SIGINT', quit(130));
  process.on('SIGTERM', quit(143));
  // The terminal closing (SIGHUP; on Windows also the console window closing) and Ctrl+Break.
  process.on('SIGHUP', quit(129));
  if (process.platform === 'win32') process.on('SIGBREAK', quit(149));
  process.on('exit', stopOurs);
}

// lean: this Ollama runs with flash attention and the 8 bit KV cache (only when CodeArch started it).
const state = () => ({ serving: S.serving, startedByUs: S.startedByUs, model: S.model, lean: S.startedByUs && !!S.child, privateUrl: S.privateUrl });
const reset = () => { Object.assign(S, { child: null, startedByUs: false, serving: null, model: null, url: null, installed: false, models: new Map(), privateUrl: null, privateFor: null }); closing = null; quitHooks.clear(); };

module.exports = { ensure, route, shutdown, use, unload, weLoaded, onQuit, leanEnv, install, state, isLocal, up, findBinary, impl, reset };
