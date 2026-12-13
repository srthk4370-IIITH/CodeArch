// Saved answers: a question asked again about the same place (or a near-identical one, when an
// embedding model is installed) gets its answer back with no model call. An answer stays valid while
// the code it used is unchanged: depHash is a hash of the content of the files and functions it cited
// or was given as context, not of anything else.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PackedStore, packVec, unpackVec, short } = require('./pack');

const MAX = 500, SIMILAR = 0.92;
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 20);
const norm = (q) => String(q || '').trim().toLowerCase().replace(/[?!.\s]+$/g, '').replace(/\s+/g, ' ');
const focusKey = (f) => `${f?.file || ''}#${f?.fn || ''}`;
const pack = (v) => packVec(v);
const unpack = (s) => unpackVec(s);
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

// Entries live in <repo>/.codearch/answers.json[.gz] (src/pack.js): a list of strings per answer, the question's
// embedding as int8. At most 500 are kept; the ones used longest ago go first.
const ANSWER_KEYS = ['q', 'answer', 'model', 'at', 'depHash', 'focusFile', 'focusFn', 'cites', 'deps', 'embedding', 'used'];
const keyOfEntry = (e) => short(`${e.qNorm}|${focusKey(e.focus)}`);
const toRow = (e) => [e.q, e.answer, e.model || '', e.at || '', e.depHash || '', e.focus?.file || '', e.focus?.fn || '', JSON.stringify(e.cites || []), JSON.stringify(e.deps || []), e.embedding || '', e.used || ''];
function fromRow(r) {
  if (!Array.isArray(r) || typeof r[0] !== 'string' || typeof r[1] !== 'string') return null;
  let cites = [], deps = [];
  try { cites = JSON.parse(r[7] || '[]'); deps = JSON.parse(r[8] || '[]'); } catch {}
  return { q: r[0], qNorm: norm(r[0]), focus: r[5] || r[6] ? { file: r[5] || '', fn: r[6] || '' } : null, embedding: r[9] || null, answer: r[1], model: r[2] || '', cites, deps, depHash: r[4] || '', at: r[3] || '', used: r[10] || '' };
}

class QCache {
  // file: the answers file name (any of answers.json, answers.json.gz): the store is the same.
  constructor({ file, graph, root }) {
    Object.assign(this, { file, graph, root });
    this.ps = PackedStore.open(String(file).replace(/.json(.gz)?$/, ''));
    // Decoded once per process: the list is shared by every QCache over the same file.
    if (!this.ps.answers) this.ps.answers = this.ps.keys('a').map((k) => fromRow(this.ps.get('a', k, false))).filter(Boolean);
    this.entries = this.ps.answers;
  }
  // Writes the list through to the store: removed ones go, the oldest beyond the cap go, the rest are set.
  save() {
    try {
      this.entries.sort((a, b) => String(a.used || a.at).localeCompare(String(b.used || b.at)));
      if (this.entries.length > MAX) this.entries.splice(0, this.entries.length - MAX);
      const live = new Map(this.entries.map((e) => [keyOfEntry(e), e]));
      for (const k of this.ps.keys('a')) if (!live.has(k)) this.ps.del('a', k);
      for (const [k, e] of live) if (e.dirty || !this.ps.has('a', k)) { this.ps.set('a', k, toRow(e)); delete e.dirty; }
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
    const used = (e) => { e.used = new Date().toISOString(); e.dirty = true; this.save(); return e; };
    if (exact) { if (this.valid(exact)) return { entry: used(exact), similar: false }; this.drop([exact]); }
    const withVec = same.filter((e) => e.embedding);
    if (!withVec.length || !embedQ) return null;
    const qv = await embedQ(); if (!qv) return null;
    let best = null, bs = SIMILAR;
    for (const e of withVec) { const s = cosine(qv, unpack(e.embedding)); if (s >= bs) { bs = s; best = e; } }
    if (!best) return null;
    if (!this.valid(best)) { this.drop([best]); return null; }
    return { entry: used(best), similar: true };
  }
  drop(list) { this.entries.splice(0, this.entries.length, ...this.entries.filter((e) => !list.includes(e))); this.save(); }
  // deps: [{file, fn?}] the answer cited or used. embedding: Float32Array of the question or null.
  put({ question, focus, answer, model, cites = [], deps = [], embedding = null }) {
    const qn = norm(question), fk = focusKey(focus);
    const rest = this.entries.filter((e) => !(e.qNorm === qn && focusKey(e.focus) === fk));
    this.entries.splice(0, this.entries.length, ...rest);
    this.entries.push({ q: String(question).slice(0, 500), qNorm: qn, focus: focus ? { file: focus.file || '', fn: focus.fn || '' } : null, embedding: embedding ? pack(embedding) : null, answer, model, cites, deps, depHash: depHashOf(this.graph, this.root, deps), at: new Date().toISOString(), dirty: true });
    this.save();
  }
}

module.exports = { QCache, depHashOf, citedDeps, norm, toRow, fromRow, keyOfEntry };
