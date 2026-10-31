#!/usr/bin/env node
// codearch [github-url | owner/repo | path] [--port N] [--no-open] [--json out.json]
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

require('../src/env').loadEnv(); // ANTHROPIC_API_KEY, GITHUB_TOKEN from .env
const repo = require('../src/repo');

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const port = Number(flag('--port') || 4317);
const jsonOut = flag('--json');
const noOpen = args.includes('--no-open') && args.splice(args.indexOf('--no-open'), 1);
const target = args[0] || null; // no argument: home screen in the browser

if (target === '-h' || target === '--help') {
  console.log('Usage: codearch [github-url | owner/repo | path] [--port 4317] [--no-open] [--json graph.json]');
  process.exit(0);
}

(async () => {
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
    const { url } = await startServer({ root, port });
    console.log(`CodeArch  ${root || 'home'}\n  ${url}`);
    if (!process.env.ANTHROPIC_API_KEY) console.log('  AI off: add ANTHROPIC_API_KEY to .env');
    if (!noOpen) {
      const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref();
    }
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} busy. Use --port.` : e);
    process.exit(1);
  }
})();
