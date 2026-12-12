// Concepts a reader needs to follow a function, found from its code, with where to learn them.
// Detection uses facts from src/behavior.js (effects, features, loops) and the call graph, never
// names. Each concept has a plain one line explanation and stable links (official docs, MDN,
// javascript.info, cp-algorithms); a video search link is built for every one. Concepts the catalog
// does not cover are explained by the cloud model on request and remembered (src/server.js).

const yt = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
const L = (title, url) => ({ title, url });

const CATALOG = {
  // language features
  async: { name: 'async and await', area: 'Language', what: 'Code that waits for slow work (files, network) without blocking everything else.',
    js: [L('javascript.info: async/await', 'https://javascript.info/async-await'), L('MDN: async function', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function')],
    py: [L('Python docs: asyncio', 'https://docs.python.org/3/library/asyncio.html')] },
  promise: { name: 'Promises', area: 'Language', what: 'A value that arrives later; .then and await read it when it is ready.',
    js: [L('javascript.info: Promise basics', 'https://javascript.info/promise-basics'), L('MDN: Promise', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise')] },
  closure: { name: 'Closures', area: 'Language', what: 'A function defined inside another keeps access to the outer variables, even after the outer one returns.',
    js: [L('javascript.info: closures', 'https://javascript.info/closure'), L('MDN: Closures', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Closures')] },
  callback: { name: 'Callbacks', area: 'Language', what: 'A function handed to another function, which calls it at the right moment (for each item, on an event, when done).',
    js: [L('javascript.info: callbacks', 'https://javascript.info/callbacks'), L('MDN: Callback function', 'https://developer.mozilla.org/en-US/docs/Glossary/Callback_function')] },
  'array-methods': { name: 'map, filter, reduce', area: 'Language', what: 'Array methods that transform a list with a small function instead of a hand written loop.',
    js: [L('javascript.info: array methods', 'https://javascript.info/array-methods'), L('MDN: Array', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array')] },
  destructuring: { name: 'Destructuring', area: 'Language', what: 'Unpacking fields of an object or items of a list into variables in one line.',
    js: [L('javascript.info: destructuring', 'https://javascript.info/destructuring-assignment'), L('MDN: Destructuring', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Destructuring_assignment')] },
  spread: { name: 'Spread syntax', area: 'Language', what: '... copies the items of a list or the fields of an object into a new one.',
    js: [L('MDN: Spread syntax', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Spread_syntax'), L('javascript.info: rest and spread', 'https://javascript.info/rest-parameters-spread')] },
  'optional-chaining': { name: 'Optional chaining', area: 'Language', what: 'a?.b reads b only if a exists, instead of crashing on a missing value.',
    js: [L('javascript.info: optional chaining', 'https://javascript.info/optional-chaining'), L('MDN: Optional chaining', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Optional_chaining')] },
  regex: { name: 'Regular expressions', area: 'Language', what: 'Patterns that find or check text, like "a word followed by a number".',
    js: [L('javascript.info: regular expressions', 'https://javascript.info/regular-expressions'), L('regex101: try a pattern', 'https://regex101.com/')],
    py: [L('Python docs: re', 'https://docs.python.org/3/library/re.html'), L('regex101: try a pattern', 'https://regex101.com/')] },
  template: { name: 'Template literals', area: 'Language', what: 'Backtick strings that insert values with ${...}.',
    js: [L('MDN: Template literals', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Template_literals')] },
  class: { name: 'Classes', area: 'Language', what: 'A blueprint for objects that bundle data with the functions that work on it.',
    js: [L('javascript.info: classes', 'https://javascript.info/classes')], py: [L('Python tutorial: classes', 'https://docs.python.org/3/tutorial/classes.html')] },
  generator: { name: 'Generators', area: 'Language', what: 'A function that hands out values one at a time with yield, pausing in between.',
    js: [L('javascript.info: generators', 'https://javascript.info/generators')], py: [L('Python docs: generators', 'https://docs.python.org/3/howto/functional.html#generators')] },
  'try-catch': { name: 'Error handling', area: 'Language', what: 'try runs code that may fail; catch decides what happens when it does.',
    js: [L('javascript.info: try...catch', 'https://javascript.info/try-catch')], py: [L('Python tutorial: errors and exceptions', 'https://docs.python.org/3/tutorial/errors.html')] },
  'lookup-map': { name: 'Maps and Sets', area: 'Data structures', what: 'Collections for fast lookup by key (Map) and for unique values (Set).',
    js: [L('javascript.info: Map and Set', 'https://javascript.info/map-set')], py: [L('Python tutorial: dictionaries and sets', 'https://docs.python.org/3/tutorial/datastructures.html#dictionaries')] },
  json: { name: 'JSON', area: 'Data', what: 'A text format for data; parse turns text into objects, stringify turns objects into text.',
    js: [L('javascript.info: JSON', 'https://javascript.info/json')], py: [L('Python docs: json', 'https://docs.python.org/3/library/json.html')] },
  timers: { name: 'Timers and the event loop', area: 'Runtime', what: 'setTimeout and setInterval schedule work for later; the event loop runs it when the current work is done.',
    js: [L('javascript.info: event loop', 'https://javascript.info/event-loop'), L('Node.js: event loop and timers', 'https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick')] },
  abort: { name: 'Cancelling work', area: 'Runtime', what: 'An AbortController signal tells running work (requests, loops) to stop early.',
    js: [L('MDN: AbortController', 'https://developer.mozilla.org/en-US/docs/Web/API/AbortController')] },
  'comparator-sort': { name: 'Sorting with a compare function', area: 'Algorithms', what: 'sort((a, b) => ...) orders items by a rule you write: negative puts a first.',
    js: [L('MDN: Array.prototype.sort', 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/sort')] },
  // algorithms and patterns
  recursion: { name: 'Recursion', area: 'Algorithms', what: 'A function that solves a problem by calling itself on a smaller piece of it.',
    all: [L('javascript.info: recursion', 'https://javascript.info/recursion'), L('Wikipedia: Recursion (computer science)', 'https://en.wikipedia.org/wiki/Recursion_(computer_science)')] },
  traversal: { name: 'Graph traversal (BFS / DFS)', area: 'Algorithms', what: 'Visiting everything reachable from a start point, remembering what was already seen.',
    all: [L('cp-algorithms: breadth first search', 'https://cp-algorithms.com/graph/breadth-first-search.html'), L('cp-algorithms: depth first search', 'https://cp-algorithms.com/graph/depth-first-search.html')] },
  memoization: { name: 'Caching (memoization)', area: 'Patterns', what: 'Remembering a result the first time it is computed, so the next call returns it instantly.',
    all: [L('Wikipedia: Memoization', 'https://en.wikipedia.org/wiki/Memoization'), L('javascript.info: caching decorator', 'https://javascript.info/call-apply-decorators')] },
  // runtime and environment
  fs: { name: 'Reading and writing files', area: 'Runtime', what: 'Working with files on disk: read, write, list, check if they exist.',
    js: [L('Node.js docs: fs', 'https://nodejs.org/api/fs.html')], py: [L('Python tutorial: reading and writing files', 'https://docs.python.org/3/tutorial/inputoutput.html#reading-and-writing-files')] },
  network: { name: 'HTTP requests', area: 'Web', what: 'Asking another server for data over the network and reading its answer.',
    js: [L('javascript.info: fetch', 'https://javascript.info/fetch'), L('MDN: Using fetch', 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch')], all: [L('MDN: An overview of HTTP', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Overview')] },
  server: { name: 'HTTP servers', area: 'Web', what: 'A program that listens for requests and sends back responses.',
    js: [L('Node.js docs: http', 'https://nodejs.org/api/http.html')], all: [L('MDN: An overview of HTTP', 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Overview')] },
  process: { name: 'Running other programs', area: 'Runtime', what: 'Starting another program (like git) and reading what it prints.',
    js: [L('Node.js docs: child_process', 'https://nodejs.org/api/child_process.html')], py: [L('Python docs: subprocess', 'https://docs.python.org/3/library/subprocess.html')] },
  worker: { name: 'Worker threads', area: 'Runtime', what: 'Running heavy work on a separate thread so the main one stays responsive.',
    js: [L('Node.js docs: worker_threads', 'https://nodejs.org/api/worker_threads.html')] },
  env: { name: 'Environment variables', area: 'Runtime', what: 'Settings passed to a program from outside, like API keys or ports.',
    js: [L('Node.js: reading environment variables', 'https://nodejs.org/en/learn/command-line/how-to-read-environment-variables-from-nodejs')], py: [L('Python docs: os.environ', 'https://docs.python.org/3/library/os.html#os.environ')] },
  dom: { name: 'The DOM', area: 'Web', what: 'The page as a tree of elements that code can find, read and change.',
    js: [L('javascript.info: DOM tree', 'https://javascript.info/dom-nodes'), L('MDN: Introduction to the DOM', 'https://developer.mozilla.org/en-US/docs/Web/API/Document_Object_Model/Introduction')] },
  events: { name: 'Events and listeners', area: 'Web', what: 'Code that runs when something happens: a click, a message, data arriving.',
    js: [L('javascript.info: browser events', 'https://javascript.info/introduction-browser-events'), L('Node.js docs: events', 'https://nodejs.org/api/events.html')] },
  storage: { name: 'Browser storage', area: 'Web', what: 'localStorage keeps small values in the browser between visits.',
    js: [L('javascript.info: localStorage', 'https://javascript.info/localstorage')] },
  crypto: { name: 'Hashing', area: 'Security', what: 'Turning data into a short fingerprint; same input, same fingerprint.',
    js: [L('Node.js docs: crypto', 'https://nodejs.org/api/crypto.html')], all: [L('Wikipedia: Cryptographic hash function', 'https://en.wikipedia.org/wiki/Cryptographic_hash_function')] },
};

// Algorithms and patterns, with steps, cost, links and a checked video (src/algocatalog.js).
const { ALGOS, EXTRA, video } = require('./algocatalog');
Object.assign(CATALOG, ALGOS);
// Advanced practical concepts, and deeper notes (worked example, why it matters, pitfalls) for existing ones.
const { ADVANCED, DEEPER, PACKAGES, BEHIND_MAP } = require('./advanced');
Object.assign(CATALOG, ADVANCED);
for (const [id, x] of Object.entries(DEEPER)) if (CATALOG[id]) Object.assign(CATALOG[id], x);
for (const [id, x] of Object.entries(EXTRA)) Object.assign(CATALOG[id], { steps: x.steps, cost: x.cost, all: [...(CATALOG[id].all || []), ...(x.links || [])] });
// The large stored catalog (src/kb): every concept not written by hand above joins with its links;
// hand written lessons keep theirs and gain aliases for name lookups.
const kb = require('./kb');
// Two entries for one idea ("scc" and "tarjan-scc"): the later one becomes a pointer to the first,
// so hits, local checks and AI answers all land on one lesson.
const REDIRECT = { 'async-await': 'async', 'promises-async': 'promise', processes: 'process', 'fetch-api': 'network', 'sha-hash': 'crypto', 'web-workers': 'worker', 'async-runtime-js': 'async' };
const byNorm = new Map();
const noteNames = (id, names) => { for (const n of names) { const k = kb.norm(n).replace(/\b(algorithm|pattern|data structure|the)\b/g, '').replace(/\s+/g, ' ').trim(); if (k.length >= 3 && !byNorm.has(k)) byNorm.set(k, id); } };
for (const [id, c] of Object.entries(CATALOG)) noteNames(id, [c.name, c.name.replace(/\(.*?\)/g, ''), ...(c.name.match(/\(([^)]+)\)/)?.[1].split(/\s*\/\s*|,\s*/) || []), id.replace(/-/g, ' ')]);
for (const c of kb.CONCEPTS.values()) {
  if (CATALOG[c.id] || REDIRECT[c.id]) continue;
  const k = (n) => kb.norm(n).replace(/\b(algorithm|pattern|data structure|the)\b/g, '').replace(/\s+/g, ' ').trim();
  const same = [c.name, c.id.replace(/-/g, ' '), ...c.aliases.filter((a) => a.trim().includes(' '))].map(k).map((x) => byNorm.get(x)).find((x) => x && x !== c.id);
  if (same) REDIRECT[c.id] = same; else noteNames(c.id, [c.name, c.id.replace(/-/g, ' ')]);
}
const canon = (id) => REDIRECT[id] || id;
for (const c of kb.CONCEPTS.values()) {
  if (REDIRECT[c.id]) continue;
  if (CATALOG[c.id]) { CATALOG[c.id].aliases = c.aliases; if ((CATALOG[c.id].all || []).length + (CATALOG[c.id].js || []).length < 2) CATALOG[c.id].all = [...(CATALOG[c.id].all || []), ...c.links.slice(0, 2)]; continue; }
  CATALOG[c.id] = { name: c.name, area: c.area, what: c.what, all: c.links, aliases: c.aliases, kb: true };
}

const EFFECT_CONCEPT = { 'reads files': 'fs', 'writes files': 'fs', 'deletes files': 'fs', 'talks to the network': 'network', 'starts a server': 'server', 'runs other programs': 'process',
  'starts a worker': 'worker', 'reads settings from the environment': 'env', 'reads the page': 'dom', 'changes the page': 'dom', 'listens for events': 'events', 'schedules work for later': 'timers',
  'uses browser storage': 'storage', 'parses JSON': 'json', 'writes JSON': 'json', 'hashes or encrypts data': 'crypto' };
const PY = new Set(['python']), JSLIKE = (lang) => !lang || lang === 'javascript' || lang === 'typescript';

// Concept ids for one function. selfCall: the function is recursive.
function detect(fn, recursive = false) {
  const b = fn.behavior || {};
  const out = new Set();
  for (const e of b.effects || []) if (EFFECT_CONCEPT[e]) out.add(EFFECT_CONCEPT[e]);
  for (const f of b.features || []) if (CATALOG[f]) out.add(f);
  if (recursive) out.add('recursion');
  const f = b.features || [];
  if (f.includes('visited-set') && (f.includes('queue') || f.includes('stack') || recursive)) out.add('traversal');
  if ((b.features || []).includes('lookup-map') && (fn.usesState || []).length) out.add('memoization');
  if (fn.async) out.add('async');
  // Algorithms found from the shape of the code; the ones that only make sense with recursion
  // (backtracking, divide and conquer) count only when the function calls itself.
  for (const a of fn.algos || []) if (CATALOG[a.id] && (a.needs !== 'recursion' || recursive)) out.add(a.id);
  return [...out];
}

// Docs for a package a file imports.
function packageDoc(spec, lang) {
  const nodeCore = /^(node:)?(fs|path|http|https|child_process|crypto|worker_threads|os|url|events|stream|readline|zlib|util|net|assert|buffer)(\/|$)/;
  const m = spec.match(nodeCore);
  if (m) return { name: m[2], url: `https://nodejs.org/api/${m[2]}.html`, kind: 'Node.js built in' };
  if (lang === 'python') return { name: spec.split('.')[0], url: `https://pypi.org/project/${spec.split('.')[0]}/`, kind: 'Python package' };
  if (lang === 'go') return { name: spec, url: `https://pkg.go.dev/${spec}`, kind: 'Go package' };
  if (lang === 'rust') return { name: spec, url: `https://crates.io/crates/${spec}`, kind: 'Rust crate' };
  const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  return { name, url: `https://www.npmjs.com/package/${name}`, kind: 'npm package' };
}

// Links for one concept in one language, plus a video search.
function linksFor(id, lang) {
  const c = CATALOG[id];
  if (!c) return [];
  const own = PY.has(lang) ? c.py : JSLIKE(lang) ? c.js : null;
  const langName = PY.has(lang) ? 'Python' : JSLIKE(lang) ? 'JavaScript' : lang ? lang[0].toUpperCase() + lang.slice(1) : '';
  return [...(own || c.js || c.py || []), ...(c.all || []), L(video(id) ? 'More videos' : 'Videos', yt(`${c.name} ${c.steps ? 'visualized' : c.area === 'Algorithms' ? '' : langName} explained`.replace(/\s+/g, ' ').trim()))];
}

// Packages that bring a concept with them, by import name (npm, PyPI, Go and Rust paths).
const PKG_CONCEPT = new Map();
for (const [id, names] of Object.entries(PACKAGES)) for (const n of names) (PKG_CONCEPT.get(n) || PKG_CONCEPT.set(n, []).get(n)).push(id);
const pkgConcepts = (spec) => {
  const s = spec.replace(/^node:/, '');
  const name = s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.includes('.') && s.includes('/') ? s.split('/').slice(0, 3).join('/') : s.split(/[/.]/)[0];
  return [...(PKG_CONCEPT.get(s) || []), ...(name !== s ? PKG_CONCEPT.get(name) || [] : [])];
};

// Everything the browser needs to teach one concept.
function entry(id, lang) {
  const c = CATALOG[id];
  return { name: c.name, area: c.area, what: c.what, links: linksFor(id, lang), ...(c.steps ? { steps: c.steps, cost: c.cost } : {}),
    ...(c.example ? { example: c.example } : {}), ...(c.why ? { why: c.why } : {}), ...(c.pitfalls ? { pitfalls: c.pitfalls } : {}), ...(video(id) ? { video: video(id) } : {}) };
}

// Labels every function and file, and indexes which functions and files show each concept, and
// which libraries the code imports. Sources: 'code' (found from the code shape, an API call or an
// import), 'local' (confirmed by the local model), 'ai' (named by the cloud model when asked).
function conceptsAll(graph, recursiveIds = new Set()) {
  const index = {};
  const at = (c) => (index[c] ||= { count: 0, fns: [], files: new Set(), src: new Set() });
  const libs = {};
  for (const f of Object.values(graph.files)) {
    const fileSet = new Set();
    const hitsKb = (f.kb?.hits || []).map((h) => ({ ...h, id: canon(h.id) })).filter((h) => CATALOG[h.id]);
    for (const fn of f.functions) {
      const id = `${f.path}#${fn.name}`;
      fn.concepts = detect(fn, recursiveIds.has(id));
      // Where each algorithm shows in this function, so the learner sees it in place.
      const hits = (fn.algos || []).filter((a) => fn.concepts.includes(a.id));
      const conceptAt = Object.fromEntries(hits.map((a) => [a.id, { line: a.line, cue: a.cue }]));
      // Catalog API calls inside this function.
      for (const h of hitsKb) if (h.line >= fn.line && h.line <= (fn.end || fn.line) && !fn.concepts.includes(h.id)) { fn.concepts.push(h.id); conceptAt[h.id] = { line: h.line, cue: `calls ${h.cue}` }; }
      if (Object.keys(conceptAt).length) fn.conceptAt = conceptAt; else delete fn.conceptAt;
      for (const c of fn.concepts) {
        fileSet.add(c);
        const e = at(c);
        e.count++; e.files.add(f.path); e.src.add('code');
        if (e.fns.length < 40) e.fns.push(id);
      }
    }
    for (const h of hitsKb) if (!fileSet.has(h.id)) { fileSet.add(h.id); const e = at(h.id); e.files.add(f.path); e.src.add('code'); }
    const pk = new Map();
    for (const i of f.imports || []) {
      if (i.target || /^[./#]/.test(i.spec)) continue;
      const lib = kb.libFor(i.spec);
      const d = lib ? { name: lib.name, url: lib.docs || packageDoc(i.spec, f.lang).url, kind: lib.category, lib: lib.id } : packageDoc(i.spec, f.lang);
      pk.set(d.name, d);
      if (lib) { const L0 = (libs[lib.id] ||= { name: lib.name, eco: lib.eco, category: lib.category, what: lib.what, docs: lib.docs, concepts: [...new Set(lib.concepts.map(canon))].filter((c) => CATALOG[c]), files: new Set() }); L0.files.add(f.path); }
      // A file that imports a web framework, an ORM or a validator uses that idea even when no
      // single function shows it.
      for (const c of [...pkgConcepts(i.spec), ...kb.importConcepts(i.spec), ...(lib && !/^(node|python)$/.test(lib.eco) && !/standard library/i.test(lib.category) ? lib.concepts : [])].map(canon)) if (CATALOG[c]) { fileSet.add(c); const e = at(c); e.files.add(f.path); e.src.add('code'); }
    }
    if ((f.tests || []).length) { fileSet.add('unit-testing'); const e = at('unit-testing'); e.files.add(f.path); e.src.add('code'); }
    // Confirmed earlier by the local model (restored from an earlier session).
    for (const x of (f.llmConcepts || []).map((y) => ({ ...y, id: canon(y.id) }))) if (CATALOG[x.id]) { fileSet.add(x.id); const e = at(x.id); e.files.add(f.path); e.src.add('local'); }
    f.packages = [...pk.values()];
    f.concepts = [...fileSet];
  }
  // Libraries the catalog does not know: the ideas their own package keywords name exactly.
  const fileOf = (p) => graph.files[p];
  for (const l of graph.deps?.libs || []) if (!l.lib && !l.std && l.concepts?.length) for (const c of l.concepts.map(canon)) if (CATALOG[c]) {
    const e = at(c); e.src.add('code');
    for (const p of l.files) { const f = fileOf(p); if (!f) continue; e.files.add(p); if (!f.concepts.includes(c)) f.concepts.push(c); }
  }
  for (const x of (graph.aiConcepts || []).map((y) => ({ ...y, id: canon(y.id) }))) if (CATALOG[x.id]) { const e = at(x.id); e.src.add('ai'); for (const p of x.files || []) if (graph.files[p]) e.files.add(p); }
  // Only the catalog entries this repo uses travel to the browser, with links for its main language,
  // plus the ideas CodeArch itself uses to draw the map ("Behind this map" in Learn).
  const main = Object.entries(graph.languages || {}).sort((a, b) => b[1] - a[1])[0]?.[0];
  const rank = (v) => v.count || v.files.size / 100;
  graph.concepts = Object.fromEntries(Object.entries(index).sort((a, b) => rank(b[1]) - rank(a[1])).map(([id, v]) => [id, { ...entry(id, main), count: v.count, fns: v.fns, files: [...v.files].slice(0, 40), fileCount: v.files.size, src: [...v.src] }]));
  for (const id of BEHIND_MAP) {
    if (!CATALOG[id]) continue;
    if (graph.concepts[id]) graph.concepts[id].behind = true;
    else graph.concepts[id] = { ...entry(id, main), count: 0, fns: [], files: [], fileCount: 0, behind: true };
  }
  // Possibly used: ideas the catalog's words point at in several places but nothing confirmed yet.
  // The local model checks the lines behind each one; the person can read them too.
  const tally = new Map();
  for (const f of Object.values(graph.files)) for (const [id0, n] of f.kb?.cand || []) {
    const id = canon(id0); if (!CATALOG[id]) continue;
    const t = tally.get(id) || tally.set(id, { score: 0, files: [] }).get(id); t.score += n; t.files.push([f.path, n]);
  }
  graph.possible = [...tally].filter(([id, t]) => !graph.concepts[id] && t.score >= 3).sort((a, b) => b[1].score - a[1].score).slice(0, 24)
    .map(([id, t]) => ({ id, name: CATALOG[id].name, area: CATALOG[id].area, what: CATALOG[id].what, score: t.score, files: t.files.sort((a, b) => b[1] - a[1]).slice(0, 6).map(([p]) => p) }));
  graph.libraries = Object.fromEntries(Object.entries(libs).sort((a, b) => b[1].files.size - a[1].files.size).map(([id, l]) => [id, { ...l, files: [...l.files].slice(0, 40), fileCount: l.files.size }]));
  graph.mainLang = main;
  return graph.concepts;
}

// Concepts found after the analysis (local model per file, cloud scan): added to the index and
// returned as browser entries so the page can show them at once.
function addFound(graph, file, items, src) {
  const out = {};
  const main = graph.mainLang;
  for (const x0 of items || []) {
    const x = { ...x0, id: canon(x0.id) };
    if (!CATALOG[x.id]) continue;
    const f = graph.files[file || x.file];
    const c = (graph.concepts ||= {})[x.id] ||= { ...entry(x.id, main), count: 0, fns: [], files: [], fileCount: 0, src: [] };
    if (!c.src) c.src = [];
    if (!c.src.includes(src)) c.src.push(src);
    for (const p of f ? [f.path] : (x.files || []).filter((p) => graph.files[p])) {
      if (!c.files.includes(p)) { c.files.push(p); c.fileCount = (c.fileCount || 0) + 1; }
      const ff = graph.files[p]; if (ff && !ff.concepts?.includes(x.id)) (ff.concepts ||= []).push(x.id);
    }
    if (f && x.line) {
      const fn = f.functions.find((g) => x.line >= g.line && x.line <= (g.end || g.line));
      if (fn && !(fn.concepts || []).includes(x.id)) { (fn.concepts ||= []).push(x.id); (fn.conceptAt ||= {})[x.id] = { line: x.line, cue: x.why || 'the local model points here' }; const id = `${f.path}#${fn.name}`; if (!c.fns.includes(id)) { c.fns.push(id); c.count++; } }
    }
    out[x.id] = c;
  }
  return out;
}

// The whole offline lesson for one catalog entry (used when the AI names a concept the catalog knows).
function lesson(id, lang) {
  return CATALOG[id] ? { id, ...entry(id, lang) } : null;
}

module.exports = { lesson, CATALOG, canon, REDIRECT, detect, conceptsAll, addFound, entry, packageDoc, linksFor, yt };
