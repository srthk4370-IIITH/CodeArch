// Where CodeArch keeps things (format 3).
//
//   ~/.codearch  (or CODEARCH_HOME)         the user level: settings.json, recent.json, usage.json, concepts.json,
//     cache/<name>-<hash>/                  everything REBUILDABLE for one project: graph.json, files.json (parse
//                                           results), knowledge.md, modules/, rag-* (search index, int8 vectors),
//                                           embeddings.json, progress.json and visits.json (personal), project.json
//   <repo>/.codearch                        only what costs a model call to get again, nothing personal, nothing
//                                           that depends on an absolute path:
//     summaries.json[.gz]                   model answers, per function outcomes, notes on files, links, areas
//     answers.json[.gz]                     saved answers to questions (at most 500)
//     notes.json[.gz]                       the cloud concept scan and library notes for this repo
//     manifest.json, README.md
//   The folder is made lazily, when the first durable item (an explanation, an answer) is saved: opening a repository
//   writes nothing into it. If the repository folder is not writable, <cache>/durable/ holds the same files
//   (never garbage collected: it holds paid explanations).
//   ~/.codearch/personal/<name>-<hash>/notes.json   your own notes on the code (personal, never put in the repository)
// A repository saved by an older version is converted on first open (backup kept in the cache folder).
const fs = require('fs');
const path = require('path');
const repo = require('./repo');
const { PackedStore, packVec, unpackVec, writeAtomic } = require('./pack');

const VERSION = 3, FORMAT = 'codearch-store';
const LEGACY = ['applied.json', 'cloud-summaries.json', 'local-summaries.json', 'concept-scan.json', 'deps-ai.json', 'answers.json', 'visits.json', 'progress.json'];
// visits.json and progress.json are also the names of the personal files in the cache folder: only the repository's copy is old.
const OLD_CACHE = ['applied.json', 'cloud-summaries.json', 'local-summaries.json', 'concept-scan.json', 'deps-ai.json', 'answers.json'];
// What the browser keeps (a copy stays in localStorage): field -> kind. Notes are shared with the repo; the rest is personal.
const PROGRESS = { studied: 'list', chapters: 'list', lessons: 'list', checks: 'list', notes: 'map' };
const MAX_PROGRESS = 2 * 1024 * 1024;
const BACKUP_DAYS = 7, UNUSED_DAYS = 30;

const README = `This folder is made by CodeArch (https://github.com/srthk4370-IIITH/CodeArch) to remember what a model
wrote about this repository, so nobody pays for the same answer twice. It is safe to delete: CodeArch asks again.

  summaries.json(.gz)   what the local and cloud models wrote: one line per function, file, link and part
  answers.json(.gz)     answers to questions asked in the app (the newest 500)
  notes.json(.gz)       your notes on the code, the cloud concept scan and library notes for this repository
  manifest.json         format version and when this folder was made

Nothing here is personal (what you studied and opened last stays in your own ~/.codearch) and nothing depends on
where the repository is on this computer, so the folder can be committed: a teammate who opens the repository
then starts with these explanations instead of asking a model again. Committing it is your choice.

To keep it private, add this line to your .gitignore (CodeArch never edits your .gitignore):

  .codearch/

The files are compact JSON, and the .gz ones are ordinary gzip. Texts are stored once and referenced by index.
`;

const dirs = new Map();
const managed = new Set(); // folders dirFor handed out: made (manifest, README) on their first write
PackedStore.onBeforeWrite((dir) => { if (managed.has(dir)) ensure(dir); });
const last = { migration: null };

function ensure(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, 'manifest.json');
  let m = null;
  try { m = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch {}
  if (!m) fs.writeFileSync(manifest, JSON.stringify({ version: VERSION, format: FORMAT, created: new Date().toISOString().slice(0, 10), tool: 'codearch' }));
  const readme = path.join(dir, 'README.md');
  let cur = '';
  try { cur = fs.readFileSync(readme, 'utf8'); } catch {}
  if (cur !== README && (!cur || /^This folder is made by CodeArch/.test(cur))) fs.writeFileSync(readme, README);
}
const setManifest = (dir) => {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch {}
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: VERSION, format: FORMAT, created: m.created || m.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10), tool: 'codearch' }));
};

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// ---- migration from the older layouts --------------------------------------------------------

// Old files may be in <repo>/.codearch (format 1) or in the cache folder (before that). Converts what is
// found, checks the new files by reading them back, and only then removes the old ones.
function migrate(dir, root) {
  const cdir = repo.cacheDirFor(root);
  // answers.json: the old format ({version: 2, entries}) is told apart from the new one by its content.
  const old = (name, f) => name !== 'answers.json' || Array.isArray(readJson(f)?.entries);
  const where = (name) => (OLD_CACHE.includes(name) ? [dir, cdir] : [dir]).map((d) => path.join(d, name)).find((f) => fs.existsSync(f) && old(name, f)) || null;
  const found = Object.fromEntries(LEGACY.map((n) => [n, where(n)]).filter(([, f]) => f));
  const manifest = readJson(path.join(dir, 'manifest.json'));
  if (!Object.keys(found).length) { if (manifest && manifest.version !== VERSION) setManifest(dir); return null; }
  const out = { from: manifest?.version || 0, files: Object.keys(found), ok: false, bytesBefore: 0, bytesAfter: 0, ms: 0 };
  const t0 = Date.now();
  // Backup first (kept outside the repository for a week).
  const backup = path.join(cdir, 'backup-v1');
  try {
    fs.mkdirSync(backup, { recursive: true });
    for (const [n, f] of Object.entries(found)) { out.bytesBefore += fs.statSync(f).size; if (!fs.existsSync(path.join(backup, n))) fs.copyFileSync(f, path.join(backup, n)); }
  } catch (e) { out.error = 'backup failed: ' + e.message; last.migration = out; return out; }
  const { summariesOf, notesOf, k12, encRaw, decRaw, encCloud } = require('./sums');
  const { enfn } = require('./applied');
  const sums = summariesOf(dir), notes = notesOf(dir);
  const expect = { local: new Map(), cloud: new Map(), fn: new Set(), n: new Set() };
  try {
    const local = readJson(found['local-summaries.json']) || {};
    for (const [k, v] of Object.entries(local)) if (typeof v === 'string') { sums.set('local', k12(k), encRaw(v)); expect.local.set(k12(k), v); }
    const cloud = readJson(found['cloud-summaries.json']) || {};
    for (const [k, v] of Object.entries(cloud)) if (v && typeof v === 'object') { sums.set('cloud', k12(k), encCloud(v)); expect.cloud.set(k12(k), JSON.stringify(v)); }
    const applied = readJson(found['applied.json']) || {};
    for (const [key, v] of Object.entries(applied)) {
      if (!v || typeof v !== 'object') continue;
      const c = key.indexOf(':'), kind = c > 0 && /^(file|conc|check|lib|idea|link|mlink|area|call)$/.test(key.slice(0, c)) ? key.slice(0, c) : 'fn';
      if (kind === 'fn') {
        if (!v.h) continue;
        const prev = sums.has('fn', v.h) ? Object.fromEntries(['llm', 'by', 'how', 'read', 'deep', 'local', 'howLocal', 'tier', 'tierBy', 'tierWhy'].map((f, i) => [f, sums.get('fn', v.h, false)[i]]).filter(([, x]) => x != null)) : null;
        if (prev && prev.by === 'cloud' && v.by !== 'cloud') continue; // a cloud line is not replaced by a local one
        sums.set('fn', v.h, enfn(v)); expect.fn.add(v.h);
      } else {
        const id = key.slice(c + 1), nk = `${kind}:${id}`;
        if (kind === 'file') sums.set('n', nk, [v.llm || '', String(v.deps || 0)]);
        else if (kind === 'conc') sums.set('n', nk, { items: v.items || [], h: v.h });
        else if (kind === 'check') sums.set('n', nk, v.ok ? { ok: true, file: v.file, line: v.line, h: v.h } : { ok: false });
        else if (kind === 'lib') sums.set('n', nk, [v.llm || '']);
        else if (kind === 'idea') { if (!v.name || !v.what || !v.h) continue; sums.set('n', nk, [v.name, v.what, v.h]); }
        else { if (!v.llm || !v.h) continue; sums.set('n', nk, [v.llm, v.h]); }
        expect.n.add(nk);
      }
    }
    const scan = readJson(found['concept-scan.json']); if (scan?.key) notes.set('scan', 'v', scan);
    const libs = readJson(found['deps-ai.json']); if (libs?.key) notes.set('libs', 'v', libs);
    // Personal progress goes to the cache folder; only the notes are kept with the repository.
    const prog = readJson(found['progress.json']);
    if (prog) {
      mergePersonalNotes(root, prog.notes || {});
      const { notes: _n, ...personal } = prog;
      if (!fs.existsSync(path.join(cdir, 'progress.json'))) fs.writeFileSync(path.join(cdir, 'progress.json'), JSON.stringify(personal));
    }
    if (found['visits.json'] && !fs.existsSync(path.join(cdir, 'visits.json'))) fs.copyFileSync(found['visits.json'], path.join(cdir, 'visits.json'));
    if (found['answers.json']) {
      const old = readJson(found['answers.json']);
      if (old && Array.isArray(old.entries)) {
        const { toRow, keyOfEntry, norm } = require('./qcache');
        const ans = PackedStore.open(path.join(dir, 'answers'));
        for (const e of old.entries.filter((x) => x && x.q && typeof x.answer === 'string').slice(-500)) {
          let emb = null; try { emb = e.embedding ? packVec(unpackVec(e.embedding)) : null; } catch {}
          const entry = { ...e, qNorm: norm(e.q), embedding: emb };
          ans.set('a', keyOfEntry(entry), toRow(entry));
        }
        ans.flush();
      }
    }
    sums.flush(); notes.flush();
    // Validate: read the new files back from disk and compare with what was in the old ones.
    const fresh = new PackedStore(path.join(dir, 'summaries'));
    for (const [k, raw] of expect.local) if (decRaw(fresh.get('local', k, false)) !== raw) throw new Error('local summary mismatch');
    for (const [k, raw] of expect.cloud) if (JSON.stringify(require('./sums').decCloud(fresh.get('cloud', k, false))) !== raw) throw new Error('cloud summary mismatch');
    for (const h of expect.fn) if (!fresh.has('fn', h)) throw new Error('function outcome missing');
    for (const k of expect.n) if (!fresh.has('n', k)) throw new Error('note missing');
    out.ok = true;
  } catch (e) { out.error = String(e.message || e); }
  if (out.ok) {
    for (const [n, f] of Object.entries(found)) { if (n === 'answers.json' && f === path.join(dir, n)) continue; try { fs.unlinkSync(f); } catch {} } // answers.json was rewritten in place
    for (const n of OLD_CACHE) { const f = path.join(cdir, n); if (fs.existsSync(f) && old(n, f)) try { fs.unlinkSync(f); } catch {} }
    setManifest(dir);
    for (const b of ['summaries', 'notes', 'answers']) for (const x of ['.json', '.json.gz']) try { out.bytesAfter += fs.statSync(path.join(dir, b + x)).size; } catch {}
  } else {
    // The old files stay where they were; the half written new ones are removed so nothing is half trusted.
    for (const b of ['summaries', 'notes', 'answers']) { PackedStore.wipe(path.join(dir, b)); for (const x of ['.json', '.json.gz']) try { fs.unlinkSync(path.join(dir, b + x)); } catch {} }
  }
  out.ms = Date.now() - t0; out.at = new Date().toISOString();
  last.migration = out;
  return out;
}

// The folder to keep a repository's lasting data in: <repo>/.codearch, or <cache>/durable when the repository
// cannot be written to. Nothing is created here: the folder appears when the first durable item is saved
// (src/pack.js calls ensure() just before a first write). Converts an older layout the first time.
function dirFor(root) {
  const key = path.resolve(root);
  if (dirs.has(key)) return dirs.get(key);
  const d = path.join(key, '.codearch');
  let dir = d;
  try {
    let st = null; try { st = fs.statSync(d); } catch {}
    if (st) { if (!st.isDirectory()) throw new Error('not a folder'); fs.accessSync(d, fs.constants.W_OK); }
    else fs.accessSync(key, fs.constants.W_OK);
  } catch { dir = path.join(repo.cacheDirFor(root), 'durable'); }
  dirs.set(key, dir); managed.add(dir);
  if (fs.existsSync(dir)) {
    try { migrate(dir, key); } catch (e) { last.migration = { ok: false, error: String(e.message || e) }; }
    try { moveRepoNotes(key, dir); } catch {}
  }
  return dir;
}

// ---- personal notes: your own, kept next to your settings and never inside the repository -------

const personalDir = (root) => path.join(repo.home(), 'personal', repo.cacheName(root));
const notesFile = (root) => path.join(personalDir(root), 'notes.json');
const readNotes = (root) => { const o = readJson(notesFile(root)); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; };
function saveNotes(root, notes) {
  fs.mkdirSync(personalDir(root), { recursive: true });
  writeAtomic(notesFile(root), JSON.stringify(notes));
}
// Adds notes without replacing ones already there (an existing personal note wins).
function mergePersonalNotes(root, notes) {
  const cur = readNotes(root); let n = 0;
  for (const [k, v] of Object.entries(notes || {})) if (!(k in cur)) { cur[k] = v; n++; }
  if (n) saveNotes(root, cur);
  return n;
}
// Notes an earlier version saved in <repo>/.codearch/notes.json (which may be committed) move to the personal folder.
function moveRepoNotes(root, dir) {
  if (!fs.existsSync(path.join(dir, 'notes.json')) && !fs.existsSync(path.join(dir, 'notes.json.gz'))) return 0;
  const ps = require('./sums').notesOf(dir), keys = ps.keys('notes');
  if (!keys.length) return 0;
  const moved = {};
  for (const k of keys) moved[k] = ps.get('notes', k, false);
  mergePersonalNotes(root, moved);
  for (const k of keys) ps.del('notes', k);
  try { ps.flush(); } catch {}
  return keys.length;
}

// ---- progress: personal part and notes in your own folders -----------------------------------

const personalFile = (root) => path.join(repo.cacheDirFor(root), 'progress.json');

function readProgress(root) {
  dirFor(root); // moves notes an older version put in the repository
  const d = readJson(personalFile(root)) || {};
  const out = { version: VERSION, id: repo.repoId(root), name: path.basename(path.resolve(root)) };
  for (const [k, kind] of Object.entries(PROGRESS)) out[k] = k === 'notes' ? readNotes(root) : kind === 'list' ? (Array.isArray(d[k]) ? d[k].filter((x) => typeof x === 'string') : []) : {};
  return out;
}

// patch: { field: value } for the known fields only; a field is replaced as a whole.
function writeProgress(root, patch) {
  if (patch && typeof patch.id === 'string' && patch.id !== repo.repoId(root)) throw new Error('another repository is open now'); // a page of an earlier repository
  const cur = readProgress(root), personal = { ...cur }; delete personal.notes; delete personal.id; delete personal.name;
  let notesChanged = false;
  for (const [k, kind] of Object.entries(PROGRESS)) {
    if (!(k in (patch || {}))) continue;
    const v = patch[k];
    if (kind === 'list' && Array.isArray(v)) personal[k] = v.filter((x) => typeof x === 'string').slice(0, 20000);
    // notes live in the repository (.codearch): written only when they really change, so syncing reading
    // progress never creates that folder for an empty set of notes
    else if (kind === 'map' && v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v) !== JSON.stringify(cur.notes || {})) { cur.notes = v; notesChanged = true; }
  }
  const text = JSON.stringify(personal);
  if (text.length > MAX_PROGRESS) throw new Error('progress too large');
  if (notesChanged) {
    if (JSON.stringify(cur.notes).length > MAX_PROGRESS) throw new Error('progress too large');
    saveNotes(root, cur.notes);
  }
  writeAtomic(personalFile(root), text);
  return { ...personal, notes: cur.notes, version: VERSION, id: repo.repoId(root), name: cur.name };
}

// ---- sizes, clearing, garbage collection -------------------------------------------------------

function sizeOf(p) {
  let n = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    for (const f of fs.readdirSync(p, { withFileTypes: true })) n += f.isDirectory() ? sizeOf(path.join(p, f.name)) : (() => { try { return fs.statSync(path.join(p, f.name)).size; } catch { return 0; } })();
  } catch {}
  return n;
}
const flushAll = () => PackedStore.flushAll();

// What is stored for one repository: bytes saved with it (.codearch) and bytes of rebuildable cache.
function sizes(root) {
  flushAll();
  const dir = dirFor(root), cdir = repo.cacheDirFor(root);
  const saved = sizeOf(dir), inside = dir.startsWith(cdir); // not writable repo: kept in <cache>/durable
  return { saved, cache: Math.max(0, sizeOf(cdir) - (inside ? saved : 0)), dir, cacheDir: cdir };
}
// All cache folders: [{ name, root, bytes, used }].
function cacheList() {
  const out = [];
  const cr = repo.cacheRoot();
  let names = []; try { names = fs.readdirSync(cr); } catch {}
  for (const n of names) {
    const d = path.join(cr, n);
    try { if (!fs.statSync(d).isDirectory()) continue; } catch { continue; }
    const meta = readJson(path.join(d, 'project.json')) || {};
    out.push({ name: n, root: meta.root || null, bytes: sizeOf(d), used: meta.used || null });
  }
  return out;
}

// what: 'cache' (rebuildable files of this repo), 'answers' (saved questions), 'saved' (summaries, answers and notes in
// .codearch), 'repo' (both), 'all-cache' (every project's cache). Returns { files, bytes } removed.
function clear(root, what) {
  let files = 0, bytes = 0;
  const rm = (p) => {
    if (!fs.existsSync(p)) return;
    const count = (x) => { for (const f of fs.readdirSync(x, { withFileTypes: true })) { const q = path.join(x, f.name); if (f.isDirectory()) count(q); else { files++; try { bytes += fs.statSync(q).size; } catch {} } } };
    try { if (fs.statSync(p).isDirectory()) count(p); else { files++; bytes += fs.statSync(p).size; } } catch {}
    fs.rmSync(p, { recursive: true, force: true });
  };
  const forgetStores = (dir) => { for (const b of ['summaries', 'notes', 'answers']) PackedStore.wipe(path.join(dir, b)); };
  if (what === 'all-cache') {
    for (const c of cacheList()) { // durable/ holds paid explanations of repositories that cannot be written to: not a cache
      const d = path.join(repo.cacheRoot(), c.name);
      for (const f of fs.existsSync(d) ? fs.readdirSync(d) : []) if (f !== 'durable' && !(f === 'project.json' && fs.existsSync(path.join(d, 'durable')))) rm(path.join(d, f));
      if (!fs.existsSync(path.join(d, 'durable'))) rm(d);
    }
    dirs.clear();
    return { files, bytes };
  }
  const cdir = repo.cacheDirFor(root), dir = dirs.get(path.resolve(root)) || path.join(path.resolve(root), '.codearch');
  const fromCache = (keepDurable) => { for (const f of fs.existsSync(cdir) ? fs.readdirSync(cdir) : []) if (!(keepDurable && f === 'durable')) rm(path.join(cdir, f)); };
  if (what === 'cache') fromCache(true);
  else if (what === 'answers') { forgetStores(dir); for (const x of ['.json', '.json.gz']) rm(path.join(dir, 'answers' + x)); }
  else if (what === 'saved' || what === 'repo') {
    forgetStores(dir);
    if (fs.existsSync(path.join(dir, 'manifest.json'))) { // only a folder CodeArch made
      rm(dir);
    }
    if (what === 'repo') fromCache(false);
    dirs.delete(path.resolve(root));
  }
  return { files, bytes };
}

// Marks a project as used now (so its cache is kept) and remembers where it is.
function touch(root) {
  try { fs.writeFileSync(path.join(repo.cacheDirFor(root), 'project.json'), JSON.stringify({ root: path.resolve(root), name: path.basename(root), used: new Date().toISOString() })); } catch {}
}

// Low priority, once at startup: cache folders of projects not opened for 30 days go, and so do old backups.
function gc({ current = null, days = UNUSED_DAYS } = {}) {
  return new Promise((resolve) => {
    const t = setTimeout(async () => {
      const removed = [];
      try {
        const fsp = fs.promises, cr = repo.cacheRoot(), now = Date.now();
        const names = await fsp.readdir(cr).catch(() => []);
        for (const n of names) {
          const d = path.join(cr, n);
          let st; try { st = await fsp.stat(d); } catch { continue; }
          if (!st.isDirectory()) continue;
          const meta = readJson(path.join(d, 'project.json'));
          const used = meta?.used ? Date.parse(meta.used) : st.mtimeMs;
          if (current && meta?.root && path.resolve(meta.root) === path.resolve(current)) continue;
          if (now - used > days * 864e5) {
            // durable/ holds the paid explanations of a repository that cannot be written to: it is never collected
            if (await fsp.stat(path.join(d, 'durable')).catch(() => null)) {
              for (const f of await fsp.readdir(d).catch(() => [])) if (f !== 'durable' && f !== 'project.json') await fsp.rm(path.join(d, f), { recursive: true, force: true }).catch(() => {});
            } else await fsp.rm(d, { recursive: true, force: true }).catch(() => {});
            removed.push(n); continue;
          }
          const b = path.join(d, 'backup-v1');
          const bs = await fsp.stat(b).catch(() => null);
          if (bs && now - bs.mtimeMs > BACKUP_DAYS * 864e5) await fsp.rm(b, { recursive: true, force: true }).catch(() => {});
          await new Promise((r) => setImmediate(r)); // one folder at a time, never hog the loop
        }
      } catch {}
      resolve(removed);
    }, 4000);
    t.unref?.();
  });
}

const reset = () => { dirs.clear(); };
// Things the user should hear about: a store file that was unreadable (moved aside), or written by a newer CodeArch (kept read only).
const notices = () => PackedStore.notices();

module.exports = { dirFor, readProgress, writeProgress, migrate, ensure, reset, sizes, cacheList, clear, touch, gc, flushAll, notices, personalDir, readNotes, VERSION, PROGRESS, LEGACY, README, lastMigration: () => last.migration };
