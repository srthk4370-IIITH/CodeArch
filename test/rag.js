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
    assert.strictEqual(fs.statSync(path.join(dir, 'rag-vectors.bin')).size, n * 4 + n * AX.length + 14 + 'fake'.length + 40); // int8 values, one float32 scale per vector, then a header with count, dim, model and two checksums
    assert.strictEqual(fs.readFileSync(path.join(dir, 'rag-vectors.bin')).toString('latin1', 0, 4), 'CAR3');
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

  check('rag: unicode tokens (accents, Cyrillic, Chinese) split and stay searchable', () => {
    assert.deepStrictEqual(tokenize('getПользовательИмя'), ['get', 'пользователь', 'имя']);
    assert.deepStrictEqual(tokenize('naïve_caféCount'), ['naïve', 'café', 'count']);
    assert.deepStrictEqual(tokenize('用户登录'), ['用户', '户登', '登录']);
    assert.deepStrictEqual(tokenize('login 用户'), ['login', '用户']);
  });
  {
    const ug = { files: { 'src/ключ.js': { path: 'src/ключ.js', functions: [{ name: 'получитьПользователя', line: 1, end: 1, params: '' }, { name: '用户登录', line: 2, end: 2, params: '' }, { name: 'résuméÉtat', line: 3, end: 3, params: '' }], exports: {}, strings: [] } }, fnEdges: [] };
    const ui = new RagIndex({ graph: ug, root: null, dataDir: dir });
    const a = await ui.search('пользователя'), b = await ui.search('登录'), c = await ui.search('état');
    check('rag: finds Cyrillic, Chinese and accented identifiers', () => { assert(a[0]?.fn === 'получитьПользователя'); assert(b[0]?.fn === '用户登录'); assert(c[0]?.fn === 'résuméÉtat'); });
  }
  {
    const inc = new RagIndex({ graph: g, root, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rag-inc-')) });
    await inc.search('greet');
    const same = inc.chunks.slice(), idx = inc.chunks.findIndex((c) => c.id === 'src/util/math.ts#add'), f = g.files['src/util/math.ts'].functions[0];
    f.llm = 'Sums two quokka numbers.';
    const hit = await inc.search('quokka');
    check('rag: a new summary is searchable at once and only its chunk is rebuilt', () => {
      assert(hit.some((h) => h.fn === 'add'));
      assert(inc.chunks.every((c, i) => (i === idx) === (c !== same[i])), 'every other chunk is the same object');
    });
    delete f.llm; await inc.search('greet');
    const gone = await inc.search('quokka');
    check('rag: removing the summary removes its words again', () => assert(!gone.some((h) => h.fn === 'add' && /quokka/.test(h.why))));
  }
  {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rag-chk-')), calls = { n: 0 };
    const efn = async (texts) => { calls.n += texts.length; return texts.map((t) => AX.map((w) => (t.toLowerCase().includes(w) ? 1 : 0.01))); };
    const a = new RagIndex({ graph: g, root, dataDir: d2, embedFn: efn }); a.model = 'model-one'; const total = await a.build();
    const again = new RagIndex({ graph: g, root, dataDir: d2, embedFn: efn }); again.model = 'model-one'; calls.n = 0; await again.build();
    check('rag: matching header and checksums reuse the vectors', () => assert.strictEqual(calls.n, 0));
    const other = new RagIndex({ graph: g, root, dataDir: d2, embedFn: efn }); other.model = 'model-two'; calls.n = 0; await other.build();
    check('rag: another embedding model with the same dimension rebuilds everything', () => assert.strictEqual(calls.n, total));
    const bin = path.join(d2, 'rag-vectors.bin'), buf = fs.readFileSync(bin); buf[buf.length - 3] ^= 0x55; fs.writeFileSync(bin, buf);
    const bad = new RagIndex({ graph: g, root, dataDir: d2, embedFn: efn }); bad.model = 'model-two'; calls.n = 0; await bad.build();
    check('rag: a damaged vectors file fails its checksum and is rebuilt', () => assert.strictEqual(calls.n, total));
    const meta = path.join(d2, 'rag-meta.json'); fs.writeFileSync(meta, fs.readFileSync(meta, 'utf8').replace('"hashes":[', '"hashes":["x",').replace(/"ids":\["[^"]+"/, '"ids":["zzz"')); // meta and bin of different writes
    const torn = new RagIndex({ graph: g, root, dataDir: d2, embedFn: efn }); torn.model = 'model-two'; calls.n = 0; await torn.build();
    check('rag: a meta that does not match its vectors file is rebuilt', () => assert.strictEqual(calls.n, total));
  }

  // Live index: vectors start at once, partial vectors already answer, a new summary re-embeds only its chunk.
  {
    const live = new RagIndex({ graph: g, root, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-rag-live-')), embedFn });
    const m0 = await live.meaning('greet', 3, 50);
    check('rag live: meaning search is off before the pass starts', () => assert(m0.off));
    live.start();
    const m1 = await live.meaning('greet', 3, 4000);
    check('rag live: meaning search answers functions as soon as vectors exist', () => assert(!m1.off && m1.results.length && m1.results[0].id.includes('#') && typeof m1.results[0].score === 'number'));
    await live.building;
    const base = embedded;
    const fnx = g.files['src/greet.ts'].functions[0]; const keep = fnx.llm;
    fnx.llm = 'Says hello to a person and counts how many it greeted.';
    live.touch(20); live.touch(20);
    await new Promise((r) => setTimeout(r, 300)); await live.building;
    check('rag live: a new summary re-embeds just its chunk (debounced into one pass)', () => assert.strictEqual(embedded, base + 1));
    live.pause(); let waited = false; const t = live.gate(); setTimeout(() => { waited = true; live.resume(); }, 120); await t;
    check('rag live: embedding waits while paused', () => assert(waited));
    if (keep === undefined) delete fnx.llm; else fnx.llm = keep;
  }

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
  { const { PackedStore } = require('../src/pack'); PackedStore.flushAll(); PackedStore.forget(file.replace(/.json$/, '')); }
  check('qcache: saved to disk and read back', () => { const r = new QCache({ file, graph: g, root }); assert.strictEqual(r.entries.length, 1); assert(r.entries[0].embedding && r.entries[0].embedding.includes(':')); });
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

  // Streamed local answer: words arrive as written, then the whole is checked; NOT SURE is never shown.
  {
    const { answerLocalStream } = require('../src/rag');
    const line2 = g.files['src/greet.ts'].functions.find((f) => f.name === 'greet').line;
    const streamOf = (pieces) => async (t, sys, user, o) => { for (const p of pieces) o.onText(p); return pieces.join('').trim(); };
    const run = async (pieces) => { const seen = []; const r = await answerLocalStream({ index: lex, graph: g, question: 'where is greet defined', target, hits, stream: streamOf(pieces), invented, onText: (x) => seen.push(x) }); return { r, seen }; };
    const good2 = await run(['The `greet` function ', 'in src/greet.ts says hello ', `and counts calls (\`src/greet.ts:${line2}\`).`]);
    check('stream: text arrives in pieces and the checked answer carries its cites', () => assert(good2.seen.length >= 2 && good2.seen.join('') === good2.r.text && good2.r.verified && good2.r.cites[0].file === 'src/greet.ts'));
    const fake = await run([`The \`greetEveryoneLoudly\` function does it (\`src/greet.ts:${line2}\`).`]);
    check('stream: an invented name is shown but not verified', () => assert(fake.seen.length && fake.r.verified === false));
    const badCite = await run([`It is in the main module (\`src/nope.ts:3\`), see the code.`]);
    check('stream: a cite to a file that does not exist is not verified', () => assert.strictEqual(badCite.r.verified, false));
    const notSure = await run(['NOT ', 'SURE']);
    check('stream: NOT SURE shows nothing', () => assert(notSure.r.unsure && notSure.seen.join('') === ''));
  }

  // Cloud prompt caching: an identical stable prefix, marked for the provider's cache, variable parts after it.
  {
    const ai = require('../src/ai'), cloud = require('../src/cloud');
    const s1 = ai.askSystem(g, 'knowledge text', root), s2 = ai.askSystem(g, 'knowledge text', root);
    check('cloud cache: the ask system prompt is the same bytes on every question and marked for caching', () => assert(s1[0].text === s2[0].text && s1[0].cache_control?.type === 'ephemeral'));
    const k = 'Repository facts. '.repeat(30);
    check('cloud cache: the write-up prefix is instructions plus repository knowledge, identical across functions', () => {
      assert(cloud.stablePrefix(k) === cloud.stablePrefix(k) && cloud.stablePrefix(k).startsWith(cloud.ONE_SYSTEM) && cloud.stablePrefix(k).includes('Repository facts.'));
      assert.strictEqual(cloud.stablePrefix(''), cloud.ONE_SYSTEM);
    });
    const tel = require('../src/telemetry'); tel.clear();
    const prov = require('../src/providers'); const fakeKey = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'x'; process.env.CODEARCH_PROVIDER = 'anthropic';
    prov.client('anthropic').messages = { create: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 900, output_tokens: 7 } }) };
    await prov.complete({ system: 'sys', user: 'u', model: 'claude-haiku-5-5', kind: 'explain' });
    check('cloud cache: cached input tokens are recorded in telemetry', () => assert.strictEqual(tel.ring.at(-1).cachedTok, 900));
    if (fakeKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = fakeKey; delete process.env.CODEARCH_PROVIDER; prov.reset();
  }

  // Answers written at analysis time.
  {
    const pre = require('../src/precomputed');
    check('precomputed: many ways of asking map onto the five saved questions', () => {
      assert.strictEqual(pre.canon('how do I run this?'), pre.KEYS.run.q);
      assert.strictEqual(pre.canon('how do i install it'), pre.KEYS.run.q);
      assert.strictEqual(pre.canon('where does it start?'), pre.KEYS.entry.q);
      assert.strictEqual(pre.canon('where are the tests'), pre.KEYS.tests.q);
      assert.strictEqual(pre.canon('how can I run the tests'), pre.KEYS.tests.q);
      assert.strictEqual(pre.canon('where is the config?'), pre.KEYS.config.q);
      assert.strictEqual(pre.canon('what are the main parts of this project?'), pre.KEYS.sections.q);
      assert.strictEqual(pre.canon('where is greet defined?'), null);
      assert.strictEqual(pre.canon('how does src/greet.ts work'), null);
      assert.strictEqual(pre.canon('how does the config loader parse yaml with anchors and merges across files in detail now'), null);
    });
    const qp = new QCache({ file: path.join(dir, 'pre.json'), graph: g, root });
    const n = pre.precompute({ graph: g, root, qcache: qp });
    const sec = await qp.lookup(pre.KEYS.sections.q, null, null);
    check('precomputed: saved into the answer cache, found again by the exact question', () => assert(n >= 2 && sec && sec.entry.model === 'code map' && /Main sections/.test(sec.entry.answer)));
    check('precomputed: a second pass writes nothing new', () => assert.strictEqual(pre.precompute({ graph: g, root, qcache: qp }), 0));
  }

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
};
