// Turns "owner/repo", a git URL or a local path into a local folder; remembers recent repos.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { gitAuthArgs } = require('./github');

// The user level folder: settings, recent repositories, usage, and cache/ (everything rebuildable, per project).
const home = () => require('./home').home();
const recentFile = () => path.join(home(), 'recent.json');

function parseTarget(t) {
  t = String(t || '').trim();
  if (!t) return null;
  if (fs.existsSync(t)) return { kind: 'path', path: path.resolve(t) };
  if (/^(https?:\/\/|git@)/.test(t)) return { kind: 'url', url: t.replace(/\/+$/, '').replace(/\/(tree|blob)\/.*$/, '') };
  if (/^[\w.-]+\/[\w.-]+$/.test(t)) return { kind: 'url', url: `https://github.com/${t}` };
  return { kind: 'missing', path: t };
}

// signal: aborting it stops the git process (a newer open replaces this one).
const run = (args, onLine, signal) => new Promise((ok, fail) => {
  if (signal?.aborted) return fail(new Error('Cancelled'));
  const p = spawn('git', args, { stdio: ['ignore', 'ignore', 'pipe'], signal, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let err = '';
  p.stderr.on('data', (d) => { err += d; onLine?.(String(d).trim().split('\n').pop()); });
  p.on('error', fail);
  p.on('close', (code) => (code === 0 ? ok() : fail(new Error(err.trim().split('\n').pop() || `git exited ${code}`))));
});

// Clones keep full history (for churn) but skip old file contents: --filter=blob:none.
async function openTarget(target, onPhase = () => {}, signal) {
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
    try { await run([...auth, '-c', 'protocol.ext.allow=never', '-C', dir, 'pull', '--ff-only', '-q'], undefined, signal); } catch { if (signal?.aborted) throw new Error('Cancelled'); /* offline or diverged: use the cached copy */ }
  } else {
    onPhase('cloning');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    // Clone beside the final folder and rename when it is whole, so a stopped or failed clone never leaves a half folder that looks like a repository.
    const part = `${dir}.part-${process.pid}-${Date.now().toString(36)}`;
    try {
      await run([...auth, '-c', 'core.longpaths=true', '-c', 'protocol.ext.allow=never', 'clone', '--filter=blob:none', '--progress', '--', t.url, part], undefined, signal);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(part, dir);
    } catch (e) { try { fs.rmSync(part, { recursive: true, force: true }); } catch {} throw e; }
  }
  return { root: dir, name: t.url.split('/').slice(-2).join('/').replace(/\.git$/, ''), url: t.url };
}

// <home>/cache/<name>-<hash>: what can be rebuilt for one project (graph, parse results, knowledge text,
// search indexes, vectors, progress, visits). Older versions called the folder "projects": renamed once.
// One folder, one name: real path (links and 8.3 names resolved), NFC, and on Windows and macOS (case-insensitive disks)
// lower case. Used to hash the cache folder and to compare folders: two spellings of one Windows path are one repository.
function realRoot(root) {
  let p = path.resolve(String(root || ''));
  try { p = fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p); } catch {}
  return p.normalize('NFC');
}
function normRoot(root) {
  const p = realRoot(root);
  return process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p;
}
const sameRoot = (a, b) => !!a && !!b && normRoot(a) === normRoot(b);
// A stable id for a repository on this computer (the browser keys its notes and progress by it).
const repoId = (root) => crypto.createHash('sha1').update(normRoot(root)).digest('hex').slice(0, 16);
const cacheName = (root) => `${path.basename(realRoot(root))}-${crypto.createHash('sha1').update(normRoot(root)).digest('hex').slice(0, 8)}`;
// Folders made before paths were normalised were named from the plain resolved path.
const legacyCacheName = (root) => { root = path.resolve(root); return `${path.basename(root)}-${crypto.createHash('sha1').update(root).digest('hex').slice(0, 8)}`; };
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
  if (!fs.existsSync(d)) { const old = path.join(cacheRoot(), legacyCacheName(root)); try { if (old !== d && fs.existsSync(old)) fs.renameSync(old, d); } catch {} }
  fs.mkdirSync(d, { recursive: true });
  return d;
};

// The saved list as written. Folders that no longer exist stay in it until the person removes them (or they are temp folders, see prune).
function readRaw() {
  try { const l = JSON.parse(fs.readFileSync(recentFile(), 'utf8')); return Array.isArray(l) ? l.filter((r) => r && typeof r.root === 'string') : []; } catch { return []; }
}
function writeRaw(list) { try { fs.mkdirSync(home(), { recursive: true }); fs.writeFileSync(recentFile(), JSON.stringify(list, null, 2)); } catch {} }
// A GitHub entry is never "missing": opening it clones it again.
const isMissing = (r) => !r.url && !fs.existsSync(r.root);
// Every entry with its id and a missing flag (the Home screen hides the missing ones behind a toggle).
function recentAll() { return readRaw().map((r) => ({ ...r, id: repoId(r.root), missing: isMissing(r) })); }
// Entries that can be opened now.
function recent() { return recentAll().filter((r) => !r.missing).map(({ missing, ...r }) => r); }
function remember(entry) {
  writeRaw([{ ...entry, opened: new Date().toISOString() }, ...readRaw().filter((r) => !sameRoot(r.root, entry.root))].slice(0, 12));
}
function forget(root) { writeRaw(readRaw().filter((r) => !sameRoot(r.root, root))); }
// Remove one entry by its id; returns how many were removed.
function removeId(id) {
  const raw = readRaw(), keep = raw.filter((r) => repoId(r.root) !== String(id));
  if (keep.length !== raw.length) writeRaw(keep);
  return raw.length - keep.length;
}
// Remove every entry whose folder is gone. Returns how many.
function clearMissing() {
  const raw = readRaw(), keep = raw.filter((r) => !isMissing(r));
  if (keep.length !== raw.length) writeRaw(keep);
  return raw.length - keep.length;
}
// On start: drop entries inside the system temp folder whose folder no longer exists (test and agent folders).
// A folder that exists is never dropped, wherever it is.
function prune() {
  const tmp = realRoot(os.tmpdir()), under = (p) => { const r = path.relative(tmp, path.resolve(p)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
  const raw = readRaw(), keep = raw.filter((r) => r.url || fs.existsSync(r.root) || !(under(r.root) || under(realRoot(r.root))));
  if (keep.length !== raw.length) writeRaw(keep);
  return raw.length - keep.length;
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

module.exports = { parseTarget, openTarget, cacheDirFor, cacheRoot, cacheName, normRoot, sameRoot, repoId, recent, recentAll, removeId, clearMissing, prune, remember, forget, pickFolder, home };
Object.defineProperty(module.exports, 'HOME', { get: home, enumerable: true });
