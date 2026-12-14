// Regression checks for the analyzer against test/fixture. Run: npm test
const path = require('path');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
// Each run gets its own home, so two runs at once (or a run beside the real app) share no files,
// and no saved settings or real local model server leak into the checks.
process.env.CODEARCH_TEST = '1';
process.env.CODEARCH_REAL_HOME = path.join(os.homedir(), '.codearch'); // the guard in src/home.js refuses this folder
const RUN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-run-'));
process.env.USERPROFILE = process.env.HOME = RUN_HOME; // os.homedir(), read when src/repo.js loads
process.env.CODEARCH_HOME = path.join(RUN_HOME, '.codearch');
process.env.CODEARCH_LOCAL_URL = 'http://127.0.0.1:9'; // nothing listens there; tests that need a model start their own
process.env.CODEARCH_LOCAL_DELAY_MS = '0'; // no loading-scene grace period in checks
const { analyze } = require('../src/analyze');
process.env.CODEARCH_OLLAMA_MANAGE = 'off';
process.env.CODEARCH_EASE = 'off'; // tests never wait on how busy the machine is
// A hung suite fails with its name instead of running forever.
const SUITE_MS = Number(process.env.CODEARCH_TEST_TIMEOUT) || 90000, ALL_MS = Number(process.env.CODEARCH_TEST_TOTAL) || 600000;
let current = 'analyze';
// Exit on its own when nothing is left open; if a stray handle keeps the process up, leave 3s later.
const finish = (code) => { process.exitCode = code; try { fs.rmSync(RUN_HOME, { recursive: true, force: true }); } catch {} setTimeout(() => process.exit(code), 3000).unref(); };
setTimeout(() => { console.error(`FAIL watchdog: the run took over ${ALL_MS / 1000}s, stuck in ${current}`); finish(1); }, ALL_MS).unref();

(async () => {
const g = await analyze(path.join(__dirname, 'fixture'));
const F = g.files;
const fn = (file, name) => F[file].functions.find((x) => x.name === name);
let passed = 0;
const check = (name, f) => { try { f(); passed++; } catch (e) { console.error(`FAIL ${name}\n  ${e.message}`); process.exitCode = 1; } };

check('test files filtered out', () => assert(!F['test/greet.test.ts'] && g.skipped.some((s) => s.path === 'test/greet.test.ts' && s.kind === 'test')));
check('entry from package.json dist path maps to src', () => assert(F['src/index.ts'].entry));
check('type only import is not a runtime cycle', () => assert(!g.findings.cycles.some((c) => c.includes('src/index.ts'))));
check('CJS require cycle detected', () => assert(g.findings.cycles.some((c) => c.includes('src/a.js') && c.includes('src/b.js'))));
check('broken import reported', () => assert(g.findings.broken.some((b) => b.file === 'src/broken.ts' && b.spec === './does-not-exist')));
check('named import call edge', () => assert(fn('src/index.ts', 'main').out.includes('src/greet.ts#greet')));
check('namespace import call edge', () => assert(fn('src/index.ts', 'main').out.includes('src/util/math.ts#add')));
check('mutable state shared with another function keeps it attached', () => { const f = fn('src/greet.ts', 'greet'); assert(f.usesMutable.includes('counter') && !f.detachable); });
check('pure function detachable', () => assert(fn('src/util/math.ts', 'add').detachable));
check('link: edges say how the caller uses the callee', () => { const e = g.edges.find((x) => x.from === 'src/index.ts' && x.to === 'src/greet.ts'); assert(e.uses.some((u) => u.from === 'main' && u.to === 'greet' && u.how.length)); });
check('lookup: where, who calls, what it calls, file imports answered without AI', () => {
  const { localAnswer } = require('../src/lookup');
  assert(/src\/greet\.ts:\d+/.test(localAnswer(g, 'where is greet defined?')));
  assert(/main/.test(localAnswer(g, 'who calls greet?')));
  assert(/add/.test(localAnswer(g, 'what does greet call?')));
  assert(/src\/index\.ts/.test(localAnswer(g, 'what imports src/greet.ts?')));
  assert.strictEqual(localAnswer(g, 'how does greeting work?'), null);
  assert(/From the code: .*counter/.test(localAnswer(g, 'what does greet do?')));
});
check('setup: detected for the fixture', () => assert(Array.isArray(g.setup.steps)));
check('split: helper sharing nothing in its file is detachable', () => assert(fn('src/split/core.js', 'pad').detachable && fn('src/split/view.js', 'fmt').detachable));
check('split: private state moves with its only user', () => assert(fn('src/split/core.js', 'record').detachable));
check('split: helper used outside its group is not private', () => assert(fn('src/split/view.js', 'banner').detachable && !g.units.some((u) => u.root === 'label' && u.fns.includes('banner'))));
check('split: edge goes to the function, not the file', () => { const e = g.edges.find((x) => x.from === 'src/split/view.js' && x.to === 'src/split/core.js'); assert(e.incidental && e.via.includes('src/split/core.js#pad') && !e.core); });
check('split: placement cycle is not reported as a real cycle', () => {
  assert(!g.findings.cycles.some((c) => c.includes('src/split/core.js')));
  assert(g.findings.placementCycles.some((c) => c.files.includes('src/split/core.js') && c.files.includes('src/split/view.js')));
});
check('split: shared mutable state keeps a real cycle', () => assert(g.findings.cycles.some((c) => c.includes('src/a.js') && c.includes('src/b.js'))));
check('jsdoc captured', () => assert(/hello/i.test(fn('src/greet.ts', 'greet').doc)));
check('dead function found', () => assert(g.findings.deadFunctions.some((d) => d.name === 'neverCalled')));
check('unused exports found', () => { const u = g.findings.unusedExports.flatMap((x) => x.names); assert(u.includes('unusedHelper') && u.includes('mul')); }); // mul only reachable via 'import * as math', never accessed
check('package.json #imports alias resolves', () => assert(F['src/alias.ts'].deps.includes('src/util/math.ts')));
check('#alias never an external package or broken', () => assert(!Object.keys(g.externals).some((k) => k.startsWith('#')) && !g.findings.broken.some((b) => b.spec.startsWith('#'))));
check('tests mapped to file', () => assert(F['src/greet.ts'].tests.includes('test/greet.test.ts')));
check('CJS chained module.exports detected', () => assert(F['src/a.js'].exports.default === 'a' || fn('src/a.js', 'default')));
check('CJS exports.run call edge', () => assert(F['src/a.js'].functions.some((x) => x.out.includes('src/b.js#run'))));
check('impact counts reverse dependents', () => assert(F['src/util/math.ts'].impact >= 2));
check('layers: math below index', () => assert(F['src/util/math.ts'].layer < F['src/index.ts'].layer));

const { summarizeAll } = require('../src/summarize');
summarizeAll(g);
check('summary: comes from the code, not the doc comment', () => { const s = fn('src/greet.ts', 'greet').summary; assert(!/hello/i.test(s.split('.')[0]) && /updates the shared `counter`/i.test(s) && /returns text/i.test(s), s); });
check('summary: names the functions it relies on', () => assert(/Relies on add \(math\.ts\)/.test(fn('src/greet.ts', 'greet').summary)));
check('summary: uncalled function is called out', () => assert(/Not called anywhere/.test(fn('src/greet.ts', 'neverCalled').summary)));
check('summary: every file has one', () => assert(Object.values(F).every((f) => f.summary && !/\.\.$|\?\./.test(f.summary))));
const rank = require('../src/rank');
const { complexity } = require('../src/metrics');
check('rank: tokenizer splits camelCase and stems', () => assert.deepStrictEqual(rank.tokenize('retryDelays'), ['retry', 'delay']));
check('rank: feature search finds defining file as core', () => { const r = rank.search(g, 'greet'); assert(r[0].file === 'src/greet.ts' && r[0].role === 'core'); });
check('rank: multi word query matches across words', () => assert(rank.search(g, 'hello counter').some((x) => x.file === 'src/greet.ts')));
check('modules: every file belongs to a module', () => assert(g.modules.length && Object.values(F).every((f) => g.modules[f.module])));
check('complexity: branches counted, strings and comments ignored', () => assert.strictEqual(complexity(['if (a && b) { x = "if or while"; } // for', 'while (c) {}']), 4));
check('complexity: attached to functions', () => assert(fn('src/greet.ts', 'greet').complexity >= 1));
const suites = [
  ['langs', () => require('./langs')(check)], ['behavior', () => require('./behavior')(check)], ['algorithms', () => require('./algorithms')(check)],
  ['algorithms.noRepeat', () => require('./algorithms').noRepeat(check)], ['advanced', () => require('./advanced')(check)], ['areas', () => require('./areas')(check)],
  ['ideas', () => require('./ideas')(check)], ['shapes', () => require('./shapes')(check)], ['cloud-prompts', () => require('./cloud-prompts')(check)],
  ['local-links', () => require('./local-links')(check)], ['kb', () => require('./kb')(check)], ['deps', () => require('./deps')(check)],
  ['meaning', () => require('./meaning')(check)], ['rag', () => require('./rag')(check)], ['cache', () => require('./cache')(check)],
  ['triage', () => require('./triage')(check)], ['local', () => require('./local')(check)], ['local.ollama', () => require('./local').ollama(check)], ['local.batch', () => require('./local').batch(check)], ['local.stream', () => require('./local').stream(check)],
  ['local-cascade', () => require('./local-cascade')(check)], ['ai', () => require('./ai')(check)], ['anthropic', () => require('./anthropic')(check)],
  ['ollama', () => require('./ollama')(check)], ['store', () => require('./store')(check)], ['server', () => require('./server')(check)],
  ['settings', () => require('./settings')(check)], ['change', () => require('./change')(check)], ['hardening', () => require('./hardening')(check)], ['memory', () => require('./memory')(check)],
  ['setup', () => require('./setup')(check)], ['engine', () => require('./engine')(check)], ['share', () => require('./share')(check)],
];
const only = (process.env.CODEARCH_ONLY || '').split(',').filter(Boolean); // e.g. CODEARCH_ONLY=store,rag runs just those suites
for (const [name, run] of suites) {
  if (only.length && !only.some((o) => name.startsWith(o))) continue;
  current = name;
  let timer; const t0 = Date.now();
  try {
    await Promise.race([Promise.resolve().then(run), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`suite ${name} took over ${SUITE_MS / 1000}s`)), SUITE_MS); })]);
  } catch (e) { console.error(`FAIL ${name}\n  ${e.stack || e}`); process.exitCode = 1; if (/took over/.test(e.message)) break; }
  finally { clearTimeout(timer); if (Date.now() - t0 > 5000) console.log(`  slow suite ${name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`); }
}
console.log(`${passed} passed${process.exitCode ? ', some failed' : ''}`);
finish(process.exitCode || 0); // open handles (a stray timer or socket) never keep the run alive
})().catch((e) => { console.error(e); finish(1); });
