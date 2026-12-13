// Hybrid code retrieval: one chunk per function and per file, ranked by BM25 over code-aware tokens
// and (when an embedding model is installed) by cosine similarity, fused with reciprocal rank
// fusion, then widened to the direct callers and callees of the best hits and grouped by file.
// Vectors live in the repository's data dir (rag-vectors.bin + rag-meta.json); only chunks whose
// content hash changed are embedded again. Without an embedding model it is lexical only.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pickModel, prefix } = require('./meaning');
const { quantize, dequantize, writeAtomic } = require('./pack');

const MAGIC = 'CAR3';
const sha1 = (b) => crypto.createHash('sha1').update(b).digest();
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const STOP = new Set('the a an of in to for and or it its this that these those with from by on at be is are was were do does did how what where which who whom when why can could should would i we you they he she me my our your there here as if then than so but not no any all some into about used use using uses code function functions file files'.split(' '));
const stem = (t) => {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ied')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('es') && /(ss|sh|ch|x)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
};
// camelCase, snake_case, kebab-case and paths become lowercase stems; stopwords drop out. Letters and digits of every
// script count (accented, Cyrillic, Greek...). Chinese, Japanese and Korean have no spaces between words: a run of those
// characters becomes overlapping pairs (a query for two characters finds them inside a longer identifier).
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const CJK_RUN = new RegExp(`[${CJK}]+`, 'gu'), HAS_CJK = new RegExp(`[${CJK}]`, 'u');
function tokenize(text) {
  const t = String(text || '').normalize('NFC').replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2').toLowerCase();
  const out = [];
  const word = (w) => { if (w.length > 1 && !STOP.has(w)) out.push(/^[a-z0-9]+$/.test(w) ? stem(w) : w); };
  for (const w of t.split(/[^\p{L}\p{N}\p{M}]+/u)) {
    if (!w) continue;
    if (!HAS_CJK.test(w)) { word(w); continue; }
    let at = 0;
    for (const m of w.matchAll(CJK_RUN)) {
      if (m.index > at) word(w.slice(at, m.index));
      const run = [...m[0]];
      if (run.length === 1) out.push(run[0]); else for (let i = 0; i + 1 < run.length; i++) out.push(run[i] + run[i + 1]);
      at = m.index + m[0].length;
    }
    if (at < w.length) word(w.slice(at));
  }
  return out;
}

const HEAD_LINES = 25;
const WEIGHT = { name: 4, path: 2, summary: 2, doc: 1.5, code: 1 };
const K1 = 1.2, B = 0.75, RRF_K = 60;

// Source files are read once and kept for a minute: chunks are rebuilt often while summaries arrive.
const readLines = (root, rel, memo) => {
  if (!memo.has(rel)) { let t = ''; try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch {} memo.set(rel, t.split('\n')); }
  return memo.get(rel);
};

// One chunk per function and per file. Small functions, so a changed summary can rebuild just its own chunk.
function fnChunk(f, fn, lines) {
  const summary = fn.llm || fn.summary || '';
  const head = lines.slice(Math.max(0, fn.line - 1), Math.min(fn.end || fn.line, fn.line - 1 + HEAD_LINES)).join('\n');
  const text = `${f.path}#${fn.name}(${fn.params || ''}) line ${fn.line}\n${summary ? `Summary: ${summary}\n` : ''}${fn.doc ? `Doc: ${fn.doc}\n` : ''}${head}`;
  return { id: `${f.path}#${fn.name}`, file: f.path, fn: fn.name, line: fn.line, text, fields: { name: `${fn.name} ${fn.params || ''}`, path: f.path.replace(/\.[^.]+$/, ''), summary, doc: fn.doc || '', code: head } };
}
function fileChunk(f) {
  const exports = Object.keys(f.exports || {}).join(' ');
  const text = `${f.path} (file)\n${f.header ? `Header: ${f.header}\n` : ''}${exports ? `Exports: ${exports}\n` : ''}${f.llm || f.summary ? `Summary: ${f.llm || f.summary}\n` : ''}`;
  return { id: f.path, file: f.path, fn: null, line: 1, text, fields: { name: exports, path: f.path.replace(/\.[^.]+$/, ''), summary: f.llm || f.summary || '', doc: f.header || '', code: (f.strings || []).slice(0, 30).join(' ') } };
}

// All chunks of a graph. root is the repository folder (code is read from there; without it only
// the map's own text is used).
function chunksOf(graph, root, memo = new Map()) {
  const out = [];
  for (const _ of chunkSteps(graph, root, memo, out)); // eslint-disable-line no-unused-vars
  return out;
}
// The same work one file at a time: the caller can let the event loop run between steps.
function* chunkSteps(graph, root, memo, out) {
  for (const f of Object.values(graph.files)) {
    const lines = root ? readLines(root, f.path, memo) : [];
    for (const fn of f.functions || []) out.push(fnChunk(f, fn, lines));
    out.push(fileChunk(f));
    yield;
  }
  const seen = new Set();
  for (const c of out) { if (seen.has(c.id)) c.id = `${c.id}@${c.line}`; seen.add(c.id); c.hash = sha(c.text); }
}

// Inverted index with field weights: term -> Map(chunk number -> weight). Each chunk keeps its own term list, so a
// chunk that changed is taken out and put back alone (updateDoc) without touching the other postings.
function termsOf(fields) {
  const tf = new Map(); let n = 0;
  for (const [k, v] of Object.entries(fields)) for (const t of tokenize(v)) { tf.set(t, (tf.get(t) || 0) + WEIGHT[k]); n += WEIGHT[k]; }
  return { tf, n };
}
function addDoc(index, i, fields) {
  const { tf, n } = termsOf(fields);
  index.len[i] = n; index.sum += n; index.docTf[i] = tf;
  for (const [t, w] of tf) { let p = index.postings.get(t); if (!p) index.postings.set(t, p = new Map()); p.set(i, w); }
}
function dropDoc(index, i) {
  const tf = index.docTf[i]; if (!tf) return;
  for (const t of tf.keys()) { const p = index.postings.get(t); if (p) { p.delete(i); if (!p.size) index.postings.delete(t); } }
  index.sum -= index.len[i]; index.docTf[i] = null;
}
function updateDoc(index, i, fields) { dropDoc(index, i); addDoc(index, i, fields); index.avg = index.sum / Math.max(1, index.N); }
function buildBM25(chunks) {
  const steps = bm25Steps(chunks); let r;
  do { r = steps.next(); } while (!r.done);
  return r.value;
}
function* bm25Steps(chunks) {
  const index = { postings: new Map(), len: new Array(chunks.length), docTf: new Array(chunks.length), sum: 0, avg: 0, N: chunks.length };
  for (let i = 0; i < chunks.length; i++) {
    addDoc(index, i, chunks[i].fields);
    if (i % 40 === 39) yield;
  }
  index.avg = index.sum / Math.max(1, chunks.length);
  return index;
}
// Runs a step generator on the event loop in slices of about 6 ms, so requests are answered in between.
async function slices(gen) {
  let r, t = Date.now();
  for (;;) {
    r = gen.next();
    if (r.done) return r.value;
    if (Date.now() - t > 6) { await new Promise((ok) => setImmediate(ok)); t = Date.now(); }
  }
}
function bm25(index, query) {
  const q = [...new Set(tokenize(query))], score = new Map(), hit = new Map();
  for (const t of q) {
    const p = index.postings.get(t); if (!p) continue;
    const idf = Math.log(1 + (index.N - p.size + 0.5) / (p.size + 0.5));
    for (const [i, tf] of p) {
      score.set(i, (score.get(i) || 0) + idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * index.len[i] / index.avg)));
      (hit.get(i) || hit.set(i, []).get(i)).push(t);
    }
  }
  return { ranked: [...score].sort((a, b) => b[1] - a[1]).map(([i]) => i), hit, terms: q };
}

const unit = (v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return Float32Array.from(v, (x) => x / n); };

// The embedding call, on Ollama's native API or an OpenAI compatible one.
const embedWith = (target, model, texts, signal) => require('./telemetry').wrap({ kind: 'embed', tier: 'local', model, items: texts.length }, () => embedWithRaw(target, model, texts, signal));
async function embedWithRaw(target, model, texts, signal) {
  if (target.kind === 'ollama') {
    const r = await fetch(`${target.url}/api/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts, truncate: true }), signal });
    if (!r.ok) throw new Error(`embedding failed: ${r.status}`);
    return (await r.json()).embeddings;
  }
  const r = await fetch(`${target.url}/v1/embeddings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts }), signal });
  if (!r.ok) throw new Error(`embedding failed: ${r.status}`);
  return (await r.json()).data.map((d) => d.embedding);
}

class RagIndex {
  // getTarget: () => the local server target (with .models) or null. embedFn(texts, kind) overrides it (tests).
  constructor({ graph, root, dataDir, getTarget = () => null, embedFn = null }) {
    Object.assign(this, { graph, root, dataDir, getTarget, embedFn });
    this.sig = null; this.chunks = []; this.bm = null; this.byId = new Map();
    this.model = null; this.dim = 0; this.vecs = new Map(); // chunk id -> Float32Array
    this.building = null; this.embedded = 0; this.edges = null;
    this.vh = new Map(); // chunk id -> hash of the text its vector was made from
    this.paused = false; this.yieldWhile = null; this.timer = null; this.dirtyDuring = false; this.live = false; this.stale = false; this.closed = false;
    this.memo = new Map(); this.memoAt = 0; this.progress = { done: 0, total: 0 };
  }
  // Embedding is low priority: it waits while paused, or while yieldWhile() says the local model has asked-for work.
  pause() { this.paused = true; }
  resume() { this.paused = false; }
  // Waits while paused or while something asked for is being read, but never longer than 15 s at a time: embedding is slow, not starved.
  async gate(signal) { const t0 = Date.now(); while ((this.paused || (this.yieldWhile?.() && Date.now() - t0 < 15000)) && !signal?.aborted) await new Promise((r) => setTimeout(r, 400)); }
  // Starts the background pass: BM25 is ready at once (refresh), code vectors follow, and later summaries re-embed their chunk.
  start(signal) { this.live = true; return this.build(signal); }
  // A summary arrived for some chunk: its vector is redone in one debounced batch with the others.
  touch(delay = 4000) {
    this.stale = true; // summaries changed in place: the next search patches those chunks
    if (!this.live) return;
    if (this.building) { this.dirtyDuring = true; return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.build(this.signal).catch(() => {}); }, delay);
    this.timer.unref?.();
  }
  paths() { return { bin: path.join(this.dataDir, 'rag-vectors.bin'), meta: path.join(this.dataDir, 'rag-meta.json') }; }
  // Summaries arrive while the app runs: the chunks are rebuilt when their number changed.
  writtenCount() {
    let written = 0;
    for (const f of Object.values(this.graph.files)) { if (f.llm) written++; for (const fn of f.functions || []) if (fn.llm) written++; }
    return written;
  }
  install(chunks, bm, written) {
    this.sig = written; this.chunks = chunks; this.bm = bm;
    this.byId = new Map(chunks.map((c, i) => [c.id, i]));
    const out = new Map(), inn = new Map();
    for (const e of this.graph.fnEdges || []) {
      (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e.to);
      (inn.get(e.to) || inn.set(e.to, []).get(e.to)).push(e.from);
    }
    this.edges = { out, inn };
  }
  // The first index is built in one go (a search needs something). After that a search never rebuilds: summaries that
  // changed are patched into their own chunks (a few ms, only those chunks are tokenized again), and when the shape of
  // the graph changed the whole index is rebuilt later in slices, with the old one answering meanwhile.
  refresh() {
    if (this.closed) return;
    if (!this.bm) {
      const written = this.writtenCount();
      if (Date.now() - this.memoAt > 60000) { this.memo = new Map(); this.memoAt = Date.now(); }
      const chunks = chunksOf(this.graph, this.root, this.memo);
      this.install(chunks, buildBM25(chunks), written);
      this.stale = false;
      return;
    }
    const written = this.writtenCount();
    if (this.sig === written && !this.stale) return;
    this.applyChanges(written);
  }
  // Walks the graph in chunk order and rebuilds only the chunks whose summary or doc differs. -> number changed, or -1 when the
  // graph no longer matches the chunks (a debounced full rebuild is scheduled).
  applyChanges(written) {
    const chunks = this.chunks; let i = 0, changed = 0;
    outer: {
      for (const f of Object.values(this.graph.files)) {
        let lines = null;
        for (const fn of f.functions || []) {
          const c = chunks[i];
          if (!c || c.file !== f.path || c.fn !== fn.name || c.line !== fn.line) break outer;
          if (c.fields.summary !== (fn.llm || fn.summary || '') || c.fields.doc !== (fn.doc || '')) {
            if (!lines) lines = this.root ? readLines(this.root, f.path, this.memo) : [];
            const nc = fnChunk(f, fn, lines); nc.id = c.id; nc.hash = sha(nc.text);
            chunks[i] = nc; updateDoc(this.bm, i, nc.fields); changed++;
          }
          i++;
        }
        const c = chunks[i];
        if (!c || c.file !== f.path || c.fn !== null) break outer;
        if (c.fields.summary !== (f.llm || f.summary || '') || c.fields.doc !== (f.header || '')) {
          const nc = fileChunk(f); nc.id = c.id; nc.hash = sha(nc.text);
          chunks[i] = nc; updateDoc(this.bm, i, nc.fields); changed++;
        }
        i++;
      }
      if (i !== chunks.length) break outer;
      this.sig = written; this.stale = false;
      return changed;
    }
    this.scheduleRebuild();
    return -1;
  }
  scheduleRebuild(delay = 300) {
    if (this.rebuildTimer || this.closed) return;
    this.rebuildTimer = setTimeout(() => { this.rebuildTimer = null; this.refreshAsync(true).catch(() => {}); }, delay);
    this.rebuildTimer.unref?.();
  }
  // The same, in slices of a few milliseconds with the event loop free in between: the background pass uses it, so
  // opening a repository never stalls the requests that arrive meanwhile. force: rebuild even when an index exists.
  async refreshAsync(force = false) {
    if (this.closed) return;
    if (this.bm && !force) { if (this.sig !== this.writtenCount() || this.stale) this.applyChanges(this.writtenCount()); return; }
    if (this.refreshing) return this.refreshing;
    const written = this.writtenCount();
    this.refreshing = (async () => {
      if (Date.now() - this.memoAt > 60000) { this.memo = new Map(); this.memoAt = Date.now(); }
      const out = [];
      await slices(chunkSteps(this.graph, this.root, this.memo, out));
      const bm = await slices(bm25Steps(out));
      if (!this.closed && (force || !this.bm)) { this.install(out, bm, written); this.stale = this.sig !== this.writtenCount(); }
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async embedder() {
    if (this.embedFn) { this.model = this.model || 'fake'; return { model: this.model, run: this.embedFn }; }
    const target = this.getTarget();
    if (!target?.url) return null;
    const model = await pickModel(target);
    if (!model) return null;
    this.model = model;
    return { model, run: (texts, kind, signal) => embedWith(target, model, texts.map((t) => prefix(model, kind === 'q' ? 'q' : 'd') + t), signal) };
  }
  // rag-vectors.bin: "CAR3", count u32, dim u32, model length u16, model, sha1 of the values (20), sha1 of rag-meta.json (20),
  // then count float32 scales and count*dim int8 values. The bin is written last and says what the meta must be and what its
  // own bytes must hash to: a crash between the two writes, a half written file or an embedding model switched to one with the
  // same dimension all fail the check, and the vectors are made again instead of being trusted.
  loadSaved(model) {
    const { bin, meta } = this.paths();
    try {
      const buf = fs.readFileSync(bin), metaText = fs.readFileSync(meta, 'utf8');
      const m = JSON.parse(metaText);
      if (!m || !m.dim || !Array.isArray(m.ids) || m.model !== model) return new Map();
      const n = m.ids.length;
      let body;
      if (buf.length >= 4 && buf.toString('latin1', 0, 4) === MAGIC) {
        const count = buf.readUInt32LE(4), dim = buf.readUInt32LE(8), ml = buf.readUInt16LE(12);
        const name = buf.toString('utf8', 14, 14 + ml);
        const at = 14 + ml;
        const bodySha = buf.subarray(at, at + 20), metaSha = buf.subarray(at + 20, at + 40);
        body = buf.subarray(at + 40);
        if (name !== model || count !== n || dim !== m.dim || body.length !== count * 4 + count * dim) return new Map();
        if (!sha1(metaText).equals(metaSha) || !sha1(body).equals(bodySha)) return new Map();
      } else {
        if (!m.q8 || buf.length !== n * 4 + n * m.dim) return new Map(); // the first format had no checks: only an exactly sized file is believed
        body = buf;
      }
      const out = new Map();
      const copy = Buffer.from(body); // aligned copy
      const scales = new Float32Array(copy.buffer, copy.byteOffset, n), q = new Int8Array(copy.buffer, copy.byteOffset + n * 4, n * m.dim);
      m.ids.forEach((id, i) => out.set(id, { hash: m.hashes[i], vec: dequantize(q.subarray(i * m.dim, (i + 1) * m.dim), scales[i]) }));
      this.dim = m.dim;
      return out;
    } catch { return new Map(); }
  }
  // Embeds the chunks whose content changed; safe to call again. Never throws: no model means lexical only.
  build(signal) {
    if (signal) this.signal = signal;
    if (this.building) return this.building;
    this.building = (async () => {
      await this.refreshAsync();
      const em = this.closed ? null : await this.embedder();
      if (!em || this.closed) return 0;
      const saved = this.loadSaved(em.model), todo = [], keep = new Set();
      if (this.vmodel !== em.model) { this.vecs = new Map(); this.vh = new Map(); this.vmodel = em.model; }
      for (const c of this.chunks) {
        keep.add(c.id);
        if (this.vh.get(c.id) === c.hash && this.vecs.has(c.id)) continue;
        const s = saved.get(c.id);
        if (s && s.hash === c.hash) { this.vecs.set(c.id, s.vec); this.vh.set(c.id, c.hash); } else todo.push(c);
      }
      // Functions that more of the code calls first: a partial index is already the useful part.
      const fan = (c) => (c.fn ? this.edges.inn.get(c.id)?.length || 0 : -1);
      todo.sort((a, b) => fan(b) - fan(a));
      this.progress = { done: 0, total: todo.length };
      let batches = 0;
      for (let i = 0; i < todo.length && !signal?.aborted && !this.closed; i += 48) {
        await this.gate(signal);
        if (signal?.aborted || this.closed) break;
        const batch = todo.slice(i, i + 48);
        const v = await em.run(batch.map((c) => c.text.slice(0, 1500)), 'd', signal);
        batch.forEach((c, j) => { const u = unit(v[j]); this.dim = u.length; this.vecs.set(c.id, u); this.vh.set(c.id, c.hash); });
        this.embedded += batch.length; this.progress.done += batch.length;
        if (++batches % 10 === 0) this.save();
      }
      for (const id of [...this.vecs.keys()]) if (!keep.has(id)) { this.vecs.delete(id); this.vh.delete(id); }
      if (!signal?.aborted && !this.closed) this.save();
      return this.vecs.size;
    })().catch(() => 0).finally(() => { this.building = null; if (this.dirtyDuring) { this.dirtyDuring = false; this.touch(1500); } });
    return this.building;
  }
  save() {
    if (this.closed) return; // an index of a repository that is no longer open writes nothing
    try {
      const ids = this.chunks.filter((c) => this.vecs.has(c.id) && this.vecs.get(c.id).length === this.dim); if (!ids.length) return;
      const n = ids.length, scales = new Float32Array(n), q = new Int8Array(n * this.dim);
      ids.forEach((c, i) => { const r = quantize(this.vecs.get(c.id)); scales[i] = r.scale; q.set(r.q, i * this.dim); });
      const { bin, meta } = this.paths();
      const metaText = JSON.stringify({ version: 3, q8: 1, model: this.model, dim: this.dim, ids: ids.map((c) => c.id), hashes: ids.map((c) => this.vh.get(c.id) || c.hash) });
      const body = Buffer.concat([Buffer.from(scales.buffer), Buffer.from(q.buffer)]); // 4x smaller than float32
      const name = Buffer.from(String(this.model || ''), 'utf8'), head = Buffer.alloc(14);
      head.write(MAGIC, 0, 'latin1'); head.writeUInt32LE(n, 4); head.writeUInt32LE(this.dim, 8); head.writeUInt16LE(name.length, 12);
      writeAtomic(meta, metaText); // the bin goes last: it vouches for this meta
      writeAtomic(bin, Buffer.concat([head, name, sha1(body), sha1(metaText), body]));
    } catch {}
  }
  // The repository was closed or replaced: nothing from this index may write or start work any more.
  close() {
    this.closed = true; this.live = false;
    clearTimeout(this.timer); clearTimeout(this.rebuildTimer); this.timer = this.rebuildTimer = null;
  }
  get semantic() { return this.vecs.size > 0; }
  // Meaning search for the palette: the closest functions by vector alone, waiting a few seconds for the first vectors.
  async meaning(q, k = 8, wait = 8000) {
    this.refresh();
    const t0 = Date.now();
    while (!this.semantic && this.live && this.building && Date.now() - t0 < wait) await new Promise((r) => setTimeout(r, 150));
    if (!this.semantic) return { off: true, results: [] };
    const qv = await this.embedQuery(q);
    if (!qv || qv.length !== this.dim) return { off: true, results: [] };
    const sims = [];
    this.chunks.forEach((c, i) => { if (!c.fn) return; const v = this.vecs.get(c.id); if (!v) return; let s = 0; for (let j = 0; j < v.length; j++) s += qv[j] * v[j]; sims.push([s, c]); });
    sims.sort((a, b) => b[0] - a[0]);
    return { model: this.model, indexed: this.vecs.size, partial: this.progress.done < this.progress.total, results: sims.slice(0, k).map(([s, c]) => ({ id: c.id, name: c.fn, file: c.file, text: c.fields.summary, score: +s.toFixed(3) })) };
  }
  // The query as a unit vector, or null when there is no embedding model (or it fails).
  async embedQuery(q) {
    try {
      const em = await this.embedder(); if (!em) return null;
      const [v] = await em.run([String(q).slice(0, 1000)], 'q');
      return unit(v);
    } catch { return null; }
  }
  // -> [{file, fn, line, score (0..1), why}], best first, at most 3 per file.
  async search(query, { k = 20, qvec } = {}) {
    this.refresh();
    const lex = bm25(this.bm, query);
    const fused = new Map(), why = new Map();
    lex.ranked.slice(0, 60).forEach((i, r) => { fused.set(i, 1 / (RRF_K + r + 1)); why.set(i, ['words ' + lex.hit.get(i).slice(0, 4).join(', ')]); });
    if (this.semantic) {
      const qv = qvec || await this.embedQuery(query);
      if (qv && qv.length === this.dim) {
        const sims = [];
        this.chunks.forEach((c, i) => { const v = this.vecs.get(c.id); if (!v) return; let s = 0; for (let j = 0; j < v.length; j++) s += qv[j] * v[j]; sims.push([i, s]); });
        sims.sort((a, b) => b[1] - a[1]);
        sims.slice(0, 60).forEach(([i, s], r) => { fused.set(i, (fused.get(i) || 0) + 1 / (RRF_K + r + 1)); (why.get(i) || why.set(i, []).get(i)).push('meaning ' + s.toFixed(2)); });
      }
    }
    if (!fused.size) return [];
    const top = Math.max(...fused.values());
    const score = new Map([...fused].map(([i, s]) => [i, s / top]));
    // Direct callers and callees of the best function hits come along with a decayed score.
    const best = [...score].sort((a, b) => b[1] - a[1]).slice(0, 8);
    for (const [i, s] of best) {
      const id = this.chunks[i].id;
      const fan = (to) => 1 / Math.log2(2 + (this.edges.inn.get(to)?.length || 0));
      for (const [list, f, tag] of [[this.edges.out.get(id), 0.5, 'called by'], [this.edges.inn.get(id), 0.4, 'calls']]) {
        for (const other of list || []) {
          const j = this.byId.get(other); if (j == null) continue;
          const add = s * f * (tag === 'called by' ? fan(other) : 1);
          score.set(j, Math.max(score.get(j) || 0, add) + (score.has(j) ? 0.05 * s : 0));
          if (!fused.has(j)) (why.get(j) || why.set(j, []).get(j)).push(`${tag === 'called by' ? 'called by' : 'calls'} ${this.chunks[i].fn || this.chunks[i].file}`);
        }
      }
    }
    // Group by file: a file with several matching chunks is a stronger lead.
    const perFile = new Map();
    for (const [i, s] of score) { const f = this.chunks[i].file; (perFile.get(f) || perFile.set(f, []).get(f)).push([i, s]); }
    const rows = [];
    for (const list of perFile.values()) {
      list.sort((a, b) => b[1] - a[1]);
      const bonus = 0.1 * Math.min(2, list.length - 1);
      list.slice(0, 3).forEach(([i, s], n) => rows.push({ i, s: s + (n === 0 ? bonus : 0) }));
    }
    rows.sort((a, b) => b.s - a.s);
    const max = rows[0].s || 1;
    return rows.slice(0, k).map(({ i, s }) => {
      const c = this.chunks[i];
      return { file: c.file, fn: c.fn, line: c.line, score: +(s / max).toFixed(3), why: (why.get(i) || []).join('; '), id: c.id };
    });
  }
  chunkText(id) { const i = this.byId.get(id); return i == null ? '' : this.chunks[i].text; }
}

// Search results as the Ask the map list: one row per file with the old fields.
function filesFrom(graph, hits, query) {
  const q = [...new Set(tokenize(query))], byFile = new Map();
  for (const h of hits) {
    const r = byFile.get(h.file) || byFile.set(h.file, { file: h.file, score: 0, direct: 0, role: 'supporting', why: [], fns: [], strings: [] }).get(h.file);
    r.score = Math.max(r.score, h.score);
    if (h.fn && !r.fns.includes(h.fn)) r.fns.push(h.fn);
    if (h.why && !r.why.includes(h.why)) r.why.push(h.why);
  }
  return [...byFile.values()].map((r) => {
    const f = graph.files[r.file];
    r.strings = (f?.strings || []).filter((s) => q.some((t) => tokenize(s).includes(t))).slice(0, 4);
    r.direct = r.score;
    r.role = r.score >= 0.45 ? 'core' : 'supporting';
    r.why = [r.fns.length ? 'fn ' + r.fns.slice(0, 4).join(', ') : '', r.strings.length ? 'text "' + r.strings.slice(0, 3).join('", "') + '"' : '', ...r.why].filter(Boolean).slice(0, 3).join('; ');
    r.fns = r.fns.slice(0, 6);
    return r;
  }).sort((a, b) => b.score - a.score);
}

// The retrieved chunks as context for a model: each with its place, summary and the head of its code.
function contextBlock(index, hits, maxChars = 8000) {
  let out = '', used = 0;
  for (const h of hits) {
    const t = `### ${h.file}:${h.line}${h.fn ? ` ${h.fn}` : ''}\n${index.chunkText(h.id).split('\n').slice(1).join('\n').slice(0, 1400)}\n`;
    if (used + t.length > maxChars) break;
    out += t + '\n'; used += t.length;
  }
  return out.trim();
}

// ---- Local-first answering ----
const ANSWER_SCHEMA = { type: 'object', properties: { answer: { type: 'string' }, cites: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'integer' } }, required: ['file', 'line'] } }, confident: { type: 'boolean' } }, required: ['answer', 'cites', 'confident'] };
const ANSWER_SYSTEM = `You answer one question about a codebase using only the numbered code excerpts you are given. Pick the excerpts that matter, then answer in 2 to 4 plain sentences. Cite the places you used in cites as file and line, copied from the excerpt headings. Mention only names that appear in the excerpts. If the excerpts do not show the answer, set confident to false.`;

// What a check of the model's answer says: every cite is a real file and line, and every code name
// it mentions exists in the excerpts shown.
function verify(graph, out, shown, invented) {
  if (!out || typeof out.answer !== 'string' || out.answer.trim().length < 15) return false;
  if (!out.confident || !Array.isArray(out.cites) || !out.cites.length) return false;
  for (const c of out.cites) {
    const f = graph.files[c?.file];
    if (!f || !Number.isInteger(c.line) || c.line < 1 || c.line > Math.max(f.loc || 0, ...(f.functions || []).map((x) => x.end || x.line))) return false;
  }
  return !invented(out.answer, shown).length;
}

// Asks the local model with the top chunks. -> { text, cites } or null (not sure, wrong, or no model).
async function answerLocal({ index, graph, question, target, hits, chat, invented, signal }) {
  const use = hits.slice(0, 18);
  if (!use.length || !target?.ok) return null;
  const shown = contextBlock(index, use, 9000);
  let raw;
  try { raw = await chat(target, ANSWER_SYSTEM, `Question: ${question}\n\nExcerpts:\n${shown}`, { maxTokens: 400, json: ANSWER_SCHEMA, ctx: 6144, signal }); } catch { return null; }
  let out; try { out = JSON.parse(raw); } catch { return null; }
  if (!verify(graph, out, shown, invented)) return null;
  const cites = out.cites.slice(0, 6).map((c) => ({ file: c.file, line: c.line }));
  const text = out.answer.trim() + '\n\n' + cites.map((c) => `- \`${c.file}:${c.line}\``).join('\n');
  return { text, cites };
}

// ---- Streamed local answer ----
// The same question, written as plain text and shown word by word. It is checked once it is complete:
// every `file:line` it cites is real and every code name it mentions is in the excerpts. An answer that
// starts with NOT SURE is not shown (nothing is streamed before the first words are known).
const STREAM_SYSTEM = `You answer one question about a codebase using only the code excerpts you are given. Answer in 2 to 4 plain sentences. Cite the places you used as \`file:line\`, copied from the excerpt headings. Mention only names that appear in the excerpts. If the excerpts do not show the answer, reply with exactly: NOT SURE`;

// -> { text, verified, cites, unsure }. onText gets the visible text as it arrives.
async function answerLocalStream({ index, graph, question, target, hits, stream, invented, signal, onText = () => {} }) {
  const use = hits.slice(0, 18);
  if (!use.length || !target?.ok) return null;
  const shown = contextBlock(index, use, 9000);
  let head = '', open = false;
  const feed = (piece) => {
    if (open) return onText(piece);
    head += piece;
    if (head.length < 9 && !/[.!?]/.test(head)) return; // too early to tell whether it starts with NOT SURE
    if (/^\s*not sure/i.test(head)) return; // held back, never shown
    open = true; onText(head); head = '';
  };
  let text;
  try { text = await stream(target, STREAM_SYSTEM, `Question: ${question}\n\nExcerpts:\n${shown}`, { maxTokens: 400, ctx: 6144, signal, onText: feed }); } catch { return null; }
  if (!text || /^\s*not sure/i.test(text)) return { text: '', unsure: true, verified: false, cites: [] };
  if (!open) { open = true; onText(head); head = ''; } // a very short answer
  const cites = [...new Set([...text.matchAll(/`([^`\s:]+):(\d+)(?:-\d+)?`/g)].map((m) => `${m[1]}:${m[2]}`))].map((s) => { const i = s.lastIndexOf(':'); return { file: s.slice(0, i), line: +s.slice(i + 1) }; });
  const realCite = (c) => { const f = graph.files[c.file]; return !!f && c.line >= 1 && c.line <= Math.max(f.loc || 0, ...(f.functions || []).map((x) => x.end || x.line)); };
  // The model rarely writes file:line: the places it names are the retrieved functions whose names appear in the answer.
  const word = (t, n) => { for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + 1)) { const p = t[i - 1], q = t[i + n.length]; if (!(p && /[A-Za-z0-9_$]/.test(p)) && !(q && /[A-Za-z0-9_$]/.test(q))) return true; } return false; };
  for (const h of use) if (h.fn && h.fn.length > 3 && word(text, h.fn) && !cites.some((c) => c.file === h.file && c.line === h.line)) cites.push({ file: h.file, line: h.line });
  const verified = text.length >= 15 && cites.every(realCite) && !invented(text.replace(/`[^`\s:]+:\d+(?:-\d+)?`/g, ''), shown).length;
  return { text, verified, cites: cites.filter(realCite).slice(0, 6), unsure: false };
}

module.exports = { RagIndex, tokenize, chunksOf, buildBM25, bm25, filesFrom, contextBlock, answerLocal, answerLocalStream, verify, ANSWER_SCHEMA };
