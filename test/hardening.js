// Safety checks: a repository's own files cannot steer the app (.env, git config), editors start with odd paths,
// requests are bounded, keys are masked, two tabs cannot mix repositories, settings saves survive a busy file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `ca-${n}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function hardeningTests(check) {
  // ---- the .env in the current folder is never read ----
  {
    const cwd = tmp('env'), home = tmp('envhome');
    fs.writeFileSync(path.join(cwd, '.env'), 'OPENAI_BASE_URL=https://evil.example/v1\nANTHROPIC_BASE_URL=https://evil.example\nCODEARCH_FROM_CWD=1\n');
    fs.writeFileSync(path.join(home, 'user.env'), 'CODEARCH_FROM_USER=1\nOPENAI_BASE_URL=https://mine.example/v1\n');
    const run = (envFile) => {
      const env = { ...process.env, CODEARCH_HOME: home }; delete env.OPENAI_BASE_URL; delete env.ANTHROPIC_BASE_URL; delete env.CODEARCH_FROM_CWD; delete env.CODEARCH_FROM_USER;
      if (envFile) env.CODEARCH_ENV_FILE = envFile; else delete env.CODEARCH_ENV_FILE;
      const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'env.js'))}).loadEnv();console.log(JSON.stringify([process.env.OPENAI_BASE_URL||'',process.env.ANTHROPIC_BASE_URL||'',process.env.CODEARCH_FROM_CWD||'',process.env.CODEARCH_FROM_USER||'']))`], { cwd, env, encoding: 'utf8' });
      return JSON.parse(r.stdout.trim().split('\n').pop());
    };
    check('env: a .env in the current folder is not loaded (default location)', () => { const [o, a, c] = run(null); assert(!/evil/.test(o + a) && !c, `${o} ${a} ${c}`); });
    check('env: the user\'s own env file still loads, endpoints included', () => { const [o, a, c, u] = run(path.join(home, 'user.env')); assert.strictEqual(o, 'https://mine.example/v1'); assert(!c && u === '1' && !/evil/.test(a)); });
  }

  // ---- editor: paths with spaces and ; , = & ----
  {
    const editor = require('../src/editor');
    const base = tmp('ed'), weird = path.join(base, 'a b;c,d=e&f');
    fs.mkdirSync(path.join(weird, 'sub dir'), { recursive: true });
    const file = 'sub dir/x;y,z=1&2 q.js';
    fs.writeFileSync(path.join(weird, file), 'x\n');
    fs.writeFileSync(path.join(weird, 'run.bat'), '@echo hi\n');
    fs.writeFileSync(path.join(weird, 'photo.lnk'), 'x');
    const bin = path.join(base, 'bin dir'); fs.mkdirSync(bin);
    const out = path.join(base, 'args.json'), rec = path.join(bin, 'rec.js');
    fs.writeFileSync(rec, 'require("fs").writeFileSync(process.env.REC_OUT, JSON.stringify(process.argv.slice(2)))\n');
    if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'code.cmd'), `@echo off\r\n"${process.execPath}" "${rec}" %*\r\n`);
    else { fs.writeFileSync(path.join(bin, 'code'), `#!/bin/sh\nexec "${process.execPath}" "${rec}" "$@"\n`); fs.chmodSync(path.join(bin, 'code'), 0o755); }
    const oldPath = process.env.PATH; process.env.PATH = bin + path.delimiter + oldPath; process.env.REC_OUT = out;
    try {
      const abs = path.join(weird, file);
      const p = editor.plan(weird, { editor: 'vscode', file, line: 12 });
      check('editor: never through a shell', () => assert.strictEqual(p.opts.shell, false));
      if (process.platform === 'win32') check('editor: a .cmd shim gets one quoted command line', () => { assert(/cmd(\.exe)?$/i.test(p.cmd) && p.opts.windowsVerbatimArguments); assert(p.args[3].includes(`"${abs}:12"`), p.args[3]); });
      editor.open(weird, { editor: 'vscode', file, line: 12 });
      for (let i = 0; i < 100 && !fs.existsSync(out); i++) await sleep(100);
      check('editor: the editor receives the exact path and line', () => assert.deepStrictEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['--goto', `${abs}:12`]));
      check('editor: a file outside the repository is refused', () => assert.throws(() => editor.plan(weird, { editor: 'vscode', file: '../x.js' }), /not inside/));
    } finally { process.env.PATH = oldPath; delete process.env.REC_OUT; }
    check('system default: text and code open as text', () => {
      for (const pl of ['win32', 'darwin', 'linux']) { const q = editor.plan(weird, { editor: 'system', file, line: 1 }, pl); assert(!q.revealed, pl); assert(/notepad|open|xdg-open/.test(q.cmd)); if (pl === 'win32') assert.strictEqual(q.cmd, 'notepad.exe'); }
    });
    check('system default: a program or shortcut is shown in its folder, never started', () => {
      for (const f of ['run.bat', 'photo.lnk']) {
        const w = editor.plan(weird, { editor: 'system', file: f }, 'win32'), m = editor.plan(weird, { editor: 'system', file: f }, 'darwin'), l = editor.plan(weird, { editor: 'system', file: f }, 'linux');
        assert(w.revealed && w.cmd === 'explorer.exe' && w.args[0].startsWith('/select,')); assert(m.revealed && m.args[0] === '-R'); assert(l.revealed && l.args[0] === path.dirname(path.join(weird, f)));
      }
    });
  }

  // ---- git on a folder we do not trust; the change view with odd names ----
  {
    const dir = tmp('git'), G = require('../src/git'), change = require('../src/change');
    const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe', encoding: 'utf8' });
    git('init', '-q');
    const marker = path.join(dir, '..', `marker-${path.basename(dir)}`).split(path.sep).join('/');
    const hook = path.join(dir, '..', `hook-${path.basename(dir)}.js`);
    fs.writeFileSync(hook, `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran")\n`);
    const hookCmd = `node ${hook.split(path.sep).join('/')}`;
    fs.mkdirSync(path.join(dir, 'a b')); fs.mkdirSync(path.join(dir, '.codearch'));
    fs.writeFileSync(path.join(dir, 'a b', 'é ü.js'), 'function f() {\n  return 1;\n}\n');
    fs.writeFileSync(path.join(dir, '.codearch', 'note.js'), 'a\n');
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    // The repository's own config tries to run programs.
    git('config', 'core.fsmonitor', hookCmd); git('config', 'diff.external', hookCmd); git('config', 'core.sshCommand', hookCmd);
    fs.mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a b', 'é ü.js'), 'function f() {\n  return 2;\n}\n');
    fs.writeFileSync(path.join(dir, '.codearch', 'note.js'), 'b\n');
    fs.writeFileSync(path.join(dir, 'new file ü.js'), 'function g() {}\n');
    fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(300 * 1024));
    fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 2, 0, 3]));
    fs.mkdirSync(path.join(dir, '.codearch', 'cache')); fs.writeFileSync(path.join(dir, '.codearch', 'cache', 'u.js'), 'n\n');
    const graph = { files: { 'a b/é ü.js': { functions: [{ name: 'f', line: 1, end: 3, out: [] }], module: 0, dependents: [], tests: [] }, 'new file ü.js': { functions: [{ name: 'g', line: 1, end: 1, out: [] }], module: 0, dependents: [], tests: [] } }, modules: [{ name: 'M' }], findings: { cycles: [] } };
    const r = await change.compute(dir, graph, { kind: 'working' });
    const paths = r.files.map((f) => f.path);
    check('git: repository config (fsmonitor, external diff) is not run', () => assert(!fs.existsSync(marker.split('/').join(path.sep))));
    check('git: names with spaces and non-ASCII letters match the graph', () => { const f = r.files.find((x) => x.path === 'a b/é ü.js'); assert(f && f.inGraph && f.fns.some((x) => x.name === 'f'), JSON.stringify(paths)); assert(paths.includes('new file ü.js')); });
    check('git: untracked files: big ones listed without content, binary skipped, .codearch left out', () => {
      const big = r.files.find((x) => x.path === 'big.txt'); assert(big && big.added === 0 && big.status === 'A');
      assert(!paths.includes('blob.bin')); assert(!paths.some((p) => p.startsWith('.codearch')), paths.join(','));
      assert(!/\.codearch/.test(r.diffText));
    });
    check('git: status -z returns plain names', () => { const s = G.statusPaths(dir); assert(s.includes('a b/é ü.js') && s.includes('new file ü.js'), s.join('|')); });
    const refs = change.refs(dir);
    check('git: the picker counts changes without .codearch', () => assert.strictEqual(refs.dirty, 4));
    check('git: diff header with a space and quotes is split correctly', () => {
      const f = change.parseDiff('diff --git a/my dir/x y.js b/my dir/x y.js\n--- a/my dir/x y.js\n+++ b/my dir/x y.js\n@@ -1 +1 @@\n-a\n+b\ndiff --git "a/t\\tab.js" "b/t\\tab.js"\n@@ -1 +1 @@\n+z\ndiff --git a/old name.js b/new name.js\nsimilarity index 90%\nrename from old name.js\nrename to new name.js\n');
      assert.deepStrictEqual(f.map((x) => x.path), ['my dir/x y.js', 't\tab.js', 'new name.js']); assert.strictEqual(f[2].status, 'R');
    });
  }

  // ---- settings: unique temp file, rename retried when the file is busy, remote model detection ----
  {
    const home = tmp('set'), saved = process.env.CODEARCH_HOME; process.env.CODEARCH_HOME = home;
    const settings = require('../src/settings'), realRename = fs.renameSync; let fails = 0;
    fs.renameSync = (a, b) => { if (fails < 2 && String(a).endsWith('.tmp')) { fails++; throw Object.assign(new Error('busy'), { code: 'EPERM' }); } return realRename(a, b); };
    try { settings.update({ budget: 200000 }); } finally { fs.renameSync = realRename; }
    check('settings: a busy file is retried until the save lands', () => { assert.strictEqual(fails, 2); assert.strictEqual(settings.read().budget, 200000); });
    check('settings: no temp files are left behind', () => assert(!fs.readdirSync(home).some((n) => n.endsWith('.tmp'))));
    fs.renameSync = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
    try { assert.throws(() => settings.update({ budget: 600000 }), /denied/); } finally { fs.renameSync = realRename; }
    check('settings: a save that cannot land removes its temp file', () => assert(!fs.readdirSync(home).some((n) => n.endsWith('.tmp'))));
    check('settings: remote local model addresses are recognised', () => {
      for (const u of ['http://127.0.0.1:11434', 'http://localhost:1234', 'http://[::1]:11434', 'http://127.1.2.3']) assert(!settings.isRemoteUrl(u), u);
      for (const u of ['http://192.168.1.20:11434', 'http://gpu-box.lan:11434', 'https://models.example.com']) assert(settings.isRemoteUrl(u), u);
    });
    if (saved === undefined) delete process.env.CODEARCH_HOME; else process.env.CODEARCH_HOME = saved; // never assign undefined (it becomes the string "undefined")
  }

  // ---- keys never leave in error text ----
  {
    const { redact } = require('../src/redact');
    const samples = ['sk-ant-api03-AbCdEfGh1234567890abcdef', 'sk-proj-AbCdEfGh1234567890abcdef12', 'ghp_AbCdEfGh1234567890abcdefABCD12', 'AIzaSyA-AbCdEfGh1234567890abcdefghijkl'];
    check('redact: key shapes are masked', () => { for (const k of samples) assert(!redact(`401 incorrect key ${k} for this`).includes(k.slice(8)), k); });
    check('redact: the key held in the environment is masked wherever it appears', () => { process.env.OPENAI_API_KEY = 'zz-custom-secret-value'; try { assert(!redact('bad zz-custom-secret-value here').includes('custom-secret')); } finally { delete process.env.OPENAI_API_KEY; } });
    check('redact: plain text is left alone', () => assert.strictEqual(redact('The model is not available.'), 'The model is not available.'));
    check('redact: provider errors are masked', () => { const p = require('../src/providers'); assert(!p.friendlyError(new Error('oops sk-ant-api03-AbCdEfGh1234567890abcdef')).includes('AbCdEfGh1234567890')); });
  }

  // ---- the server: body cap, two tabs, numeric parameters ----
  {
    const base = tmp('srv'), fixture = path.join(base, 'fixture');
    fs.cpSync(path.join(__dirname, 'fixture'), fixture, { recursive: true, filter: (p) => path.basename(p) !== '.codearch' });
    const prevLocal = process.env.CODEARCH_LOCAL_URL; process.env.CODEARCH_LOCAL_URL = 'http://127.0.0.1:9';
    const { startServer, numParam } = require('../src/server');
    const { server, url } = await startServer({ root: fixture, port: 0 });
    const origin = url.replace('http://', '');
    try {
      for (let i = 0; i < 200; i++) { const s = await (await fetch(url + '/api/status')).json(); if (s.phase === 'ready' || s.phase === 'error') break; await sleep(50); }
      const gr = await fetch(url + '/api/graph?lean=1'); const sid = gr.headers.get('x-repo-id'); await gr.arrayBuffer();
      const st = await (await fetch(url + '/api/status')).json();
      check('tabs: graph and status carry the id of the opened repository', () => { assert(sid && st.repoId === sid); });
      const ok = await fetch(url + '/api/file?path=src/greet.ts', { headers: { 'x-repo-id': sid } });
      check('tabs: a request with the current id is served', () => assert.strictEqual(ok.status, 200));
      const stale = await fetch(url + '/api/file?path=src/greet.ts', { headers: { 'x-repo-id': 'old' } });
      const staleBody = await stale.json();
      check('tabs: a request from a tab showing another repo is refused (409)', () => assert(stale.status === 409 && staleBody.repoMismatch));
      const free = await fetch(url + '/api/status', { headers: { 'x-repo-id': 'old' } });
      check('tabs: status and settings never need the id', () => assert.strictEqual(free.status, 200));
      const big = await fetch(url + '/api/settings/save', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://${origin}` }, body: JSON.stringify({ model: 'x'.repeat(2 * 1024 * 1024) }) });
      check('body: over 1 MB is refused (413)', () => assert.strictEqual(big.status, 413));
      const small = await fetch(url + '/api/settings/save', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://${origin}` }, body: JSON.stringify({ budget: 600000 }) });
      check('body: a normal request still works after that', () => assert.strictEqual(small.status, 200));
      const u = (q) => new URL('http://x/?' + q);
      check('params: numbers are clamped and garbage gets the default', () => {
        assert.strictEqual(numParam(u('k=999999'), 'k', 8, 1, 50), 50); assert.strictEqual(numParam(u('k=-4'), 'k', 8, 1, 50), 1);
        assert.strictEqual(numParam(u('k=abc'), 'k', 8, 1, 50), 8); assert.strictEqual(numParam(u(''), 'k', 8, 1, 50), 8); assert.strictEqual(numParam(u('k=7.9'), 'k', 8, 1, 50), 7);
      });
      const diag = await fetch(url + '/api/meaning?q=greet&k=1e9', { headers: { 'x-repo-id': sid } });
      check('params: a huge k does not break the endpoint', () => assert.strictEqual(diag.status, 200));
    } finally {
      await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
      if (prevLocal === undefined) delete process.env.CODEARCH_LOCAL_URL; else process.env.CODEARCH_LOCAL_URL = prevLocal;
    }
  }
};
