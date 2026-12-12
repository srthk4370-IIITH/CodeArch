// Ollama lifecycle. If the local model is on and Ollama is not running, start it (only when the
// binary is installed); when CodeArch quits, unload the model it used and stop Ollama only if
// CodeArch started it. An Ollama that was already running (tray app, service) is never killed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const S = { child: null, startedByUs: false, serving: null, model: null, url: null, installed: false };
// Replaceable in tests.
const impl = { spawn, spawnSync, fetch: (...a) => fetch(...a), find: findBinary, killSync: killTree };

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

// Returns 'already' (was running), 'ours' (started now or earlier by us), 'missing' (not installed),
// 'down' (installed but did not come up), 'remote' (not a local address) or 'off'.
let pending = null;
function ensure(url, opts) { return (pending ||= doEnsure(url, opts).finally(() => { pending = null; })); }
async function doEnsure(url, { enabled = true, wait = 15000 } = {}) {
  S.url = url;
  if (!enabled || process.env.CODEARCH_OLLAMA_MANAGE === 'off') return (S.serving = 'off');
  if (!isLocal(url)) return (S.serving = 'remote');
  if (await up(url)) return (S.serving = S.startedByUs && S.child ? 'ours' : 'already');
  const bin = impl.find();
  S.installed = !!bin;
  if (!bin) return (S.serving = 'missing');
  try {
    const child = impl.spawn(bin, ['serve'], { detached: false, windowsHide: true, stdio: 'ignore', env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${portOf(url)}` } });
    let failed = false;
    child.on?.('error', () => { failed = true; });
    child.on?.('exit', () => { if (S.child === child) { S.child = null; S.startedByUs = false; } });
    S.child = child; S.startedByUs = true;
    const end = Date.now() + wait;
    while (Date.now() < end && !failed) { if (await up(url, 800)) return (S.serving = 'ours'); await new Promise((r) => setTimeout(r, 400)); }
    // It never came up: do not leave a stray process behind.
    impl.killSync(child); S.child = null; S.startedByUs = false;
  } catch { S.child = null; S.startedByUs = false; }
  return (S.serving = 'down');
}

// Remember which model CodeArch loaded, so quitting can unload it.
function use(url, model) { S.url = url; S.model = model; }

let closing = null;
async function shutdown() {
  if (closing) return closing;
  closing = (async () => {
    if (S.model && S.url && isLocal(S.url)) {
      try { await impl.fetch(S.url + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: S.model, keep_alive: 0 }), signal: AbortSignal.timeout(3000) }); } catch {}
    }
    stopOurs();
  })().finally(() => { closing = null; });
  return closing;
}

// Only ever a process we spawned.
function stopOurs() {
  if (S.startedByUs && S.child) impl.killSync(S.child);
  S.child = null; S.startedByUs = false;
}

let installed = false;
function install() {
  if (installed) return; installed = true;
  const quit = (code) => () => { shutdown().finally(() => process.exit(code)); setTimeout(() => process.exit(code), 4000).unref(); };
  process.on('SIGINT', quit(130));
  process.on('SIGTERM', quit(143));
  process.on('exit', stopOurs);
}

const state = () => ({ serving: S.serving, startedByUs: S.startedByUs, model: S.model });
const reset = () => { Object.assign(S, { child: null, startedByUs: false, serving: null, model: null, url: null, installed: false }); closing = null; };

module.exports = { ensure, shutdown, use, install, state, isLocal, up, findBinary, impl, reset };
