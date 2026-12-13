// The one way this app runs git on a folder it did not create. A repository can carry its own config
// (a file system monitor, hooks, an ssh command, an external diff tool) that git would run on our behalf.
// Every call here switches those off, never prompts, and never writes to the repository.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');

let emptyDir = null;
const noHooks = () => {
  if (emptyDir && fs.existsSync(emptyDir)) return emptyDir;
  emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearch-nohooks-'));
  process.once('exit', () => { try { fs.rmdirSync(emptyDir); } catch {} });
  return emptyDir;
};
const SAFE = () => ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${noHooks()}`, '-c', 'protocol.ext.allow=never', '-c', 'core.quotepath=off',
  '-c', 'core.sshCommand=ssh', '-c', 'core.pager=cat', '-c', 'core.askPass=', '-c', 'core.untrackedCache=false'];
const ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat' });
const full = (root, args) => [...SAFE(), '-C', root, ...args];

// Output as text. Throws when git fails.
function git(root, args, { max = 64 * 1024 * 1024, timeout = 30000 } = {}) {
  return execFileSync('git', full(root, args), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: max, timeout, env: ENV(), windowsHide: true });
}
// Output as text, or null when git fails.
function gitTry(root, args, o) { try { return git(root, args, o); } catch { return null; } }
function gitAsync(root, args, { max = 64 * 1024 * 1024, timeout = 30000 } = {}) {
  return new Promise((ok, fail) => execFile('git', full(root, args), { encoding: 'utf8', maxBuffer: max, timeout, env: ENV(), windowsHide: true }, (e, out) => (e ? fail(e) : ok(out))));
}
// A command that only touches the network (fetch): same switches, output ignored.
function gitRun(root, args, { timeout = 60000 } = {}) {
  execFileSync('git', full(root, args), { stdio: 'ignore', timeout, env: ENV(), windowsHide: true });
}

// `git status --porcelain -z`: entries are "XY path" separated by NUL; a rename or copy is followed by the old path.
// Returns the paths (new names), relative to the repository top.
function statusPaths(root, extra = ['-uall']) {
  const out = git(root, ['status', '--porcelain', '-z', ...extra]);
  const parts = out.split('\0'), paths = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (e.length < 4) continue;
    paths.push(e.slice(3));
    if (/[RC]/.test(e.slice(0, 2))) i++; // skip the old name
  }
  return paths;
}
// `git diff --name-only -z`
const nameList = (out) => String(out).split('\0').filter(Boolean);

module.exports = { git, gitTry, gitAsync, gitRun, statusPaths, nameList, SAFE };
