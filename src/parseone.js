// Parsing one file and everything read from it alone (complexity, algorithms, catalog concepts, style).
// Shared by the main thread and the parse workers, so both give the same record. Large first runs
// spread files over several threads (parseMany); small ones stay on one.
const path = require('path');
const os = require('os');
const { parseFile } = require('./parse');
const { langOf, parseFileTS } = require('./lang/treesitter');

async function parseOne(p, src) {
  let rec;
  try { const lang = langOf(p); rec = { path: p, ...(lang ? await parseFileTS(p, src, lang) : parseFile(p, src)) }; }
  catch (e) { return { path: p, error: String(e.message), imports: [], reexports: [], exports: {}, state: {}, functions: [], strings: [], loc: 0 }; }
  const ext = path.extname(p).slice(1);
  require('./metrics').addComplexity({ [p]: rec }, new Map([[p, src]]));
  require('./algorithms').annotate(rec, src, ext);
  require('./kb').annotate(rec, src);
  require('./style').annotate(rec, src, ext);
  return rec;
}

// items: [{ path, src }]. Returns records in the same order.
async function parseMany(items, onDone = () => {}) {
  const want = process.env.CODEARCH_PARSE_WORKERS;
  const n = want != null ? +want : items.length >= 150 ? Math.max(0, Math.min(6, os.cpus().length - 2)) : 0;
  if (n < 2) { const out = []; for (const it of items) { out.push(await parseOne(it.path, it.src)); onDone(out.length); } return out; }
  const { Worker } = require('worker_threads');
  const out = new Array(items.length);
  let next = 0, done = 0;
  const CHUNK = 20;
  await Promise.all(Array.from({ length: n }, () => new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'parseworker.js'));
    const send = () => {
      if (next >= items.length) { w.terminate(); resolve(); return; }
      const start = next; next += CHUNK;
      w.postMessage({ start, items: items.slice(start, start + CHUNK) });
    };
    w.on('message', ({ start, recs }) => { recs.forEach((r, i) => { out[start + i] = r; }); done += recs.length; onDone(done); send(); });
    w.on('error', reject);
    send();
  })));
  return out;
}

module.exports = { parseOne, parseMany };
