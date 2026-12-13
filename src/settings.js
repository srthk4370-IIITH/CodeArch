// User settings from the Settings sheet: ~/.codearch/settings.json (owner-only where the OS allows).
// They are copied into process.env, so the rest of the app reads them the same way it reads .env.
// A user's own .env file is never written by this module. Keys are never returned in full.
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = () => process.env.CODEARCH_HOME || path.join(os.homedir(), '.codearch');
const file = () => path.join(dir(), 'settings.json');
const KEY_ENV = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', github: 'GITHUB_TOKEN' };
const PROVIDERS = Object.keys(KEY_ENV); // two cloud providers, plus the GitHub token
const BUDGETS = [200000, 600000, 1500000, 3000000];
// Environment values this module owns (only set while saved here).
const ENV = { provider: 'CODEARCH_PROVIDER', model: 'CODEARCH_MODEL', fastModel: 'CODEARCH_FAST_MODEL', budget: 'CODEARCH_BUDGET', localOnly: 'CODEARCH_LOCAL_ONLY', embedModel: 'CODEARCH_EMBED_MODEL' };
const LOCAL_ENV = { url: 'CODEARCH_LOCAL_URL', model: 'CODEARCH_LOCAL_MODEL', background: 'CODEARCH_LOCAL_BACKGROUND', device: 'CODEARCH_LOCAL_DEVICE' };

function read() {
  try { const d = JSON.parse(fs.readFileSync(file(), 'utf8')); return d && typeof d === 'object' ? d : {}; } catch { return {}; }
}
// A short blocking pause: the rename below retries when an antivirus scanner or the indexer holds the file for a moment.
const nap = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };
function write(d) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  // A name of its own per write (two windows saving at once never share a temp file), flushed to disk before it replaces the old one.
  const tmp = `${file()}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(d, null, 2)); try { fs.fsyncSync(fd); } catch {} } finally { fs.closeSync(fd); }
  try {
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file()); break; }
      catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; nap(25 * 2 ** i); }
    }
  } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
  try { fs.chmodSync(file(), 0o600); } catch {}
}

// True when the local model server is another machine (anything but this computer's own address).
function isRemoteUrl(u) {
  try { const h = new URL(u).hostname.replace(/^\[|\]$/g, '').toLowerCase(); return !(h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) || h === '0.0.0.0'); } catch { return false; }
}

// Copies saved values into process.env (they win over .env: the user chose them in the app).
function apply(d = read()) {
  const set = (k, v) => { if (v === undefined || v === null || v === '') return; process.env[k] = String(v); };
  for (const p of PROVIDERS) set(KEY_ENV[p], d.keys?.[p]);
  for (const [k, e] of Object.entries(ENV)) if (k === 'localOnly') { if (d.localOnly) process.env[e] = '1'; else delete process.env[e]; } else set(e, d[k]);
  const l = d.local || {};
  set(LOCAL_ENV.url, l.url); set(LOCAL_ENV.model, l.model); set(LOCAL_ENV.device, l.device === 'cpu' ? 'cpu' : '');
  if (d.setupDone) process.env.CODEARCH_SETUP_DONE = '1';
  if ('off' in l) { if (l.off) process.env.CODEARCH_LOCAL = '0'; else delete process.env.CODEARCH_LOCAL; }
  if (l.sweep === 'all') process.env.CODEARCH_LOCAL_SWEEP = 'all'; else if ('sweep' in l) delete process.env.CODEARCH_LOCAL_SWEEP;
  if ('background' in l) { if (l.background === false) process.env.CODEARCH_LOCAL_BACKGROUND = 'off'; else delete process.env.CODEARCH_LOCAL_BACKGROUND; }
  if (['cpu', 'ask', 'skip', 'gpu'].includes(l.gpuBusy)) process.env.CODEARCH_GPU_BUSY = l.gpuBusy;
}

const last4 = (k) => (k ? String(k).slice(-4) : '');
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// Validates a patch and stores it. Unknown fields are ignored.
function update(patch = {}) {
  const d = read();
  if ('provider' in patch) { if (patch.provider && !['anthropic', 'openai'].includes(patch.provider)) throw bad('Unknown provider'); d.provider = patch.provider || undefined; }
  for (const k of ['model', 'fastModel', 'embedModel']) if (k in patch) { const v = clean(patch[k]); if (v && !/^[\w.:\/@+-]+$/.test(v)) throw bad('That model name has characters it should not.'); d[k] = v || undefined; if (!v) delete process.env[ENV[k]]; }
  if ('budget' in patch) { const n = Number(patch.budget); if (patch.budget && !(n >= 10000 && n <= 50000000)) throw bad('Budget is out of range.'); d.budget = n || undefined; if (!n) delete process.env.CODEARCH_BUDGET; }
  if ('localOnly' in patch) d.localOnly = !!patch.localOnly;
  if (patch.setupDone) d.setupDone = true;
  if (patch.keys && typeof patch.keys === 'object') {
    d.keys = { ...(d.keys || {}) };
    for (const p of PROVIDERS) if (p in patch.keys) {
      const v = clean(patch.keys[p], 400);
      if (v && !/^[\x21-\x7e]+$/.test(v)) throw bad('A key has no spaces or unusual characters. Check what you pasted.');
      if (v) d.keys[p] = v; else { delete d.keys[p]; delete process.env[KEY_ENV[p]]; }
    }
    if (!Object.keys(d.keys).length) delete d.keys;
  }
  if (patch.local && typeof patch.local === 'object') {
    const l = { ...(d.local || {}) }, q = patch.local;
    if ('url' in q) { const u = clean(q.url); if (u && !/^https?:\/\/[^\s]+$/i.test(u)) throw bad('The server address should start with http:// or https://'); l.url = u || undefined; if (!u) delete process.env.CODEARCH_LOCAL_URL; }
    if ('model' in q) { l.model = clean(q.model) || undefined; if (!l.model) delete process.env.CODEARCH_LOCAL_MODEL; }
    if ('off' in q) l.off = !!q.off;
    if ('background' in q) l.background = !!q.background;
    if ('sweep' in q) l.sweep = q.sweep === 'all' ? 'all' : 'top';
    if ('device' in q) l.device = q.device === 'cpu' ? 'cpu' : 'auto';
    if ('gpuBusy' in q && ['cpu', 'ask', 'skip', 'gpu'].includes(q.gpuBusy)) l.gpuBusy = q.gpuBusy;
    d.local = l;
  }
  write(d);
  apply(d);
  return d;
}

// What the browser may see: never a full key.
function view(has = {}) {
  const d = read();
  const key = (p) => { const k = d.keys?.[p]; const e = process.env[KEY_ENV[p]]; return k ? { set: true, last4: last4(k), source: 'settings' } : e ? { set: true, last4: last4(e), source: 'env' } : { set: false }; };
  return {
    file: file(), provider: d.provider || process.env.CODEARCH_PROVIDER || '', model: d.model || process.env.CODEARCH_MODEL || '', fastModel: d.fastModel || process.env.CODEARCH_FAST_MODEL || '',
    budget: Number(process.env.CODEARCH_BUDGET) || 600000, budgets: BUDGETS, localOnly: process.env.CODEARCH_LOCAL_ONLY === '1',
    keys: Object.fromEntries(PROVIDERS.map((p) => [p, key(p)])), ...has,
  };
}

module.exports = { read, update, apply, view, file, dir, isRemoteUrl, KEY_ENV, BUDGETS };
