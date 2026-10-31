// Local HTTP server: serves the read-only explorer UI and a small JSON/SSE API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const ai = require('./ai');
const rank = require('./rank');
const github = require('./github');
const repo = require('./repo');

const WEB = path.join(__dirname, '..', 'web');
const NM = path.join(__dirname, '..', 'node_modules');
const VENDOR = {
  'cytoscape.js': path.join(NM, 'cytoscape/dist/cytoscape.min.js'),
  'dagre.js': path.join(NM, 'dagre/dist/dagre.min.js'),
  'cytoscape-dagre.js': path.join(NM, 'cytoscape-dagre/dist/cytoscape-dagre.js'),
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// Files changed locally: uncommitted work plus commits on this branch since it split from the main branch.
function changes(root) {
  const git = (...a) => require('child_process').execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const prefix = git('rev-parse', '--show-prefix').trim();
    const files = new Set();
    for (const l of git('status', '--porcelain', '-uall').split('\n')) if (l.trim()) files.add(l.slice(3).trim().replace(/^"|"$/g, '').split(' -> ').pop());
    let base = null;
    for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
      try { base = { ref, sha: git('merge-base', 'HEAD', ref).trim() }; break; } catch {}
    }
    if (base) for (const l of git('diff', '--name-only', base.sha, 'HEAD').split('\n')) if (l) files.add(l);
    const rel = [...files].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
    let branch = null;
    try { branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim(); } catch {} // no commits yet
    return { git: true, branch, base: base?.ref || null, files: rel };
  } catch { return { git: false, files: [] }; }
}

function startServer({ root: initialRoot = null, port }) {
  // One repo at a time. Without one the UI shows the home screen; opening another replaces this state.
  let root = null, rootAbs = null, cacheDir = null, knowledgeFile = null, graphFile = null, hasRemote = false, worker = null;
  let state = { phase: 'home', graph: null, error: null, knowledgeBuilding: false };
  let openId = 0; // only the latest open request may take effect

  // Analysis runs in a worker so the UI can load and show progress meanwhile.
  function loadRepo(dir) {
    worker?.terminate();
    root = dir; rootAbs = path.resolve(dir); cacheDir = repo.cacheDirFor(dir);
    knowledgeFile = path.join(cacheDir, 'knowledge.md'); graphFile = path.join(cacheDir, 'graph.json');
    hasRemote = !!github.remoteOf(dir); // runs git: once, not on every status poll
    const s = state = { phase: 'starting', graph: null, error: null, knowledgeBuilding: false };
    const file = graphFile;
    worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { root: dir } });
    worker.on('message', (m) => {
      if (m.phase) s.phase = m.phase;
      if (m.graph) {
        s.graph = m.graph;
        s.phase = 'ready';
        try { fs.writeFileSync(file, JSON.stringify(m.graph)); } catch {}
      }
    });
    worker.on('error', (e) => { s.error = String(e.stack || e); s.phase = 'error'; });
  }
  // Clone or locate in the background; the UI follows along through /api/status.
  async function openRepo(target) {
    const id = ++openId;
    worker?.terminate(); worker = null;
    root = null; rootAbs = null;
    const s = state = { phase: 'locating', graph: null, error: null, knowledgeBuilding: false };
    try {
      const opened = await repo.openTarget(target, (phase) => { s.phase = phase; });
      if (id !== openId) return;
      repo.remember({ root: opened.root, name: opened.name, url: opened.url || null });
      loadRepo(opened.root);
    } catch (e) {
      if (id === openId) state = { phase: 'home', graph: null, error: null, knowledgeBuilding: false, openError: String(e.message || e) };
    }
  }
  if (initialRoot) loadRepo(initialRoot);

  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => { s += d; }); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ok({}); } }); });
  const sse = (res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const readKnowledge = () => { try { return fs.readFileSync(knowledgeFile, 'utf8'); } catch { return ''; } };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    // Only answer requests made to this local server from its own page.
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(host)) return json(res, 403, { error: 'forbidden' });
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'forbidden' });
    try {
      if (p === '/api/status') return json(res, 200, { phase: state.phase, repo: root, openError: state.openError || null, error: state.error, ai: ai.available(), model: ai.MODEL, knowledge: !!readKnowledge(), building: state.knowledgeBuilding, github: hasRemote, githubAuth: !!github.token() });
      if (p === '/api/recent') return json(res, 200, repo.recent());
      if (p === '/api/open' && req.method === 'POST') {
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON only' });
        const { target } = await body(req);
        if (!String(target || '').trim()) return json(res, 400, { error: 'Enter a GitHub URL or a folder path.' });
        openRepo(target);
        return json(res, 202, { ok: true });
      }
      if (p.startsWith('/api/') && !root) return json(res, 409, { error: 'no repository open' });
      if (p === '/api/github') return json(res, 200, state.graph ? await github.info(root, state.graph) : { github: false });
      if (p === '/api/graph') return state.graph ? json(res, 200, state.graph) : json(res, 503, { phase: state.phase });
      if (p === '/api/file') {
        const abs = path.resolve(root, url.searchParams.get('path') || '');
        if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return json(res, 403, { error: 'outside repo' });
        const st = fs.statSync(abs);
        if (st.size > 2_000_000) return json(res, 413, { error: 'file too large to display' });
        return json(res, 200, { text: fs.readFileSync(abs, 'utf8') });
      }
      if (p === '/api/changes') return json(res, 200, changes(root));
      if (p === '/api/search') return json(res, 200, state.graph ? rank.search(state.graph, url.searchParams.get('q') || '') : []);
      if (p === '/api/knowledge' && req.method === 'GET') return json(res, 200, { text: readKnowledge() });
      if (p === '/api/knowledge' && req.method === 'POST') {
        if (!ai.available()) return json(res, 400, { error: 'Set ANTHROPIC_API_KEY to enable AI.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        if (state.knowledgeBuilding) return json(res, 409, { error: 'already building' });
        const s = state;
        s.knowledgeBuilding = true;
        const send = sse(res);
        try {
          await ai.buildKnowledge({ root, graph: state.graph, outFile: knowledgeFile, cacheDir, onText: (t) => send('text', t), onTool: (n, i) => send('tool', { name: n, input: i }), onProgress: (p) => send('progress', p) });
          send('done', {});
        } catch (e) { send('error', String(e.message || e)); }
        s.knowledgeBuilding = false;
        return res.end();
      }
      if (p === '/api/ask' && req.method === 'POST') {
        if (!ai.available()) return json(res, 400, { error: 'Set ANTHROPIC_API_KEY to enable AI.' });
        if (!state.graph) return json(res, 503, { error: 'analysis not ready' });
        const { question, focus, history = [] } = await body(req);
        const send = sse(res);
        const focusText = focus ? `\n\n(The user is looking at ${focus.fn ? `function ${focus.fn} in ` : ''}\`${focus.file}\`.)` : '';
        const messages = [...history.slice(-10), { role: 'user', content: String(question || '') + focusText }];
        try {
          await ai.runAgent({ root, graph: state.graph, system: ai.askSystem(state.graph, readKnowledge(), root), messages,
            onText: (t) => send('text', t), onTool: (n, i) => send('tool', { name: n, input: i }) });
          send('done', {});
        } catch (e) { send('error', String(e.message || e)); }
        return res.end();
      }
      if (p.startsWith('/vendor/') && VENDOR[p.slice(8)]) {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        return fs.createReadStream(VENDOR[p.slice(8)]).on('error', () => res.end()).pipe(res);
      }
      const file = path.join(WEB, p === '/' ? 'index.html' : path.normalize(p).replace(/^([\\/])+/, ''));
      if (file.startsWith(WEB + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
        return fs.createReadStream(file).on('error', () => res.end()).pipe(res);
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
      else res.end();
    }
  });
  return new Promise((ok, fail) => {
    server.on('error', fail);
    server.listen(port, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

module.exports = { startServer };
