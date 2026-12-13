// What a model wrote about a repository, kept in <repo>/.codearch/summaries.json[.gz] and notes.json:
//   local   raw answers of the local model, by a 12 char content key
//   cloud   cloud answers, by a 12 char content key
//   fn      the outcome per function (purpose, how, who read it, tier), by a 12 char hash of its code
//   n       outcomes per file, part, link, area, idea, library (by a readable relative id and a signature)
// Texts are stored once (string table in src/pack.js). Answers not used for 60 days drop out.
// local.js and cloud.js keep using `cache[key]` through the dictionaries below.
const path = require('path');
const { PackedStore, short } = require('./pack');

const summariesOf = (dir) => PackedStore.open(path.join(dir, 'summaries'));
const notesOf = (dir) => PackedStore.open(path.join(dir, 'notes'));

// 'ab12...' (16 hex) -> 12 chars; 'one2:ab12...' -> 'o' + 12 chars; anything else as it is.
function k12(key) {
  key = String(key);
  const m = key.match(/^(?:([a-z0-9]+):)?([0-9a-f]{16})$/);
  return m ? (m[1] ? 'o' : '') + m[2].slice(0, 12) : key;
}

// {"purpose": "...", "difficulty": "..."} and {"purpose", "how"} answers are kept as short lists of strings.
const SHAPES = { A: ['purpose', 'difficulty'], B: ['purpose', 'how'] };
function encRaw(raw) {
  if (typeof raw === 'string') {
    try {
      const o = JSON.parse(raw);
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        const ks = Object.keys(o).join();
        for (const [t, names] of Object.entries(SHAPES)) if (ks === names.join() && names.every((n) => typeof o[n] === 'string') && JSON.stringify(o) === raw) return [t, ...names.map((n) => o[n])];
      }
    } catch {}
  }
  return typeof raw === 'string' ? raw : [`J`, JSON.stringify(raw)];
}
function decRaw(e) {
  if (!Array.isArray(e)) return e;
  if (e[0] === 'J') { try { return JSON.parse(e[1]); } catch { return undefined; } }
  const names = SHAPES[e[0]];
  return names ? JSON.stringify(Object.fromEntries(names.map((n, i) => [n, e[i + 1]]))) : undefined;
}
// Cloud answers are objects: {purpose, how} as a list, anything else (a map of function ids) as JSON.
function encCloud(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).join() === 'purpose,how' && typeof v.purpose === 'string' && typeof v.how === 'string') return ['P', v.purpose, v.how];
  return ['J', JSON.stringify(v)];
}
function decCloud(e) {
  if (!Array.isArray(e)) return undefined;
  if (e[0] === 'P') return { purpose: e[1], how: e[2] };
  try { return JSON.parse(e[1]); } catch { return undefined; }
}

function dict(ps, section, enc, dec) {
  return new Proxy({}, {
    get: (_, k) => (typeof k === 'string' ? (ps.has(section, k12(k)) ? dec(ps.get(section, k12(k))) : undefined) : undefined),
    set: (_, k, v) => { ps.set(section, k12(k), enc(v)); return true; },
    has: (_, k) => typeof k === 'string' && ps.has(section, k12(k)),
    deleteProperty: (_, k) => { ps.del(section, k12(k)); return true; },
  });
}

// Dictionaries over the saved answers of one repository's data folder (the same object each call).
const dicts = new Map();
function localCache(dir) {
  const key = 'l' + dir;
  if (!dicts.has(key)) dicts.set(key, dict(summariesOf(dir), 'local', encRaw, decRaw));
  return dicts.get(key);
}
function cloudCache(dir) {
  const key = 'c' + dir;
  if (!dicts.has(key)) dicts.set(key, dict(summariesOf(dir), 'cloud', encCloud, decCloud));
  return dicts.get(key);
}
const flush = (dir) => { try { summariesOf(dir).flush(); notesOf(dir).flush(); } catch {} };
const save = (dir) => summariesOf(dir).schedule();

// Answers nobody used for 60 days are dropped (called when a repository is opened).
function expire(dir, days = 60) {
  const ps = summariesOf(dir);
  return ps.expire('local', days) + ps.expire('cloud', days);
}

module.exports = { summariesOf, notesOf, localCache, cloudCache, flush, save, expire, k12, encRaw, decRaw, encCloud, decCloud, short };
