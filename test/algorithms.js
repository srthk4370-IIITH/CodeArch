// Algorithm detection from code shape, in JavaScript and Python, plus cases that must not match.
const assert = require('assert');

module.exports = async function algorithmTests(check) {
  const { detectIn } = require('../src/algorithms');
  const { detect, lesson } = require('../src/concepts');
  const { catalogId } = require('../src/cloud');
  const run = (code, ext = 'js') => { const lines = code.split('\n'); return detectIn(lines, { line: 1, end: lines.length }, ext); };
  const ids = (code, ext) => run(code, ext).map((h) => h.id);

  const CASES = {
    'binary-search': [`function f(a, x) {
  let lo = 0, hi = a.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] === x) return mid;
    if (a[mid] < x) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}`, `def f(a, x):
    lo, hi = 0, len(a) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if a[mid] < x: lo = mid + 1
        else: hi = mid
    return lo`],
    'dynamic-programming': [`function f(s, t) {
  const d = [];
  for (let i = 0; i <= s.length; i++) {
    d[i] = [];
    for (let j = 0; j <= t.length; j++) d[i][j] = i === 0 ? j : j === 0 ? i : Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1);
  }
  return d[s.length][t.length];
}`],
    heap: [`function down(h, i) {
  for (;;) {
    let l = 2 * i + 1, m = i;
    if (l < h.length && h[l] < h[m]) m = l;
    if (m === i) return;
    [h[i], h[m]] = [h[m], h[i]]; i = m;
  }
}`],
    'union-find': [`function find(p, x) {
  while (p[x] !== x) { p[x] = p[p[x]]; x = p[x]; }
  return x;
}`, `def find(p, x):
    while p[x] != x:
        x = p[x]
    return x`],
    'shortest-path': [`function relax(dist, q, edges) {
  while (q.length) {
    const u = q.pop();
    for (const [v, w] of edges[u]) if (dist[u] + w < dist[v]) { dist[v] = dist[u] + w; q.push(v); }
  }
}`],
    'topo-sort': [`function order(n, deps, indeg) {
  const q = [], out = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) q.push(i);
  while (q.length) { const u = q.shift(); out.push(u); for (const v of deps[u]) if (--indeg[v] === 0) q.push(v); }
  return out;
}`],
    'fixed-point': [`function settle(xs) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const x of xs) if (x.a > x.b) { x.a = x.b; changed = true; }
  }
}`],
    debounce: [`function later() { clearTimeout(t); t = setTimeout(save, 300); }`],
    lru: [`function put(m, k, v, max) {
  m.delete(k); m.set(k, v);
  if (m.size > max) m.delete(m.keys().next().value);
}`],
    'string-hash': [`function h(s) {
  let x = 0;
  for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0;
  return x;
}`],
    ranking: [`function score(N, df, tf) {
  const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
  return idf * tf;
}`],
    'state-machine': [`function step(input) {
  switch (state) {
    case 'idle': if (input) state = 'busy'; break;
    case 'busy': state = 'idle'; break;
  }
}`],
    tokenizer: [`function lex(s) {
  const out = []; let i = 0;
  while (i < s.length) {
    if (s[i] === '(') out.push('open');
    else if (s[i] === ')') out.push('close');
    else if (s[i] === ' ') {}
    i++;
  }
  return out;
}`],
    shuffle: [`function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}`],
    'two-pointers': [`function pal(s) {
  let l = 0, r = s.length - 1;
  while (l < r) { if (s[l] !== s[r]) return false; l++; r--; }
  return true;
}`],
    observer: [`function emit(ls, e) {
  for (const fn of ls[e] || []) fn(e);
}`],
    traversal: [`def reach(g, s):
    seen = set()
    q = deque([s])
    while q:
        u = q.popleft()
        if u in seen: continue
        seen.add(u)
        q.extend(g[u])
    return seen`],
  };
  for (const [id, codes] of Object.entries(CASES)) codes.forEach((code, k) => {
    const ext = code.startsWith('def ') ? 'py' : 'js';
    check(`algorithms: finds ${id} (${ext}${codes.length > 1 ? ' ' + k : ''})`, () => assert(ids(code, ext).includes(id), JSON.stringify(ids(code, ext))));
  });

  check('algorithms: cue points at the line that gives it away', () => { const h = run(CASES['binary-search'][0]).find((x) => x.id === 'binary-search'); assert.strictEqual(h.line, 4); assert(h.cue); });
  check('algorithms: comments do not count', () => assert(!ids(`function f(a) {\n  // mid = (lo + hi) >> 1 while loop\n  for (const x of a) g(x);\n}`).includes('binary-search')));
  check('algorithms: ordinary code finds nothing', () => {
    const plain = `function load(p) {
  const s = fs.readFileSync(p, 'utf8');
  const out = [];
  for (const l of s.split('\\n')) if (l.trim()) out.push(l.replace(/a|b|c|d/g, '').trim());
  return out.length ? out : null;
}`;
    assert.deepStrictEqual(ids(plain), []);
  });
  check('algorithms: backtracking needs recursion', () => {
    const fn = { algos: [{ id: 'backtracking', line: 3, cue: 'x', needs: 'recursion' }], behavior: {} };
    assert(!detect(fn, false).includes('backtracking'));
    assert(detect(fn, true).includes('backtracking'));
  });
  check('lessons: every algorithm has steps, a checked video and links', () => {
    for (const id of Object.keys(CASES)) { const l = lesson(id, 'javascript'); assert(l.steps?.length >= 3 && l.cost && l.video?.url.startsWith('https://www.youtube.com/watch?v=') && l.links.length >= 1, id); }
  });
  check('lessons: AI concept names map to the catalog', () => {
    assert.strictEqual(catalogId("Tarjan's algorithm"), 'scc');
    assert.strictEqual(catalogId('Breadth-first search (BFS)'), 'traversal');
    assert.strictEqual(catalogId('Event emitter'), 'observer');
    assert.strictEqual(catalogId('Quantum widgets'), null);
  });
};

module.exports.noRepeat = async function noRepeat(check) {
  // A function the cloud already explained in full is answered from what is known: no request.
  const { explainOne } = require('../src/cloud');
  const graph = { root: 'x', files: { 'a.js': { path: 'a.js', functions: [{ name: 'f', line: 1, end: 2, out: [], llm: 'Does a thing.', llmBy: 'cloud', how: 'Step one.', deep: true }] } }, fnEdges: [] };
  const got = [];
  const r = await explainOne({ root: '.', graph, cacheDir: '.', id: 'a.js#f', onUpdate: (k, id, v) => got.push(v) });
  check('cloud: explaining an explained function again sends nothing', () => assert(r.requests === 0 && got[0].text === 'Does a thing.' && got[0].by === 'cloud'));
};
