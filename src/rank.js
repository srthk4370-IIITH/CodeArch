// Feature search: which files implement "login" / "retry" / "checkout"?
// 1. BM25 over per-file fields (path, function names, user facing strings, docs), field weighted.
// 2. Spread scores along runtime dependencies (personalized PageRank style): code that matching
//    files call is likely part of the feature, discounted by how widely shared it is (a logger
//    called by everything is not "the feature").
const FIELDS = { path: 3, fn: 2.5, export: 2, header: 2, string: 1.2, doc: 1, purpose: 1 };
const K1 = 1.2, B = 0.75;

// camelCase, snake_case, kebab, paths -> lowercase stems.
function tokenize(text) {
  return String(text)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1).map(stem);
}
function stem(t) {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

function buildIndex(graph) {
  const docs = [];
  for (const f of Object.values(graph.files)) {
    const fields = {
      path: tokenize(f.path.replace(/\.[^.]+$/, '')),
      fn: f.functions.flatMap((x) => tokenize(x.name)),
      export: Object.keys(f.exports).flatMap(tokenize),
      string: f.strings.flatMap(tokenize),
      // The file's header comment reads like its title: weighted above function docs.
      header: tokenize(f.header || ''),
      doc: f.functions.map((x) => x.doc || '').flatMap(tokenize),
      // What functions do, from the local or cloud model, when it has been written.
      purpose: [f.llm || '', ...f.functions.map((x) => `${x.llm || ''} ${x.how || ''}`)].flatMap(tokenize),
    };
    const tf = new Map();
    let len = 0;
    for (const [k, toks] of Object.entries(fields)) for (const t of toks) { tf.set(t, (tf.get(t) || 0) + FIELDS[k]); len += FIELDS[k]; }
    docs.push({ file: f.path, tf, len, fields });
  }
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avg = docs.reduce((s, d) => s + d.len, 0) / Math.max(1, docs.length);
  // Runtime adjacency for propagation.
  const out = new Map(), inn = new Map();
  for (const e of graph.edges) {
    if (e.typeOnly) continue;
    if (!out.has(e.from)) out.set(e.from, []);
    out.get(e.from).push(e.to);
    if (!inn.has(e.to)) inn.set(e.to, []);
    inn.get(e.to).push(e.from);
  }
  return { docs, byFile: new Map(docs.map((d) => [d.file, d])), df, avg, out, inn, N: docs.length };
}

const cache = new WeakMap();
function search(graph, query) {
  // Summaries arrive while the app runs: rebuild the index when their number changed.
  let written = 0;
  for (const f of Object.values(graph.files)) { if (f.llm) written++; for (const fn of f.functions) if (fn.llm) written++; }
  const hit = cache.get(graph);
  if (!hit || hit.written !== written) cache.set(graph, { index: buildIndex(graph), written });
  const index = cache.get(graph).index;
  const q = [...new Set(tokenize(query))];
  if (!q.length) return [];
  const { docs, df, avg, out, inn, N } = index;
  const bm = new Map();
  const why = new Map();
  for (const d of docs) {
    let s = 0;
    const matched = [];
    for (const t of q) {
      const tf = d.tf.get(t);
      if (!tf) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      s += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * d.len / avg));
      matched.push(t);
    }
    // Reward files that match every query word ("password reset" beats files with only "reset").
    if (s > 0) { bm.set(d.file, s * (q.length > 1 ? 0.5 + 0.5 * (matched.length / q.length) : 1)); why.set(d.file, matched); }
  }
  if (!bm.size) return [];
  const max = Math.max(...bm.values());
  // Propagation: two hops down (callees), one hop up (callers), shared code discounted.
  const score = new Map([...bm].map(([k, v]) => [k, v / max]));
  const spread = new Map();
  const share = (file) => 1 / Math.log2(2 + (inn.get(file) || []).length);
  let frontier = new Map(score);
  for (let hop = 0; hop < 2; hop++) {
    const next = new Map();
    for (const [file, s] of frontier) for (const to of out.get(file) || []) {
      const add = s * 0.45 * share(to);
      next.set(to, (next.get(to) || 0) + add);
    }
    for (const [k, v] of next) spread.set(k, (spread.get(k) || 0) + v);
    frontier = next;
  }
  for (const [file, s] of score) for (const from of inn.get(file) || []) spread.set(from, (spread.get(from) || 0) + s * 0.2);

  const res = [];
  const files = new Set([...score.keys(), ...spread.keys()]);
  for (const file of files) {
    const direct = score.get(file) || 0, via = Math.min(1, spread.get(file) || 0);
    const total = direct + 0.6 * via;
    if (total < 0.08 || (!direct && via < 0.3)) continue; // weakly reached code is noise, not part of the feature
    const f = graph.files[file];
    const matched = why.get(file) || [];
    const hitFns = f.functions.filter((x) => q.some((t) => tokenize(x.name).includes(t))).map((x) => x.name);
    const hitStrings = f.strings.filter((s) => q.some((t) => tokenize(s).includes(t))).slice(0, 4);
    const reasons = [];
    if (matched.length && q.some((t) => index.byFile.get(file).fields.path.includes(t))) reasons.push('path');
    if (hitFns.length) reasons.push('fn ' + hitFns.slice(0, 4).join(', '));
    if (hitStrings.length) reasons.push('text "' + hitStrings.slice(0, 3).join('", "') + '"');
    if (!direct) reasons.push('called by matching code');
    res.push({ file, score: +total.toFixed(3), direct: +direct.toFixed(3), role: direct >= 0.45 ? 'core' : 'supporting', why: reasons.join('; '), fns: hitFns, strings: hitStrings });
  }
  // Keep every core file; only the strongest supporting ones (a long tail drowns the answer).
  res.sort((a, b) => b.score - a.score);
  const core = res.filter((r) => r.role === 'core');
  const support = res.filter((r) => r.role !== 'core' && r.score >= 0.3).slice(0, 8);
  return [...core, ...support].sort((a, b) => b.score - a.score).slice(0, 40);
}

module.exports = { search, tokenize, buildIndex };
