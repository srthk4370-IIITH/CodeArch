// The .codearch folder inside an opened repository: everything the learner would want to keep about
// it (model notes, read state, visits, progress, notes) as plain JSON that any tool can read.
// Big caches that can be rebuilt (parse results, graph, embeddings, knowledge text) stay under
// ~/.codearch/projects. If the repository folder is not writable, the old location is used silently.
const fs = require('fs');
const path = require('path');
const repo = require('./repo');

const VERSION = 1;
// Files that live in <repo>/.codearch and are copied once from the old location when missing.
const DURABLE = ['applied.json', 'cloud-summaries.json', 'local-summaries.json', 'concept-scan.json', 'deps-ai.json', 'answers.json', 'visits.json'];
// What the browser keeps (a copy stays in localStorage): field -> kind.
const PROGRESS = { studied: 'list', chapters: 'list', lessons: 'list', checks: 'list', notes: 'map' };
const MAX_PROGRESS = 2 * 1024 * 1024;

const README = `This folder is made by CodeArch to remember what it learned about this repository.
It is safe to delete: CodeArch writes it again. Add ".codearch/" to .gitignore if you do not want to share it.
Files are plain JSON, see manifest.json (version 1). Layout: ${['progress.json (chapters, studied, lessons, checks, notes)', 'applied.json (model notes per function, link and area, with code hashes)', 'local-summaries.json, cloud-summaries.json, concept-scan.json, deps-ai.json, answers.json (model answers)', 'visits.json (snapshot hashes for what changed since last visit)'].join('; ')}.
Big caches that can be rebuilt (graph, parse results, embeddings) are kept outside the repository, in ~/.codearch/projects.
`;

const dirs = new Map();

function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, JSON.stringify({ version: VERSION, createdAt: new Date().toISOString(), tool: 'codearch' }, null, 2));
  const readme = path.join(dir, 'README.md');
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, README);
}

// Copies files from the old cache folder once; the old ones stay.
function migrate(from, to) {
  let n = 0;
  for (const f of DURABLE) {
    const a = path.join(from, f), b = path.join(to, f);
    try { if (fs.existsSync(a) && !fs.existsSync(b)) { fs.copyFileSync(a, b); n++; } } catch {}
  }
  return n;
}

// The folder to keep a repository's lasting data in: <repo>/.codearch, or the old cache folder.
function dirFor(root) {
  const key = path.resolve(root);
  if (dirs.has(key)) return dirs.get(key);
  const old = repo.cacheDirFor(root);
  let dir = old;
  try {
    const d = path.join(key, '.codearch');
    ensure(d);
    fs.accessSync(d, fs.constants.W_OK);
    migrate(old, d);
    dir = d;
  } catch { dir = old; }
  dirs.set(key, dir);
  return dir;
}

const progressFile = (root) => path.join(dirFor(root), 'progress.json');

function readProgress(root) {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(progressFile(root), 'utf8')); } catch {}
  const out = { version: VERSION };
  for (const [k, kind] of Object.entries(PROGRESS)) out[k] = kind === 'list' ? (Array.isArray(d[k]) ? d[k].filter((x) => typeof x === 'string') : []) : (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]) ? d[k] : {});
  return out;
}

// patch: { field: value } for the known fields only; a field is replaced as a whole.
function writeProgress(root, patch) {
  const cur = readProgress(root);
  for (const [k, kind] of Object.entries(PROGRESS)) {
    if (!(k in (patch || {}))) continue;
    const v = patch[k];
    if (kind === 'list' && Array.isArray(v)) cur[k] = v.filter((x) => typeof x === 'string').slice(0, 20000);
    else if (kind === 'map' && v && typeof v === 'object' && !Array.isArray(v)) cur[k] = v;
  }
  const text = JSON.stringify(cur, null, 1);
  if (text.length > MAX_PROGRESS) throw new Error('progress too large');
  fs.writeFileSync(progressFile(root), text);
  return cur;
}

const reset = () => dirs.clear();

module.exports = { dirFor, readProgress, writeProgress, migrate, ensure, reset, DURABLE, PROGRESS, VERSION };
