// Search by meaning, offline: every function's name and its one line (Qwen's, the cloud's or the
// static summary) is turned into a vector by a small local embedding model; a question is matched
// by cosine similarity, with a small bonus for words of the question in the name. Vectors are saved
// per repository, keyed by the text, so only new or changed lines are embedded again.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Preferred embedding models, best first (any other installed embedding model is used after these).
const EMBED_LADDER = ['nomic-embed-text', 'embeddinggemma', 'snowflake-arctic-embed2', 'mxbai-embed-large', 'bge-m3', 'all-minilm'];
const isEmbed = (id) => /embed|minilm|bge|arctic|e5-|gte-/i.test(id);
// Models trained with instructions for queries and documents.
function prefix(model, kind) {
  if (/nomic/.test(model)) return kind === 'q' ? 'search_query: ' : 'search_document: ';
  if (/embeddinggemma/.test(model)) return kind === 'q' ? 'task: search result | query: ' : 'title: none | text: ';
  if (/mxbai|snowflake|arctic/.test(model)) return kind === 'q' ? 'Represent this sentence for searching relevant passages: ' : '';
  return '';
}
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const words = (t) => String(t).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);

async function pickModel(target) {
  if (process.env.CODEARCH_EMBED_MODEL) return process.env.CODEARCH_EMBED_MODEL;
  const ids = (target?.models || []).filter(isEmbed);
  const norm = (id) => id.replace(/:latest$/, '');
  for (const m of EMBED_LADDER) { const hit = ids.find((id) => norm(id) === m || norm(id).startsWith(m + ':')); if (hit) return hit; }
  return ids[0] || null;
}

const embed = (target, model, texts, signal) => require('./telemetry').wrap({ kind: 'embed', tier: 'local', model, items: texts.length }, () => embedRaw(target, model, texts, signal));
async function embedRaw(target, model, texts, signal) {
  if (target.kind === 'ollama') {
    const r = await fetch(`${target.url}/api/embed`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts, truncate: true }), signal });
    if (!r.ok) throw new Error(`embedding failed: ${r.status}`);
    return (await r.json()).embeddings;
  }
  const r = await fetch(`${target.url}/v1/embeddings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: texts }), signal });
  if (!r.ok) throw new Error(`embedding failed: ${r.status}`);
  return (await r.json()).data.map((d) => d.embedding);
}
const unit = (v) => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return Float32Array.from(v, (x) => x / n); };
const { packVec: pack, unpackVec: unpack, writeAtomic } = require('./pack'); // int8 with a scale per vector; old float32 text is still read

class MeaningIndex {
  constructor({ graph, cacheDir, target }) { this.graph = graph; this.cacheDir = cacheDir; this.target = target; this.items = new Map(); this.model = null; this.building = null; this.store = null; this.closed = false; }
  // The repository was closed or replaced: this index writes nothing and starts no more work.
  close() { this.closed = true; }
  docs() {
    const out = [];
    for (const f of Object.values(this.graph.files)) for (const fn of f.functions) {
      const line = fn.llm || fn.summary || '';
      out.push({ id: `${f.path}#${fn.name}`, name: fn.name, file: f.path, text: line, doc: `${words(fn.name).join(' ')} (${f.path}): ${line}`.slice(0, 600) });
    }
    return out;
  }
  // Embeds what is missing, in batches; safe to call again (only new or changed lines are sent).
  build(signal) {
    if (this.building) return this.building;
    this.building = (async () => {
      const picked = await pickModel(this.target);
      if (!picked || this.closed) return 0;
      // A different embedding model (even one with the same number of dimensions) makes every saved vector meaningless.
      if (this.model && this.model !== picked) { this.items = new Map(); this.store = null; }
      this.model = picked;
      const file = path.join(this.cacheDir, 'embeddings.json');
      if (!this.store) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); this.store = s.model === this.model && s.v && typeof s.v === 'object' ? s : { model: this.model, v: {} }; } catch { this.store = { model: this.model, v: {} }; } }
      const docs = this.docs(), todo = [];
      for (const d of docs) { const k = hash(d.doc); if (this.store.v[k]) this.items.set(d.id, { ...d, vec: unpack(this.store.v[k]) }); else todo.push({ ...d, k }); }
      const pre = prefix(this.model, 'd');
      for (let i = 0; i < todo.length && !signal?.aborted && !this.closed; i += 48) {
        const batch = todo.slice(i, i + 48);
        const vecs = await embed(this.target, this.model, batch.map((d) => pre + d.doc), signal);
        batch.forEach((d, j) => { const u = unit(vecs[j]); this.store.dim = u.length; this.store.v[d.k] = pack(u); this.items.set(d.id, { ...d, vec: u }); });
        if (i % 480 === 0) this.save();
      }
      // Lines that no longer exist drop out of the saved store.
      const keep = new Set(docs.map((d) => hash(d.doc)));
      for (const k of Object.keys(this.store.v)) if (!keep.has(k)) delete this.store.v[k];
      this.save();
      return this.items.size;
    })().finally(() => { this.building = null; });
    return this.building;
  }
  save() { if (this.closed) return; try { writeAtomic(path.join(this.cacheDir, 'embeddings.json'), JSON.stringify({ ...this.store, v2: 1, model: this.model })); } catch {} }
  async search(q, k = 8) {
    const picked = await pickModel(this.target);
    if (!picked) return { off: true, results: [] };
    if (picked !== this.model || !this.items.size) await this.build(); // a changed model rebuilds everything
    if (!this.model) return { off: true, results: [] };
    const [v] = await embed(this.target, this.model, [prefix(this.model, 'q') + q]);
    const qv = unit(v), qw = new Set(words(q));
    const scored = [];
    for (const it of this.items.values()) {
      if (it.vec.length !== qv.length) continue;
      let s = 0; for (let i = 0; i < qv.length; i++) s += qv[i] * it.vec[i];
      const nw = words(it.name); if (nw.some((w) => qw.has(w))) s += 0.04;
      scored.push([s, it]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    return { model: this.model, indexed: this.items.size, results: scored.slice(0, k).map(([s, it]) => ({ id: it.id, name: it.name, file: it.file, text: it.text, score: +s.toFixed(3) })) };
  }
}

module.exports = { MeaningIndex, pickModel, prefix, EMBED_LADDER, isEmbed };
