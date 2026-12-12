// The knowledge base: a large stored catalog of concepts (algorithms, data structures, patterns,
// systems, web, data, security, testing...) and libraries (npm, PyPI, Go, crates, Maven, NuGet,
// gems, Composer, Swift, pub, C++), each with a plain explanation and where to learn it.
// Files live in src/kb/*.json. This module loads them, merges duplicates, and finds what a file uses:
//   strong hits: a distinctive API call or an import that implies the concept (shown as found);
//   candidates: identifier and comment words that suggest it (checked by the local model, or the
//   cloud model when asked, before they are shown).
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'kb');
const read = (f) => { try { const a = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } };
const files = (() => { try { return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort(); } catch { return []; } })();
const dead = new Set(read('dead-links.json').map(String)); // links found broken by scripts/check-kb.js

const uniq = (xs) => [...new Set((xs || []).filter(Boolean).map(String))];
const okLink = (l) => l && /^https:\/\//.test(l.url) && !dead.has(l.url);

// Concepts, merged by id across files.
const CONCEPTS = new Map();
for (const f of files.filter((x) => x.startsWith('concepts'))) {
  for (const c of read(f)) {
    if (!c || !c.id || !c.name) continue;
    const id = String(c.id).toLowerCase();
    const prev = CONCEPTS.get(id);
    const next = {
      id, name: prev?.name || c.name, area: prev?.area || c.area || 'Concepts', what: prev?.what || c.what || '',
      aliases: uniq([...(prev?.aliases || []), ...(c.aliases || [])].map((a) => a.toLowerCase())),
      keywords: uniq([...(prev?.keywords || []), ...(c.keywords || [])].map((k) => k.toLowerCase()).filter((k) => k.length >= 3)),
      apis: uniq([...(prev?.apis || []), ...(c.apis || [])]),
      imports: uniq([...(prev?.imports || []), ...(c.imports || [])]),
      links: [...(prev?.links || []), ...(c.links || [])].filter(okLink).filter((l, i, a) => a.findIndex((x) => x.url === l.url) === i).slice(0, 4),
    };
    CONCEPTS.set(id, next);
  }
}
// Names and aliases point at ids, so an AI answer naming "Dijkstra's algorithm" finds its lesson.
const norm = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9+#]+/g, ' ').trim();
const BY_NAME = new Map();
for (const c of CONCEPTS.values()) for (const n of [c.name, c.id.replace(/-/g, ' '), ...c.aliases]) if (!BY_NAME.has(norm(n))) BY_NAME.set(norm(n), c.id);
const findConcept = (name) => {
  const s = String(name || ''), inner = (s.match(/\(([^)]+)\)/) || [])[1];
  for (const t of [s, s.replace(/\([^)]*\)/g, ''), inner]) {
    if (!t) continue;
    const n = norm(t);
    const hit = BY_NAME.get(n) || BY_NAME.get(n.replace(/ (algorithm|algorithms|pattern|data structure)$/, '')) || BY_NAME.get(n.replace(/s$/, ''));
    if (hit) return hit;
  }
  // Last resort: a known name inside a longer one ("louvain clustering" -> louvain), longest first.
  const n = ` ${norm(s.replace(/\([^)]*\)/g, ''))} `;
  for (const k of LONG_NAMES) if (n.includes(` ${k} `)) return BY_NAME.get(k);
  return null;
};
const LONG_NAMES = [...BY_NAME.keys()].filter((k) => k.length >= 5).sort((a, b) => b.length - a.length);

// API detectors: each regex with a literal it cannot match without, checked first (fast).
const literalOf = (src) => (src.replace(/\\[dDwWsSbB]|\\./g, ' ').replace(/\[[^\]]*\]|\([?!:=<]*|[)*+?{}|^$]/g, ' ').match(/[A-Za-z_]{4,}/g) || []).sort((a, b) => b.length - a.length)[0] || null;
// Patterns that fire on ordinary code without the idea being used (new RegExp is not a regex
// engine, child_process is not command injection): those concepts are left to the models.
const NO_API = new Set(['regex-engine', 'lz77', 'xss', 'command-injection', 'deserialization-attacks', 'prototype', 'ide-debugging', 'sandboxing']);
const API = [];
for (const c of CONCEPTS.values()) for (const src of NO_API.has(c.id) ? [] : c.apis) { try { API.push({ id: c.id, re: new RegExp(src), lit: literalOf(src) }); } catch {} }

// Libraries: exact import names, plus prefixes for languages that import by package path.
const LIBS = new Map(), IMPORT = new Map(), PREFIX = [];
for (const f of files.filter((x) => x.startsWith('libs'))) {
  for (const l of read(f)) {
    if (!l || !l.id || !l.name || !(l.imports || []).length) continue;
    if (LIBS.has(l.id)) continue;
    const lib = { id: l.id, name: l.name, eco: l.eco || l.id.split(':')[0], category: l.category || 'Library', what: l.what || '', docs: okLink({ url: l.docs }) ? l.docs : null, concepts: uniq(l.concepts).map((x) => x.toLowerCase()), imports: uniq(l.imports) };
    LIBS.set(l.id, lib);
    for (const i of lib.imports) {
      const k = i.replace(/^node:/, '').replace(/^<|>$/g, '');
      if (!IMPORT.has(k)) IMPORT.set(k, lib);
      if (/[./:]/.test(k) || /^[A-Z]/.test(k)) PREFIX.push([k.replace(/[/.:]+$/, ''), lib]);
    }
  }
}
for (const c of CONCEPTS.values()) for (const i of c.imports) if (!IMPORT.has(i)) IMPORT.set('concept:' + i, c.id);
PREFIX.sort((a, b) => b[0].length - a[0].length);

// The library an import spec belongs to: exact name, scoped npm name, first segment, then the
// longest known package prefix (Go paths, Java and C# namespaces, Rust paths, C++ headers).
function libFor(spec) {
  const s = String(spec || '').replace(/^node:/, '').replace(/^package:/, (m) => m).trim();
  if (!s || /^[./#~]/.test(s)) return null;
  const tries = [s, s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0], s.split('.')[0], s.split('::')[0], s.replace(/\.h(pp)?$/, '')];
  for (const t of tries) if (IMPORT.has(t)) return IMPORT.get(t);
  for (const [p, lib] of PREFIX) if (s === p || s.startsWith(p + '/') || s.startsWith(p + '.') || s.startsWith(p + '::')) return lib;
  return null;
}
// Concepts an import brings by itself (a concept entry listing the package under "imports").
const importConcepts = (spec) => { const s = String(spec).replace(/^node:/, ''); const k = IMPORT.get('concept:' + s) || IMPORT.get('concept:' + s.split(/[/.]/)[0]); return k ? [k] : []; };

// Keyword index for candidates: word -> concept ids.
const KW = new Map(), LONG = [];
for (const c of CONCEPTS.values()) for (const k of c.keywords) { (KW.get(k) || KW.set(k, []).get(k)).push(c.id); if (k.length >= 6) LONG.push([k, c.id]); }
const PHRASES = [];
for (const c of CONCEPTS.values()) for (const a of [c.name, ...c.aliases]) { const n = norm(a); if (n.length >= 6 && n.includes(' ')) PHRASES.push([n, c.id]); }

// What one file shows: strong API hits with their line, and candidates with a score.
function scanFile(src) {
  const text = String(src || '');
  if (!text || text.length > 600000) return { hits: [], cand: [] };
  const hits = [], seen = new Set();
  for (const d of API) {
    if (seen.has(d.id) || (d.lit && !text.includes(d.lit))) continue;
    const m = d.re.exec(text);
    if (!m) continue;
    seen.add(d.id);
    hits.push({ id: d.id, line: text.slice(0, m.index).split('\n').length, cue: m[0].trim().slice(0, 60) });
  }
  // Identifier parts: fooBar_baz -> foo, bar, baz, foobar_baz.
  const ids = new Set(), parts = new Set();
  for (const w of text.match(/[A-Za-z_$][\w$]{2,}/g) || []) {
    const lw = w.toLowerCase(); ids.add(lw);
    for (const p of w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_$]+/)) if (p.length >= 3) parts.add(p.toLowerCase());
  }
  const score = new Map();
  const add = (id, n) => { if (!seen.has(id)) score.set(id, (score.get(id) || 0) + n); };
  const hitKw = new Map();
  for (const k of new Set([...ids, ...parts])) for (const id of KW.get(k) || []) { const s = hitKw.get(id) || new Set(); s.add(k); hitKw.set(id, s); }
  const joined = [...ids].join(' ');
  for (const [k, id] of LONG) if (!(hitKw.get(id)?.has(k)) && joined.includes(k)) { const s = hitKw.get(id) || new Set(); s.add(k); hitKw.set(id, s); }
  for (const [id, s] of hitKw) add(id, s.size);
  const low = norm(text.slice(0, 200000));
  for (const [ph, id] of PHRASES) if (low.includes(ph)) add(id, 2);
  const cand = [...score].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 18);
  return { hits, cand };
}

// Attach scan results to a parsed file (kept in the parse cache) and to the functions holding each hit.
function annotate(file, src) {
  if (!file || !src) return;
  const r = scanFile(src);
  if (r.hits.length || r.cand.length) file.kb = r; else delete file.kb;
}

// Lines worth showing a model for a set of candidate concepts: lines with their keywords, with context.
function evidenceLines(lines, ids, max = 110) {
  const kws = ids.flatMap((id) => CONCEPTS.get(id)?.keywords || []);
  if (!kws.length) return [];
  const re = new RegExp(kws.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
  const keep = new Set();
  lines.forEach((l, i) => { if (re.test(l)) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) keep.add(j); });
  return [...keep].sort((a, b) => a - b).slice(0, max);
}
// True when line n (1 based) or a line next to it carries one of the concept's words.
function grounded(lines, id, n) {
  const c = CONCEPTS.get(id); if (!c) return false;
  const words = [...c.keywords, ...c.aliases.filter((a) => a.length >= 4)];
  for (let j = n - 4; j <= n + 2; j++) { const l = (lines[j] || '').toLowerCase().replace(/_/g, ''); if (words.some((w) => l.includes(w.replace(/[\s_-]/g, '')))) return true; }
  return false;
}

const concept = (id) => CONCEPTS.get(String(id).toLowerCase()) || null;
const lib = (id) => LIBS.get(id) || null;
const stats = () => ({ concepts: CONCEPTS.size, libraries: LIBS.size, apis: API.length, files });

module.exports = { CONCEPTS, LIBS, concept, lib, libFor, importConcepts, findConcept, scanFile, annotate, evidenceLines, grounded, stats, norm };
