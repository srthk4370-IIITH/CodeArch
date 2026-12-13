// Regression checks for the analyzer against test/fixture. Run: npm test
const path = require('path');
const assert = require('assert');
const { analyze } = require('../src/analyze');
process.env.CODEARCH_OLLAMA_MANAGE = 'off';
process.env.CODEARCH_EASE = 'off'; // tests never wait on how busy the machine is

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
require('./langs')(check)
  .then(() => require('./behavior')(check))
  .then(() => require('./algorithms')(check))
  .then(() => require('./algorithms').noRepeat(check))
  .then(() => require('./advanced')(check))
  .then(() => require('./areas')(check))
  .then(() => require('./ideas')(check))
  .then(() => require('./shapes')(check))
  .then(() => require('./cloud-prompts')(check))
  .then(() => require('./local-links')(check))
  .then(() => require('./kb')(check))
  .then(() => require('./deps')(check))
  .then(() => require('./meaning')(check))
  .then(() => require('./rag')(check))
  .then(() => require('./cache')(check))
  .then(() => require('./triage')(check))
  .then(() => require('./local')(check))
  .then(() => require('./local').ollama(check))
  .then(() => require('./local-cascade')(check))
  .then(() => require('./ai')(check))
  .then(() => require('./anthropic')(check))
  .then(() => require('./ollama')(check))
  .then(() => require('./store')(check))
  .then(() => require('./server')(check))
  .then(() => console.log(`${passed} passed${process.exitCode ? ', some failed' : ''}`))
  .catch((e) => { console.error(e); process.exitCode = 1; });
})();
