// Libraries from manifests and imports (no AI), settings, ways in, project files and the glossary,
// and the local model's check of "possibly used" ideas.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

module.exports = async function depsTests(check) {
  const deps = require('../src/deps');
  const style = require('../src/style');
  const facts = require('../src/facts');
  const local = require('../src/local');
  const { analyze } = require('../src/analyze');

  check('deps: TOML and requirement lines parse', () => {
    const t = deps.toml('[project]\nname = "app"\ndependencies = [\n  "fastapi>=0.110",\n  "pydantic",\n]\n[tool.poetry.dependencies]\npython = "^3.11"\nrich = { version = "^13" }\n');
    assert.deepStrictEqual(t.project.dependencies, ['fastapi>=0.110', 'pydantic']);
    assert.strictEqual(t['tool.poetry.dependencies'].rich, '^13');
    assert.deepStrictEqual(deps.pep508('requests[socks]>=2.31; python_version<"3.9"'), { name: 'requests', version: '>=2.31' });
  });

  // A small repository in three ecosystems, with one import no manifest lists in two of them.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codearch-deps-'));
  const put = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  put('requirements.txt', 'requests>=2.31\nPyYAML==6.0\nscikit-learn\npydantic\n');
  put('app/main.py', 'import os\nimport requests\nimport yaml\nfrom sklearn.cluster import KMeans\nimport numpy as np\nfrom app import util\n\n@app.get("/items/{id}")\ndef read(id):\n    key = os.environ.get("API_KEY")\n    return requests.get("x", timeout=os.getenv("TIMEOUT"))\n');
  put('app/util.py', 'def helper():\n    return 1\n');
  put('web/package.json', JSON.stringify({ name: 'web', dependencies: { react: '^18.2.0' }, devDependencies: { vite: '^5' }, scripts: { dev: 'vite' } }));
  put('web/src/App.jsx', 'import React from "react";\nimport axios from "axios";\nimport fs from "node:fs";\nexport const url = import.meta.env.VITE_API_URL;\n// app.get("/not-a-route", x)\nconst s = "app.get(\'/in-a-string\', h)";\n');
  put('.env.example', 'VITE_API_URL=http://localhost:8000\nAPI_KEY=put-yours-here\n');
  let g;
  try { g = await analyze(root, {}); } finally { /* removed at the end */ }
  const lib = (name) => g.deps.libs.find((l) => l.name === name);

  check('deps: manifests joined with imports across ecosystems', () => {
    assert.strictEqual(lib('requests').status, 'used');
    assert.strictEqual(lib('requests').version, '>=2.31');
    assert.strictEqual(lib('PyYAML').status, 'used', 'yaml import maps to PyYAML');
    assert.strictEqual(lib('scikit-learn').status, 'used', 'sklearn maps to scikit-learn');
    assert(lib('scikit-learn').names.includes('KMeans'));
    assert.strictEqual(lib('react').status, 'used');
  });
  check('deps: imports no manifest lists, and listed packages nothing imports', () => {
    assert.strictEqual(lib('numpy').status, 'undeclared');
    assert.strictEqual(lib('axios').status, 'undeclared');
    assert.strictEqual(lib('pydantic').status, 'unused');
    assert.strictEqual(lib('vite').status, 'elsewhere', 'run from a package.json script');
    assert(lib('vite').dev);
  });
  check('deps: language built-ins and local modules are told apart', () => {
    assert(lib('os').std && lib('fs').std);
    assert(!g.deps.libs.some((l) => l.name === 'app' || l.name === 'util'));
    assert(lib('requests').docs && lib('numpy').registry.includes('pypi.org'));
  });
  check('facts: settings the code reads, documented or not', () => {
    const s = (n) => g.settings.find((x) => x.name === n);
    assert(s('API_KEY') && s('TIMEOUT') && s('VITE_API_URL'));
    assert.strictEqual(s('API_KEY').kind, 'secret');
    assert(s('API_KEY').documented && !('example' in s('API_KEY')), 'secret example values are never kept');
    assert.strictEqual(s('VITE_API_URL').example, 'http://localhost:8000');
    assert(!s('TIMEOUT').documented);
  });
  check('facts: ways in, without comments or strings', () => {
    const r = g.ways.filter((w) => w.kind === 'route');
    assert.deepStrictEqual(r.map((w) => `${w.method} ${w.path} ${w.fn}`), ['GET /items/{id} read']);
  });
  check('facts: project files say what they control', () => {
    assert(g.projectFiles.some((f) => f.file === 'requirements.txt'));
    assert(g.projectFiles.some((f) => f.file === '.env.example'));
  });
  fs.rmSync(root, { recursive: true, force: true });

  check('facts: routes and commands across frameworks', () => {
    const f = {};
    style.annotate(f, [
      "router.post('/users', create)",
      '@app.route("/login", methods=["POST"])',
      '@GetMapping("/orders")',
      'http.HandleFunc("/health", h)',
      "program.command('build')",
      "parser.add_argument('--verbose')",
      'if (p === \'/api/x\' && req.method === \'POST\') {',
    ].join('\n'), 'js');
    const w = f.ways.map((x) => `${x.kind}:${x.method || ''}:${x.path || x.name}`);
    assert.deepStrictEqual(w, ['route:POST:/users', 'route:POST:/login', 'route:GET:/orders', 'route:ANY:/health', 'command::build', 'option::--verbose', 'route:POST:/api/x']);
  });
  check('facts: environment reads in many languages', () => {
    const f = {};
    style.annotate(f, 'process.env.A_B\nos.environ["PY_X"]\nSystem.getenv("JAVA_X")\nos.Getenv("GO_X")\nstd::env::var("RS_X")\nENV["RB_X"]\nprocess.env.lower', 'js');
    assert.deepStrictEqual(f.env.map((e) => e.name), ['A_B', 'PY_X', 'JAVA_X', 'GO_X', 'RS_X', 'RB_X']);
  });
  check('facts: glossary keeps the repository\'s own words, not API names', () => {
    const files = {
      'a.js': { path: 'a.js', functions: [{ name: 'buildLedger', params: 'ledgerEntry', line: 1 }], state: {}, exports: {} },
      'b.js': { path: 'b.js', functions: [{ name: 'ledgerTotal', params: '', line: 1 }, { name: 'Ledger', kind: 'class', line: 5 }], state: {}, exports: {} },
    };
    const parsed = { 'a.js': { idCount: { buildLedger: 3, ledgerEntry: 2, dirname: 9, stringify: 9 } }, 'b.js': { idCount: { ledgerTotal: 4, Ledger: 2, dirname: 9 } } };
    const gl = facts.glossary({ files }, parsed);
    assert.strictEqual(gl[0].word, 'ledger');
    assert(!gl.some((w) => w.word === 'dirname' || w.word === 'stringify'));
    assert.strictEqual(gl[0].defined.fn, 'Ledger');
  });
  check('visits: what changed since the last visit, until marked as seen', () => {
    const visits = require('../src/visits');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearch-visits-')), cache = path.join(dir, '.cache');
    const write = (t) => fs.writeFileSync(path.join(dir, 'a.js'), t);
    const g = (fns) => ({ files: { 'a.js': { path: 'a.js', functions: fns } }, deps: { libs: [] } });
    write('function f() {\n  return 1;\n}\n');
    assert.strictEqual(visits.track(cache, g([{ name: 'f', line: 1, end: 3 }]), dir), null, 'first visit: nothing to compare');
    write('function f() {\n  return 2;\n}\nfunction n() {}\n');
    const c = visits.track(cache, g([{ name: 'f', line: 1, end: 3 }, { name: 'n', line: 4, end: 4 }]), dir);
    assert.deepStrictEqual([c.files.changed, c.fns.changed, c.fns.added], [['a.js'], ['a.js#f'], ['a.js#n']]);
    assert(visits.track(cache, g([{ name: 'f', line: 1, end: 3 }, { name: 'n', line: 4, end: 4 }]), dir), 'still shown on the next open');
    visits.markSeen(cache);
    assert.strictEqual(visits.track(cache, g([{ name: 'f', line: 1, end: 3 }, { name: 'n', line: 4, end: 4 }]), dir), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  check('applied: a local line never replaces a saved cloud line, and read marks persist', () => {
    const { Applied } = require('../src/applied');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearch-applied-'));
    fs.writeFileSync(path.join(dir, 'a.js'), 'function f() {\n  return 1;\n}\n');
    const mk = () => ({ files: { 'a.js': { path: 'a.js', functions: [{ name: 'f', line: 1, end: 3 }] } } });
    const a = new Applied(path.join(dir, 'applied.json'), dir), g1 = mk();
    a.record(g1, { kind: 'fn', id: 'a.js#f', text: 'Returns one for the counter.', by: 'cloud', read: 'cloud', deep: true });
    a.record(g1, { kind: 'fn', id: 'a.js#f', text: 'Gives back 1.', read: 'local' });
    const g2 = mk(); a.apply(g2);
    const fn = g2.files['a.js'].functions[0];
    assert.strictEqual(fn.llm, 'Returns one for the counter.');
    assert(fn.llmBy === 'cloud' && fn.read === 'cloud' && fn.deep);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  check('local: possibly used ideas count only when the model names them in a function', () => {
    const lines = ['function search(arr, x) {', '  let lo = 0, hi = arr.length - 1;', '  while (lo <= hi) {', '    const mid = (lo + hi) >> 1;', '    if (arr[mid] < x) lo = mid + 1; else hi = mid - 1;', '  }', '  return -1;', '}'];
    const fn = { name: 'search', line: 1, end: 8, tier: 'hard' };
    const f = { path: 'a.js', functions: [fn] };
    assert.deepStrictEqual(local.checkTargets(f, 'binary-search', lines).map((x) => x.name), ['search']);
    assert(local.checkAnswer('{"ideas":["binary search"]}', 'binary-search', f, fn, lines).ok);
    assert(!local.checkAnswer('{"ideas":["linear search"]}', 'binary-search', f, fn, lines).ok, 'naming something else is a no');
    assert(!local.checkAnswer('{"ideas":[]}', 'binary-search', f, fn, lines).ok);
  });
};
