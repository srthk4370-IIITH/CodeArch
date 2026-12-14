// Local HTTP server: serves the read-only explorer UI and a small JSON/SSE API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const ai = require('./ai');
const rank = require('./rank');
const github = require('./github');
const { redact } = require('./redact');
const repo = require('./repo');
const providers = require('./providers');
const { saveEnv } = require('./env');
const local = require('./local');
const gpu = require('./gpu');
const zlib = require('zlib');
const { fingerprint } = require('./fingerprint');
const { Applied } = require('./applied');
const ollama = require('./ollama');
const store = require('./store');
const settings = require('./settings');

const WEB = path.join(__dirname, '..', 'web');
// Where a dependency lives: beside the code in a checkout, one folder up (hoisted by npm) when CodeArch itself is installed under node_modules.
function nmFile(rel) {
  for (let d = path.join(__dirname, '..'); d !== path.dirname(d); d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', rel);
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, '..', 'node_modules', rel);
}
const VENDOR = {
  'cytoscape.js': nmFile('cytoscape/dist/cytoscape.min.js'),
  'dagre.js': nmFile('dagre/dist/dagre.min.js'),
  'cytoscape-dagre.js': nmFile('cytoscape-dagre/dist/cytoscape-dagre.js'),
};
// Cytoscape keeps two frame loops running for as long as a graph exists, even while the map is hidden.
// Its frames go through window.cyRaf (web/cygate.js), which holds them while no graph is on screen.
const vendorCache = new Map();
function vendorBody(name, gz) {
  const key = name + (gz ? ':gz' : '');
  if (!vendorCache.has(key)) {
    let text = fs.readFileSync(VENDOR[name], 'utf8');
    if (name === 'cytoscape.js') text = text.split('if(c.requestAnimationFrame)return function(e){c.requestAnimationFrame(e)}').join('if(c.requestAnimationFrame)return function(e){(c.cyRaf||c.requestAnimationFrame)(e)}');
    vendorCache.set(key, gz ? zlib.gzipSync(text, { level: 6 }) : Buffer.from(text));
  }
  return vendorCache.get(key);
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// Files changed locally: uncommitted work plus commits on this branch since it split from the main branch.
function changes(root) {
  const G = require('./git'), git = (...a) => G.git(root, a);
  try {
    const prefix = git('rev-parse', '--show-prefix').trim();
    const files = new Set();
    for (const f of G.statusPaths(root)) files.add(f); // -z: names with spaces or non-ASCII letters arrive as they are
    let base = null;
    for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
      try { base = { ref, sha: git('merge-base', 'HEAD', ref).trim() }; break; } catch {}
    }
    if (base) for (const l of G.nameList(git('diff', '--name-only', '-z', '--no-ext-diff', base.sha, 'HEAD'))) files.add(l);
    const rel = [...files].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
    let branch = null;
    try { branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim(); } catch {} // no commits yet
    return { git: true, branch, base: base?.ref || null, files: rel };
  } catch { return { git: false, files: [] }; }
}

// Recent commits that touched one file: why it looks the way it does.
function history(root, file, n = 8) {
  try {
    const out = require('./git').git(root, ['log', '-n', String(n), '--follow', '--no-ext-diff', '--format=%h%x1f%an%x1f%ar%x1f%s', '--', file]);
    return out.split('\n').filter(Boolean).map((l) => { const [sha, who, when, subject] = l.split('\x1f'); return { sha, who, when, subject }; });
  } catch { return []; }
}

// The diff of local work (committed on this branch and not yet committed), capped for a prompt.
function diffText(root, max = 30000) {
  const git = (...a) => require('./git').git(root, a, { max: 32 * 1024 * 1024 });
  let base = null;
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) { try { base = git('merge-base', 'HEAD', ref).trim(); break; } catch {} }
  let text = '';
  try { if (base) text += git('diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3', base, 'HEAD', '--', '.', ':(exclude).codearch'); } catch {}
  try { text += git('diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3', 'HEAD', '--', '.', ':(exclude).codearch'); } catch {}
  return text.length > max ? text.slice(0, max) + `
... diff cut at ${max} characters` : text;
}

// Setup state for the wizard. Never includes key values.
const setupInfo = () => ({
  done: process.env.CODEARCH_SETUP_DONE === '1' || providers.hasKey('anthropic') || providers.hasKey('openai'),
  provider: providers.current(), model: providers.modelLabel(),
  localOnly: providers.localOnly(),
  has: { anthropic: providers.keyPresent('anthropic'), openai: providers.keyPresent('openai'), github: !!github.token() },
  local: { serving: ollama.state().serving || 'down', startedByUs: ollama.state().startedByUs, url: local.config().url, model: local.config().model, off: local.config().off, background: process.env.CODEARCH_LOCAL_BACKGROUND !== 'off', device: process.env.CODEARCH_LOCAL_DEVICE === 'cpu' ? 'cpu' : 'auto', gpuBusy: process.env.CODEARCH_GPU_BUSY || 'cpu', ladder: local.LADDER },
});


// What is stored: for the open repository the bytes saved with it (.codearch) and its rebuildable cache, plus the whole cache.
let storageRoot = null;
function storageView() {
  try {
    const all = store.cacheList(), total = all.reduce((a, x) => a + x.bytes, 0);
    const r = storageRoot ? store.sizes(storageRoot) : null;
    return { notices: store.notices(), repo: r ? { name: path.basename(storageRoot), saved: r.saved, cache: r.cache, dir: r.dir } : null, cacheTotal: total, projects: all.length, telemetry: require('./telemetry').bytes(), home: repo.HOME };
  } catch { return null; }
}

// The most tokens one explanation run or one session of answers may use: Settings, else CODEARCH_BUDGET, else 600,000.
const cloudBudget = () => Number(process.env.CODEARCH_BUDGET) || 600000;
// A numeric query parameter, kept within bounds (a missing or garbled value gives the default).
function numParam(url, name, def, lo, hi) {
  const raw = url.searchParams.get(name), n = Math.floor(Number(raw));
  return raw !== null && raw !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
}

// Settings as the browser sees them, plus where things are kept.
function settingsView() {
  const v = settings.view();
  const c = local.config();
  return { ...v, storage: storageView(), version: require('../package.json').version, home: repo.HOME, setupDone: setupInfo().done,
    local: { url: c.url, remote: settings.isRemoteUrl(c.url), model: c.model, off: c.off, background: process.env.CODEARCH_LOCAL_BACKGROUND !== 'off', sweep: process.env.CODEARCH_LOCAL_SWEEP === 'all' ? 'all' : 'top', device: process.env.CODEARCH_LOCAL_DEVICE === 'cpu' ? 'cpu' : 'auto', gpuBusy: process.env.CODEARCH_GPU_BUSY || 'cpu' },
    providers: Object.fromEntries(Object.entries(providers.PROVIDERS).map(([k, x]) => [k, x.name])), active: providers.current() };
}

// Installed models on the local server (Ollama tags, or an OpenAI compatible list), and the embedding model.
async function ollamaInfo() {
  const c = local.config();
  const out = { url: c.url, off: c.off, up: false, models: [], embed: { model: 'nomic-embed-text', installed: false, installCmd: 'ollama pull nomic-embed-text' }, installCmd: `ollama pull ${local.LADDER?.[0]?.id || 'qwen3:1.7b'}` };
  if (c.off) return out;
  const get = async (p) => { const r = await fetch(c.url + p, { signal: AbortSignal.timeout(2500) }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  let ids = [];
  try { ids = ((await get('/api/tags')).models || []).map((m) => m.name); out.up = true; }
  catch { try { ids = ((await get('/v1/models')).data || []).map((m) => m.id); out.up = true; } catch {} }
  const isEmbed = (id) => /embed|bge|minilm|e5-|gte-/i.test(id);
  out.models = ids.filter((id) => !isEmbed(id));
  const e = ids.find((id) => /^nomic-embed-text(:|$)/.test(id)) || ids.find(isEmbed);
  out.embed = { ...out.embed, installed: !!e, model: e || out.embed.model };
  out.engine = require('./engine').status(); // the built-in engine, used when Ollama is not there
  return out;
}

// Deletes what CodeArch saved about one repository (what: 'repo' both, 'cache', 'saved', 'answers').
// Returns { files, bytes } removed. The repository's own files are never touched.
function clearRepoData(root, what = 'repo') { return store.clear(root, what); }

function startServer({ root: initialRoot = null, port, suggest = null }) {
  require('./settings').apply();
  try { repo.prune(); } catch {} // drop test and agent folders in the temp directory that are gone
  const suggestion = suggest ? { target: String(suggest), name: path.basename(String(suggest).replace(/[\\/]+$/, '')) || String(suggest) } : null;
  // One repo at a time. Without one the UI shows the home screen; opening another replaces this state.
  let root = null, rootAbs = null, cacheDir = null, dataDir = null, knowledgeFile = null, graphFile = null, hasRemote = false, worker = null;
  let state = { phase: 'home', graph: null, error: null, knowledgeBuilding: false };
  let openId = 0; // only the latest open request may take effect

  // What the local and cloud passes wrote, for the app to pick up by sequence number. A bounded ring: the
  // newest UPD_KEEP are kept (the graph itself has everything), and a poll finds its place by binary search.
  const UPD_KEEP = 4000;
  const pushUpdate = (L, u) => { L.updates.push(u); if (L.updates.length > UPD_KEEP + 500) L.updates.splice(0, L.updates.length - UPD_KEEP); return u; };
  function updatesSince(L, since) {
    const a = L.updates;
    if (a.length > UPD_KEEP + 500) a.splice(0, a.length - UPD_KEEP); // pushed by other handlers
    let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].seq <= since) lo = m + 1; else hi = m; }
    return a.slice(lo);
  }

  // Local model pass: runs after analysis, one per repo; the UI picks up summaries as they land.
  async function startLocal(s) {
    s.local?.abort.abort();
    // pending: what the app asked for before the job exists (grace delay, Ollama start, model check); replayed into it.
    const L = s.local = { t0: Date.now(), status: 'checking', model: null, reason: null, error: null, done: 0, total: 0, seq: 0, updates: [], pending: [], abort: new AbortController() };
    const dir = root, cache = dataDir;
    ragFor(s).refreshAsync().catch(() => {}); // keyword search over the code is ready now, before any model
    setImmediate(() => precompute(s)); // and the first questions have their answers
    // Let the loading scene finish before Ollama loads the model: both compete for the same GPU and RAM, and a
    // model load in the first seconds stalls the browser. CODEARCH_LOCAL_DELAY_MS=0 starts at once.
    // Ollama (or CodeArch's own lean one, src/ollama.js) starts meanwhile: it can take 20 to 40 s to answer.
    const ensured = (() => { const c = local.config(); return ollama.ensure(c.url, { enabled: !c.off }).catch(() => null); })();
    { const ms = Number(process.env.CODEARCH_LOCAL_DELAY_MS ?? 6000); if (ms > 0) await new Promise((r) => setTimeout(r, ms)); if (s !== state || L !== s.local) return; }
    await ensured;
    const target = await local.detect();
    if (s !== state || L !== s.local) return;
    // Code vectors need only the embedding model, not the summary job: they start now (BM25 is already there).
    if (target.url && target.kind && target.models?.length) { s.embedTarget = target; startRag(s); }
    if (!target.ok) { L.status = 'off'; L.reason = target.reason; return; }
    if (target.kind === 'ollama') {
      await ollama.use(target.url, target.model);
      if (process.env.CODEARCH_LOCAL_DEVICE === 'cpu') target.cpu = true;
      else if ((await gpuGate(L, target)) === 'skip' || L !== s.local) return;
    }
    L.status = 'running'; L.model = target.model; if (target.note) L.note = target.note;
    // Nobody has had the app open for 3 minutes: the quiet pace pauses the background read (asked-for work still runs).
    L.seenAt ||= Date.now(); target.away = () => Date.now() - L.seenAt > 180000;
    // While it runs on the GPU, look again every minute: another program may have taken the GPU since.
    const watch = setInterval(async () => {
      if (L.status !== 'running' || target.cpu || L.gpuChoice === 'gpu' || target.device === 'CPU' || L.asking) return;
      let release; target.hold = new Promise((r) => { release = r; });
      try { if ((await gpuGate(L, target)) === 'skip') L.abort.abort(); } finally { target.hold = null; release(); }
    }, 60000);
    watch.unref?.();
    L.abort.signal.addEventListener('abort', () => clearInterval(watch), { once: true });
    // A queue: what the learner opens goes first; the background sweep runs only where it is cheap.
    L.target = target;
    // Functions the cloud will explain upfront skip the second local read (same size rule as ai.js).
    const cloudIds = () => {
      try {
        if (!require('./ai').available()) return null;
        const g = s.graph, n = Object.values(g.files).reduce((a, f) => a + f.functions.length, 0);
        const limit = Number(process.env.CODEARCH_UPFRONT) || Math.max(25, Math.round(n * 0.06));
        return require('./cloud').cloudCandidates(g, { limit });
      } catch { return null; }
    };
    L.job = local.startJob({ root: dir, graph: s.graph, cacheDir: cache, target, signal: L.abort.signal, cloudIds,
      onUpdate: (kind, id, v) => { const u = pushUpdate(L, { seq: ++L.seq, kind, id, ...(typeof v === 'string' ? { text: v } : v) }); s.applied?.record(s.graph, u); if (kind === 'fn' || kind === 'file') s.rag?.touch(); },
      onProgress: (d, n) => { L.done = d; L.total = n; L.device = target.device; L.speed = target.speed; L.model = target.model; L.background = target.background; } });
    // Changed code is read first, then what was asked for while the model was starting (in front of it).
    const ch = s.graph.changes;
    if (ch) L.job.focus([...ch.fns.changed, ...ch.fns.added].slice(0, 200));
    if (L.pending?.length) L.job.focus(L.pending);
    L.pending = null;
    if (target.kind === 'ollama' && !ollama.state().lean && ollama.state().serving === 'already') L.lean = 'Ollama was already running, so its model keeps past prompts in memory; CodeArch reloads it when that grows. Starting Ollama with LLAMA_ARG_CACHE_RAM=256, OLLAMA_FLASH_ATTENTION=1 and OLLAMA_KV_CACHE_TYPE=q8_0 avoids it (CodeArch does this when it starts Ollama itself).';
    const offQuit = ollama.onQuit(() => L.job?.save()); // closing the terminal still saves what was read
    try {
      await L.job.done;
      if (!L.abort.signal.aborted) { L.status = 'done'; ai.invalidate(s.graph); ragFor(s).touch(500); precompute(s); }
    } catch (e) { if (!L.abort.signal.aborted) { L.status = 'error'; L.error = String(e.message || e); } }
    finally { clearInterval(watch); offQuit(); }
  }

  // Search by meaning: one index per open repository, on the local server's embedding model.
  function meaningFor(s, target) {
    if (!s.meaning) s.meaning = new (require('./meaning').MeaningIndex)({ graph: s.graph, cacheDir: s.cacheDir || repo.cacheDirFor(root), target });
    return s.meaning;
  }

  // Code retrieval (BM25 plus embeddings when a model is installed), kept in the repository's data dir.
  function ragFor(s) {
    if (!s.rag) s.rag = new (require('./rag').RagIndex)({ graph: s.graph, root: s.rootAbs || rootAbs, dataDir: s.cacheDir || cacheDir, getTarget: () => (s.local?.target?.ok ? s.local.target : s.embedTarget || null) });
    return s.rag;
  }
  // Answers to the first questions everyone asks, written from the map (src/precomputed.js) into the answer cache.
  function precompute(s) {
    if (s !== state || !s.graph) return;
    try {
      const qc = new (require('./qcache').QCache)({ file: path.join(dataDir, 'answers.json'), graph: s.graph, root: rootAbs });
      require('./precomputed').precompute({ graph: s.graph, root: rootAbs, qcache: qc });
    } catch {}
  }
  // Starts the background vector pass once per repository (it waits while the local model has asked-for work).
  function startRag(s) {
    const r = ragFor(s);
    if (r.live) return;
    r.yieldWhile = () => (s.local?.target?.queued || 0) > 0 && (s.local.target.now?.size || 0) > 0;
    r.start((s.ragAbort = new AbortController()).signal).catch(() => {});
  }

  // A GPU without room for the model (other programs hold its memory): follow CODEARCH_GPU_BUSY, or ask
  // in the app and wait. Only memory counts: a GPU busy drawing (Chrome, WebGL) still runs a model that
  // fits, and moving the model to the CPU would put all of it in system memory instead.
  // Returns 'gpu' (go ahead), 'cpu' (run there instead) or 'skip' (local model off for now).
  async function gpuGate(L, target) {
    const pol = gpu.policy();
    if (pol === 'gpu' || L.gpuChoice === 'gpu') return 'gpu';
    const needMB = await local.vramNeedMB(target);
    const g = await gpu.status({ ownMB: await gpu.ollamaMB(target.url), needMB });
    if (!g || g.free >= needMB) return 'gpu';
    g.text = `${g.name}: ${(g.free / 1024).toFixed(1)} GB free, the model needs ${(needMB / 1024).toFixed(1)} GB (${(g.others / 1024).toFixed(1)} GB held by other programs)`;
    let choice = pol;
    if (choice === 'ask') {
      const prev = L.status;
      L.asking = true; L.status = 'gpu-busy'; L.gpu = g.text;
      choice = await new Promise((r) => { L.decide = r; L.abort.signal.addEventListener('abort', () => r('skip'), { once: true }); });
      L.asking = false; L.decide = null; L.gpu = null;
      if (L.status === 'gpu-busy') L.status = prev === 'checking' ? 'checking' : 'running';
    }
    L.gpuChoice = choice;
    if (choice === 'cpu') { target.cpu = true; target.device = 'CPU'; L.device = 'CPU'; L.note = 'GPU busy, running on the CPU'; }
    if (choice === 'skip') { L.status = 'off'; L.reason = 'GPU busy, local model skipped'; }
    return choice;
  }

  // Summaries written in earlier sessions go back onto the graph for unchanged functions.
  function restore(s, dir) {
    s.applied = new Applied(store.dirFor(dir), dir);
    try { s.restored = s.applied.apply(s.graph); } catch { s.restored = 0; }
    // What changed since the last visit (files, functions, libraries, commits).
    if (!('changes' in s.graph)) try { s.graph.changes = require('./visits').track(repo.cacheDirFor(dir), s.graph, dir); } catch { s.graph.changes = null; } // a fresh analysis comes with it from the worker
    // A concept scan the cloud model made earlier for this same code comes back for free.
    require('./cloud').scanConcepts({ graph: s.graph, cacheDir: store.dirFor(dir), onlyCached: true }).then((r) => { if (r) applyScan(s.graph, r); }).catch(() => {});
    require('./cloud').describeLibs({ graph: s.graph, cacheDir: store.dirFor(dir), onlyCached: true }).then((r) => { if (r) applyLibs(s.graph, r); }).catch(() => {});
    // Libraries the AI described in other repositories.
    try { const mem = JSON.parse(fs.readFileSync(path.join(repo.HOME, 'libraries.json'), 'utf8')); for (const l of s.graph.deps?.libs || []) if (!l.what && mem[l.id]?.what) l.ai = { what: mem[l.id].what }; } catch {}
  }
  // What the AI said about each library: its lines on the library, and the ideas it names join Lessons.
  function applyLibs(graph, r) {
    state.gver = (state.gver || 0) + 1;
    const { addFound } = require('./concepts');
    const entries = {};
    for (const [id, v] of Object.entries(r.libs || {})) {
      const l = (graph.deps?.libs || []).find((x) => x.id === id); if (!l) continue;
      l.ai = { what: v.what, usedFor: v.usedFor, names: v.names || {} };
      const files = l.files.filter((p) => graph.files[p]);
      if (files.length) Object.assign(entries, addFound(graph, null, (v.ids || []).map((c) => ({ id: c, files, why: `through ${l.name}` })), 'ai'));
      l.aiConcepts = v.ids || [];
    }
    return entries;
  }
  // Concepts the cloud scan named: catalog ones join the index with their files; new ones are
  // explained once and remembered across repositories (Lessons, "Found with AI").
  function applyScan(graph, r) {
    state.gver = (state.gver || 0) + 1;
    const { addFound } = require('./concepts');
    const known = r.concepts.filter((c) => c.id);
    graph.aiConcepts = known.map((c) => ({ id: c.id, files: c.files, why: c.why }));
    const entries = addFound(graph, null, known.map((c) => ({ id: c.id, files: c.files, why: c.why })), 'ai');
    for (const c of known) if (entries[c.id]) entries[c.id].aiWhy = c.why;
    const fresh = r.concepts.filter((c) => !c.id && c.what);
    if (fresh.length) {
      const memFile = path.join(repo.HOME, 'concepts.json');
      let mem = { byName: {}, byFn: {} };
      try { mem = JSON.parse(fs.readFileSync(memFile, 'utf8')); } catch {}
      for (const c of fresh) mem.byName[c.name] = { area: 'Found with AI', what: c.what, query: c.name, why: c.why, files: c.files, seen: (mem.byName[c.name]?.seen || 0) + 1 };
      try { fs.mkdirSync(path.dirname(memFile), { recursive: true }); fs.writeFileSync(memFile, JSON.stringify(mem)); } catch {}
    }
    return { entries, fresh };
  }

  // Analysis runs in a worker so the UI can load and show progress meanwhile.
  function loadRepo(dir) {
    worker?.terminate();
    state.rag?.close?.(); state.meaning?.close?.();
    state.local?.abort.abort(); state.ragAbort?.abort();
    root = dir; rootAbs = path.resolve(dir); storageRoot = rootAbs; cacheDir = repo.cacheDirFor(dir); dataDir = store.dirFor(dir);
    store.touch(dir); setTimeout(() => { try { require('./sums').expire(dataDir); } catch {} }, 8000).unref(); knowledgeFile = path.join(cacheDir, 'knowledge.md'); graphFile = path.join(cacheDir, 'graph.json');
    hasRemote = !!github.remoteOf(dir); // runs git: once, not on every status poll
    const s = state = { phase: 'starting', graph: null, error: null, knowledgeBuilding: false, rootAbs, cacheDir }; // what this repository's helpers use, whatever is open later
    const file = graphFile;
    // Unchanged repo and analyzer: serve the saved analysis at once, no parsing.
    let fp = null;
    try { fp = fingerprint(dir); } catch {}
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (fp && saved.fp === fp && saved.graph) { s.graph = saved.graph; restore(s, dir); s.phase = 'ready'; s.cached = true; startLocal(s); return; }
    } catch {}
    worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { root: dir, cacheFile: path.join(cacheDir, 'files.json'), graphFile: file, fp, cacheDir } });
    worker.on('message', (m) => {
      if (s !== state) return; // a repository opened since: its analysis is not wanted
      if (m.error) { s.error = m.error; s.phase = 'error'; return; }
      if (m.phase) { s.phase = m.phase; s.detail = m.detail || null; }
      if (m.graph) {
        s.graph = m.graph;
        if (!m.saved) try { fs.writeFileSync(file, JSON.stringify({ fp, graph: m.graph })); } catch {} // (the worker saved it: the saved graph holds analysis only)
        restore(s, dir);
        s.phase = 'ready';
        startLocal(s);
      }
    });
    worker.on('error', (e) => { if (s !== state) return; s.error = String(e.stack || e); s.phase = 'error'; });
  }
  // Clone or locate in the background; the UI follows along through /api/status.
  let cloneCtl = null;
  async function openRepo(target) {
    const id = ++openId;
    state.rag?.close?.(); state.meaning?.close?.();
    cloneCtl?.abort(); const ctl = cloneCtl = new AbortController(); // a clone still running for an earlier open is stopped
    worker?.terminate(); worker = null;
    state.local?.abort.abort(); state.ragAbort?.abort();
    root = null; rootAbs = null;
    const s = state = { phase: 'locating', graph: null, error: null, knowledgeBuilding: false };
    try {
      const opened = await repo.openTarget(target, (phase) => { s.phase = phase; }, ctl.signal);
      if (id !== openId) return;
      repo.remember({ root: opened.root, name: opened.name, url: opened.url || null });
      loadRepo(opened.root);
    } catch (e) {
      if (id === openId) state = { phase: 'home', graph: null, error: null, knowledgeBuilding: false, openError: String(e.message || e) };
    }
  }
  if (initialRoot) loadRepo(initialRoot);

  // Large answers (the graph is megabytes on big repos) are compressed: much faster to load.
  const staticGz = new Map(); // web file -> { etag, gzipped body }
  const gzipOk = (res) => /\bgzip\b/.test(res.req?.headers['accept-encoding'] || '');
  // What the browser does not use is left out of the graph it receives (search and AI keep it all
  // on the server): user facing strings, full behaviour facts (only the API names are shown).
  const SLIM = (k, v) => (k === '_ch' || k === 'strings' || k === 'strs' || k === 'usesLocalFns' || k === 'memberUses' || k === 'idCount' || k === 'algos' || k === 'kb' ? undefined
    : k === 'behavior' && v && typeof v === 'object' ? { apis: v.apis } : v);
  // Which opened repository a response belongs to (a new one for every repository opened). The page sends it back
  // as x-repo-id (web/app.js drops answers that differ); a request that sends it is checked too: a tab that shows an older repository than the server now holds is told so (409) instead of being misled.
  let sidN = 0;
  // The repository's own id (the same one the page's progress and notes use) rides on every answer as x-repo-id.
  const rid = () => (rootAbs ? { 'X-Repo-Id': repo.repoId(rootAbs) } : {});
  const sidOf = (s) => (s.sid ||= `${Date.now().toString(36)}${(++sidN).toString(36)}`);
  const json = (res, code, obj, replacer = null) => {
    if (obj && typeof obj === 'object') for (const k of ['error', 'openError']) if (typeof obj[k] === 'string') obj = { ...obj, [k]: redact(obj[k]) }; // a key never leaves in an error text
    const body = JSON.stringify(obj, replacer);
    if (body.length > 2048 && gzipOk(res)) { res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', ...rid() }); return res.end(zlib.gzipSync(body, { level: 6 })); }
    res.writeHead(code, { 'Content-Type': 'application/json', ...rid() }); res.end(body);
  };
  // Requests that do not belong to one repository: they never carry or need a sid.
  const SID_FREE = ['/api/status', '/api/open', '/api/editor', '/api/pick-folder'], SID_FREE_PREFIX = ['/api/setup', '/api/settings', '/api/recent', '/api/firstrun', '/api/diag', '/api/doctor'];
  const sidFree = (p) => SID_FREE.includes(p) || SID_FREE_PREFIX.some((x) => p.startsWith(x));
  // The map's graph is serialized and compressed once per version of it (not once per request) and kept; the
  // browser revalidates with If-None-Match and gets a 304. The lean form leaves out the heavy per function
  // fields (behavior, doc, tierWhy), which the page fetches per file from /api/file?path=...&detail=1.
  const LEAN_DROP = new Set(['behavior', 'doc', 'tierWhy']);
  const SLIM_LEAN = function (k, v) { return LEAN_DROP.has(k) && this && this.line !== undefined && this.params !== undefined ? undefined : SLIM(k, v); };
  function sendGraph(req, res, lean) {
    const s = state, sid = sidOf(s);
    const etag = `W/"${sid}-${s.gver || 0}-${s.local?.t0 || 0}.${s.local?.seq || 0}-${lean ? 'l' : 'f'}"`;
    const head = { 'Content-Type': 'application/json', ETag: etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding', ...rid(), ...(lean ? { 'X-Lean': '1' } : {}) };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
    if (rootAbs) s.graph.repoId = repo.repoId(rootAbs);
    const c = s.gcache && s.gcache.etag === etag ? s.gcache : (s.gcache = { etag, raw: Buffer.from(JSON.stringify(s.graph, lean ? SLIM_LEAN : SLIM)) });
    const ae = req.headers['accept-encoding'] || '';
    if (/\bbr\b/.test(ae)) { c.br ||= zlib.brotliCompressSync(c.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: c.raw.length } }); res.writeHead(200, { ...head, 'Content-Encoding': 'br' }); return res.end(c.br); }
    if (/\bgzip\b/.test(ae)) { c.gz ||= zlib.gzipSync(c.raw, { level: 6 }); res.writeHead(200, { ...head, 'Content-Encoding': 'gzip' }); return res.end(c.gz); }
    res.writeHead(200, head); res.end(c.raw);
  }
  // Requiring JSON on every POST blocks a cross-site <form>, which can only send urlencoded or plain text.
  const isJson = (req) => /^application\/json/.test(req.headers['content-type'] || '');
  // A request body is at most 1 MB: nothing this app sends is larger, and an endless one must not fill memory.
  const MAX_BODY = 1024 * 1024;
  const tooBig = () => Object.assign(new Error('That request is too large.'), { status: 413 });
  const body = (req) => new Promise((ok, fail) => {
    if (Number(req.headers['content-length']) > MAX_BODY) { req.resume(); return fail(tooBig()); }
    let s = '', n = 0, over = false;
    req.on('data', (d) => { n += d.length; if (n > MAX_BODY) { if (!over) { over = true; s = ''; fail(tooBig()); } return; } if (!over) s += d; });
    req.on('end', () => { if (over) return; try { ok(JSON.parse(s || '{}')); } catch { ok({}); } });
    req.on('error', () => ok({}));
  });
  const sse = (res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...rid() });
    return (event, data) => {
      if (event === 'error' || event === 'fail') data = typeof data === 'string' ? redact(data) : data && typeof data.error === 'string' ? { ...data, error: redact(data.error) } : data;
      return res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
  };
  const readKnowledge = () => { try { return fs.readFileSync(knowledgeFile, 'utf8'); } catch { return ''; } };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    // Only answer requests made to this local server from its own page.
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(host)) return json(res, 403, { error: 'forbidden' });
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'forbidden' });
    // This tab was showing another repository than the one the server holds now.
    { const hs = req.headers['x-repo-id']; if (hs && p.startsWith('/api/') && !sidFree(p) && rootAbs && String(hs) !== repo.repoId(rootAbs)) return json(res, 409, { error: 'This tab is showing another repo.', repoMismatch: true }); }
    if (req.method === 'POST' && Number(req.headers['content-length']) > MAX_BODY) { req.resume(); res.setHeader('Connection', 'close'); return json(res, 413, { error: 'That request is too large.' }); }
    if (req.method === 'POST') state.gver = (state.gver || 0) + 1; // anything a POST changes on the graph makes the saved graph body stale
    try {
      if (p === '/api/status') return json(res, 200, { phase: state.phase, repoId: rootAbs ? repo.repoId(rootAbs) : null, notices: store.notices(), detail: state.phase === 'ready' ? null : state.detail || null, repo: root, openError: state.openError || null, error: state.error, suggest: state.phase === 'home' ? suggestion : null, ai: ai.available(), provider: providers.PROVIDERS[providers.current()].name, model: providers.modelLabel(), knowledge: !!readKnowledge(), building: state.knowledgeBuilding, usage: { session: providers.usage.session, today: providers.usage.today || null }, cached: !!state.cached, github: hasRemote, githubAuth: !!github.token() });
      if (p === '/api/setup') return json(res, 200, setupInfo());
      if (p.startsWith('/api/setup/') && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const b = await body(req);
        if (p === '/api/setup/reload') {
          require('./env').loadEnv({ override: true }); settings.apply();
          providers.reset(); github.resetToken();
          return json(res, 200, { ok: true });
        }
        if (p === '/api/setup/verify') {
          const key = String(b.key || '').trim();
          if (b.kind === 'github') return json(res, 200, await github.verifyToken(key));
          if (!providers.PROVIDERS[b.kind]) return json(res, 400, { error: 'Unknown provider' });
          return json(res, 200, await providers.verify(b.kind, key));
        }
        if (p === '/api/setup/local') { const c = local.config(); await ollama.ensure(c.url, { enabled: !c.off }); return json(res, 200, { ...(await local.detect()), serving: ollama.state().serving, startedByUs: ollama.state().startedByUs }); }
        if (p === '/api/setup/save') {
          const u = { CODEARCH_SETUP_DONE: '1' };
          if (providers.PROVIDERS[b.provider]) u.CODEARCH_PROVIDER = b.provider;
          if (b.model) u.CODEARCH_MODEL = String(b.model).trim();
          if (b.anthropicKey) u.ANTHROPIC_API_KEY = String(b.anthropicKey).trim();
          if (b.openaiKey) u.OPENAI_API_KEY = String(b.openaiKey).trim();
          if (b.githubToken) u.GITHUB_TOKEN = String(b.githubToken).trim();
          if (b.clearGithub) u.GITHUB_TOKEN = '';
          // Local model: where it runs, which model (empty picks one), whether it reads everything on its own.
          const lc = b.local && typeof b.local === 'object' ? b.local : null;
          if (lc) {
            if ('url' in lc) u.CODEARCH_LOCAL_URL = String(lc.url || '').trim();
            if ('model' in lc) u.CODEARCH_LOCAL_MODEL = String(lc.model || '').trim();
            if ('off' in lc) u.CODEARCH_LOCAL = lc.off ? '0' : '';
            if ('background' in lc) u.CODEARCH_LOCAL_BACKGROUND = lc.background ? '' : 'off';
            if ('device' in lc) u.CODEARCH_LOCAL_DEVICE = lc.device === 'cpu' ? 'cpu' : '';
            if ('gpuBusy' in lc && ['cpu', 'ask', 'skip', 'gpu'].includes(lc.gpuBusy)) u.CODEARCH_GPU_BUSY = lc.gpuBusy;
          }
          try { saveEnv(u); } catch (e) { return json(res, 400, { error: e.message }); }
          providers.reset(); github.resetToken();
          // New local settings take effect now: the reading pass starts again with them.
          if (lc && state.graph) startLocal(state);
          return json(res, 200, setupInfo());
        }
        return json(res, 404, { error: 'not found' });
      }

      // Settings sheet: reachable with or without an open repository. Keys are only ever sent back masked.
      if (p === '/api/editor' && req.method === 'GET') return json(res, 200, { found: await require('./editor').detectAsync(), schemes: require('./editor').schemes(), platform: process.platform });
      if (p === '/api/doctor' && req.method === 'GET') return json(res, 200, await require('./doctor').run({ cloud: url.searchParams.get('cloud') !== '0' }));
      // Install Ollama (Windows): only after the person's click, which sends consent: true.
      if (p === '/api/firstrun/ollama-install' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const b = await body(req);
        if (b.consent !== true) return json(res, 400, { error: 'Consent is needed first.' });
        if (process.platform !== 'win32') return json(res, 400, { error: 'Install Ollama with the official command shown on the page.' });
        const send = sse(res), ac = new AbortController();
        res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        const r = await require('./ollamainstall').installWindows(send, ac.signal);
        send(r.ok ? 'done' : 'fail', r.ok ? r : { error: r.error });
        return res.end();
      }
      // The built-in engine (src/engine.js): llama.cpp's server and the models, downloaded only after the person's click
      // (consent: true), each file checked by sha256. Starts the local read when a repository is open and nothing runs.
      if (p === '/api/firstrun/engine-install' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const b = await body(req), E = require('./engine');
        if (b.consent !== true) return json(res, 400, { error: 'Consent is needed first.' });
        if (!E.supported()) return json(res, 400, { error: `The built-in engine is not available for ${process.platform} ${process.arch}. Install Ollama instead.` });
        const models = [].concat(b.models || []).filter((m) => typeof m === 'string' && E.MODELS[m]).slice(0, 3);
        const send = sse(res), ac = new AbortController();
        res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        try {
          const r = await E.install(models, (d) => send('progress', { step: d.step, model: d.item, pct: d.pct, done: d.done, total: d.total }), ac.signal);
          if (r.ok && state.graph && !['running', 'checking'].includes(state.local?.status)) startLocal(state);
          send('done', r);
        } catch (e) { send('fail', { error: String(e.message || e) }); }
        return res.end();
      }
      if (p === '/api/firstrun/pull' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const { models = [] } = await body(req), fr = require('./firstrun'), c = local.config();
        const send = sse(res), ac = new AbortController();
        res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        try {
          await ollama.ensure(c.url, { enabled: true }).catch(() => {});
          const up = await fetch(c.url + '/api/version', { signal: AbortSignal.timeout(3000) }).then((r) => r.ok).catch(() => false);
          if (!up) { send('fail', { error: 'Ollama is not running. Install it from ollama.com, start it, then try again.' }); return res.end(); }
          const r = await fr.pull(c.url, [].concat(models).filter((m) => typeof m === 'string').slice(0, 3), send, ac.signal);
          send('done', r);
        } catch (e) { send('fail', { error: String(e.message || e) }); }
        return res.end();
      }
      if (p === '/api/diag' && req.method === 'GET') {
        const since = numParam(url, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
        return json(res, 200, { ...require('./telemetry').summary({ since }), storage: storageView(), tokens: { session: providers.usage.session, today: providers.usage.today || null }, version: require('../package.json').version, local: { model: state.local?.model || null, status: state.local?.status || null, device: state.local?.device || null, speed: state.local?.speed || null } });
      }
      if (p === '/api/diag/clear' && req.method === 'POST') { if (!isJson(req)) return json(res, 415, { error: 'JSON only' }); require('./telemetry').clear(); return json(res, 200, { ok: true }); }
      if (p === '/api/settings' && req.method === 'GET') return json(res, 200, settingsView());
      if (p.startsWith('/api/settings/') && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const b = await body(req);
        if (p === '/api/settings/save') {
          const before = JSON.stringify(local.config()) + process.env.CODEARCH_LOCAL_BACKGROUND + process.env.CODEARCH_LOCAL_DEVICE;
          try { settings.update(b); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
          providers.reset(); github.resetToken(); ai.invalidate?.(state.graph);
          // New local choices take effect now: the reading pass starts again with them.
          if (state.graph && before !== JSON.stringify(local.config()) + process.env.CODEARCH_LOCAL_BACKGROUND + process.env.CODEARCH_LOCAL_DEVICE) startLocal(state);
          return json(res, 200, settingsView());
        }
        if (p === '/api/settings/test') {
          const prov = String(b.provider || '');
          if (!providers.PROVIDERS[prov]) return json(res, 400, { error: 'Unknown provider' });
          const key = String(b.key || '').trim();
          return json(res, 200, await providers.verify(prov, key || undefined));
        }
        if (p === '/api/settings/ollama') return json(res, 200, await ollamaInfo());
        if (p === '/api/settings/clear') {
          if (b.what === 'missing') { const n = repo.clearMissing(); return json(res, 200, { ok: true, removed: n, recent: repo.recentAll() }); }
          if (b.what === 'recent') { for (const r of repo.recentAll()) repo.forget(r.root); return json(res, 200, { ok: true, recent: repo.recent() }); }
          if (b.what === 'telemetry') { require('./telemetry').clear(); return json(res, 200, { ok: true, storage: storageView() }); }
          if (b.what === 'all-cache') { const r = store.clear(null, 'all-cache'); return json(res, 200, { ok: true, ...r, storage: storageView() }); }
          if (['cache', 'saved', 'answers'].includes(b.what)) {
            const target = path.resolve(String(b.root || rootAbs || ''));
            if (!repo.recent().some((r) => repo.sameRoot(r.root, target)) && !repo.sameRoot(target, rootAbs)) return json(res, 404, { error: 'Unknown repository' });
            const r = store.clear(target, b.what);
            if (repo.sameRoot(target, rootAbs) && b.what !== 'cache') { state.applied = null; if (state.graph) require('./sums').flush(dataDir); }
            return json(res, 200, { ok: true, ...r, storage: storageView() });
          }
          if (b.what === 'repo') {
            // Only a repository from the recent list (or the open one) can be cleared.
            const target = path.resolve(String(b.root || ''));
            if (!repo.recent().some((r) => repo.sameRoot(r.root, target)) && !repo.sameRoot(target, rootAbs)) return json(res, 404, { error: 'Unknown repository' });
            const r = clearRepoData(target, 'repo');
            return json(res, 200, { ok: true, freed: r.files, bytes: r.bytes, storage: storageView() });
          }
          return json(res, 400, { error: 'Nothing to clear' });
        }
        return json(res, 404, { error: 'not found' });
      }
      if (p === '/api/progress') {
        if (!root) return json(res, 503, { error: 'no repository open' });
        if (req.method === 'POST') {
          if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
          try { return json(res, 200, store.writeProgress(root, await body(req))); } catch (e) { return json(res, 400, { error: e.message }); }
        }
        return json(res, 200, store.readProgress(root));
      }
      if (p === '/api/recent') return json(res, 200, url.searchParams.get('all') ? repo.recentAll() : repo.recent());
      if (p === '/api/recent/remove' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        repo.removeId(String((await body(req)).id || ''));
        return json(res, 200, repo.recentAll());
      }
      if (p === '/api/recent/forget' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        repo.forget(String((await body(req)).root || ''));
        return json(res, 200, repo.recent());
      }
      if (p === '/api/pick-folder' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        return json(res, 200, { path: await repo.pickFolder() });
      }
      if (p === '/api/open' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const { target } = await body(req);
        if (!String(target || '').trim()) return json(res, 400, { error: 'Enter a GitHub URL or a folder path.' });
        // Already open and ready: nothing to redo.
        if (state.phase === 'ready' && rootAbs && repo.sameRoot(String(target), rootAbs)) return json(res, 202, { ok: true, same: true });
        openRepo(target);
        return json(res, 202, { ok: true });
      }
      if (p.startsWith('/api/') && !root) return json(res, 409, { error: 'no repository open' });
      if (p === '/api/editor/open' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        try { return json(res, 200, require('./editor').open(rootAbs, await body(req))); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      }
      if (p === '/api/change/refs') return json(res, 200, require('./change').refs(rootAbs));
      if (p === '/api/change' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!state.graph) return json(res, 503, { error: 'The analysis is not ready yet.' });
        try { return json(res, 200, await require('./change').compute(rootAbs, state.graph, await body(req))); } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
      }
      if (p === '/api/export' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!state.graph) return json(res, 503, { error: 'The analysis is not ready yet.' });
        const b = await body(req), ex = require('./export'), name = state.graph.root || path.basename(rootAbs), o = { name, llm: b.llm || {}, format: b.format };
        const text = { summaries: () => ex.summaries(state.graph, o), shapes: () => ex.shapes(state.graph, o), flows: () => ex.flows(state.graph, o), answers: () => ex.answers(b.chat, o), change: () => ex.change(b.change, o) }[b.kind];
        if (!text) return json(res, 400, { error: 'Unknown export.' });
        const json_ = b.kind === 'summaries' && b.format === 'json';
        return json(res, 200, { text: text(), name: ex.filename(name, { summaries: 'summaries', shapes: 'data-shapes', flows: 'idea-flows', answers: 'answers', change: 'change' }[b.kind], json_ ? 'json' : 'md'), mime: json_ ? 'application/json' : 'text/markdown' });
      }
      if (p === '/api/github') return json(res, 200, state.graph ? await github.info(root, state.graph) : { github: false });
      if (p === '/api/graph') return state.graph ? sendGraph(req, res, url.searchParams.get('lean') === '1') : json(res, 503, { phase: state.phase });
      if (p === '/api/file') {
        const abs = path.resolve(root, url.searchParams.get('path') || '');
        if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return json(res, 403, { error: 'outside repo' });
        let st;
        try { st = fs.statSync(abs); } catch { return json(res, 404, { error: 'file not found' }); }
        if (!st.isFile()) return json(res, 404, { error: 'not a file' });
        if (url.searchParams.get('detail') === '1') { // the heavy per function fields the lean graph leaves out
          const g = state.graph?.files[url.searchParams.get('path') || ''];
          return json(res, 200, { functions: (g?.functions || []).map((fn) => ({ behavior: fn.behavior ? SLIM('behavior', fn.behavior) : undefined, doc: fn.doc, tierWhy: fn.tierWhy })) });
        }
        if (st.size > 2_000_000) return json(res, 413, { error: 'file too large to display' });
        return json(res, 200, { text: fs.readFileSync(abs, 'utf8') });
      }
      if (p === '/api/local') {
        const L = state.local;
        if (!L) return json(res, 200, { status: state.graph ? 'checking' : 'waiting', updates: [] });
        const since = +url.searchParams.get('since') || 0;
        if (url.searchParams.get('away') !== '1') L.seenAt = Date.now(); // the app is open and showing
        // Memory: what is free, what the model holds, why it waits, and what the pill can offer.
        const T = L.target, gv = T?.gov?.view();
        const mem = gv ? { ...gv, small: local.LIGHT, smallInstalled: (T.models || []).some((m) => m.replace(/:latest$/, '') === local.LIGHT), usingSmall: String(T.model).replace(/:latest$/, '') === local.LIGHT, ctx: local.ctxOf(T), lean: ollama.state().lean ? true : L.lean || null } : null;
        return json(res, 200, { gpu: L.gpu || null, note: L.note || null, status: L.status, model: L.model, device: L.device || null, speed: L.speed || null, background: L.background ?? null, reason: L.reason, error: L.error, done: L.done, total: L.total, url: L.target?.url || local.config().url, engine: !!L.target?.engine, now: [...(T?.now || [])], queued: T?.queued || 0, paused: T?.paused || null, mem, seq: L.seq, updates: updatesSince(L, since) });
      }
      // The pill's answers to a pause: "Run anyway" (memory pauses off for this session) and "Use the smaller
      // model" (installed: switch now; not installed: { install } for /api/firstrun/pull, then ask again).
      if (p === '/api/local/action' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const { action } = await body(req), L = state.local;
        if (action === 'override') { require('./memory').session.override = true; L?.job?.poke(); return json(res, 200, { ok: true }); }
        if (action === 'small') {
          if (!L?.job || !L.target) return json(res, 409, { error: 'the local model is not running' });
          const t = await local.detect().catch(() => null);
          if (t?.models?.length) L.target.models = t.models;
          if (!(L.target.models || []).some((m) => m.replace(/:latest$/, '') === local.LIGHT)) return json(res, 200, { ok: false, install: local.LIGHT, size: local.LADDER.find((x) => x.id === local.LIGHT)?.size || null });
          await L.job.useModel(local.LIGHT);
          L.model = L.target.model; L.note = `Using ${local.LIGHT} to save memory`;
          return json(res, 200, { ok: true, model: L.target.model });
        }
        return json(res, 400, { error: 'action: override or small' });
      }
      if (p === '/api/local/device' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const { choice, remember } = await body(req);
        if (!['cpu', 'skip', 'gpu'].includes(choice)) return json(res, 400, { error: 'choice: cpu, skip or gpu' });
        if (remember) try { saveEnv({ CODEARCH_GPU_BUSY: choice }); } catch {}
        if (state.local?.decide) state.local.decide(choice);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/local/focus' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        const { ids } = await body(req), L = state.local, list = (Array.isArray(ids) ? ids : []).slice(0, 60).map(String);
        // Asked before the job exists (grace delay, model loading): kept and replayed when it starts.
        if (L?.job) L.job.focus(list);
        else if (L?.pending) L.pending = [...new Set([...L.pending, ...list])].slice(-300);
        return json(res, 202, { ok: true, queued: !L?.job });
      }
      if (p === '/api/local/start' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        if (state.local?.status === 'running') return json(res, 409, { error: 'already running' });
        startLocal(state);
        return json(res, 202, { ok: true });
      }
      if (p === '/api/meaning') {
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const q = (url.searchParams.get('q') || '').slice(0, 300).trim();
        if (!q) return json(res, 200, { results: [] });
        try {
          const target = state.local?.target || await local.detect();
          if (!target?.ok && !target?.url) return json(res, 200, { off: true, results: [] });
          const k = numParam(url, 'k', 8, 1, 50);
          const m = await ragFor(state).meaning(q, k).catch(() => null); // code vectors (src/rag.js), ready within seconds of opening
          if (m && !m.off) return json(res, 200, m);
          return json(res, 200, await meaningFor(state, target).search(q, k));
        } catch (e) { return json(res, 200, { off: true, error: String(e.message || e), results: [] }); }
      }
      if (p === '/api/changes/seen' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (state.graph) { require('./visits').markSeen(cacheDir); state.graph.changes = null; }
        return json(res, 200, { ok: true });
      }
      // What an AI button would cost before it is pressed: tokens, or nothing when a saved answer fits.
      if (p === '/api/estimate') {
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const kind = url.searchParams.get('kind'), cloud = require('./cloud');
        try {
          if (kind === 'fn') return json(res, 200, (await cloud.estimateOne({ root, graph: state.graph, cacheDir: dataDir, id: url.searchParams.get('id') || '' })) || { tokens: 0 });
          if (kind === 'libs') return json(res, 200, cloud.estimateLibs({ graph: state.graph, cacheDir: dataDir }));
        } catch (e) { return json(res, 200, { tokens: null }); }
        return json(res, 400, { error: 'unknown kind' });
      }
      if (p === '/api/explain-fn' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const { id } = await body(req);
        const s = state;
        const L = s.local || (s.local = { status: 'off', updates: [], seq: 0, abort: new AbortController() });
        const got = [];
        try {
          await ai.explainOne({ root, graph: s.graph, cacheDir: dataDir, knowledge: readKnowledge(), id: String(id || ''), onUpdate: (kind, fid, v) => { const u = pushUpdate(L, { seq: ++L.seq, kind, id: fid, ...v }); got.push(u); s.applied?.record(s.graph, u); } });
          ai.invalidate(s.graph);
          return json(res, 200, { updates: got });
        } catch (e) { return json(res, 500, { error: providers.friendlyError(e) }); }
      }
      if (p === '/api/concepts/explain' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const { id, known } = await body(req);
        try {
          const cloud = require('./cloud'), { lesson } = require('./concepts');
          const r = await cloud.explainConcepts({ root, graph: state.graph, id: String(id || ''), known: Array.isArray(known) ? known.slice(0, 30).map(String) : [], memoryFile: path.join(repo.HOME, 'concepts.json') });
          // Concepts the catalog knows come with their full offline lesson.
          const lang = state.graph.files[String(id).split('#')[0]]?.lang;
          r.concepts = r.concepts.map((c) => { const k = c.id || cloud.catalogId(c.name); return k ? { ...c, id: k, lesson: lesson(k, lang) } : c; });
          return json(res, 200, r);
        }
        catch (e) { return json(res, 500, { error: providers.friendlyError(e) }); }
      }
      if (p === '/api/concepts/apply' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const { id, concept } = await body(req);
        try { return json(res, 200, await require('./cloud').applyConcept({ root, graph: state.graph, id: String(id || ''), concept: String(concept || '').slice(0, 80), memoryFile: path.join(repo.HOME, 'concepts.json') })); }
        catch (e) { return json(res, 500, { error: providers.friendlyError(e) }); }
      }
      if (p === '/api/concepts/scan' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        try {
          const r = await require('./cloud').scanConcepts({ graph: state.graph, cacheDir: dataDir });
          const { entries, fresh } = applyScan(state.graph, r);
          return json(res, 200, { entries, fresh, cached: !!r.cached, model: r.model, count: r.concepts.length });
        } catch (e) { return json(res, 500, { error: providers.friendlyError(e) }); }
      }
      if (p === '/api/kb') return json(res, 200, require('./kb').stats());
      // The lines that made the catalog suggest an idea, so a person can judge it themselves.
      if (p === '/api/concepts/evidence') {
        const id = url.searchParams.get('id') || '';
        const pe = (state.graph?.possible || []).find((x) => x.id === id) || (state.graph?.concepts?.[id] ? { files: state.graph.concepts[id].files } : null);
        if (!pe) return json(res, 200, { files: [] });
        const kb = require('./kb');
        const out = [];
        for (const f of pe.files.slice(0, 4)) {
          let lines; try { lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n'); } catch { continue; }
          const keep = kb.evidenceLines(lines, [id], 9);
          if (keep.length) out.push({ file: f, lines: keep.map((i) => ({ n: i + 1, text: lines[i].slice(0, 200) })) });
        }
        return json(res, 200, { files: out });
      }
      if (p === '/api/deps/describe' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        try {
          const r = await require('./cloud').describeLibs({ graph: state.graph, cacheDir: dataDir, homeDir: repo.HOME });
          const entries = applyLibs(state.graph, r);
          return json(res, 200, { libs: Object.fromEntries((state.graph.deps?.libs || []).filter((l) => l.ai).map((l) => [l.id, { ai: l.ai, aiConcepts: l.aiConcepts || [] }])), entries, cached: !!r.cached, model: r.model });
        } catch (e) { return json(res, 500, { error: providers.friendlyError(e) }); }
      }
      if (p === '/api/concepts/learned') {
        try { return json(res, 200, JSON.parse(fs.readFileSync(path.join(repo.HOME, 'concepts.json'), 'utf8')).byName || {}); } catch { return json(res, 200, {}); }
      }
      if (p === '/api/changes') return json(res, 200, changes(root));
      if (p === '/api/history') { const f = url.searchParams.get('path') || ''; return json(res, 200, state.graph && (state.graph.files[f] || state.graph.tree?.includes(f)) ? { commits: history(root, f) } : { commits: [] }); }
      if (p === '/api/diff') return json(res, 200, { text: diffText(root) });
      if (p === '/api/search') {
        if (!state.graph) return json(res, 200, []);
        const q = url.searchParams.get('q') || '';
        try {
          const rg = require('./rag'), hits = await ragFor(state).search(q, { k: 40 });
          const rows = rg.filesFrom(state.graph, hits, q);
          if (rows.length) return json(res, 200, rows.slice(0, 40));
        } catch {}
        return json(res, 200, rank.search(state.graph, q));
      }
      if (p === '/api/knowledge' && req.method === 'GET') return json(res, 200, { text: readKnowledge() });
      if (p === '/api/knowledge' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!ai.available()) return json(res, 400, { error: 'Set up AI in Settings first.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        if (state.knowledgeBuilding) return json(res, 409, { error: 'already building' });
        const { force } = await body(req);
        const s = state;
        s.knowledgeBuilding = true;
        const send = sse(res), stop = new AbortController(); res.on('close', () => stop.abort()); // the page went away: stop spending
        try {
          const L = s.local || (s.local = { status: 'off', updates: [], seq: 0, abort: new AbortController() });
          await ai.buildKnowledge({ root, graph: state.graph, outFile: knowledgeFile, cacheDir, dataDir, signal: stop.signal, budgetTokens: cloudBudget(), force: !!force, includeEasy: L.status !== 'done',
            onSummary: (kind, id, v) => { const u = { seq: ++L.seq, kind, id, ...v }; L.updates.push(u); s.applied?.record(s.graph, u); }, onText: (t) => send('text', t), onTool: (n, i) => send('tool', { name: n, input: i }), onProgress: (p) => send('progress', p) });
          send('done', {});
        } catch (e) { send('error', providers.friendlyError(e)); }
        s.knowledgeBuilding = false;
        return res.end();
      }
      if (p === '/api/ask' && req.method === 'POST') {
        if (!isJson(req)) return json(res, 415, { error: 'JSON only' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const { question, focus, history = [], fresh = false } = await body(req);
        // The newcomer's first questions (how to run it, where it starts, config, tests, sections) were answered at
        // analysis time (src/precomputed.js): they need no model, not even a key, and show at once.
        if (!history.length && !fresh) {
          const canon = require('./precomputed').canon(question), t0 = Date.now();
          const pre = canon ? await new (require('./qcache').QCache)({ file: path.join(dataDir, 'answers.json'), graph: state.graph, root: rootAbs }).lookup(canon, null, null).catch(() => null) : null;
          if (pre && pre.entry.model === 'code map') {
            const send = sse(res);
            send('meta', { local: true, precomputed: true, tier: 'rules' });
            send('text', pre.entry.answer);
            send('done', {});
            require('./telemetry').record({ kind: 'ask', tier: 'rules', ms: Date.now() - t0, firstTokenMs: Date.now() - t0, cacheHit: true });
            return res.end();
          }
        }
        const cloudOk = ai.available();
        const lt = state.local?.target?.ok ? state.local.target : null; // the local model, when it is up
        if (!cloudOk && !lt) return json(res, 400, { error: 'Set up AI in Settings first.' });
        const send0 = sse(res), first = !history.length;
        // Measured (src/telemetry.js): which tier answered, how long, how soon the first words came.
        const tel = require('./telemetry'), T = tel.start({ kind: 'ask', tier: 'cloud' }), u0 = { ...providers.usage.session }, tm = { tier: 'cloud', ok: true };
        const send = (ev, d) => { if (ev === 'text') T.first(); if (ev === 'error') tm.ok = false; return send0(ev, d); };
        res.on('close', () => T.end({ ...tm, inTok: tm.tier === 'cloud' ? providers.usage.session.input - u0.input : undefined, outTok: tm.tier === 'cloud' ? providers.usage.session.output - u0.output : undefined, cachedTok: tm.tier === 'cloud' ? providers.usage.session.cached - u0.cached || undefined : undefined }));
        const rg = require('./rag'), { QCache, citedDeps } = require('./qcache');
        const rag = ragFor(state);
        const qc = new QCache({ file: path.join(dataDir, 'answers.json'), graph: state.graph, root: rootAbs });
        let qv; // the question's embedding, asked for once
        const embedQ = async () => (qv === undefined ? (qv = await rag.embedQuery(question)) : qv);
        // A question asked before about the same place (or a near copy of it) gets its saved answer, while the code it used is unchanged.
        if (first && !fresh) {
          const hit = await qc.lookup(question, focus, rag.semantic ? embedQ : null).catch(() => null);
          if (hit) {
            tm.tier = 'cache'; tm.cacheHit = true; tm.model = hit.entry.model;
            send('text', hit.entry.answer);
            send('meta', { cached: true, similar: hit.similar, saved: true, at: hit.entry.at, model: hit.entry.model, tier: 'cache' });
            send('done', {}); return res.end();
          }
        }
        // Exact questions about the code map (where defined, who calls) are answered here, free.
        const exact = first && !fresh ? require('./lookup').localAnswer(state.graph, question) : null;
        if (exact) { tm.tier = 'lookup'; send('text', exact); send('meta', { local: true, tier: 'rules' }); send('done', {}); return res.end(); }
        // The best code chunks for the question: used by the local model and as the cloud model's context.
        let hits = [];
        try { hits = await rag.search(String(question || ''), { k: 20, qvec: rag.semantic ? await embedQ() : null }); } catch {}
        const hitDeps = (n) => hits.slice(0, n).map((h) => ({ file: h.file, fn: h.fn || undefined }));
        const remember = async (answer, model, cites, deps) => {
          if (!first || String(answer).trim().length < 40) return;
          const embedding = rag.semantic ? await embedQ().catch(() => null) : null;
          const all = [...deps, ...(focus?.file ? [{ file: focus.file, fn: focus.fn || undefined }] : [])];
          qc.put({ question, focus, answer, model, cites, deps: all.slice(0, 30), embedding });
        };
        let route = ai.routeQuestion(question, focus, history, { local: !!lt });
        if (route === 'local') {
          // The local answer streams as it is written. Go deeper (cloud, same retrieved code) is offered once it is in.
          let r = null;
          if (hits.length && !fresh) {
            const stop = new AbortController(); res.on('close', () => stop.abort());
            send('meta', { tier: 'local', model: lt.model, route: 'local', local: false, byLocalModel: true, deeper: cloudOk });
            r = await rg.answerLocalStream({ index: rag, graph: state.graph, question, target: lt, hits, stream: local.chatStream, invented: local.invented, signal: stop.signal, onText: (t) => send('text', t) }).catch(() => null);
          }
          if (r && r.text) {
            tm.tier = 'local'; tm.model = lt.model;
            send('meta', { cites: r.cites, verified: r.verified, deeper: cloudOk });
            const places = r.cites.length ? '\n\n' + r.cites.map((c) => '- ' + String.fromCharCode(96) + c.file + ':' + c.line + String.fromCharCode(96)).join('\n') : '';
            if (places) send('text', places);
            if (r.verified) await remember(r.text + places, lt.model, r.cites, [...r.cites.map((c) => ({ file: c.file })), ...hitDeps(6)]);
            else send('text', '\n\n*Not fully checked against the code, so it is not saved.*');
            send('done', {}); return res.end();
          }
          // Not sure or not verified: the cloud model gets the same small context. Without one, say where to look.
          route = ai.routeQuestion(question, focus, history); tm.escalated = true; tm.tier = cloudOk ? 'cloud' : 'local';
          if (!cloudOk) {
            send('meta', { local: true });
            send('text', hits.length ? `The local model was not sure, so no answer is given. The code most likely involved:\n${hits.slice(0, 6).map((h) => `- \`${h.file}:${h.line}\`${h.fn ? ` ${h.fn}` : ''}`).join('\n')}` : 'Nothing in the code matched this question. Try other words, or set up a cloud model in Settings.');
            send('done', {}); return res.end();
          }
        }
        if (!cloudOk) { send('error', 'Set up AI in Settings first.'); return res.end(); }
        const model = route === 'fast' ? await providers.fastModel() : null;
        tm.model = model || providers.modelLabel();
        send('meta', { model: model || providers.modelLabel(), route, tier: 'cloud', deeper: false, byLocalModel: false });
        const focusText = focus ? `\n\n(The user is looking at ${focus.fn ? `function ${focus.fn} in ` : ''}\`${focus.file}\`.)` : '';
        // Earlier turns are clipped: a long chat should not resend whole answers every time.
        const past = history.slice(-10).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 2000) }));
        const lean = route === 'fast';
        const retrieved = hits.length ? { block: rg.contextBlock(rag, hits, lean ? 5000 : 12000) } : null;
        const messages = [...past, { role: 'user', content: ai.askContext(state.graph, question, focus, lean ? 6000 : 20000, lean, retrieved) + String(question || '') + focusText }];
        let text = '';
        const read = [];
        // The cloud budget (Settings) also bounds chat: tokens spent by answers in this session count against it.
        const cb = (state.chatBudget ||= { limit: 0, used: 0 }); cb.limit = cloudBudget();
        if (cb.used >= cb.limit) { send('error', `The AI budget for this session (${cb.limit.toLocaleString('en-US')} tokens) is used up. Raise it in Settings, or reopen the repository to start fresh.`); return res.end(); }
        const stop = new AbortController(); res.on('close', () => stop.abort()); // closing the tab or stopping the answer stops the model call
        try {
          await ai.runAgent({ root, graph: state.graph, signal: stop.signal, budget: cb, system: lean ? ai.askSystemLean(state.graph) : ai.askSystem(state.graph, readKnowledge(), root), messages, model,
            onText: (t) => { text += t; send('text', t); }, onTool: (n, i) => { if (i?.path) read.push({ file: String(i.path), fn: n === 'read_function' ? i.name : undefined }); send('tool', { name: n, input: i }); } });
          if (stop.signal.aborted) return res.end(); // half an answer is not kept
          await remember(text, model || providers.modelLabel(), [], [...citedDeps(state.graph, text), ...read.filter((d) => state.graph.files[d.file]), ...hitDeps(8)]);
          send('done', {});
        } catch (e) { if (!stop.signal.aborted) send('error', providers.friendlyError(e)); }
        return res.end();
      }
      if (p.startsWith('/vendor/') && VENDOR[p.slice(8)]) {
        // Vendored libraries never change between runs: let the browser keep them.
        if (gzipOk(res)) {
          res.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Cache-Control': 'max-age=86400' });
          return res.end(vendorBody(p.slice(8), true));
        }
        res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'max-age=86400' });
        return res.end(vendorBody(p.slice(8), false));
      }
      const file = path.join(WEB, p === '/' ? 'index.html' : path.normalize(p).replace(/^([\\/])+/, '') + (p.endsWith('/') ? 'index.html' : ''));
      if (file.startsWith(WEB + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const type = TYPES[path.extname(file)] || 'application/octet-stream';
        // The app's own files: checked on every load (no-cache) but answered 304 when unchanged, and compressed
        // once per version instead of on every request (a page load asks for about forty of them at once).
        const st = fs.statSync(file), etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' }); return res.end(); }
        if (/text|javascript|json|svg/.test(type) && gzipOk(res)) {
          let c = staticGz.get(file);
          if (!c || c.etag !== etag) { c = { etag, body: zlib.gzipSync(fs.readFileSync(file), { level: 6 }) }; staticGz.set(file, c); }
          res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Cache-Control': 'no-cache', ETag: etag });
          return res.end(c.body);
        }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return fs.createReadStream(file).on('error', () => res.end()).pipe(res);
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) json(res, e.status === 413 ? 413 : 500, { error: redact(e.message || e) });
      else res.end();
    }
  });
  return new Promise((ok, fail) => {
    server.on('error', fail);
    // Slow or stalled senders are cut off; responses (answers stream for minutes) have no time limit.
    server.headersTimeout = 20000; server.requestTimeout = 60000; server.keepAliveTimeout = 5000;
    server.on('close', () => { cloneCtl?.abort(); store.flushAll(); state.local?.abort.abort(); state.ragAbort?.abort(); worker?.terminate(); worker = null; ollama.shutdown(); require('./engine').stop(); }); // nothing keeps running (or keeps the process alive) after close
    ollama.install();
    store.gc({ current: initialRoot }); // low priority, async: caches of projects unused for 30 days go
    server.listen(port, '127.0.0.1', () => { require('./editor').detectAsync(); return ok({ server, url: `http://127.0.0.1:${server.address().port}` }); });
  });
}

module.exports = { startServer, numParam };
