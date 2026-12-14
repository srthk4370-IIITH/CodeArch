#!/usr/bin/env node
// codearch doctor                 health checks for this computer (exit code 1 when something is red)
// codearch [github-url | owner/repo | path] [--port N] [--no-open] [--json out.json] [--setup]
// First-time setup (models, keys, editor) is a card on the home screen. --setup opens it again.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Tree-sitter grammars are wasm; V8's optimizing wasm tier can abort with an out of memory
// error on low memory machines. Re-run once on the baseline compiler (flag only works at startup).
if (!process.execArgv.includes('--liftoff-only')) {
  const child = spawn(process.execPath, ['--liftoff-only', ...process.execArgv, __filename, ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  child.on('exit', (code) => process.exit(code ?? 1));
  return;
}
// The IPC channel closes when the launcher dies, so the server never outlives it.
process.on('disconnect', () => process.exit(0));

require('../src/env').loadEnv(); // API keys and GitHub token from .env
require('../src/settings').apply(); // then what was chosen in the app's Settings
const repo = require('../src/repo');

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const port = Number(flag('--port') || 4317);
const jsonOut = flag('--json');
// --diff [base]: open with the change since that branch explained (default: the repository's main branch).
const diffAt = args.indexOf('--diff');
let diffBase = null;
if (diffAt >= 0) { const nx = args[diffAt + 1]; diffBase = nx && !nx.startsWith('-') && !/^[a-z]:|[\/]/i.test(nx) ? nx : 'auto'; args.splice(diffAt, diffBase === 'auto' ? 1 : 2); } // a word after it is the base branch; a path is the repository
const diffQ = diffBase ? `&diff=${encodeURIComponent(diffBase)}` : '';
const noOpen = args.includes('--no-open') && args.splice(args.indexOf('--no-open'), 1);
const forceSetup = args.includes('--setup') && args.splice(args.indexOf('--setup'), 1);
const setupQ = forceSetup ? '&setup=1' : ''; // --setup opens the first-time setup card on the home screen
const doctorCmd = args[0] === 'doctor';
const target = doctorCmd ? null : args[0] || null; // no argument: home screen in the browser

if (target === '-h' || target === '--help') {
  console.log('Usage: codearch [github-url | owner/repo | path] [--port 4317] [--no-open] [--json graph.json] [--diff main] [--setup]\n       codearch doctor   check Ollama, models, memory, disk and keys; exit code 1 on a red row');
  process.exit(0);
}

if (doctorCmd) {
  (async () => {
    const r = await require('../src/doctor').run({ appPort: port });
    const mark = { ok: 'OK  ', warn: 'WARN', bad: 'FAIL' }, w = Math.max(...r.rows.map((x) => x.label.length));
    const tty = process.stdout.isTTY && !process.env.NO_COLOR, col = { ok: 32, warn: 33, bad: 31 };
    console.log(`CodeArch ${r.versions.codearch}   Node ${r.versions.node}   Ollama ${r.versions.ollama || 'not running'}`);
    console.log(r.hardware.recommended.text + '\n');
    for (const x of r.rows) {
      const m = tty ? `[${col[x.status]}m${mark[x.status]}[0m` : mark[x.status];
      console.log(`${m}  ${x.label.padEnd(w)}  ${x.detail}`);
      if (x.fix && x.status !== 'ok') console.log(`      ${' '.repeat(w)}  Fix: ${x.fix}`);
    }
    const bad = r.rows.filter((x) => x.status === 'bad').length, warn = r.rows.filter((x) => x.status === 'warn').length;
    console.log(`
${bad ? `${bad} problem${bad > 1 ? 's' : ''} to fix` : 'Everything needed works'}${warn ? `, ${warn} note${warn > 1 ? 's' : ''}` : ''}.`);
    process.exit(bad ? 1 : 0);
  })().catch((e) => { console.error(e.message || e); process.exit(1); });
  return;
}

const open = (url) => {
  if (noOpen) return;
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
};

// Already running on this port: reuse it (fresh settings, open the repo if one was given).
async function reuse() {
  const base = `http://127.0.0.1:${port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  try {
    const s = await (await fetch(base + '/api/status', { signal: AbortSignal.timeout(2000) })).json();
    if (!('phase' in s)) return false;
    await post('/api/setup/reload', {});
    console.log(`CodeArch is already running\n  ${base}`);
    open(target ? `${base}/?repo=${encodeURIComponent(target)}${diffQ}${setupQ}` : base + '/?home=1' + setupQ);
    return true;
  } catch { return false; }
}

(async () => {
  if (!jsonOut && await reuse()) process.exit(0);
  if (!target && jsonOut) { console.error('--json needs a repo: codearch <repo> --json out.json'); process.exit(1); }
  let opened = {};
  if (target) try {
    opened = await repo.openTarget(target, (phase) => console.log(phase === 'cloning' ? `Cloning ${target}` : `Updating ${target}`));
  } catch (e) { console.error(e.message); process.exit(1); }
  const { root } = opened;

  if (jsonOut) {
    const { analyze } = require('../src/analyze');
    const { summarizeAll } = require('../src/summarize');
    const g = await analyze(root);
    summarizeAll(g);
    fs.writeFileSync(jsonOut, JSON.stringify(g, null, 2));
    console.log(`${g.stats.logic} logic files, ${g.stats.edges} edges -> ${jsonOut}`);
    process.exit(0);
  }

  if (root) repo.remember({ root, name: opened.name, url: opened.url || null });
  const { startServer } = require('../src/server');
  try {
    const { url } = await startServer({ port, suggest: root || null }); // home opens first; the repository is offered there
    console.log(`CodeArch  ${root || 'home'}\n  ${url}`);
    if (!require('../src/providers').available()) console.log('  AI off: open Settings in the app to add a key');
    open(root ? `${url}/?repo=${encodeURIComponent(root)}${diffQ}${setupQ}` : forceSetup ? url + '/?home=1' + setupQ : url);
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} busy. Use --port.` : e);
    process.exit(1);
  }
})();
