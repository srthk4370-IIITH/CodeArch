// How to get a repository running: install, run, test and build commands found in its own files
// (package.json and its lockfile, pyproject / requirements, go.mod, Cargo.toml, Makefile), plus
// where its contributing guide is. Shown on the Overview so a newcomer can start in minutes.
const fs = require('fs');
const path = require('path');

const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return null; } };
const has = (root, f) => fs.existsSync(path.join(root, f));

function detectSetup(root) {
  const steps = [];
  const add = (label, cmd, note = '') => steps.push({ label, cmd, note });
  const pj = (() => { try { return JSON.parse(read(root, 'package.json') || ''); } catch { return null; } })();
  if (pj) {
    const pm = has(root, 'pnpm-lock.yaml') ? 'pnpm' : has(root, 'yarn.lock') ? 'yarn' : has(root, 'bun.lockb') || has(root, 'bun.lock') ? 'bun' : 'npm';
    const run = (s) => (pm === 'npm' ? (s === 'test' || s === 'start' ? `npm ${s}` : `npm run ${s}`) : `${pm} ${s}`);
    const sc = pj.scripts || {};
    add('Install', pm === 'npm' ? (has(root, 'package-lock.json') ? 'npm ci' : 'npm install') : `${pm} install`);
    const dev = ['dev', 'start', 'serve', 'watch'].find((s) => sc[s]);
    if (dev) add('Run', run(dev), sc[dev]);
    if (sc.build) add('Build', run('build'), sc.build);
    if (sc.test) add('Test', run('test'), sc.test);
    const lint = ['lint', 'format', 'typecheck', 'check'].find((s) => sc[s]);
    if (lint) add('Check', run(lint), sc[lint]);
    if (pj.engines?.node) steps.unshift({ label: 'Needs', cmd: `Node ${pj.engines.node}`, note: '' });
  }
  const pyproject = read(root, 'pyproject.toml');
  if (pyproject || has(root, 'requirements.txt') || has(root, 'setup.py')) {
    add('Environment', 'python -m venv .venv', 'then activate it');
    if (has(root, 'requirements.txt')) add('Install', 'pip install -r requirements.txt');
    else if (/\[tool\.poetry\]/.test(pyproject || '')) add('Install', 'poetry install');
    else add('Install', 'pip install -e .');
    if (/pytest/.test((pyproject || '') + (read(root, 'requirements-dev.txt') || '') + (read(root, 'requirements.txt') || '')) || has(root, 'pytest.ini') || has(root, 'tests')) add('Test', 'pytest');
  }
  if (has(root, 'go.mod')) { add('Build', 'go build ./...'); add('Test', 'go test ./...'); }
  if (has(root, 'Cargo.toml')) { add('Build', 'cargo build'); add('Test', 'cargo test'); }
  const mk = read(root, 'Makefile');
  if (mk && !steps.length) for (const t of ['install', 'build', 'test', 'run'].filter((t) => new RegExp(`^${t}:`, 'm').test(mk))) add(t[0].toUpperCase() + t.slice(1), `make ${t}`);
  const contributing = ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md', 'CONTRIBUTING.rst'].find((f) => has(root, f)) || null;
  return { steps, contributing };
}

module.exports = { detectSetup };
