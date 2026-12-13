// Hybrid code retrieval: one chunk per function and per file, ranked by BM25 over code-aware tokens
// and (when an embedding model is installed) by cosine similarity, fused with reciprocal rank
// fusion, then widened to the direct callers and callees of the best hits and grouped by file.
// Vectors live in the repository's data dir (rag-vectors.bin + rag-meta.json); only chunks whose
// content hash changed are embedded again. Without an embedding model it is lexical only.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pickModel, prefix } = require('./meaning');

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
// camelCase, snake_case, kebab-case and paths become lowercase stems; stopwords drop out.
function tokenize(text) {
  return String(text || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t)).map(stem);
}

const HEAD_LINES = 25;
const WEIGHT = { name: 4, path: 2, summary: 2, doc: 1.5, code: 1 };
const K1 = 1.2, B = 0.75, RRF_K = 60;

const readLines = (root, rel, memo) => {
  if (!memo.has(rel)) { let t = ''; try { t = fs.readFileSync(path.join(root, rel), 'utf8'); } catch {} memo.set(rel, t.split('\n')); }
  return memo.get(rel);
};

// All chunks of a graph. root is the repository folder (code is read from there; without it only
// the map's own text is used).
function chunksOf(graph, root) {
  const out = [], memo = new Map();
  for (const f of Object.values(graph.files)) {
    const lines = root ? readLines(root, f.path, memo) : [];
    for (const fn of f.functions || []) {
      const summary = fn.llm || fn.summary || '';
      const head = lines.slice(Math.max(0, fn.line - 1), Math.min(fn.end || fn.line, fn.line - 1 + HEAD_LINES)).join('\n');
      const text = `${f.path}#${fn.name}(${fn.params || ''}) line ${fn.line}\n${summary ? `Summary: ${summary}\n` : ''}${fn.doc ? `Doc: ${fn.doc}\n` : ''}${head}`;
      out.push({ id: `${f.path}#${fn.name}`, file: f.path, fn: fn.name, line: fn.line, text, fields: { name: `${fn.name} ${fn.params || ''}`, path: f.path.replace(/\.[^.]+$/, ''), summary, doc: fn.doc || '', code: head } });
    }
    const exports = Object.keys(f.exports || {}).join(' ');
    const text = `${f.path} (file)\n${f.header ? `Header: ${f.header}\n` : ''}${exports ? `Exports: ${exports}\n` : ''}${f.llm || f.summary ? `Summary: ${f.llm || f.summary}\n` : ''}`;
    out.push({ id: f.path, file: f.path, fn: null, line: 1, text, fields: { name: exports, path: f.path.replace(/\.[^.]+$/, ''), summary: f.llm || f.summary || '', doc: f.header || '', code: (f.strings || []).slice(0, 30).join(' ') } });
  }
  const seen = new Set();
  for (const c of out) { if (seen.has(c.id)) c.id = `${c.id}@${c.line}`; seen.add(c.id); c.hash = sha(c.text); }
  return out;
}

// Inverted index with field weights.
function buildBM25(chunks) {
  const postings = new Map(), len = new Array(chunks.length);
  chunks.forEach((c, i) => {
    const tf = new Map(); let n = 0;
    for (const [k, v] of Object.entries(c.fields)) for (const t of tokenize(v)) { tf.set(t, (tf.get(t) || 0) + WEIGHT[k]); n += WEIGHT[k]; }
    len[i] = n;
    for (const [t, w] of tf) { if (!postings.has(t)) postings.set(t, []); postings.get(t).push([i, w]); }
  });
  const avg = len.reduce((a, b) => a + b, 0) / Math.max(1, len.length);
  return { postings, len, avg, N: chunks.length };
}
function bm25(index, query) {
  const q = [...new Set(tokenize(query))], score = new Map(), hit = new Map();
  for (const t of q) {
    const p = index.postings.get(t); if (!p) continue;
    const idf = Math.log(1 + (index.N - p.length + 0.5) / (p.length + 0.5));
    for (const [i, tf] of p) {
      score.set(i, (score.get(i) || 0) + idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * index.len[i] / index.avg)));
      (hit.get(i) || hit.set(i, []).get(i)).push(t);
    }
  }
  return { ranked: [...score].sort((a, b) => b[1] - a[1]).map(([i]) => i), hit, terms: q };
}

const unit = (v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return Float32Array.from(v, (x) => x / n); };

// The embedding call, on Ollama's native API or an OpenAI compatible one.
async function embedWith(target, model, texts, signal) {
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
  }
  paths() { return { bin: path.join(this.dataDir, 'rag-vectors.bin'), meta: path.join(this.dataDir, 'rag-meta.json') }; }
  // Summaries arrive while the app runs: the chunks are rebuilt when their number changed.
  refresh() {
    let written = 0;
    for (const f of Object.values(this.graph.files)) { if (f.llm) written++; for (const fn of f.functions || []) if (fn.llm) written++; }
    if (this.sig === written && this.bm) return;
    this.sig = written;
    this.chunks = chunksOf(this.graph, this.root);
    this.byId = new Map(this.chunks.map((c, i) => [c.id, i]));
    this.bm = buildBM25(this.chunks);
    const out = new Map(), inn = new Map();
    for (const e of this.graph.fnEdges || []) {
      (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e.to);
      (inn.get(e.to) || inn.set(e.to, []).get(e.to)).push(e.from);
    }
    this.edges = { out, inn };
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
  loadSaved(model) {
    const { bin, meta } = this.paths();
    try {
      const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
      if (m.model !== model || !m.dim) return new Map();
      const buf = fs.readFileSync(bin);
      const all = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
      const out = new Map();
      m.ids.forEach((id, i) => { if ((i + 1) * m.dim <= all.length) out.set(id, { hash: m.hashes[i], vec: Float32Array.from(all.subarray(i * m.dim, (i + 1) * m.dim)) }); });
      this.dim = m.dim;
      return out;
    } catch { return new Map(); }
  }
  // Embeds the chunks whose content changed; safe to call again. Never throws: no model means lexical only.
  build(signal) {
    if (this.building) return this.building;
    this.building = (async () => {
      this.refresh();
      const em = await this.embedder();
      if (!em) return 0;
      const saved = this.loadSaved(em.model), todo = [];
      this.vecs = new Map();
      for (const c of this.chunks) { const s = saved.get(c.id); if (s && s.hash === c.hash) this.vecs.set(c.id, s.vec); else todo.push(c); }
      for (let i = 0; i < todo.length && !signal?.aborted; i += 32) {
        const batch = todo.slice(i, i + 32);
        const v = await em.run(batch.map((c) => c.text.slice(0, 1500)), 'd', signal);
        batch.forEach((c, j) => { const u = unit(v[j]); this.dim = u.length; this.vecs.set(c.id, u); });
        this.embedded += batch.length;
      }
      if (!signal?.aborted) this.save();
      return this.vecs.size;
    })().catch(() => 0).finally(() => { this.building = null; });
    return this.building;
  }
  save() {
    try {
      const ids = this.chunks.filter((c) => this.vecs.has(c.id)); if (!ids.length) return;
      const all = new Float32Array(ids.length * this.dim);
      ids.forEach((c, i) => all.set(this.vecs.get(c.id), i * this.dim));
      const { bin, meta } = this.paths();
      fs.writeFileSync(bin, Buffer.from(all.buffer));
      fs.writeFileSync(meta, JSON.stringify({ version: 1, model: this.model, dim: this.dim, ids: ids.map((c) => c.id), hashes: ids.map((c) => c.hash) }));
    } catch {}
  }
  get semantic() { return this.vecs.size > 0; }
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

module.exports = { RagIndex, tokenize, chunksOf, buildBM25, bm25, filesFrom, contextBlock, answerLocal, verify, ANSWER_SCHEMA };
