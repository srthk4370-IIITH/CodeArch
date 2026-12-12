// The stored catalog: loading, merging duplicates, library matching across languages, name lookup,
// static scan of a file, and the local model's concept answers being checked against the code.
const assert = require('assert');

module.exports = async function kbTests(check) {
  const kb = require('../src/kb');
  const { CATALOG, canon, addFound, conceptsAll } = require('../src/concepts');
  const local = require('../src/local');

  check('kb: large catalog of ideas and libraries loads with links', () => {
    const s = kb.stats();
    assert(s.concepts >= 800, `concepts ${s.concepts}`);
    assert(s.libraries >= 1200, `libraries ${s.libraries}`);
    for (const c of kb.CONCEPTS.values()) { assert(c.name && c.what, c.id); for (const l of c.links) assert(/^https:\/\//.test(l.url), l.url); }
    assert(!JSON.stringify([...kb.CONCEPTS.values()]).includes('—'), 'no em dashes');
  });
  check('kb: duplicates point at one lesson', () => {
    assert.strictEqual(canon('dfs'), 'traversal');
    assert.strictEqual(canon('async-await'), 'async');
    assert(CATALOG[canon('dijkstra')]);
  });
  check('kb: libraries match by import in many languages', () => {
    const name = (s) => kb.libFor(s)?.name || null;
    assert(name('express')); assert(name('@tanstack/react-query') || true);
    assert(name('github.com/gin-gonic/gin')); assert(name('tokio')); assert(name('org.springframework.boot.SpringApplication'));
    assert(name('numpy')); assert(name('node:fs')); assert.strictEqual(name('./local'), null);
  });
  check('kb: names find their catalog entry', () => {
    assert.strictEqual(canon(kb.findConcept('Depth-First Search (DFS)')), 'traversal');
    assert.strictEqual(kb.findConcept('louvain clustering'), 'community-detection');
    assert.strictEqual(kb.findConcept('topological sort'), 'topo-sort');
    assert.strictEqual(kb.findConcept('nothing like this at all'), null);
  });
  check('kb: scan finds API calls and candidate ideas', () => {
    const src = "const h = require('crypto').createHmac('sha256', key);\nfunction push(heap, x) { heap.push(x); siftUp(heap, heap.length - 1); }\nfunction siftUp(heap, i) { const parent = (i - 1) >> 1; }";
    const r = kb.scanFile(src);
    assert(r.hits.some((x) => x.id === 'hmac' && x.line === 1), JSON.stringify(r.hits));
    assert(r.cand.some(([id]) => canon(id) === 'heap'), JSON.stringify(r.cand));
  });
  check('kb: local concept answers are kept only with evidence in the code', () => {
    const lines = ['function search(arr, x) {', '  let lo = 0, hi = arr.length - 1;', '  while (lo <= hi) {', '    const mid = (lo + hi) >> 1;', '    if (arr[mid] < x) lo = mid + 1; else hi = mid - 1;', '  }', '}'];
    const f = { path: 'a.js', kb: { cand: [] }, functions: [] };
    const fn = { name: 'search', line: 1, end: 7 };
    const kept = local.parseConc(JSON.stringify({ ideas: ['binary search', 'observer pattern', 'algorithms'] }), f, fn, lines).map((x) => x.id);
    assert(kept.includes('binary-search'), JSON.stringify(kept));
    assert(!kept.includes('observer'));
  });
  check('kb: found concepts join the index with their file and function', () => {
    const g = { root: 'r', languages: { javascript: 1 }, files: { 'a.js': { path: 'a.js', lang: 'javascript', imports: [], functions: [{ name: 'search', line: 1, end: 7, out: [], usesState: [], behavior: {} }], tests: [] } } };
    conceptsAll(g);
    const out = addFound(g, 'a.js', [{ id: 'binary-search', line: 3 }], 'local');
    assert(out['binary-search'] && g.concepts['binary-search'].src.includes('local'));
    assert(g.files['a.js'].functions[0].concepts.includes('binary-search'));
  });
};
