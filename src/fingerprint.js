// A cheap fingerprint of a repository's files (paths, sizes, modification times) and of the
// analyzer itself. When both match the last run, the saved analysis is served at once instead of
// parsing everything again: reopening a repo goes from seconds to milliseconds.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tree } = require('./scan');

// The analyzer's own source: any change to it (a new release, a fix) invalidates saved analyses.
let analyzerHash = null;
function analyzerVersion() {
  if (analyzerHash) return analyzerHash;
  const h = crypto.createHash('sha1');
  const dir = __dirname;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') || (e.name.endsWith('.json') && path.basename(d) === 'kb')) h.update(e.name).update(fs.readFileSync(p));
    }
  };
  walk(dir);
  try { h.update(fs.readFileSync(path.join(dir, '..', 'package.json'))); } catch {}
  return (analyzerHash = h.digest('hex').slice(0, 16));
}

// The commit checked out, read from .git without running git: HEAD usually names a branch, whose
// file (or packed-refs entry) holds the commit. Works from a subfolder of the repository too.
function headCommit(root) {
  let dir = path.resolve(root);
  for (let i = 0; i < 20; i++) {
    const git = path.join(dir, '.git');
    if (fs.existsSync(git)) {
      try {
        const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
        const m = head.match(/^ref:\s*(.+)$/);
        if (!m) return head;
        try { return fs.readFileSync(path.join(git, m[1]), 'utf8').trim(); } catch {}
        const packed = fs.readFileSync(path.join(git, 'packed-refs'), 'utf8');
        return (packed.split('\n').find((l) => l.endsWith(' ' + m[1])) || head).split(' ')[0];
      } catch { return null; }
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

function repoFingerprint(root) {
  const h = crypto.createHash('sha1');
  for (const rel of tree(root).sort()) {
    try { const st = fs.statSync(path.join(root, rel)); h.update(`${rel}\u0000${st.size}\u0000${Math.floor(st.mtimeMs)}\n`); } catch {}
  }
  // History matters too (churn and owners come from git): the current commit joins the hash.
  h.update(headCommit(root) || '');
  return h.digest('hex').slice(0, 20);
}

const fingerprint = (root) => `${analyzerVersion()}:${repoFingerprint(root)}`;

module.exports = { fingerprint, analyzerVersion, repoFingerprint, headCommit };
