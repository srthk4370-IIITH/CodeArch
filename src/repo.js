// Turns "owner/repo", a git URL or a local path into a local folder; remembers recent repos.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { gitAuthArgs } = require('./github');

// The user level folder: settings, recent repositories, usage, and cache/ (everything rebuildable, per project).
const home = () => process.env.CODEARCH_HOME || path.join(os.homedir(), '.codearch');
const recentFile = () => path.join(home(), 'recent.json');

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
  const dir = path.join(home(), 'repos', name);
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

// <home>/cache/<name>-<hash>: what can be rebuilt for one project (graph, parse results, knowledge text,
// search indexes, vectors, progress, visits). Older versions called the folder "projects": renamed once.
const cacheName = (root) => { root = path.resolve(root); return `${path.basename(root)}-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 8)}`; };
let renamed = null;
const cacheRoot = () => {
  const h = home(), c = path.join(h, 'cache');
  if (renamed !== h) {
    renamed = h;
    try { if (!fs.existsSync(c) && fs.existsSync(path.join(h, 'projects'))) fs.renameSync(path.join(h, 'projects'), c); } catch {}
  }
  return c;
};
const cacheDirFor = (root) => {
  const d = path.join(cacheRoot(), cacheName(root));
  fs.mkdirSync(d, { recursive: true });
  return d;
};

function recent() {
  try { return JSON.parse(fs.readFileSync(recentFile(), 'utf8')).filter((r) => fs.existsSync(r.root)); } catch { return []; }
}
function remember(entry) {
  const list = [{ ...entry, opened: new Date().toISOString() }, ...recent().filter((r) => r.root !== entry.root)].slice(0, 12);
  try { fs.mkdirSync(home(), { recursive: true }); fs.writeFileSync(recentFile(), JSON.stringify(list, null, 2)); } catch {}
}

function forget(root) {
  try { fs.writeFileSync(recentFile(), JSON.stringify(recent().filter((r) => r.root !== root), null, 2)); } catch {}
}

// The system folder dialog. Resolves to a path, or null when cancelled or no dialog exists here.
function pickFolder() {
  const { execFile } = require('child_process');
  const ps = "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Choose a project folder'; $f.ShowNewFolderButton = $false; if ($f.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($f.SelectedPath) }";
  const cmd = process.platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-STA', '-Command', ps]]
    : process.platform === 'darwin' ? ['osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose a project folder")']]
    : ['zenity', ['--file-selection', '--directory', '--title=Choose a project folder']];
  return new Promise((resolve) => execFile(cmd[0], cmd[1], { encoding: 'utf8', windowsHide: false, timeout: 600000 }, (err, out) => {
    const p = String(out || '').trim();
    resolve(!err && p ? p.replace(/\/$/, '') || '/' : null);
  }));
}

module.exports = { parseTarget, openTarget, cacheDirFor, cacheRoot, cacheName, recent, remember, forget, pickFolder, home };
Object.defineProperty(module.exports, 'HOME', { get: home, enumerable: true });
