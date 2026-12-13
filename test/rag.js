// Hybrid retrieval, local-first answering and the answer cache, with fakes (no model calls).
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function ragTests(check) {
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const { RagIndex, tokenize, filesFrom, answerLocal, contextBlock } = require('../src/rag');
  const { QCache, depHashOf } = require('../src/qcache');
  const root = path.join(__dirname, 'fixture');
  const g = await analyze(root);
  summarizeAll(g);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rag-'));

  check('rag: tokens split camelCase and snake_case, drop stopwords, stem', () => {
    assert.deepStrictEqual(tokenize('getUserName where is the retry_count'), ['get', 'user', 'name', 'retry', 'count']);
    assert.deepStrictEqual(tokenize('parsing'), ['pars']);
  });

  const lex = new RagIndex({ graph: g, root, dataDir: dir });
  const hits = await lex.search('greet counter hello');
  check('rag: lexical search finds the function and its file, with a line', () => {
    assert(hits.length && hits.some((h) => h.file === 'src/greet.ts' && h.fn === 'greet' && h.line > 0));
    assert.strictEqual(hits[0].file, 'src/greet.ts');
  });
  check('rag: graph expansion adds the callee of a hit', () => assert(hits.some((h) => h.file === 'src/util/math.ts' && h.fn === 'add')));
  check('rag: at most 3 chunks per file, scores 0..1', () => {
    const per = {}; for (const h of hits) per[h.file] = (per[h.file] || 0) + 1;
    assert(Object.values(per).every((n) => n <= 3) && hits.every((h) => h.score > 0 && h.score <= 1));
  });
  check('rag: files list keeps the search response shape', () => {
    const rows = filesFrom(g, hits, 'greet counter hello');
    assert(rows[0].file && typeof rows[0].score === 'number' && Array.isArray(rows[0].fns) && Array.isArray(rows[0].strings) && /core|supporting/.test(rows[0].role) && typeof rows[0].why === 'string');
  });
  check('rag: context block carries file:line headings and code', () => assert(/### src\/greet\.ts:\d+ greet/.test(contextBlock(lex, hits, 4000))));

  // Semantic: toy embeddings on topic words.
  const AX = ['greet', 'add', 'counter', 'run'];
  let embedded = 0;
  const embedFn = async (texts) => { embedded += texts.length; return texts.map((t) => AX.map((w) => (t.toLowerCase().includes(w) ? 1 : 0.01))); };
  const sem = new RagIndex({ graph: g, root, dataDir: dir, embedFn });
  const n = await sem.build();
  check('rag: vectors built and saved as binary plus meta', () => {
    assert(n > 0 && fs.existsSync(path.join(dir, 'rag-vectors.bin')) && fs.existsSync(path.join(dir, 'rag-meta.json')));
    assert.strictEqual(fs.statSync(path.join(dir, 'rag-vectors.bin')).size, n * 4 * AX.length);
  });
  const before = embedded;
  const sem2 = new RagIndex({ graph: g, root, dataDir: dir, embedFn });
  await sem2.build();
  check('rag: saved vectors reused, nothing embedded again', () => assert.strictEqual(embedded, before));
  g.files['src/util/math.ts'].functions[0].llm = 'Adds two numbers and keeps a counter.';
  const sem3 = new RagIndex({ graph: g, root, dataDir: dir, embedFn });
  await sem3.build();
  check('rag: only chunks whose content changed are embedded again', () => assert.strictEqual(embedded, before + 1));
  const sr = await sem3.search('greet');
  check('rag: hybrid search still ranks by fusion', () => assert(sr.length && sr[0].file === 'src/greet.ts' && /meaning/.test(sr[0].why)));
  delete g.files['src/util/math.ts'].functions[0].llm;

  // Local-first answering with a fake chat.
  const target = { ok: true, model: 'fake' };
  const invented = require('../src/local').invented;
  const ask = (out) => answerLocal({ index: lex, graph: g, question: 'where is greet defined', target, hits, chat: async () => JSON.stringify(out), invented });
  const line = g.files['src/greet.ts'].functions.find((f) => f.name === 'greet').line;
  const good = await ask({ answer: 'The `greet` function in src/greet.ts says hello and counts calls.', cites: [{ file: 'src/greet.ts', line }], confident: true });
  check('local answer: verified answer returns text with file:line cites', () => assert(good && /`src\/greet\.ts:\d+`/.test(good.text)));
  const dead = await answerLocal({ index: lex, graph: g, question: 'q', target, hits, chat: async () => { throw new Error('down'); }, invented });
  check('local answer: model failure escalates', () => assert.strictEqual(dead, null));
  const unsure = await ask({ answer: 'Maybe somewhere in the code base.', cites: [{ file: 'src/greet.ts', line }], confident: false });
  const badFile = await ask({ answer: 'It lives in the main entry module.', cites: [{ file: 'src/nope.ts', line: 3 }], confident: true });
  const badName = await ask({ answer: 'The `greetEveryoneLoudly` function does it.', cites: [{ file: 'src/greet.ts', line }], confident: true });
  check('local answer: not confident escalates', () => assert.strictEqual(unsure, null));
  check('local answer: invented cite file escalates', () => assert.strictEqual(badFile, null));
  check('local answer: invented function name escalates', () => assert.strictEqual(badName, null));

  check('route: where/which/what-does go local only when a local model is ready', () => {
    const { routeQuestion } = require('../src/ai');
    assert.strictEqual(routeQuestion('where is retry handled?', null, [], { local: true }), 'local');
    assert.strictEqual(routeQuestion('where is retry handled?', null, []), 'main');
    assert.strictEqual(routeQuestion('how does caching work here?', { file: 'a.js' }, [], { local: true }), 'main');
    assert.strictEqual(routeQuestion('what does this return?', { file: 'a.js' }, [{ role: 'user', content: 'x' }], { local: true }), 'main');
  });
  check('route: retrieved chunks replace whole-file context for the cloud', () => {
    const { askContext } = require('../src/ai');
    const c = askContext(g, 'q', null, 20000, true, { block: '### a:1 f\nbody' });
    assert(c.startsWith('<relevant>') && c.includes('### a:1 f'));
  });

  // Answer cache.
  const file = path.join(dir, 'answers.json');
  fs.writeFileSync(file, JSON.stringify({ abc: { text: 'old answer', at: 'x', model: 'm' } }));
  const qc = new QCache({ file, graph: g, root });
  check('qcache: the old answers.json format is dropped, not crashed on', () => assert.strictEqual(qc.entries.length, 0));
  const vec = Float32Array.from([1, 0, 0, 0]);
  qc.put({ question: 'Where is greet defined?', focus: { file: 'src/greet.ts' }, answer: 'It is in src/greet.ts. '.repeat(3), model: 'm', cites: [], deps: [{ file: 'src/greet.ts', fn: 'greet' }], embedding: vec });
  const ex = await qc.lookup('where is  GREET defined', { file: 'src/greet.ts' }, null);
  check('qcache: exact match on the normalized question', () => assert(ex && !ex.similar));
  const otherFocus = await qc.lookup('where is greet defined', { file: 'src/a.js' }, null);
  check('qcache: another focus is a different question', () => assert.strictEqual(otherFocus, null));
  const sim = await qc.lookup('where does greet get defined', { file: 'src/greet.ts' }, async () => Float32Array.from([0.99, 0.05, 0, 0].map((x, _, a) => x / Math.hypot(...a))));
  check('qcache: similar question reused by embedding cosine', () => assert(sim && sim.similar));
  const far = await qc.lookup('what is the weather', { file: 'src/greet.ts' }, async () => Float32Array.from([0, 1, 0, 0]));
  check('qcache: a dissimilar question is not reused', () => assert.strictEqual(far, null));
  check('qcache: saved to disk and read back', () => assert.strictEqual(new QCache({ file, graph: g, root }).entries.length, 1));
  // Invalidation: a changed function body changes depHash.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rag-src-'));
  fs.cpSync(root, tmp, { recursive: true });
  const h1 = depHashOf(g, tmp, [{ file: 'src/greet.ts', fn: 'greet' }]);
  const gp = path.join(tmp, 'src/greet.ts');
  const fnl = g.files['src/greet.ts'].functions.find((f) => f.name === 'greet');
  const lines = fs.readFileSync(gp, 'utf8').split('\n'); lines[fnl.line - 1] += ' // edited';
  fs.writeFileSync(gp, lines.join('\n'));
  const h2 = depHashOf(g, tmp, [{ file: 'src/greet.ts', fn: 'greet' }]);
  const other = depHashOf(g, tmp, [{ file: 'src/util/math.ts' }]);
  check('qcache: depHash follows the cited code only', () => assert(h1 !== h2 && other === depHashOf(g, root, [{ file: 'src/util/math.ts' }])));
  const q2 = new QCache({ file: path.join(tmp, 'a.json'), graph: g, root: tmp });
  q2.put({ question: 'what is greet', focus: null, answer: 'x'.repeat(50), model: 'm', deps: [{ file: 'src/greet.ts', fn: 'greet' }] });
  lines[fnl.line - 1] += ' // again'; fs.writeFileSync(gp, lines.join('\n'));
  const stale = await q2.lookup('what is greet', null, null);
  check('qcache: an answer whose code changed is invalidated', () => assert(stale === null && q2.entries.length === 0));

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
};
