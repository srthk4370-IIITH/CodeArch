// Advanced concepts: detection from code shape and library APIs, package concepts, lessons.
const assert = require('assert');

module.exports = async function advancedTests(check) {
  const { detectIn } = require('../src/algorithms');
  const { lesson, conceptsAll, CATALOG } = require('../src/concepts');
  const { ADVANCED, BEHIND_MAP } = require('../src/advanced');
  const ids = (code, ext = 'js') => { const lines = code.split('\n'); return detectIn(lines, { line: 1, end: lines.length }, ext).map((h) => h.id); };

  const CASES = {
    'community-detection': `function move(c, k, tot, links, m2) {
  let moved = true;
  while (moved) {
    moved = false;
    for (let i = 0; i < c.length; i++) {
      for (const [cj, w] of links[i]) { const gain = w - tot[cj] * k[i] / m2; if (gain > 0) { c[i] = cj; moved = true; } }
    }
  }
}`,
    'tf-idf': `function weight(N, df, tf) {
  const idf = Math.log(N / df);
  return tf * idf;
}`,
    'inverted-index': `function build(docs) {
  const index = {};
  for (const d of docs) for (const w of d.text.toLowerCase().split(/\\W+/)) (index[w] ||= []).push(d.id);
  return index;
}`,
    'longest-path': `function depth(n) {
  let d = 0;
  for (const m of deps[n]) d = Math.max(d, depth(m) + 1);
  return d;
}`,
    'content-hash': `function key(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}`,
    'cache-invalidation': `function fresh(entry, st) {
  if (entry.mtime === st.mtimeMs) return entry.value;
  return null;
}`,
    'concurrency-pool': `async function all(items, run) {
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < items.length) await run(items[next++]); }));
}`,
    streams: `function copy(a, b) {
  fs.createReadStream(a).pipe(fs.createWriteStream(b));
}`,
    sse: `function open(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
}`,
    'rate-limit': `function hit() {
  const now = Date.now();
  if (now - last < 1000) return false;
  last = now; return true;
}`,
    routing: `function setup(app) {
  app.get('/users/:id', show);
}`,
    middleware: `function auth(req, res, next) {
  if (!req.user) return res.status(401).end();
  next();
}`,
    sql: `function load(db, id) {
  return db.query('SELECT name FROM users WHERE id = $1', [id]);
}`,
    'cosine-similarity': `function cos(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}`,
  };
  for (const [id, code] of Object.entries(CASES)) check(`advanced: finds ${id}`, () => assert(ids(code).includes(id), JSON.stringify(ids(code))));

  check('advanced: a time-to-live cache is not rate limiting', () => {
    const got = ids(`function get(k) {\n  const hit = cache.get(k);\n  if (hit && Date.now() - hit.at < 600000) return hit.data;\n  return null;\n}`);
    assert(!got.includes('rate-limit') && got.includes('cache-invalidation'), JSON.stringify(got));
  });
  check('advanced: grouping by any key is not an inverted index', () => assert(!ids(`function f(files, tests) {\n  const out = {};\n  for (const t of tests) { const s = t.toLowerCase().split('.')[0]; (out[s] ||= []).push(t); }\n  return out;\n}`).includes('inverted-index')));
  check('advanced: BM25 also teaches TF-IDF', () => { const got = ids(`function s(N, df, tf) {\n  const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));\n  return idf * tf;\n}`); assert(got.includes('ranking') && got.includes('tf-idf'), JSON.stringify(got)); });

  check('advanced: every lesson explains why it matters and what goes wrong', () => {
    for (const id of Object.keys(ADVANCED)) { const l = lesson(id, 'javascript'); assert(l.what && l.why && l.pitfalls?.length && l.links.length >= 1, id); }
  });
  check('advanced: behind-the-map ideas exist in the catalog', () => assert(BEHIND_MAP.every((id) => CATALOG[id])));

  const graph = { languages: { javascript: 1 }, fnEdges: [], files: {
    'a.js': { path: 'a.js', functions: [], imports: [{ spec: 'express', names: [] }, { spec: 'zod', names: [] }, { spec: '@prisma/client', names: [] }], tests: ['a.test.js'] },
  } };
  conceptsAll(graph);
  check('advanced: imported packages bring their concepts', () => assert(['routing', 'middleware', 'schema-validation', 'orm', 'unit-testing'].every((c) => graph.files['a.js'].concepts.includes(c)), graph.files['a.js'].concepts.join(',')));
  check('advanced: map ideas listed even when the repo does not use them', () => assert(graph.concepts['community-detection']?.behind && graph.concepts['community-detection'].count === 0));
};
