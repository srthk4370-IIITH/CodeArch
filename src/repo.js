// Turns "owner/repo", a git URL or a local path into a local folder; remembers recent repos.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { gitAuthArgs } = require('./github');

const HOME = path.join(os.homedir(), '.codearch');
const RECENT = path.join(HOME, 'recent.json');

function parseTarget(t) {
  t = String(t || '').trim();
  if (!t) return null;
  if (fs.existsSync(t)) return { kind: 'path', path: path.resolve(t) };
  if (/^(https?:\/\/|git@)/.test(t)) return { kind: 'url', url: t.replace(/\/+$/, '').replace(/\/(tree|blob)\/.*$/, '') };
  if (/^[\w.-]+\/[\w.-]+$/.test(t)) return { kind: 'url', url: `https://github.com/${t}` };
  return { kind: 'missing', path: t };
}

const run = (args, onLine) => new Promise((ok, fail) => {
  const p = spawn('git', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => { err += d; onLine?.(String(d).trim().split('\n').pop()); });
  p.on('error', fail);
  p.on('close', (code) => (code === 0 ? ok() : fail(new Error(err.trim().split('\n').pop() || `git exited ${code}`))));
});

// Clones keep full history (for churn) but skip old file contents: --filter=blob:none.
async function openTarget(target, onPhase = () => {}) {
  const t = parseTarget(target);
  if (!t || t.kind === 'missing') throw new Error(`Not found: ${target}`);
  if (t.kind === 'path') {
    if (!fs.statSync(t.path).isDirectory()) throw new Error(`Not a folder: ${target}`);
    return { root: t.path, name: path.basename(t.path) };
  }
  const name = t.url.replace(/\.git$/, '').split(/[/:]/).slice(-2).join('-');
  const dir = path.join(HOME, 'repos', name);
  const auth = gitAuthArgs(t.url);
  if (fs.existsSync(path.join(dir, '.git'))) {
    onPhase('updating');
    try { await run([...auth, '-C', dir, 'pull', '--ff-only', '-q']); } catch { /* offline or diverged: use the cached copy */ }
  } else {
    onPhase('cloning');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await run([...auth, '-c', 'core.longpaths=true', 'clone', '--filter=blob:none', '--progress', '--', t.url, dir]);
  }
  return { root: dir, name: t.url.split('/').slice(-2).join('/').replace(/\.git$/, ''), url: t.url };
}

const cacheDirFor = (root) => {
  const d = path.join(HOME, 'projects', `${path.basename(root)}-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 8)}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function recent() {
  try { return JSON.parse(fs.readFileSync(RECENT, 'utf8')).filter((r) => fs.existsSync(r.root)); } catch { return []; }
}
function remember(entry) {
  const list = [{ ...entry, opened: new Date().toISOString() }, ...recent().filter((r) => r.root !== entry.root)].slice(0, 12);
  try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(RECENT, JSON.stringify(list, null, 2)); } catch {}
}

module.exports = { parseTarget, openTarget, cacheDirFor, recent, remember, HOME };
