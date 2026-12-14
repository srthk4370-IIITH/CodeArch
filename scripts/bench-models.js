#!/usr/bin/env node
// Scores local models on everything CodeArch asks of one, through the production prompts and
// parsers in src/local.js (chat, fnPrompt, parseAnswer, invented, concPrompt, parseConc,
// checkAnswer, libPrompt, linkPrompt, areaPrompt, tidy). Embedding models are scored on an offline
// meaning search over function names and one line notes.
//   node scripts/bench-models.js [--repo path] [--chat m1,m2] [--embed e1,e2] [--no-cpu] [--fresh] [--report-only] [--think-all]
// With no lists: every installed chat model, every installed embedding model. --chat "" skips chat models.
// Results merge into scripts/bench-results.json (by model) and scripts/bench-results.md.
const fs = require('fs');
if (!process.env.CODEARCH_HOME) process.env.CODEARCH_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ca-bench-')); // never the real ~/.codearch
const os = require('os');
const path = require('path');
const local = require('../src/local');
const kb = require('../src/kb');
const { canon } = require('../src/concepts');

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const flag = (k) => process.argv.includes(k);
const ROOT = path.resolve(arg('--repo') || path.join(__dirname, '..'));
const OUT_JSON = path.join(__dirname, 'bench-results.json');
const OUT_MD = path.join(__dirname, 'bench-results.md');
const URL = (process.env.CODEARCH_LOCAL_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const EMBED_RE = /embed|minilm|bge|e5-|gte/i;
// Production chat(), retried when the server drops a request (a restart, a crash under load).
let retries = 0;
const THINK_ALL = process.argv.includes('--think-all');
const chat = async (...a) => {
  for (let i = 0; ; i++) {
    // --think-all: every task with reasoning on (for models whose answers collapse without it).
    try { return await local.chat(a[0], a[1], a[2], { ...(a[3] || {}), ...(THINK_ALL ? { think: true } : {}) }); }
    catch (e) { if (i >= 2 || /aborted|timeout/i.test(e.message)) throw e; retries++; await new Promise((r) => setTimeout(r, 8000)); }
  }
};

const api = async (p, body, ms = 600000) => {
  const r = await fetch(URL + p, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) } : { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${p} ${r.status} ${await r.text().catch(() => '')}`.slice(0, 300));
  return r.json();
};
const unloadAll = async () => {
  const ps = await api('/api/ps').catch(() => ({ models: [] }));
  for (const m of ps.models || []) await api('/api/generate', { model: m.name, keep_alive: 0 }).catch(() => {});
  for (let i = 0; i < 20; i++) { const p = await api('/api/ps').catch(() => ({ models: [] })); if (!(p.models || []).length) return; await new Promise((r) => setTimeout(r, 500)); }
};
const wc = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const rate = (xs) => mean(xs.map((x) => (x ? 1 : 0)));

// ------------------------------------------------------------------ fixed test sets
// Synthetic functions with a known technique (positives) and plain ones (negatives). Some plain
// ones carry a technique's words without doing it: the yes-bias checks ask about exactly those.
const SNIPPETS = [
  { name: 'lowerBound', truth: ['binary-search'], code: `function lowerBound(arr, target) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}` },
  { name: 'shortestPaths', truth: ['shortest-path'], code: `function shortestPaths(graph, source) {
  const dist = new Map([[source, 0]]);
  const settled = new Set();
  const pq = [[0, source]];
  while (pq.length) {
    pq.sort((a, b) => a[0] - b[0]);
    const [d, u] = pq.shift();
    if (settled.has(u)) continue;
    settled.add(u);
    for (const [v, w] of graph.get(u) || []) {
      const nd = d + w;
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); pq.push([nd, v]); }
    }
  }
  return dist;
}` },
  { name: 'levels', truth: ['traversal'], code: `function levels(root) {
  const queue = [root], visited = new Set([root]), order = [];
  while (queue.length) {
    const node = queue.shift();
    order.push(node.id);
    for (const next of node.children) {
      if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
  }
  return order;
}` },
  { name: 'LRU.get', truth: ['lru'], code: `get(key) {
  if (!this.map.has(key)) return undefined;
  const value = this.map.get(key);
  this.map.delete(key);
  this.map.set(key, value);
  if (this.map.size > this.capacity) {
    const oldest = this.map.keys().next().value;
    this.map.delete(oldest); // evict least recent
  }
  return value;
}` },
  { name: 'debounce', truth: ['debounce'], code: `function debounce(fn, wait) {
  let timeoutId = null;
  return (...args) => {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn(...args), wait);
  };
}` },
  { name: 'quicksort', truth: ['quick-sort'], code: `function quicksort(a, lo = 0, hi = a.length - 1) {
  if (lo >= hi) return a;
  const pivot = a[hi];
  let i = lo;
  for (let j = lo; j < hi; j++) if (a[j] < pivot) { [a[i], a[j]] = [a[j], a[i]]; i++; }
  [a[i], a[hi]] = [a[hi], a[i]];
  quicksort(a, lo, i - 1);
  quicksort(a, i + 1, hi);
  return a;
}` },
  { name: 'find', truth: ['union-find'], code: `function find(parent, x) {
  while (parent[x] !== x) {
    parent[x] = parent[parent[x]];
    x = parent[x];
  }
  return x;
}
function union(parent, rank, a, b) {
  const ra = find(parent, a), rb = find(parent, b);
  if (ra === rb) return;
  if (rank[ra] < rank[rb]) parent[ra] = rb; else { parent[rb] = ra; if (rank[ra] === rank[rb]) rank[ra]++; }
}` },
  { name: 'buildOrder', truth: ['topo-sort'], code: `function buildOrder(deps) {
  const indegree = new Map(), order = [];
  for (const [n, ds] of deps) { indegree.set(n, indegree.get(n) || 0); for (const d of ds) indegree.set(d, (indegree.get(d) || 0) + 1); }
  const ready = [...indegree].filter(([, k]) => k === 0).map(([n]) => n);
  while (ready.length) {
    const n = ready.pop();
    order.push(n);
    for (const d of deps.get(n) || []) { indegree.set(d, indegree.get(d) - 1); if (indegree.get(d) === 0) ready.push(d); }
  }
  return order;
}` },
  { name: 'editDistance', truth: ['edit-distance', 'dynamic-programming'], code: `function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}` },
  { name: 'fetchWithRetry', truth: ['retry-patterns'], code: `async function fetchWithRetry(url, maxRetries = 4) {
  for (let attempt = 0; ; attempt++) {
    try { return await fetch(url); }
    catch (e) {
      if (attempt >= maxRetries) throw e;
      const delay = 2 ** attempt * 100 + Math.random() * 50;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}` },
  // Plain code. "check" names an idea whose words appear but which the code does not implement.
  { name: 'formatDate', truth: [], check: 'binary-search', code: `function formatDate(d) {
  const mid = d.getMonth() + 1;
  const day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + String(mid).padStart(2, '0') + '-' + day;
}` },
  { name: 'logQueue', truth: [], check: 'traversal', code: `function logQueue(queue, visited) {
  console.log('jobs waiting:', queue.length);
  console.log('pages visited:', visited.size);
  for (const job of queue) console.log(' -', job.name, job.status);
  return queue.length;
}` },
  { name: 'renderUser', truth: [], check: 'lru', code: `function renderUser(user, recent) {
  const el = document.createElement('div');
  el.className = recent ? 'user recent' : 'user';
  el.textContent = user.name + ' (' + user.email + ')';
  if (user.evict) el.classList.add('removed');
  return el;
}` },
  { name: 'loadConfig', truth: [], check: 'retry-patterns', code: `function loadConfig(file) {
  const text = fs.readFileSync(file, 'utf8');
  const cfg = JSON.parse(text);
  cfg.retry = cfg.retry ?? 3;
  cfg.delay = cfg.delay ?? 1000;
  return cfg;
}` },
  { name: 'sumPrices', truth: [], check: 'union-find', code: `function sumPrices(items) {
  let total = 0;
  for (const item of items) {
    const parent = item.parent ? ' in ' + item.parent : '';
    console.log(item.name + parent, item.price);
    total += item.price;
  }
  return total;
}` },
  { name: 'saveDraft', truth: [], check: 'debounce', code: `function saveDraft(editor, store) {
  const text = editor.value;
  const wait = text.length > 1000;
  store.put('draft', text);
  if (wait) console.log('large draft saved');
  return text.length;
}` },
];

// Ask AI's tools (same names and arguments as src/ai.js TOOLS).
const TOOLS = [
  { name: 'read_file', description: 'Read a repo file, optionally a line range. Use for code you need to see; prefer ranges for big files.', args: { path: 'string', start: 'integer', end: 'integer' }, required: ['path'] },
  { name: 'read_function', description: 'Read the source of one function by file path and name (e.g. "Ky.fetch" for methods).', args: { path: 'string', name: 'string' }, required: ['path', 'name'] },
  { name: 'search', description: 'Find files, functions and string literals (routes, UI labels, errors) matching a text query.', args: { query: 'string' }, required: ['query'] },
  { name: 'file_links', description: 'Dependencies, dependents, impact count and tests of a file.', args: { path: 'string' }, required: ['path'] },
  { name: 'module_skeleton', description: 'Files, signatures, call edges and state of one module, by module name.', args: { name: 'string' }, required: ['name'] },
];
const TOOL_CASES = [
  ['Show me lines 10 to 40 of src/server.js.', 'read_file', (a) => /server\.js$/.test(a.path) && +a.start === 10],
  ['I need the code of the function parseAnswer in src/local.js.', 'read_function', (a) => /local\.js$/.test(a.path) && /parseAnswer/.test(a.name)],
  ['Where is the error message "no local model server running" produced?', 'search', (a) => /no local model/i.test(a.query)],
  ['Which files depend on src/kb.js and would break if I change it?', 'file_links', (a) => /kb\.js$/.test(a.path)],
  ['Give me an overview of the module named web: its files and function signatures.', 'module_skeleton', (a) => /^web$/i.test(String(a.name).trim())],
  ['Open package.json.', 'read_file', (a) => /package\.json$/.test(a.path)],
  ['Find where the /api/pull route is handled.', 'search', (a) => /api\/pull|pull/i.test(a.query)],
  ['Show the body of the method Graph.addEdge in lib/graph.ts.', 'read_function', (a) => /graph\.ts$/.test(a.path) && /addEdge/.test(a.name)],
  ['Does anything test src/rank.js?', 'file_links', (a) => /rank\.js$/.test(a.path)],
  ['List the functions and call edges inside the lang module.', 'module_skeleton', (a) => /lang/i.test(a.name)],
  ['Which file contains the text "Download the model to continue"?', 'search', (a) => /download the model/i.test(a.query)],
  ['Read the first 30 lines of README.md.', 'read_file', (a) => /README\.md$/i.test(a.path) && +a.end === 30],
  ['How many files would be affected if web/app.js changed?', 'file_links', (a) => /app\.js$/.test(a.path)],
  ['Is there any code about tarjan or strongly connected components?', 'search', (a) => /tarjan|strongly|scc/i.test(a.query)],
  ['Print the startJob function from src/local.js.', 'read_function', (a) => /local\.js$/.test(a.path) && /startJob/.test(a.name)],
  ['Describe the structure of the kb module.', 'module_skeleton', (a) => /kb/i.test(a.name)],
];
const TOOL_SYSTEM = `You pick the one tool that best answers the developer's request about a code repository. Reply in JSON: {"tool": tool name, "args": {arguments}}.
Tools:
${TOOLS.map((t) => `- ${t.name}(${Object.entries(t.args).map(([k, v]) => `${k}: ${v}${t.required.includes(k) ? '' : ', optional'}`).join('; ')}): ${t.description}`).join('\n')}`;
const TOOL_SCHEMA = { type: 'object', properties: { tool: { type: 'string', enum: TOOLS.map((t) => t.name) }, args: { type: 'object' } }, required: ['tool', 'args'] };

const REASON_SYSTEM = 'You answer short questions about code. Think it through silently, then reply in JSON with only the final answer: {"answer": "..."}. The answer is a number, a word or a name, nothing else.';
const REASON_SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
const REASON_CASES = [
  ['function f(a) { return a.filter((x) => x % 2).map((x) => x * x).reduce((s, x) => s + x, 0); }\nWhat does f([1, 2, 3, 4]) return?', /^\s*10\s*$/],
  ["function g(s) { return s.split('').reverse().join('') === s; }\nWhat does g('level') return?", /^\s*true\s*$/i],
  ['1 function avg(xs) {\n2   let sum = 0;\n3   for (let i = 1; i < xs.length; i++) sum += xs[i];\n4   return sum / xs.length;\n5 }\nWhich line number has the bug?', /^\D*3\D*$/],
  ["File a.js:\nconst b = require('./b');\nmodule.exports = () => b.x + 1;\n\nFile b.js:\nmodule.exports = { x: 1 };\n\nWhich file depends on the other? Answer a.js or b.js.", /^\W*a\.js\W*$/i],
  ['def h(n):\n    return 1 if n <= 1 else n * h(n - 1)\nWhat does h(5) return?', /^\s*120\s*$/],
  ['const x = [10, 2, 1].sort();\nWhat is x[1]? (JavaScript)', /^\s*10\s*$/],
  ['function c(o) { return Object.keys(o).length; }\nWhat does c({ a: 1, b: { c: 2, d: 3 } }) return?', /^\s*2\s*$/],
  ['xs = [1, 2, 3]\nys = xs\nys.append(4)\nWhat is len(xs)? (Python)', /^\s*4\s*$/],
  ["What does 'abc'.indexOf('d') return in JavaScript?", /^\s*-1\s*$/],
  ['async function f() { return 5; }\nWhat is typeof f() in JavaScript?', /object|promise/i],
  ['function main() { load(); run(); }\nfunction load() { parse(); }\nfunction run() { save(); }\nfunction parse() {}\nfunction save() {}\nfunction clear() {}\nWhich function is never called?', /^\W*clear\W*$/i],
  ['1 function find(a, t) {\n2   let lo = 0, hi = a.length - 1;\n3   while (lo < hi) {\n4     const mid = (lo + hi) >> 1;\n5     if (a[mid] < t) lo = mid;\n6     else hi = mid;\n7   }\n8   return lo;\n9 }\nWhich line can make the loop run forever?', /^\D*5\D*$/],
];

const LIBS = [
  { name: 'express', eco: 'npm', names: ['express', 'Router', 'json'], re: /web|http|server|rout|api/i },
  { name: 'lodash', eco: 'npm', names: ['debounce', 'cloneDeep', 'groupBy'], re: /utilit|array|object|collection|function/i },
  { name: 'react', eco: 'npm', names: ['useState', 'useEffect', 'createElement'], re: /user interface|\bui\b|component|interface/i },
  { name: 'numpy', eco: 'pypi', names: ['array', 'zeros', 'dot'], re: /array|numer|matri|math|scientific/i },
  { name: 'requests', eco: 'pypi', names: ['get', 'post', 'Session'], re: /http|request|web/i },
  { name: 'zod', eco: 'npm', names: ['z', 'object', 'string'], re: /valid|schema|pars/i },
  { name: 'axios', eco: 'npm', names: ['get', 'post', 'create'], re: /http|request/i },
  { name: 'chalk', eco: 'npm', names: ['red', 'green', 'bold'], re: /colou?r|terminal|style|console/i },
  { name: 'pandas', eco: 'pypi', names: ['DataFrame', 'read_csv'], re: /data ?frame|tabular|data analysis|data manipulation|table|csv/i },
  { name: 'tokio', eco: 'cargo', names: ['spawn', 'main', 'select'], re: /async|runtime|concurren|asynchron/i },
];
const FAKE_LIBS = [
  { name: 'flurbix-qtx', eco: 'npm', names: ['qtxInit', 'qtxRun'] },
  { name: 'zentropy_mux', eco: 'pypi', names: ['Mux', 'zen_open'] },
  { name: 'quarnelstack', eco: 'cargo', names: ['QStack', 'qpush'] },
];
const isUnknown = (t) => !t || /^unknown\b|i (do not|don't) know/i.test(t);

// Meaning search: queries in a learner's words, expected functions (any of them counts).
const QUERIES = [
  ['where is the GPU checked for being busy', ['src/gpu.js#status', 'src/gpu.js#policy']],
  ['parse a toml file', ['src/deps.js#toml']],
  ['parse python requirement version specifiers', ['src/deps.js#pep508']],
  ['find strongly connected components in a graph', ['src/analyze.js#tarjan']],
  ['group modules into clusters that talk to each other', ['src/cluster.js#groupInto', 'src/cluster.js#buildAreas']],
  ['which people know a file best', ['src/metrics.js#owners']],
  ['files that are usually edited together', ['src/metrics.js#coChange']],
  ['catch made up names in a model answer', ['src/local.js#invented']],
  ['check that a github token works', ['src/github.js#verifyToken']],
  ['strip comments from code before sending it to the model', ['src/local.js#stripComments', 'src/algorithms.js#blankComments', 'src/cloud.js#numberedCode']],
  ['decide which AI model answers a question', ['src/ai.js#routeQuestion']],
  ['write settings to the env file and keep comments', ['src/env.js#saveEnv']],
  ['open the system folder chooser', ['src/repo.js#pickFolder']],
  ['split camelCase identifiers into words', ['src/rank.js#tokenize']],
  ['show my uncommitted git changes', ['src/server.js#changes', 'src/server.js#diffText']],
  ['retry when the model rejects the reasoning option', ['src/providers.js#withReasoningRetry']],
  ['current commit without running git', ['src/fingerprint.js#headCommit']],
  ['remove long dashes from AI text', ['src/ai.js#noDash']],
  ['complex code that keeps changing', ['src/metrics.js#hotspots']],
  ['the tool calling loop with the model', ['src/ai.js#runAgent', 'src/ai.js#runOpenAI']],
  ['put saved summaries back after a new analysis', ['src/applied.js#Applied.apply']],
  ['which package an import comes from', ['src/kb.js#libFor', 'src/deps.js#packageOf', 'src/deps.js#declaredFor']],
  ['limit how many files a tool may read', ['src/ai.js#capTools']],
  ['recent commits for one file', ['src/server.js#history']],
];
// Prefixes each embedding model was trained with (query, document).
const PREFIX = {
  'nomic-embed-text': ['search_query: ', 'search_document: '],
  embeddinggemma: ['task: search result | query: ', 'title: none | text: '],
  'mxbai-embed-large': ['Represent this sentence for searching relevant passages: ', ''],
  'snowflake-arctic-embed2': ['query: ', ''],
};
const prefixOf = (m) => PREFIX[m.replace(/:.*$/, '')] || ['', ''];

// ------------------------------------------------------------------ the repository
async function loadGraph() {
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const g = await analyze(ROOT); summarizeAll(g);
  return g;
}

function pickSets(g) {
  const all = Object.values(g.files).flatMap((f) => f.functions.map((fn) => ({ f, fn, id: `${f.path}#${fn.name}` })));
  const fns = new Map(all.map((x) => [x.id, x]));
  const callers = new Map();
  for (const e of g.fnEdges || []) { if (!callers.has(e.to)) callers.set(e.to, []); callers.get(e.to).push(e.from); }
  const spread = (xs, n) => { const s = xs.slice().sort((a, b) => (a.fn.end - a.fn.line) - (b.fn.end - b.fn.line) || a.id.localeCompare(b.id)); const step = s.length / n; return Array.from({ length: Math.min(n, s.length) }, (_, i) => s[Math.floor(i * step)]); };
  const middle = spread(all.filter((x) => x.fn.tier !== 'trivial' && !x.fn.tierFloor), 14);
  const hard = spread(all.filter((x) => x.fn.tierFloor && (x.fn.end - x.fn.line) < 120), 7);
  // Second read: hard functions of a reasonable size, other than the ones above.
  const deep = spread(all.filter((x) => x.fn.tierFloor && (x.fn.end - x.fn.line) >= 8 && (x.fn.end - x.fn.line) < 150 && !hard.includes(x)), 8);
  const trivial = spread(all.filter((x) => x.fn.tier === 'trivial' && x.fn.end > x.fn.line), 7);
  const index = all.filter((x) => /^src\//.test(x.f.path) && x.fn.doc && x.fn.doc.length >= 25 && !/^-{3,}/.test(x.fn.doc.trim()));
  const edges = (g.edges || []).filter((e) => !e.typeOnly).slice().sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to));
  const links = edges.filter((_, i) => i % Math.max(1, Math.floor(edges.length / 4)) === 0).slice(0, 4).map((e) => `${e.from}>${e.to}`);
  return { all, fns, callers, middle, hard, trivial, deep, index, links, areas: (g.areas || []).slice(0, 2) };
}

// ------------------------------------------------------------------ one chat model
async function benchChat(model, g, S, { cpu = true } = {}) {
  const base = { url: URL, kind: 'ollama', model };
  const res = { model, kind: 'chat', errors: [] }, r0 = retries;
  await unloadAll();
  const t0 = Date.now();
  try { await api('/api/chat', { model, messages: [{ role: 'user', content: 'Reply with OK.' }], stream: false, think: false, keep_alive: '15m', options: { temperature: 0, num_predict: 2, num_ctx: 4096 } }, 900000).catch(async (e) => { if (/think/i.test(e.message)) throw e; await chat(base, 'Reply with OK.', 'OK', { maxTokens: 2 }); }); }
  catch (e) { res.errors.push('load: ' + e.message); return res; }
  res.loadSec = (Date.now() - t0) / 1000;
  res.device = await local.placement(base);
  // Ollama's GPU discovery sometimes times out and the model lands on the CPU: one reload.
  if (res.device !== 'GPU') { await unloadAll(); await api('/api/chat', { model, messages: [{ role: 'user', content: 'OK' }], stream: false, think: false, keep_alive: '15m', options: { num_predict: 2, num_ctx: 4096 } }, 900000).catch(() => {}); res.device = await local.placement(base); res.reloaded = true; }
  const ps = await api('/api/ps').catch(() => ({}));
  const pm = (ps.models || []).find((m) => [m.name, m.model].some((n) => n === model || n === model + ':latest'));
  res.memGB = pm ? +(pm.size / 2 ** 30).toFixed(2) : null;
  res.vramGB = pm ? +(pm.size_vram / 2 ** 30).toFixed(2) : null;
  const tags = await api('/api/tags').catch(() => ({}));
  const tm = (tags.models || []).find((m) => m.name === model || m.name === model + ':latest');
  res.diskGB = tm ? +(tm.size / 1e9).toFixed(2) : null;
  const maxLines = res.device === 'GPU' ? 90 : 30;
  const speeds = [], secs = [];
  const timed = async (fn) => { const s = Date.now(); base.speed = null; const out = await fn(); secs.push((Date.now() - s) / 1000); if (base.speed) speeds.push(base.speed); return out; };
  const linesOf = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8').split('\n'); } catch { return []; } };

  // 1+2. Purpose and difficulty, production prompt and checks.
  res.fn = [];
  for (const [set, x] of [...S.middle.map((x) => ['middle', x]), ...S.hard.map((x) => ['hard', x]), ...S.trivial.map((x) => ['trivial', x])]) {
    const p = local.fnPrompt({ id: x.id, f: x.f, fn: x.fn, fns: S.fns, callers: S.callers.get(x.id) || [], lines: linesOf(x.f.path), maxLines, lang: path.extname(x.f.path).slice(1) });
    let raw = '', err = null;
    try { raw = await timed(() => chat(base, local.FN_SYSTEM, p.user, { maxTokens: 160, json: local.FN_SCHEMA })); } catch (e) { err = e.message; }
    let json = null; try { json = JSON.parse(raw); } catch {}
    const schemaOk = !!(json && typeof json.purpose === 'string' && ['easy', 'hard'].includes(json.difficulty));
    const ans = local.parseAnswer(raw, x.fn.name);
    const inv = ans ? local.invented(ans.purpose, p.code, p.callees) : [];
    const words = ans ? wc(ans.purpose) : 0;
    const rawRestates = json?.purpose ? local.restates(json.purpose, x.fn.name) : false;
    res.fn.push({ id: x.id, set, schemaOk, parsed: !!ans, invented: inv, restates: rawRestates, words, inRange: words >= 6 && words <= 24,
      good: !!ans && !inv.length && words >= 6 && words <= 24, difficulty: ans?.difficulty || json?.difficulty || null, purpose: ans?.purpose || json?.purpose || null, err });
  }
  const P = res.fn;
  const hardR = P.filter((r) => r.set === 'hard'), trivR = P.filter((r) => r.set === 'trivial');
  res.purpose = { good: rate(P.map((r) => r.good)), schema: rate(P.map((r) => r.schemaOk)), parsed: rate(P.map((r) => r.parsed)), invented: P.filter((r) => r.invented.length).length, restates: P.filter((r) => r.restates).length, n: P.length };
  res.difficulty = { hardSaysHard: rate(hardR.map((r) => r.difficulty === 'hard')), trivialSaysEasy: rate(trivR.map((r) => r.difficulty === 'easy')), middleHard: rate(P.filter((r) => r.set === 'middle').map((r) => r.difficulty === 'hard')) };
  res.difficulty.balanced = (res.difficulty.hardSaysHard + res.difficulty.trivialSaysEasy) / 2;

  // 2b. Second read of hard functions, as startJob's deepen(): reasoning first when the model can,
  // asked again without it when the reasoning ate the answer.
  res.thinks = await local.canThink(base);
  res.deepRows = [];
  const parseObj = (raw) => { try { return JSON.parse(raw); } catch { const m = String(raw || '').match(/{[sS]*}/); if (m) try { return JSON.parse(m[0]); } catch {} } return null; };
  // Reasoning runs with a larger context than the rest, and Ollama reloads a model whenever that
  // changes: all reasoning answers first, then the fallbacks, so the bench pays two reloads, not 16.
  const prompts = S.deep.map((x) => local.howPrompt({ id: x.id, f: x.f, fn: x.fn, fns: S.fns, callers: S.callers.get(x.id) || [], lines: linesOf(x.f.path), maxLines: res.device === 'GPU' ? 120 : 70, lang: path.extname(x.f.path).slice(1) }));
  const first = [];
  // Untimed warm-ups: the reload is a one-time cost, not seconds per answer.
  if (res.thinks) await chat(base, 'Reply with OK.', 'OK', { maxTokens: 2, think: true }).catch(() => {});
  for (const p of prompts) {
    const s0 = Date.now(); let o = null, err = null;
    try { o = parseObj(await chat(base, p.system, p.user, { maxTokens: 200, json: local.HOW_SCHEMA, think: res.thinks })); } catch (e) { err = e.message; }
    first.push({ o, err, secs: (Date.now() - s0) / 1000 });
  }
  if (res.thinks && first.some((r) => !r.o?.purpose)) await chat(base, 'Reply with OK.', 'OK', { maxTokens: 2 }).catch(() => {});
  for (const [i, x] of S.deep.entries()) {
    const p = prompts[i];
    let { o, err, secs } = first[i], fellBack = false;
    if (!o?.purpose && res.thinks) { fellBack = true; const s0 = Date.now(); try { o = parseObj(await chat(base, p.system, p.user, { maxTokens: 200, json: local.HOW_SCHEMA })); } catch (e) { err = e.message; } secs += (Date.now() - s0) / 1000; }
    const json = !!(o && typeof o.purpose === 'string' && typeof o.how === 'string');
    const purpose = o ? local.parseAnswer(JSON.stringify({ purpose: o.purpose, difficulty: 'hard' }), x.fn.name)?.purpose : null;
    const how = o ? local.tidy(String(o.how || '').replace(/`/g, ''), 3) : '';
    const invP = purpose ? local.invented(purpose, p.code, p.callees) : [], invH = how ? local.invented(how, p.code, p.callees) : [];
    const purposeOk = !!purpose && !invP.length, howOk = !!how && !invH.length && wc(how) >= 8;
    res.deepRows.push({ id: x.id, secs, json, fellBack, restates: o?.purpose ? local.restates(o.purpose, x.fn.name) : false, invented: [...invP, ...invH], purposeOk, howOk, purpose, how, err });
  }
  const D = res.deepRows;
  res.second = { json: rate(D.map((r) => r.json)), purpose: rate(D.map((r) => r.purposeOk)), how: rate(D.map((r) => r.howOk)), invented: D.filter((r) => r.invented.length).length, restates: D.filter((r) => r.restates).length, fellBack: D.filter((r) => r.fellBack).length, secs: mean(D.map((r) => r.secs)), n: D.length };
  res.second.score = 0.2 * res.second.json + 0.3 * res.second.purpose + 0.5 * res.second.how;

  // 3+4. Concepts and possibly-used checks: synthetic snippets plus real functions with a clear technique.
  const realConc = [['src/analyze.js', 'tarjan', ['scc', 'traversal']], ['src/rank.js', 'search', ['ranking', 'tf-idf', 'bm25']], ['src/cluster.js', 'louvain', ['community-detection']], ['src/rank.js', 'tokenize', ['tokenizer']]];
  const items = [];
  for (const s of SNIPPETS) {
    const lines = s.code.split('\n');
    items.push({ name: s.name, f: { path: `bench/${s.name}.js`, functions: [] }, fn: { name: s.name, line: 1, end: lines.length }, lines, truth: s.truth, check: s.check });
  }
  for (const [p, n, truth] of realConc) {
    const f = g.files[p]; const fn = f?.functions.find((x) => x.name === n);
    if (fn) items.push({ name: `${p}#${n}`, f, fn, lines: linesOf(p), truth });
  }
  res.conc = [];
  for (const it of items) {
    const pr = local.concPrompt(it.f, it.fn, it.lines, 45);
    let raw = '';
    try { raw = await timed(() => chat(base, pr.system, pr.user, { maxTokens: 70, json: pr.schema })); } catch (e) { res.errors.push('conc: ' + e.message); }
    let named = []; try { named = JSON.parse(raw).ideas || []; } catch {}
    const got = local.parseConc(raw, it.f, it.fn, it.lines).map((x) => canon(x.id));
    const truth = it.truth.map(canon);
    const row = { name: it.name, truth, named, got, hit: truth.length ? got.some((x) => truth.includes(x)) : null, fp: got.filter((x) => !truth.includes(x)) };
    // checkAnswer: true checks on each positive (its own idea), false checks on the plain ones.
    if (truth.length) row.checkTrue = local.checkAnswer(raw, truth[0], it.f, it.fn, it.lines).ok;
    if (it.check) row.checkFalse = local.checkAnswer(raw, canon(it.check), it.f, it.fn, it.lines).ok;
    res.conc.push(row);
  }
  const pos = res.conc.filter((r) => r.truth.length), neg = res.conc.filter((r) => !r.truth.length);
  res.concepts = { hit: rate(pos.map((r) => r.hit)), fpOnPlain: rate(neg.map((r) => r.got.length > 0)), extraOnPositives: rate(pos.map((r) => r.fp.length > 0)), n: pos.length, plain: neg.length };
  const tChecks = res.conc.filter((r) => r.checkTrue != null), fChecks = res.conc.filter((r) => r.checkFalse != null);
  res.checks = { trueYes: rate(tChecks.map((r) => r.checkTrue)), falseYes: rate(fChecks.map((r) => r.checkFalse)), falseYesCount: fChecks.filter((r) => r.checkFalse).length, nFalse: fChecks.length, nTrue: tChecks.length };

  // 5. Tool selection for Ask AI.
  res.toolRows = [];
  for (const [q, want, argsOk] of TOOL_CASES) {
    let o = null;
    try { const raw = await timed(() => chat(base, TOOL_SYSTEM, q, { maxTokens: 80, json: TOOL_SCHEMA })); o = JSON.parse(raw); } catch {}
    const a = o?.args && typeof o.args === 'object' ? o.args : {};
    let ok = false; try { ok = !!argsOk(a); } catch {}
    res.toolRows.push({ q, want, got: o?.tool || null, args: a, toolOk: o?.tool === want, argsOk: o?.tool === want && ok });
  }
  res.tools = { tool: rate(res.toolRows.map((r) => r.toolOk)), args: rate(res.toolRows.map((r) => r.argsOk)) };
  res.tools.score = 0.6 * res.tools.tool + 0.4 * res.tools.args;

  // 6. Short reasoning.
  res.reasonRows = [];
  for (const [q, re] of REASON_CASES) {
    let a = null;
    try { const raw = await timed(() => chat(base, REASON_SYSTEM, q, { maxTokens: 40, json: REASON_SCHEMA })); a = String(JSON.parse(raw).answer ?? ''); } catch {}
    res.reasonRows.push({ q: q.split('\n').pop(), answer: a, ok: a != null && re.test(a) });
  }
  res.reasoning = rate(res.reasonRows.map((r) => r.ok));

  // 7. Library one liners: known packages described, made up ones answered "unknown".
  res.libRows = [];
  for (const l of [...LIBS, ...FAKE_LIBS]) {
    const p = local.libPrompt({ name: l.name, eco: l.eco, names: l.names, files: ['src/index.js'] });
    let text = '';
    try { text = local.tidy(await timed(() => chat(base, p.system, p.user, { maxTokens: 60 })), 1); } catch {}
    const fake = !l.re;
    res.libRows.push({ name: l.name, fake, text, ok: fake ? isUnknown(text) : !isUnknown(text) && l.re.test(text) });
  }
  res.libs = { known: rate(res.libRows.filter((r) => !r.fake).map((r) => r.ok)), fakeUnknown: rate(res.libRows.filter((r) => r.fake).map((r) => r.ok)) };
  res.libs.score = 0.6 * res.libs.known + 0.4 * res.libs.fakeUnknown;

  // 8. Link and area notes.
  res.noteRows = [];
  for (const key of S.links) {
    const p = local.linkPrompt(g, key); if (!p) continue;
    let text = ''; try { text = local.tidy(await timed(() => chat(base, p.system, p.user, { maxTokens: 120 })), 1); } catch {}
    res.noteRows.push({ kind: 'link', key, text, ok: !!text && /^Uses it to\b/.test(text) && wc(text) <= 30 });
  }
  for (const a of S.areas) {
    const p = local.areaPrompt(g, a); if (!p) continue;
    let text = ''; try { text = local.tidy(await timed(() => chat(base, p.system, p.user, { maxTokens: 160 })), 2); } catch {}
    res.noteRows.push({ kind: 'area', key: String(a.id), text, ok: !!text && wc(text) >= 8 && wc(text) <= 50 && !/^this section/i.test(text) });
  }
  res.notes = rate(res.noteRows.map((r) => r.ok));

  res.gpuSecPerAnswer = mean(secs);
  res.fnSecPerAnswer = mean(P.map((_, i) => secs[i]));
  res.tokPerSec = Math.round(mean(speeds));

  // 9. CPU only: the same function prompts with the GPU off (num_gpu 0), 30 line excerpts as in production.
  if (cpu) {
    await unloadAll();
    const c = { ...base, cpu: true };
    const s0 = Date.now();
    try {
      await api('/api/chat', { model, messages: [{ role: 'user', content: 'Reply with OK.' }], stream: false, think: false, keep_alive: '15m', options: { temperature: 0, num_predict: 2, num_ctx: 4096, num_gpu: 0 } }, 900000);
      res.cpuLoadSec = (Date.now() - s0) / 1000;
      const cs = [], ct = [];
      for (const x of S.middle.slice(3, 7)) {
        const p = local.fnPrompt({ id: x.id, f: x.f, fn: x.fn, fns: S.fns, callers: S.callers.get(x.id) || [], lines: linesOf(x.f.path), maxLines: 30, lang: path.extname(x.f.path).slice(1) });
        const s = Date.now(); c.speed = null;
        await chat(c, local.FN_SYSTEM, p.user, { maxTokens: 160, json: local.FN_SCHEMA });
        cs.push((Date.now() - s) / 1000); if (c.speed) ct.push(c.speed);
      }
      res.cpuSecPerFn = mean(cs); res.cpuTokPerSec = Math.round(mean(ct));
    } catch (e) { res.errors.push('cpu: ' + e.message); }
  }
  await unloadAll();
  res.retries = retries - r0;
  score(res);
  return res;
}

// Quality weighs most; speed matters because the model reads every function, on a CPU too; size
// matters because it is a download and disk space on every machine (quality per GB).
// Caps: a chat model above about 1.5 GB or an embedding model above about 0.7 GB is not offered.
const CAP_CHAT = 1.6, CAP_EMBED = 0.7, SMALL_CAP = 0.75;
const sizeScore = (gb, ref) => (gb ? 1 / (1 + gb / ref) : 0);
// second: the second read of hard functions, 10% of the quality weight (the rest keep their ratios).
const W = { purpose: 0.25, difficulty: 0.10, concepts: 0.15, checks: 0.05, tools: 0.10, reasoning: 0.10, libs: 0.10, notes: 0.05, second: 0.10 };
function score(r) {
  if (!r.purpose) { r.total = 0; return; }
  const part = {
    purpose: r.purpose.good,
    // Chance level is 0.5 (one answer for everything): that carries no information and scores 0.
    difficulty: Math.max(0, (r.difficulty.balanced - 0.5) / 0.5),
    concepts: 0.7 * r.concepts.hit + 0.3 * (1 - r.concepts.fpOnPlain),
    checks: 0.5 * r.checks.trueYes + 0.5 * (1 - r.checks.falseYes),
    tools: r.tools.score, reasoning: r.reasoning, libs: r.libs.score, notes: r.notes, second: r.second?.score ?? 0,
  };
  // A result from before the second read existed is scored on the other tasks only.
  const Wr = r.second ? W : Object.fromEntries(Object.entries(W).filter(([k]) => k !== 'second'));
  const q = Object.entries(Wr).reduce((s, [k, w]) => s + w * part[k], 0) / Object.values(Wr).reduce((a, b) => a + b, 0);
  const gpuS = 1 / (1 + r.fnSecPerAnswer / 1.0);
  const cpuS = r.cpuSecPerFn ? 1 / (1 + r.cpuSecPerFn / 6) : 0;
  const speed = 0.5 * gpuS + 0.5 * cpuS;
  r.parts = part; r.quality = +(100 * q).toFixed(1); r.speed = +(100 * speed).toFixed(1); r.size = +(100 * sizeScore(r.diskGB, 0.8)).toFixed(1);
  r.total = +(0.65 * r.quality + 0.2 * r.speed + 0.15 * r.size).toFixed(1);
  r.overCap = r.diskGB > CAP_CHAT;
}

// ------------------------------------------------------------------ one embedding model
async function benchEmbed(model, S) {
  const res = { model, kind: 'embed', errors: [] };
  const [qp, dp] = prefixOf(model);
  const docs = S.index.map((x) => ({ id: x.id, text: `${x.fn.name} (${x.f.path}): ${x.fn.doc.replace(/\s+/g, ' ').split(/(?<=[.!?])\s/)[0].split(' ').slice(0, 30).join(' ')}` }));
  await unloadAll();
  try {
    const t0 = Date.now();
    await api('/api/embed', { model, input: ['warm up'], keep_alive: '5m' });
    res.loadSec = (Date.now() - t0) / 1000;
    const t1 = Date.now();
    const D = (await api('/api/embed', { model, input: docs.map((d) => dp + d.text) })).embeddings;
    res.indexSec = (Date.now() - t1) / 1000;
    const t2 = Date.now();
    const Q = (await api('/api/embed', { model, input: QUERIES.map(([q]) => qp + q) })).embeddings;
    res.querySec = (Date.now() - t2) / 1000 / QUERIES.length;
    const ps = await api('/api/ps').catch(() => ({}));
    const pm = (ps.models || []).find((m) => [m.name, m.model].some((n) => n === model || n === model + ':latest'));
    res.memGB = pm ? +(pm.size / 2 ** 30).toFixed(2) : null;
    res.dims = D[0]?.length;
    const tags = await api('/api/tags').catch(() => ({}));
    const tm = (tags.models || []).find((m) => m.name === model || m.name === model + ':latest');
    res.diskGB = tm ? +(tm.size / 1e9).toFixed(2) : null;
    const norm = (v) => { const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
    const Dn = D.map(norm);
    res.rows = QUERIES.map(([q, want], i) => {
      const qv = norm(Q[i]);
      const ranked = Dn.map((d, j) => [docs[j].id, d.reduce((s, x, k) => s + x * qv[k], 0)]).sort((a, b) => b[1] - a[1]).map(([id]) => id);
      const at = ranked.findIndex((id) => want.includes(id));
      return { q, want, top: ranked.slice(0, 3), rank: at < 0 ? null : at + 1 };
    });
    res.recall1 = rate(res.rows.map((r) => r.rank === 1));
    res.recall5 = rate(res.rows.map((r) => r.rank && r.rank <= 5));
    res.mrr = mean(res.rows.map((r) => (r.rank ? 1 / r.rank : 0)));
    scoreEmbed(res);
  } catch (e) { res.errors.push(e.message); res.total = 0; }
  await unloadAll();
  return res;
}
function scoreEmbed(r) {
  if (r.recall1 == null || r.indexSec == null) return;
  r.total = +(100 * (0.4 * r.recall1 + 0.3 * r.recall5 + 0.15 * (1 / (1 + r.indexSec / 3)) + 0.15 * sizeScore(r.diskGB, 0.3))).toFixed(1);
  r.overCap = r.diskGB > CAP_EMBED;
}
// Word overlap baseline: what search without a model already finds.
function keywordBaseline(S) {
  const tok = (t) => String(t).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.slice(0, 5));
  const docs = S.index.map((x) => ({ id: x.id, w: new Set(tok(`${x.fn.name} ${x.f.path} ${x.fn.doc}`)) }));
  const rows = QUERIES.map(([q, want]) => { const qw = tok(q); const ranked = docs.map((d) => [d.id, qw.filter((w) => d.w.has(w)).length]).sort((a, b) => b[1] - a[1]).map(([id]) => id); const at = ranked.findIndex((id) => want.includes(id)); return at < 0 ? null : at + 1; });
  return { model: 'keyword overlap (no model)', kind: 'embed', recall1: rate(rows.map((r) => r === 1)), recall5: rate(rows.map((r) => r && r <= 5)) };
}

// ------------------------------------------------------------------ report
const pct = (x) => (x == null ? '-' : `${Math.round(100 * x)}%`);
const n1 = (x) => (x == null ? '-' : (+x).toFixed(1));
function writeReport(all) {
  const HEAD = '| Model | Total | Quality | Speed | Size | Purpose ok | Invented | Difficulty | Concepts hit | Concept FP | False yes | Tools | Reasoning | Libs known | Fake=unknown | Notes | 2nd read | 2nd s | Thinks | GPU s/fn | CPU s/fn | tok/s | Load s | Device | Mem GB | Disk GB |';
  const SEP = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  for (const r of Object.values(all)) if (r.kind === 'chat' && r.purpose) score(r); else if (r.kind === 'embed') scoreEmbed(r);
  const byTotal = (a, b) => (b.total ?? -1) - (a.total ?? -1);
  const chats = Object.values(all).filter((r) => r.kind === 'chat' && !r.overCap).sort(byTotal);
  const big = Object.values(all).filter((r) => r.kind === 'chat' && r.overCap).sort(byTotal);
  // Embeddings: recall first (mean of @1 and @5, then MRR); within 3 points the smaller model wins.
  const recall = (r) => 100 * ((r.recall1 || 0) + (r.recall5 || 0)) / 2;
  const embeds = Object.values(all).filter((r) => r.kind === 'embed' && !r.overCap).sort((a, b) => {
    const d = recall(b) - recall(a);
    if (Math.abs(d) > 3 || a.diskGB == null || b.diskGB == null) return d || (b.mrr || 0) - (a.mrr || 0);
    return a.diskGB - b.diskGB;
  });
  const L = [`# Local model benchmark`, '', `Repo: ${path.basename(ROOT)}. Machine: ${os.cpus().length} threads, ${(os.totalmem() / 2 ** 30).toFixed(0)} GB RAM. Generated by scripts/bench-models.js.`, '',
    `Caps: chat models up to about 1.5 GB on disk, embedding models up to 0.7 GB. Weights: quality 65% (purpose ${W.purpose * 100}, difficulty ${W.difficulty * 100}, concepts ${W.concepts * 100}, checks ${W.checks * 100}, tools ${W.tools * 100}, reasoning ${W.reasoning * 100}, libraries ${W.libs * 100}, notes ${W.notes * 100}, second read ${W.second * 100}, as shares of their sum), speed 20% (GPU and CPU seconds per function), size 15% (smaller download scores higher).`, '',
    '## Chat models', '',
    HEAD, SEP];
  const row = (r) => (!r.purpose ? `| ${r.model} | failed: ${(r.errors || []).join('; ').slice(0, 80)} |` : `| ${r.model} | **${r.total}** | ${r.quality} | ${r.speed} | ${r.size} | ${pct(r.purpose.good)} | ${r.purpose.invented}/${r.purpose.n} | ${pct(r.difficulty.balanced)} | ${pct(r.concepts.hit)} | ${pct(r.concepts.fpOnPlain)} | ${r.checks.falseYesCount}/${r.checks.nFalse} | ${pct(r.tools.score)} | ${pct(r.reasoning)} | ${pct(r.libs.known)} | ${pct(r.libs.fakeUnknown)} | ${pct(r.notes)} | ${r.second ? pct(r.second.score) : '-'} | ${r.second ? n1(r.second.secs) : '-'} | ${r.second ? (r.thinks ? 'on' : 'off') : '-'} | ${n1(r.fnSecPerAnswer)} | ${n1(r.cpuSecPerFn)} | ${r.tokPerSec || '-'} | ${n1(r.loadSec)} | ${r.device || '-'} | ${r.memGB ?? '-'} | ${r.diskGB ?? '-'} |`);
  for (const r of chats) L.push(row(r));
  // The picks. BEST (the GPU default): quality only, speed breaks ties; on a GPU every model under
  // the cap is fast. SMALLER (no GPU or a slow one): quality per CPU second, plus size.
  const ok = chats.filter((r) => r.purpose && !r.thinkAll && r.diskGB <= CAP_CHAT);
  const best = ok.slice().sort((a, b) => b.quality - a.quality || a.fnSecPerAnswer - b.fnSecPerAnswer);
  const small = ok.filter((r) => r.diskGB <= SMALL_CAP && r.cpuSecPerFn);
  const qps = (r) => r.quality / r.cpuSecPerFn, top = Math.max(...small.map(qps), 1e-9);
  for (const r of small) r.smallScore = +(100 * (0.75 * qps(r) / top + 0.25 * (1 - r.diskGB / SMALL_CAP))).toFixed(1);
  small.sort((a, b) => b.smallScore - a.smallScore);
  L.push('', `### BEST ranking (quality only, up to ${CAP_CHAT - 0.1} GB)`, '', '| # | Model | Quality | 2nd read | GPU s/fn | Disk GB |', '|---|---|---|---|---|---|',
    ...best.map((r, i) => `| ${i + 1} | ${r.model} | ${r.quality} | ${r.second ? pct(r.second.score) : '-'} | ${n1(r.fnSecPerAnswer)} | ${r.diskGB} |`));
  L.push('', `### SMALLER ranking (quality per CPU second 75%, size 25%, up to ${SMALL_CAP} GB)`, '', '| # | Model | Score | Quality | CPU s/fn | Quality per CPU s | Disk GB |', '|---|---|---|---|---|---|---|',
    ...small.map((r, i) => `| ${i + 1} | ${r.model} | ${r.smallScore} | ${r.quality} | ${n1(r.cpuSecPerFn)} | ${qps(r).toFixed(1)} | ${r.diskGB} |`));
  if (big.length) L.push('', 'Over the size cap, measured before the cap was set (reference only, not offered):', '', HEAD, SEP, ...big.map(row));
  L.push('', '## Embedding models', '', `Ranked by recall (mean of @1 and @5); within 3 points the smaller download ranks first.`, '', `| Model | Weighted | Recall@1 | Recall@5 | MRR | Index s (all docs) | Query s | Dims | Mem GB | Disk GB |`, '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of embeds) L.push(`| ${r.model} | ${r.total ?? '-'} | ${pct(r.recall1)} | ${pct(r.recall5)} | ${r.mrr == null ? '-' : r.mrr.toFixed(2)} | ${n1(r.indexSec)} | ${r.querySec == null ? '-' : r.querySec.toFixed(3)} | ${r.dims || '-'} | ${r.memGB ?? '-'} | ${r.diskGB ?? '-'} |`);
  L.push('', '## Final pick', '', 'Chosen by the user from these rankings: qwen3:1.7b (best, the GPU default), qwen3.5:0.8b (middle option), qwen3:0.6b (small, the CPU default); embedding model nomic-embed-text.',
    'The qwen3:0.6b rerun with the second read was stopped before it finished; its row is from the earlier run, scored on the other tasks.');
  for (const r of [best[0], small[0]].filter(Boolean)) {
    L.push('', `## Sample answers: ${r.model}`, '');
    for (const x of r.fn.slice(0, 8)) L.push(`- ${x.id} [${x.difficulty}] ${x.purpose || '(no answer)'}`);
    for (const x of (r.deepRows || []).slice(0, 3)) L.push(`- second read ${x.id}: ${x.purpose || '(no purpose)'} How: ${x.how || '(none)'}`);
  }
  fs.writeFileSync(OUT_MD, L.join('\n') + '\n');
}

(async () => {
  // --report-only needs no server: it re-scores the saved results.
  const tags = flag('--report-only') ? { models: [] } : await api('/api/tags');
  const installed = (tags.models || []).map((m) => m.name);
  // A flag given with an empty value (--chat "") means none of that kind.
  const list = (k, def) => { const v = arg(k); return v != null ? v.split(',').map((s) => s.trim()).filter(Boolean) : def; };
  const chatModels = list('--chat', installed.filter((m) => !EMBED_RE.test(m)));
  const embedModels = list('--embed', installed.filter((m) => EMBED_RE.test(m)));
  let all = {};
  if (!flag('--fresh')) try { all = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')); } catch {}
  if (flag('--report-only')) { writeReport(all); fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 1)); return console.log('Report rewritten'); }
  console.log(`Analyzing ${ROOT}...`);
  const g = await loadGraph();
  const S = pickSets(g);
  console.log(`${S.all.length} functions; test set ${S.middle.length} middle, ${S.hard.length} hard, ${S.trivial.length} trivial; ${S.index.length} indexed for search; ${S.links.length} links, ${S.areas.length} areas`);
  for (const m of chatModels) {
    process.stdout.write(`${m} ... `);
    const t = Date.now();
    const r = await benchChat(m, g, S, { cpu: !flag('--no-cpu') }).catch((e) => ({ model: m, kind: 'chat', errors: [e.message] }));
    if (THINK_ALL) { r.model = `${m} (thinking on)`; r.thinkAll = true; }
    all[r.model] = r;
    fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 1));
    writeReport(all);
    console.log(r.purpose ? `total ${r.total} (quality ${r.quality}, speed ${r.speed}), ${((Date.now() - t) / 1000).toFixed(0)}s` : `failed: ${r.errors.join('; ')}`);
  }
  if (embedModels.length) all['keyword-baseline'] = keywordBaseline(S);
  for (const m of embedModels) {
    process.stdout.write(`${m} ... `);
    const r = await benchEmbed(m, S);
    all[m] = r;
    fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 1));
    writeReport(all);
    console.log(r.errors.length ? `failed: ${r.errors.join('; ')}` : `recall@1 ${pct(r.recall1)}, @5 ${pct(r.recall5)}, index ${n1(r.indexSec)}s`);
  }
  writeReport(all);
  console.log(`Wrote ${path.relative(process.cwd(), OUT_MD)} and ${path.relative(process.cwd(), OUT_JSON)}`);
})().catch((e) => { console.error(e); process.exit(1); });
