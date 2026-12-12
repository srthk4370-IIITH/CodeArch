// Caches that cut latency: per-file analysis cache and the repository fingerprint.
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function cacheTests(check) {
  const { analyze } = require('../src/analyze');
  const { fingerprint } = require('../src/fingerprint');
  // Work on a copy of the fixture so files can change.
  const src = path.join(__dirname, 'fixture');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cache-'));
  fs.cpSync(src, root, { recursive: true });
  const cacheFile = path.join(root, '..', path.basename(root) + '-files.json');
  const sig = (g) => JSON.stringify([g.stats, g.edges.map((e) => e.from + e.to), g.fnEdges.length, Object.values(g.files).map((f) => [f.path, f.functions.map((fn) => [fn.name, fn.complexity, fn.out.length])])]);

  const fp1 = fingerprint(root);
  const a = await analyze(root, { cacheFile });
  const b = await analyze(root, { cacheFile });
  check('cache: second analysis gives the same result', () => assert.strictEqual(sig(a), sig(b)));
  check('cache: entries written per file', () => { const d = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); assert(d.entries['src/greet.ts'].parsed && d.entries['src/greet.ts'].kind === 'logic' && d.entries['test/greet.test.ts'].testSpecs); });
  check('fingerprint: stable when nothing changed', () => assert.strictEqual(fingerprint(root), fp1));

  const f = path.join(root, 'src', 'greet.ts');
  fs.appendFileSync(f, '\nexport function farewell(name: string) { if (name) return "bye " + name; return "bye"; }\n');
  const later = new Date(Date.now() + 5000); fs.utimesSync(f, later, later);
  const c = await analyze(root, { cacheFile });
  check('cache: a changed file is parsed again', () => assert(c.files['src/greet.ts'].functions.some((x) => x.name === 'farewell' && x.complexity >= 2)));
  check('fingerprint: changes when a file changes', () => assert.notStrictEqual(fingerprint(root), fp1));
  // Summaries written before come back for functions whose code is unchanged.
  const { Applied } = require('../src/applied');
  const appliedFile = path.join(root, '..', path.basename(root) + '-applied.json');
  const g1 = await analyze(root);
  const A = new Applied(appliedFile, root);
  A.record(g1, { kind: 'fn', id: 'src/greet.ts#greet', text: 'Greets and counts.', by: 'cloud', how: 'Adds one.' });
  A.record(g1, { kind: 'fn', id: 'src/util/math.ts#add', text: 'Adds two numbers.', tier: 'hard', tierBy: 'model', tierWhy: ['x'] });
  await new Promise((r) => setTimeout(r, 700)); // debounced write
  const g2 = await analyze(root);
  new Applied(appliedFile, root).apply(g2);
  const G2 = (p, n) => g2.files[p].functions.find((x) => x.name === n);
  check('applied: saved summaries return for unchanged code', () => assert(G2('src/greet.ts', 'greet').llm === 'Greets and counts.' && G2('src/greet.ts', 'greet').llmBy === 'cloud' && G2('src/greet.ts', 'greet').how === 'Adds one.'));
  const m = path.join(root, 'src', 'util', 'math.ts');
  fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replace('a + b', 'a + b + 0'));
  const g3 = await analyze(root);
  new Applied(appliedFile, root).apply(g3);
  check('applied: a changed function does not get its old summary', () => assert(!g3.files['src/util/math.ts'].functions.find((x) => x.name === 'add').llm));
  try { fs.unlinkSync(appliedFile); } catch {}
  fs.rmSync(root, { recursive: true, force: true });
  try { fs.unlinkSync(cacheFile); } catch {}
};
