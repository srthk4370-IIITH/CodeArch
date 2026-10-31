// Regression checks for the analyzer against test/fixture. Run: npm test
const path = require('path');
const assert = require('assert');
const { analyze } = require('../src/analyze');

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
check('mutable state makes function non detachable', () => { const f = fn('src/greet.ts', 'greet'); assert(f.usesMutable.includes('counter') && !f.detachable); });
check('pure function detachable', () => assert(fn('src/util/math.ts', 'add').detachable));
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

const rank = require('../src/rank');
const { complexity } = require('../src/metrics');
check('rank: tokenizer splits camelCase and stems', () => assert.deepStrictEqual(rank.tokenize('retryDelays'), ['retry', 'delay']));
check('rank: feature search finds defining file as core', () => { const r = rank.search(g, 'greet'); assert(r[0].file === 'src/greet.ts' && r[0].role === 'core'); });
check('rank: multi word query matches across words', () => assert(rank.search(g, 'hello counter').some((x) => x.file === 'src/greet.ts')));
check('modules: every file belongs to a module', () => assert(g.modules.length && Object.values(F).every((f) => g.modules[f.module])));
check('complexity: branches counted, strings and comments ignored', () => assert.strictEqual(complexity(['if (a && b) { x = "if or while"; } // for', 'while (c) {}']), 4));
check('complexity: attached to functions', () => assert(fn('src/greet.ts', 'greet').complexity >= 1));
require("./langs")(check).then(() => console.log(`${passed} passed${process.exitCode ? ', some failed' : ''}`));
})();
