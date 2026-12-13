// What changed since the last visit: a snapshot of the repository (file and function code hashes,
// libraries, git HEAD) is kept per repository. When the code differs from the last snapshot, the old
// one becomes "previous" and the difference is shown until the learner marks it as seen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const h = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// Files whose size and modification time match the last snapshot keep their hashes without being read.
function snapshot(graph, root, prev = null) {
  const files = {}, fns = {}, meta = {};
  for (const [p, f] of Object.entries(graph.files)) {
    let st = null;
    try { st = fs.statSync(path.join(root, p)); } catch { continue; }
    meta[p] = [st.size, Math.round(st.mtimeMs)];
    const pm = prev?.meta?.[p];
    if (pm && pm[0] === meta[p][0] && pm[1] === meta[p][1] && f.functions.every((fn) => `${p}#${fn.name}` in prev.fns)) {
      files[p] = prev.files[p];
      for (const fn of f.functions) fns[`${p}#${fn.name}`] = prev.fns[`${p}#${fn.name}`];
      continue;
    }
    let lines;
    try { lines = fs.readFileSync(path.join(root, p), 'utf8').split('\n'); } catch { continue; }
    files[p] = h(lines.join('\n'));
    for (const fn of f.functions) fns[`${p}#${fn.name}`] = h(lines.slice(fn.line - 1, fn.end || fn.line).join('\n'));
  }
  let head = null;
  try { head = require('./fingerprint').headCommit(root) || null; } catch {} // read from .git, no process started
  if (!head) try { head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const libs = (graph.deps?.libs || []).filter((l) => !l.std).map((l) => l.id);
  return { at: Date.now(), head, files, fns, libs, meta };
}

function compare(a, b, root) {
  const diff = (x, y) => Object.keys(y).filter((k) => !(k in x));
  const changed = (x, y) => Object.keys(y).filter((k) => k in x && x[k] !== y[k]);
  const out = {
    since: a.at,
    files: { added: diff(a.files, b.files), removed: diff(b.files, a.files), changed: changed(a.files, b.files) },
    fns: { added: diff(a.fns, b.fns), removed: diff(b.fns, a.fns), changed: changed(a.fns, b.fns) },
    libs: { added: b.libs.filter((l) => !a.libs.includes(l)), removed: a.libs.filter((l) => !b.libs.includes(l)) },
    commits: [],
  };
  if (a.head && b.head && a.head !== b.head) {
    try {
      out.commits = execFileSync('git', ['-C', root, 'log', '--no-merges', '-n', '30', '--format=%h%x1f%an%x1f%ar%x1f%s', `${a.head}..${b.head}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').filter(Boolean).map((l) => { const [hash, author, when, subject] = l.split('\x1f'); return { hash, author, when, subject }; });
    } catch {}
  }
  const n = out.files.added.length + out.files.removed.length + out.files.changed.length + out.libs.added.length + out.libs.removed.length;
  return n ? out : null;
}

// Returns the changes to show (or null) and keeps the snapshots up to date.
function track(cacheDir, graph, root) {
  const file = path.join(cacheDir, 'visits.json');
  let v = {};
  try { v = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const cur = snapshot(graph, root, v.last);
  const same = v.last && JSON.stringify(v.last.files) === JSON.stringify(cur.files) && JSON.stringify(v.last.libs) === JSON.stringify(cur.libs);
  if (!v.last) v = { last: cur };
  else if (!same) v = { prev: v.last, last: cur };
  else v.last = { ...cur, at: v.last.at };
  try { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); } catch {}
  return v.prev ? compare(v.prev, v.last, root) : null;
}

function markSeen(cacheDir) {
  const file = path.join(cacheDir, 'visits.json');
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); delete v.prev; fs.writeFileSync(file, JSON.stringify(v)); } catch {}
}

module.exports = { snapshot, compare, track, markSeen };
