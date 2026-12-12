// Summaries already written for this repo (by the local model or the cloud), kept per function
// with a hash of its code. When the repo is opened again they are put back at once, without asking
// any model, for every function whose code has not changed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Link, module link and area notes are kept with a signature of what they were written from (the
// names used across the link, the files in the parts), so a changed structure drops them.
const sig = (x) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12);
const mod = (graph, id) => graph.modules?.find((m) => String(m.id) === String(id));
function noteSig(graph, kind, key) {
  if (kind === 'link') {
    const i = key.indexOf('>'), a = key.slice(0, i), b = key.slice(i + 1);
    const e = graph.edges?.find((x) => x.from === a && x.to === b);
    const calls = (graph.fnEdges || []).filter((x) => x.from.startsWith(a + '#') && x.to.startsWith(b + '#')).map((x) => x.from + '>' + x.to).sort();
    return e || calls.length ? sig([e?.names || [], calls]) : null;
  }
  if (kind === 'mlink') { const [x, y] = key.split('>'), A = mod(graph, x), B = mod(graph, y); return A && B ? sig([[...A.files].sort(), [...B.files].sort()]) : null; }
  if (kind === 'call') {
    const m = key.match(/^(.+?#[^>]+)>(.+#.+)$/); if (!m) return null;
    const fnOf = (id) => { const i = id.indexOf('#'); return graph.files[id.slice(0, i)]?.functions.find((x) => x.name === id.slice(i + 1)); };
    const A = fnOf(m[1]), B = fnOf(m[2]);
    return A && B && (A.out || []).includes(m[2]) ? sig([A.end - A.line, A.complexity, (A.outUse || {})[m[2]] || [], B.params]) : null;
  }
  if (kind === 'area') { const ar = graph.areas?.find((a) => String(a.id) === key); return ar ? sig((ar.modules || []).map((id) => [...(mod(graph, id)?.files || [])].sort())) : null; }
  if (kind === 'idea') { const x = (graph.ideas || []).find((i) => i.id === key); return x ? sig([...x.functions].sort().slice(0, 40)) : null; }
  return null;
}
const NOTE = { link: 'linkNotes', mlink: 'moduleLinkNotes', call: 'callNotes' };

const fileHash = (lines) => crypto.createHash('sha1').update(lines.join('\n')).digest('hex').slice(0, 12);
const codeHash = (lines, fn) => crypto.createHash('sha1').update(lines.slice(fn.line - 1, fn.end || fn.line).join('\n')).digest('hex').slice(0, 12);

class Applied {
  constructor(file, root) { this.file = file; this.root = root; this.data = {}; this.timer = null; try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} }
  lines(p) { (this._src ||= new Map()); if (!this._src.has(p)) { try { this._src.set(p, fs.readFileSync(path.join(this.root, p), 'utf8').split('\n')); } catch { this._src.set(p, []); } } return this._src.get(p); }
  // Remember one update (same shape as the update stream: kind, id and fields).
  record(graph, u) {
    if (u.kind === 'fn') {
      const i = u.id.indexOf('#'), p = u.id.slice(0, i), fn = graph.files[p]?.functions.find((x) => x.name === u.id.slice(i + 1));
      if (!fn) return;
      const prev = this.data[u.id] || {};
      // A local line never replaces a cloud one already saved.
      const text = u.text && !(prev.by === 'cloud' && u.by !== 'cloud') ? { llm: u.text, by: u.by || 'local' } : {};
      this.data[u.id] = { ...prev, h: codeHash(this.lines(p), fn), ...text, ...(u.how ? { how: u.how } : {}),
        ...(u.read ? { read: u.read === 'cloud' || prev.read === 'cloud' ? 'cloud' : 'local' } : {}), ...(u.deep ? { deep: 1 } : {}), ...(u.local ? { local: u.local } : {}), ...(u.howLocal ? { howLocal: u.howLocal } : {}),
        ...(u.tier ? { tier: u.tier, tierBy: u.tierBy, tierWhy: u.tierWhy } : {}) };
    } else if (u.kind === 'file' && graph.files[u.id]) this.data['file:' + u.id] = { llm: u.text, deps: graph.files[u.id].functions.length };
    else if (u.kind === 'conc' && graph.files[u.id]) this.data['conc:' + u.id] = { items: u.items || [], h: fileHash(this.lines(u.id)) };
    else if (u.kind === 'check') this.data['check:' + u.id] = u.ok ? { ok: true, file: u.file, line: u.line, h: fileHash(this.lines(u.file)) } : { ok: false };
    else if (u.kind === 'lib') this.data['lib:' + u.id] = { llm: u.text || null };
    else if (u.kind === 'idea' && u.name && u.what) { const h = noteSig(graph, 'idea', u.id); if (h) this.data['idea:' + u.id] = { name: u.name, what: u.what, h }; else return; }
    else if (['link', 'mlink', 'area', 'call'].includes(u.kind) && u.text) { const h = noteSig(graph, u.kind, u.id); if (h) this.data[`${u.kind}:${u.id}`] = { llm: u.text, h }; else return; }
    this.save();
  }
  save() { clearTimeout(this.timer); this.timer = setTimeout(() => { try { fs.writeFileSync(this.file, JSON.stringify(this.data)); } catch {} }, 500); }
  // Put saved summaries back onto a fresh graph; returns how many functions got one.
  apply(graph) {
    let n = 0;
    for (const [key, v] of Object.entries(this.data)) {
      // Answers saved before whole-sentence handling may stop mid sentence: drop them to be written again.
      if (v.llm && /(\.\.\.|[^.!?)"'\s])$/.test(String(v.llm).trim())) delete v.llm;
      if (key.startsWith('conc:')) { const p = key.slice(5), f = graph.files[p]; if (f && v.h === fileHash(this.lines(p))) { f.llmConcepts = v.items; require('./concepts').addFound(graph, p, v.items, 'local'); } continue; }
      if (key.startsWith('check:')) {
        const id = key.slice(6), pe = (graph.possible || []).find((x) => x.id === id);
        if (!pe) continue;
        if (!v.ok) { pe.checked = { ok: false }; continue; }
        if (graph.files[v.file] && v.h === fileHash(this.lines(v.file))) {
          const items = [{ id, line: v.line, why: 'the local model checked the lines the catalog pointed at' }];
          graph.files[v.file].llmConcepts = [...(graph.files[v.file].llmConcepts || []), ...items];
          require('./concepts').addFound(graph, v.file, items, 'local');
          pe.checked = { ok: true, file: v.file, line: v.line };
        }
        continue;
      }
      if (key.startsWith('lib:')) { const l = (graph.deps?.libs || []).find((x) => x.id === key.slice(4)); if (l && !l.what) l.llm = v.llm; continue; }
      if (key.startsWith('file:')) { const f = graph.files[key.slice(5)]; if (f && v.llm) f.llm = v.llm; continue; }
      if (key.startsWith('idea:')) { if (v.name && noteSig(graph, 'idea', key.slice(5)) === v.h) (graph.ideaNotes ||= {})[key.slice(5)] = { name: v.name, what: v.what }; continue; }
      const nk = key.match(/^(link|mlink|area|call):(.+)$/);
      if (nk) {
        if (!v.llm || noteSig(graph, nk[1], nk[2]) !== v.h) continue;
        if (nk[1] === 'area') graph.areas.find((a) => String(a.id) === nk[2]).llm = v.llm;
        else (graph[NOTE[nk[1]]] ||= {})[nk[2]] = v.llm;
        continue;
      }
      const i = key.indexOf('#'), p = key.slice(0, i), fn = graph.files[p]?.functions.find((x) => x.name === key.slice(i + 1));
      if (!fn || v.h !== codeHash(this.lines(p), fn)) continue;
      if (v.llm) { fn.llm = v.llm; fn.llmBy = v.by === 'cloud' ? 'cloud' : undefined; }
      if (v.how) fn.how = v.how;
      if (v.read || v.llm) fn.read = v.read || (v.by === 'cloud' ? 'cloud' : 'local');
      if (v.deep) fn.deep = true;
      if (v.local) fn.llmLocal = v.local;
      if (v.howLocal) fn.howLocal = v.howLocal;
      // The rule floor still wins over a saved model verdict.
      if (v.tier && !fn.tierFloor && fn.tier !== 'trivial') { fn.tier = v.tier; fn.tierBy = v.tierBy; fn.tierWhy = v.tierWhy; }
      n++;
    }
    this._src = null;
    return n;
  }
}

module.exports = { Applied, codeHash, noteSig };
