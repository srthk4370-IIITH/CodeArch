// Behaviour read from function bodies: effects, data walked, returns, mutations, errors.
const assert = require('assert');
const { parseFile } = require('../src/parse');
const { describe } = require('../src/behavior');

module.exports = async function behaviorTests(check) {
  const src = `
const fs = require('fs');
const { execFileSync } = require('child_process');
let cache = null;
function loadConfig(p) { if (!p) return null; const t = fs.readFileSync(p, 'utf8'); return JSON.parse(t); }
function save(p, data) { fs.writeFileSync(p, JSON.stringify(data)); }
function tally(items, out) { const m = new Map(); for (const x of items) { m.set(x.k, 1); out.push(x); } return { m, size: m.size }; }
function guard(x) { if (!x) throw new Error('missing input'); if (x < 0) return false; return x > 3; }
function git(args) { return execFileSync('git', args); }
async function get(url) { const r = await fetch(url); return r.json(); }
function paint(el) { el.innerHTML = '<b></b>'; document.querySelector('#x').classList.add('on'); }
function remember(v) { cache = v; }
`;
  const P = parseFile('x.js', src);
  const B = (n) => P.functions.find((f) => f.name === n).behavior;
  check('behavior: file read, JSON parse, early stop', () => { const b = B('loadConfig'); assert(b.effects.includes('reads files') && b.effects.includes('parses JSON') && b.returns.length); });
  check('behavior: file write', () => assert(B('save').effects.includes('writes files') && B('save').effects.includes('writes JSON')));
  check('behavior: loop, built Map, changed argument, returned keys', () => { const b = B('tally'); assert(b.loops.includes('items') && b.builds.includes('a Map') && b.changesArgs.includes('out') && b.returnKeys.includes('size')); });
  check('behavior: throw message and yes/no result', () => { const b = B('guard'); assert(b.throws.includes('missing input') && b.returns.includes('yes or no')); });
  check('behavior: destructured child_process call is a program run', () => assert(B('git').effects.includes('runs other programs')));
  check('behavior: network and await', () => assert(B('get').effects.includes('talks to the network') && B('get').awaits));
  check('behavior: page changes', () => assert(B('paint').effects.includes('changes the page') && B('paint').effects.includes('reads the page')));
  check('behavior: description never uses the name', () => { for (const f of P.functions) assert(!describe(f.behavior, f).toLowerCase().includes(f.name.toLowerCase()), f.name); });
  check('behavior: language features found', () => { assert(B('tally').features.includes('lookup-map') === false); assert(B('get').features.includes('async')); assert(B('loadConfig').features.length >= 0); });
  const P2 = parseFile('y.js', `const cache = new Map();
function walk(start, adj) { const seen = new Set([start]); const q = [start]; while (q.length) { const v = q.shift(); for (const w of adj.get(v)) if (!seen.has(w)) { seen.add(w); q.push(w); } } return seen; }
function memo(k) { if (cache.has(k)) return cache.get(k); const v = k * 2; cache.set(k, v); return v; }
function use(list) { return list.filter((x) => x > 1).map((x) => x * 2); }
async function load(u) { const { data, ...rest } = await fetch(u).then((r) => r.json()); return data?.items ?? rest; }`);
  const F2 = (n) => P2.functions.find((f) => f.name === n);
  const { detect } = require('../src/concepts');
  check('concepts: graph traversal from queue and visited set', () => assert(detect(F2('walk')).includes('traversal')));
  check('concepts: memoization from a shared lookup map', () => assert(detect(F2('memo')).includes('memoization')));
  check('concepts: array methods with callbacks', () => assert(detect(F2('use')).includes('array-methods') && detect(F2('use')).includes('callback')));
  check('concepts: async, promises, destructuring, optional chaining, network', () => { const c = detect(F2('load')); for (const k of ['async', 'promise', 'destructuring', 'optional-chaining', 'network']) assert(c.includes(k), k); });
  const P3 = parseFile('z.js', `function a() { const x = b(); if (c()) return d(); e(); for (const y of f()) g(y); return \`\${h()}\`; }
function b() {} function c() {} function d() {} function e() {} function f() {} function g() {} function h() {}`);
  const use = P3.functions.find((x) => x.name === 'a').callUse;
  check('usage: keeps, checks, returns, runs, loops over, passes on, puts into text', () => {
    assert.deepStrictEqual([use.b, use.c, use.d, use.e, use.f, use.g, use.h].map((u) => u[0]), ['keeps', 'checks', 'returns', 'runs', 'loops over', 'runs', 'builds text with']);
  });
  const P4 = parseFile('w.js', 'function pick(o) { return o.ok ? first(o) : second(o); } function first() {} function second() {}');
  check('usage: the value side of ?: passes through', () => assert.strictEqual(P4.functions[0].callUse.first[0], 'returns'));
  const { detectSetup } = require('../src/guide');
  const os = require('os'), fs = require('fs'), path = require('path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-setup-'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ scripts: { dev: 'vite', test: 'vitest', lint: 'eslint .' }, engines: { node: '>=20' } }));
  fs.writeFileSync(path.join(tmp, 'pnpm-lock.yaml'), '');
  fs.writeFileSync(path.join(tmp, 'CONTRIBUTING.md'), '# hi');
  const st = detectSetup(tmp);
  check('setup: package manager, scripts and contributing guide found', () => {
    const by = Object.fromEntries(st.steps.map((x) => [x.label, x.cmd]));
    assert(by.Install === 'pnpm install' && by.Run === 'pnpm dev' && by.Test === 'pnpm test' && by.Check === 'pnpm lint' && by.Needs === 'Node >=20' && st.contributing === 'CONTRIBUTING.md');
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  check('triage: a short regex function is not simple', () => { const { ruleTier } = require('../src/triage'); const P5 = parseFile('v.js', "function t(s) { return s.replace(/a+/g, 'b'); }"); assert.notStrictEqual(ruleTier(P5.functions[0]).tier, 'trivial'); });
  const P6 = parseFile('u.js', `class Store { save(x) { return x; } load() { return 1; } }
const shared = new Store();
function run() { const s = new Store(); s.save(1); return shared.load(); }`);
  check('calls: methods on instances resolve to the class', () => { const c = P6.functions.find((x) => x.name === 'run').calls; assert(c.includes('Store.save') && c.includes('Store.load')); });
  check('route: short lookups go to the fast model, explanations stay on the main one', () => {
    const { routeQuestion } = require('../src/ai');
    assert.strictEqual(routeQuestion('what does this return?', { file: 'a.js' }), 'fast');
    assert.strictEqual(routeQuestion('how does caching work here?', { file: 'a.js' }), 'main');
    assert.strictEqual(routeQuestion('what does this return?', { file: 'a.js' }, [{ role: 'user', content: 'x' }]), 'main');
  });
  const PH = parseFile('h.js', ['// What the file is for.', '//', '// Second paragraph.', '', '// Helper doc.', 'function a() { return 1; }', ''].join('\n'));
  check('header: first comment block, paragraphs kept apart', () => assert.strictEqual(PH.header, 'What the file is for. Second paragraph.'));
  check('header: a later block stays the doc of the first function', () => assert.strictEqual(PH.functions[0].doc, 'Helper doc.'));
  check('behavior: description reads as a sentence', () => assert.match(describe(B('tally'), {}), /^Goes through `items`; builds a Map; changes the `out` it is given; returns an object with `m` and `size`\.$/));
};
