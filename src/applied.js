// Summaries already written for this repo (by the local model or the cloud), kept in the summaries
// store (<repo>/.codearch/summaries.json[.gz]): per function by a hash of its code, per file, link, area,
// idea and library by id with a signature of what it was written from. When the repo is opened again
// they are put back at once, without asking any model, for whatever has not changed. There is no
// separate log: the texts live once, in the same store as the model answers.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Link, module link and area notes are kept with a signature of what they were written from (the
// names used across the link, the files in the parts), so a changed structure drops them.
const sig = (x) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12);
const mod = (graph, id) => graph.modules?.find((m) => String(m.id) === String(id));
// Function calls grouped by the pair of files they join: built once per graph, not once per saved link note.
const edgeIdx = new WeakMap();
function callsBetween(graph, a, b) {
  const list = graph.fnEdges || [];
  let m = edgeIdx.get(list);
  if (!m || m.n !== list.length) {
    m = { n: list.length, by: new Map() };
    for (const x of list) { const i = x.from.indexOf('#'), j = x.to.indexOf('#'); if (i < 0 || j < 0) continue; const k = x.from.slice(0, i) + '>' + x.to.slice(0, j); (m.by.get(k) || m.by.set(k, []).get(k)).push(x.from + '>' + x.to); }
    edgeIdx.set(list, m);
  }
  return (m.by.get(a + '>' + b) || []).slice().sort();
}
function noteSig(graph, kind, key) {
  if (kind === 'link') {
    const i = key.indexOf('>'), a = key.slice(0, i), b = key.slice(i + 1);
    const e = graph.edges?.find((x) => x.from === a && x.to === b);
    const calls = callsBetween(graph, a, b);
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

// A function's saved outcome is a list of strings in this order (see src/sums.js, section "fn").
const FN_FIELDS = ['llm', 'by', 'how', 'read', 'deep', 'local', 'howLocal', 'tier', 'tierBy', 'tierWhy'];
const unfn = (a) => { if (!a) return null; const o = {}; FN_FIELDS.forEach((k, i) => { if (a[i] != null) o[k] = a[i]; }); if (o.deep) o.deep = 1; if (o.tierWhy) { try { o.tierWhy = JSON.parse(o.tierWhy); } catch { delete o.tierWhy; } } return o; };
const enfn = (o) => FN_FIELDS.map((k) => (o[k] == null || o[k] === '' ? null : k === 'deep' ? '1' : k === 'tierWhy' ? JSON.stringify(o[k]) : String(o[k])));
const DAYS_KEPT = 14; // a function whose code no longer exists keeps its line this long (a branch switch can bring it back)

class Applied {
  // dir: the repository's data folder (<repo>/.codearch). A path to a .json file inside it is accepted.
  constructor(dir, root) { this.dir = /\.json$/.test(dir) ? path.dirname(dir) : dir; this.root = root; this.ps = require('./sums').summariesOf(this.dir); }
  lines(p) { (this._src ||= new Map()); if (!this._src.has(p)) { try { this._src.set(p, fs.readFileSync(path.join(this.root, p), 'utf8').split('\n')); } catch { this._src.set(p, []); } } return this._src.get(p); }
  // Remember one update (same shape as the update stream: kind, id and fields).
  record(graph, u) {
    const ps = this.ps;
    if (u.kind === 'fn') {
      const i = u.id.indexOf('#'), p = u.id.slice(0, i), fn = graph.files[p]?.functions.find((x) => x.name === u.id.slice(i + 1));
      if (!fn) return;
      const h = fn._ch || codeHash(this.lines(p), fn);
      const prev = unfn(ps.get('fn', h, false)) || {};
      // A local line never replaces a cloud one already saved.
      const text = u.text && !(prev.by === 'cloud' && u.by !== 'cloud') ? { llm: u.text, by: u.by || 'local' } : {};
      const next = { ...prev, ...text, ...(u.how ? { how: u.how } : {}),
        ...(u.read ? { read: u.read === 'cloud' || prev.read === 'cloud' ? 'cloud' : 'local' } : {}), ...(u.deep ? { deep: 1 } : {}), ...(u.local ? { local: u.local } : {}), ...(u.howLocal ? { howLocal: u.howLocal } : {}),
        ...(u.tier ? { tier: u.tier, tierBy: u.tierBy, tierWhy: u.tierWhy } : {}) };
      ps.set('fn', h, enfn(next));
      return;
    }
    if (u.kind === 'file' && graph.files[u.id]) ps.set('n', 'file:' + u.id, [u.text || '', String(graph.files[u.id].functions.length)]);
    else if (u.kind === 'conc' && graph.files[u.id]) ps.set('n', 'conc:' + u.id, { items: u.items || [], h: fileHash(this.lines(u.id)) });
    else if (u.kind === 'check') ps.set('n', 'check:' + u.id, u.ok ? { ok: true, file: u.file, line: u.line, h: fileHash(this.lines(u.file)) } : { ok: false });
    else if (u.kind === 'lib') ps.set('n', 'lib:' + u.id, [u.text || '']);
    else if (u.kind === 'idea' && u.name && u.what) { const h = noteSig(graph, 'idea', u.id); if (h) ps.set('n', 'idea:' + u.id, [u.name, u.what, h]); }
    else if (['link', 'mlink', 'area', 'call'].includes(u.kind) && u.text) { const h = noteSig(graph, u.kind, u.id); if (h) ps.set('n', `${u.kind}:${u.id}`, [u.text, h]); }
  }
  save() { this.ps.schedule(); }
  flush() { this.ps.flush(); }
  // Put saved summaries back onto a fresh graph; returns how many functions got one. Entries for
  // things that are gone are dropped (functions after a grace period).
  apply(graph) {
    let n = 0;
    const ps = this.ps, matched = new Set();
    // Answers saved before whole-sentence handling may stop mid sentence: not used, written again.
    const cut = (t) => t && /(\.\.\.|[^.!?)"'\s])$/.test(String(t).trim());
    for (const f of Object.values(graph.files)) {
      if (!f.functions.length) continue;
      const lines = f.functions.every((fn) => fn._ch) ? null : this.lines(f.path); // hashes made by the worker: no file is read here
      for (const fn of f.functions) {
        const h = fn._ch || codeHash(lines || this.lines(f.path), fn), e = unfn(ps.get('fn', h));
        if (!e) continue;
        matched.add(h);
        if (cut(e.llm)) delete e.llm;
        if (e.llm) { fn.llm = e.llm; fn.llmBy = e.by === 'cloud' ? 'cloud' : undefined; }
        if (e.how) fn.how = e.how;
        if (e.read || e.llm) fn.read = e.read || (e.by === 'cloud' ? 'cloud' : 'local');
        if (e.deep) fn.deep = true;
        if (e.local) fn.llmLocal = e.local;
        if (e.howLocal) fn.howLocal = e.howLocal;
        // The rule floor still wins over a saved model verdict.
        if (e.tier && !fn.tierFloor && fn.tier !== 'trivial') { fn.tier = e.tier; fn.tierBy = e.tierBy; fn.tierWhy = e.tierWhy; }
        n++;
      }
    }
    ps.expire('fn', DAYS_KEPT, matched);
    for (const key of ps.keys('n')) {
      const c = key.indexOf(':'), kind = key.slice(0, c), id = key.slice(c + 1);
      const v = ps.get('n', key);
      if (kind === 'conc') { const f = graph.files[id]; if (!f) ps.del('n', key); else if (v.h === fileHash(this.lines(id))) { f.llmConcepts = v.items; require('./concepts').addFound(graph, id, v.items, 'local'); } continue; }
      if (kind === 'check') {
        const pe = (graph.possible || []).find((x) => x.id === id);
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
      if (kind === 'lib') { const l = (graph.deps?.libs || []).find((x) => x.id === id); if (l && !l.what && v[0] && !cut(v[0])) l.llm = v[0]; continue; }
      if (kind === 'file') { const f = graph.files[id]; if (!f) ps.del('n', key); else if (v[0] && !cut(v[0])) f.llm = v[0]; continue; }
      if (kind === 'idea') { if (v[2] && noteSig(graph, 'idea', id) === v[2]) (graph.ideaNotes ||= {})[id] = { name: v[0], what: v[1] }; continue; }
      if (['link', 'mlink', 'area', 'call'].includes(kind)) {
        const now = noteSig(graph, kind, id);
        if (now === null) { ps.del('n', key); continue; } // the link, part or call is gone
        if (!v[0] || cut(v[0]) || now !== v[1]) continue;
        if (kind === 'area') graph.areas.find((a) => String(a.id) === id).llm = v[0];
        else (graph[NOTE[kind]] ||= {})[id] = v[0];
      }
    }
    this._src = null;
    return n;
  }
}

// Hashes of every function's code, made where the source is already at hand (the analysis worker), so
// putting saved summaries back on the main thread reads and hashes nothing.
function stamp(graph, root) {
  for (const f of Object.values(graph.files)) {
    if (!f.functions.length) continue;
    let lines = [];
    try { lines = fs.readFileSync(path.join(root, f.path), 'utf8').split('\n'); } catch { continue; }
    for (const fn of f.functions) fn._ch = codeHash(lines, fn);
  }
}

module.exports = { Applied, codeHash, noteSig, enfn, unfn, stamp };
