// Saved answers: a question asked again about the same place (or a near-identical one, when an
// embedding model is installed) gets its answer back with no model call. An answer stays valid while
// the code it used is unchanged: depHash is a hash of the content of the files and functions it cited
// or was given as context, not of anything else. Stored in dataDir/answers.json.
// The old format (an object keyed by a hash, no question text) cannot be matched, so it is dropped.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX = 300, SIMILAR = 0.92, VERSION = 2;
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
const norm = (q) => String(q || '').trim().toLowerCase().replace(/[?!.\s]+$/g, '').replace(/\s+/g, ' ');
const focusKey = (f) => `${f?.file || ''}#${f?.fn || ''}`;
const pack = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const unpack = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const cosine = (a, b) => { if (a.length !== b.length) return 0; let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Hash of what the code is right now: for each dependency { file, fn? } the text of the function's
// lines, or of the whole file. With no dependencies (a general question) it is the repository's
// list of files and sizes.
function depHashOf(graph, root, deps) {
  const memo = new Map();
  const lines = (rel) => { if (!memo.has(rel)) { let t = ''; try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch {} memo.set(rel, t.split('\n')); } return memo.get(rel); };
  const h = crypto.createHash('sha1');
  const list = (deps || []).filter((d) => d && graph.files[d.file]);
  if (!list.length) {
    for (const f of Object.values(graph.files).sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(`${f.path}:${f.loc}:${(f.functions || []).length};`);
    return h.digest('hex').slice(0, 16);
  }
  for (const d of list.slice().sort((a, b) => (`${a.file}#${a.fn || ''}` < `${b.file}#${b.fn || ''}` ? -1 : 1))) {
    const fn = d.fn && graph.files[d.file].functions.find((x) => x.name === d.fn);
    h.update(`${d.file}#${d.fn || ''}\n${fn ? lines(d.file).slice(fn.line - 1, fn.end).join('\n') : lines(d.file).join('\n')}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

// Files named in an answer as `path` or `path:line`, as dependencies.
function citedDeps(graph, text) {
  const out = new Map();
  for (const m of String(text || '').matchAll(/`([^`\s]+?)(?::\d+(?:-\d+)?)?`/g)) if (graph.files[m[1]]) out.set(m[1], { file: m[1] });
  return [...out.values()];
}

class QCache {
  constructor({ file, graph, root }) {
    Object.assign(this, { file, graph, root });
    this.entries = [];
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && d.version === VERSION && Array.isArray(d.entries)) this.entries = d.entries.filter((e) => e && e.q && typeof e.answer === 'string');
    } catch {}
  }
  save() {
    try {
      this.entries.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      this.entries = this.entries.slice(-MAX);
      fs.writeFileSync(this.file, JSON.stringify({ version: VERSION, entries: this.entries }));
    } catch {}
  }
  valid(e) {
    try { return depHashOf(this.graph, this.root, e.deps) === e.depHash; } catch { return false; }
  }
  // embedQ: async () => Float32Array | null, called only when no exact match exists.
  // -> { entry, similar } or null. Stale entries are dropped.
  async lookup(question, focus, embedQ) {
    const qn = norm(question), fk = focusKey(focus);
    const same = this.entries.filter((e) => focusKey(e.focus) === fk);
    const exact = same.find((e) => e.qNorm === qn);
    if (exact) { if (this.valid(exact)) return { entry: exact, similar: false }; this.drop([exact]); }
    const withVec = same.filter((e) => e.embedding);
    if (!withVec.length || !embedQ) return null;
    const qv = await embedQ(); if (!qv) return null;
    let best = null, bs = SIMILAR;
    for (const e of withVec) { const s = cosine(qv, unpack(e.embedding)); if (s >= bs) { bs = s; best = e; } }
    if (!best) return null;
    if (!this.valid(best)) { this.drop([best]); return null; }
    return { entry: best, similar: true };
  }
  drop(list) { this.entries = this.entries.filter((e) => !list.includes(e)); this.save(); }
  // deps: [{file, fn?}] the answer cited or used. embedding: Float32Array of the question or null.
  put({ question, focus, answer, model, cites = [], deps = [], embedding = null }) {
    const qn = norm(question), fk = focusKey(focus);
    this.entries = this.entries.filter((e) => !(e.qNorm === qn && focusKey(e.focus) === fk));
    this.entries.push({ q: String(question).slice(0, 500), qNorm: qn, focus: focus ? { file: focus.file || '', fn: focus.fn || '' } : null, embedding: embedding ? pack(embedding) : null, answer, model, cites, deps, depHash: depHashOf(this.graph, this.root, deps), at: new Date().toISOString() });
    this.save();
  }
}

module.exports = { QCache, depHashOf, citedDeps, norm };
