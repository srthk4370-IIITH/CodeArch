// Routing: rules settle the ends, the local model the middle, the cloud only the hard ones.
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function triageTests(check) {
  const { ruleTier, settle } = require('../src/triage');
  const fn = (o) => ({ name: 'f', line: 1, end: 3, complexity: 1, out: [], usesMutable: [], behavior: { effects: [], changesArgs: [], throws: [] }, ...o });
  check('triage: small pure function is trivial', () => assert.strictEqual(ruleTier(fn({})).tier, 'trivial'));
  check('triage: side effect is never trivial', () => assert.notStrictEqual(ruleTier(fn({ behavior: { effects: ['writes files'], changesArgs: [], throws: [] } })).tier, 'trivial'));
  check('triage: many branches is a hard floor', () => { const r = ruleTier(fn({ end: 30, complexity: 14 })); assert(r.tier === 'hard' && /14 branches/.test(r.why[0])); });
  check('triage: shared state plus effects is hard', () => assert.strictEqual(ruleTier(fn({ end: 12, usesMutable: ['x'], behavior: { effects: ['reads files'], changesArgs: [], throws: [] } })).tier, 'hard'));
  check('triage: recursion is hard', () => assert.strictEqual(ruleTier(fn({}), true).tier, 'hard'));
  check('triage: middle band left to the model', () => assert.strictEqual(ruleTier(fn({ end: 15, complexity: 4, out: ['a#b', 'a#c'] })).tier, null));
  check('triage: model cannot lower a rule floor', () => { const f = { tier: 'hard', tierFloor: true }; assert.strictEqual(settle(f, 'easy'), 'hard'); });
  check('triage: a tiny pure function cannot be voted hard', () => { const f = { tier: 'easy', tierFloor: false, line: 1, end: 4, complexity: 1, behavior: { effects: [] } }; assert.strictEqual(settle(f, 'hard'), 'easy'); });
  check('local: generic answers are rejected', () => { const { parseAnswer } = require('../src/local'); assert.strictEqual(parseAnswer('{"purpose":"Handles the data.","difficulty":"easy"}'), null); assert(parseAnswer('{"purpose":"Reads the config file and fills missing keys.","difficulty":"easy"}')); });
  check('triage: model decides the middle', () => { const f = { tier: 'easy', tierFloor: false }; assert.strictEqual(settle(f, 'hard'), 'hard'); assert.strictEqual(f.tierBy, 'model'); });

  // Cloud pass with the provider mocked: which functions go, batching, cache, budget.
  const providers = require('../src/providers');
  const real = { complete: providers.complete, fastModel: providers.fastModel };
  const calls = [];
  providers.fastModel = async () => 'fast-model';
  providers.complete = async ({ user, model }) => {
    calls.push({ user, model });
    const ids = [...user.matchAll(/^### id: (\S+)/gm)].map((m) => m[1]);
    return { text: 'Here:\n' + JSON.stringify(ids.map((id) => ({ id, purpose: `Purpose of ${id.split('#')[1]}.`, how: 'Step one, then two.' }))), usage: { input: 1000, output: 100, cached: 0 } };
  };
  try {
    const { analyze } = require('../src/analyze');
    const { summarizeAll } = require('../src/summarize');
    const { summarizeHard } = require('../src/cloud');
    const root = path.join(__dirname, 'fixture');
    const g = await analyze(root); summarizeAll(g);
    const all = Object.values(g.files).flatMap((f) => f.functions.map((x) => ({ id: `${f.path}#${x.name}`, x })));
    all.find((a) => a.id === 'src/greet.ts#greet').x.tier = 'hard'; // as if the local model escalated it
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-'));
    const updates = [];
    const r = await summarizeHard({ root, graph: g, cacheDir, onUpdate: (k, id, v) => updates.push({ id, ...v }) });
    const sent = calls.flatMap((c) => [...c.user.matchAll(/^### id: (\S+)/gm)].map((m) => m[1]));
    check('cloud: only hard functions are sent', () => assert(sent.length && sent.every((id) => all.find((a) => a.id === id).x.tier === 'hard') && sent.includes('src/greet.ts#greet')));
    check('cloud: trivial code never leaves the machine', () => assert(!calls.some((c) => /=> a \+ b/.test(c.user))));
    check('cloud: one request for a small batch, fast model', () => assert(r.requests === 1 && calls[0].model === 'fast-model'));
    check('cloud: callee summaries replace callee code', () => assert(/- add \(math\.ts\):/.test(calls[0].user)));
    check('cloud: answers applied with how and source', () => { const f = all.find((a) => a.id === 'src/greet.ts#greet').x; assert(f.llm === 'Purpose of greet.' && f.how && f.llmBy === 'cloud' && updates.some((u) => u.by === 'cloud')); });
    const before = calls.length;
    const g2 = await analyze(root); summarizeAll(g2);
    g2.files['src/greet.ts'].functions.find((x) => x.name === 'greet').tier = 'hard';
    await summarizeHard({ root, graph: g2, cacheDir });
    check('cloud: second run served from cache', () => assert.strictEqual(calls.length, before));
    const g3 = await analyze(root); summarizeAll(g3);
    const r3 = await summarizeHard({ root, graph: g3, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-')), budget: { limit: 100, used: 100 } });
    check('cloud: stops when the budget is spent', () => assert.strictEqual(r3.requests, 0));
    const g4 = await analyze(root); summarizeAll(g4);
    const before4 = calls.length;
    await summarizeHard({ root, graph: g4, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-')), includeEasy: true });
    check('cloud: without a local model, easy functions ride along', () => assert(calls.slice(before4).some((c) => /\[easy\]/.test(c.user))));
    const { explainOne } = require('../src/cloud');
    const g5 = await analyze(root); summarizeAll(g5);
    const F5 = (p, n) => g5.files[p].functions.find((x) => x.name === n);
    F5('src/greet.ts', 'greet').tier = 'hard'; F5('src/index.ts', 'main').tier = 'hard';
    const before5 = calls.length;
    const r5 = await summarizeHard({ root, graph: g5, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-')), limit: 1 });
    check('cloud: upfront limit keeps the most important hard function (entry first)', () => assert(r5.functions === 1 && /### id: src\/index\.ts#main/.test(calls[before5].user)));
    const g6 = await analyze(root); summarizeAll(g6);
    const F6 = (p, n) => g6.files[p].functions.find((x) => x.name === n);
    F6('src/greet.ts', 'greet').tier = 'hard';
    const before6 = calls.length;
    await explainOne({ root, graph: g6, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-')), id: 'src/index.ts#main', onUpdate: () => {} });
    check('cloud: opening a function explains it with its hard callees in one request', () => assert(calls.length === before6 + 1 && /src\/greet\.ts#greet/.test(calls[before6].user) && /src\/index\.ts#main/.test(calls[before6].user) && F6('src/index.ts', 'main').llmBy === 'cloud'));
    // A cloud answer naming things that are not in the code is not shown.
    const g7 = await analyze(root); summarizeAll(g7);
    const F7 = (p, n) => g7.files[p].functions.find((x) => x.name === n);
    F7('src/greet.ts', 'greet').tier = 'hard';
    providers.complete = async ({ user }) => { const ids = [...user.matchAll(/^### id: (\S+)/gm)].map((m) => m[1]); return { text: JSON.stringify(ids.map((id) => ({ id, purpose: 'Calls `inventedHelper` to greet.', how: 'x' }))), usage: { input: 1, output: 1, cached: 0 } }; };
    const r7 = await summarizeHard({ root, graph: g7, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-')) });
    check('cloud: made up names are rejected', () => assert(r7.rejected >= 1 && F7('src/greet.ts', 'greet').llmBy !== 'cloud'));

    // Concepts outside the catalog: asked once, then remembered.
    const { explainConcepts } = require('../src/cloud');
    const memoryFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mem-')), 'concepts.json');
    const conceptCalls = calls.length;
    providers.complete = async ({ user }) => { calls.push({ user }); return { text: JSON.stringify([{ name: 'Counters', area: 'Domain', what: 'A running total kept between calls.', query: 'counter variable javascript' }]), usage: { input: 1, output: 1, cached: 0 } }; };
    const c1 = await explainConcepts({ root, graph: g6, id: 'src/greet.ts#greet', memoryFile, known: ['closure'] });
    const c2 = await explainConcepts({ root, graph: g6, id: 'src/greet.ts#greet', memoryFile, known: ['closure'] });
    check('concepts: new ones explained once, then remembered', () => assert(c1.concepts[0].name === 'Counters' && !c1.cached && c2.cached && calls.length === conceptCalls + 1));
    check('concepts: memory keeps the explanation by name', () => assert(JSON.parse(fs.readFileSync(memoryFile, 'utf8')).byName.Counters.what));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  } finally { Object.assign(providers, real); }
};
