// Classic algorithms and patterns found in a function's code, with the line that gives each away.
// Detection reads the shape of the code (index arithmetic, updates, loop structure), never names,
// and works on any language because it only looks at stripped source text. Each hit carries a line
// number and a short cue ("picks the middle of the range") so the learner sees the idea in place.
// Some ideas need the call graph too (recursion): those come back as candidates that
// src/concepts.js confirms.

// Comment lines become empty (not behaviour); line positions stay, so cues point at real lines.
function blankComments(lines, ext) {
  const hash = /^(py|pyi|rb|sh)$/.test(ext);
  let inBlock = false, inDoc = null;
  return lines.map((l) => {
    let t = l;
    // Python docstrings are prose, not code.
    if (hash) {
      if (inDoc) { if (t.includes(inDoc)) inDoc = null; return ''; }
      const m = t.match(/^\s*[rRbBuU]?("""|''')/);
      if (m) { if (t.split(m[1]).length < 3) inDoc = m[1]; return ''; }
    }
    if (inBlock) { const e = t.indexOf('*/'); if (e < 0) return ''; t = t.slice(e + 2); inBlock = false; }
    t = t.replace(/\/\*.*?\*\//g, '');
    const s = t.indexOf('/*'); if (s >= 0 && !/["'`]/.test(t.slice(0, s))) { t = t.slice(0, s); inBlock = true; }
    if (/^\s*(\/\/|--)/.test(t) || (hash && /^\s*#/.test(t))) return '';
    // Trailing comments: "#" in Python-like languages ("//" there is floor division), "//" elsewhere.
    return hash ? t.replace(/\s+#\s[^'"]*$/, '') : t.replace(/\s+\/\/\s[^'"`]*$/, '');
  });
}

const V = '[A-Za-z_$][\\w$]*';
const has = (s, re) => re.test(s);

// Detectors over the whole body (b: joined text, ls: lines, loop: has a loop).
const DETECT = [
  { id: 'binary-search', cue: 'picks the middle of the range',
    line: new RegExp(`\\(\\s*(${V})\\s*\\+\\s*(${V})\\s*\\)\\s*(?:\\/\\/?\\s*2\\b|>>>?\\s*1\\b)|(${V})\\s*\\+\\s*(?:Math\\.floor\\(|int\\(|floor\\()?\\(\\s*(${V})\\s*-\\s*\\3\\s*\\)\\s*(?:\\/\\/?\\s*2\\b|>>>?\\s*1\\b)`),
    when: (b, loop) => loop || /return\s+\w+\(/.test(b) },
  { id: 'divide-conquer', cue: 'splits the input in half', needs: 'recursion',
    line: /\.length\s*(?:\/\s*2\b|>>>?\s*1\b)|len\([^)]*\)\s*\/\/\s*2\b|\.len\(\)\s*\/\s*2\b|\.size\(\)\s*\/\s*2\b/ },
  { id: 'dynamic-programming', cue: 'fills a table from entries computed before',
    line: new RegExp(`(${V})\\s*\\[[^\\]]+\\](?:\\s*\\[[^\\]]+\\])?\\s*=(?!=)[^\\n]*\\b\\1\\s*\\[\\s*${V}\\s*-\\s*1\\s*\\]`), when: (b, loop) => loop },
  { id: 'heap', cue: 'computes a parent or child position in a heap',
    line: new RegExp(`\\b2\\s*\\*\\s*${V}\\s*\\+\\s*[12]\\b|\\(\\s*${V}\\s*-\\s*1\\s*\\)\\s*(?:>>>?\\s*1\\b|\\/\\/?\\s*2\\b)`) },
  { id: 'union-find', cue: 'follows parent links up to a root',
    line: new RegExp(`(${V})\\s*\\[\\s*(${V})\\s*\\]\\s*(?:!==?|!=)\\s*\\2\\b|(${V})\\.get\\(\\s*(${V})\\s*\\)\\s*!==?\\s*\\4\\b`) },
  { id: 'shortest-path', cue: 'keeps a shorter distance when it finds one',
    line: new RegExp(`(${V})\\s*\\[[^\\]]+\\]\\s*\\+\\s*[^<>=;\\n]+<\\s*\\1\\s*\\[|(${V})\\s*\\[[^\\]]+\\]\\s*>\\s*\\2\\s*\\[[^\\]]+\\]\\s*\\+`) },
  { id: 'scc', cue: 'keeps the lowest index reachable from here',
    line: new RegExp(`(${V})\\s*\\[\\s*(${V})\\s*\\]\\s*=\\s*(?:Math\\.)?min\\(\\s*\\1\\s*\\[\\s*\\2\\s*\\]|(${V})\\.set\\(\\s*(${V})\\s*,\\s*Math\\.min\\(\\s*\\3\\.get\\(\\s*\\4\\s*\\)`),
    when: (b) => has(b, /\.pop\(\)|\bpop\(/) },
  { id: 'topo-sort', cue: 'removes an incoming link; at zero the item is ready',
    line: new RegExp(`--\\s*${V}\\s*\\[[^\\]]+\\]\\s*===?\\s*0|(${V})\\s*\\[[^\\]]+\\]\\s*-=\\s*1|(${V})\\.set\\(\\s*${V}\\s*,\\s*\\2\\.get\\(\\s*${V}\\s*\\)\\s*-\\s*1\\s*\\)`),
    when: (b, loop) => loop && has(b, /===?\s*0\b|==\s*0\b|\bnot\s/) && has(b, /\.(push|append|shift|popleft|unshift)\(/) },
  { id: 'fixed-point', cue: 'repeats until a pass changes nothing',
    whole: (b) => { const m = b.match(new RegExp(`\\b(${V})\\s*=\\s*(?:false|False)\\b`, 'g')); if (!m) return null; for (const s of m) { const v = s.split(/\s*=/)[0].trim(); if (new RegExp(`\\b${v}\\s*=\\s*(?:true|True)\\b`).test(b) && new RegExp(`while\\s*\\(?\\s*(?:!\\s*)?${v}\\b|while\\s+(?:not\\s+)?${v}\\b`).test(b)) return new RegExp(`while\\s*\\(?\\s*(?:!\\s*)?${v}\\b|while\\s+(?:not\\s+)?${v}\\b`); } return null; } },
  { id: 'debounce', cue: 'restarts the timer on every call', whole: (b) => {
      // The same handle is cleared and set again: each call restarts the wait.
      const m = b.match(/clearTimeout\(\s*([\w.$]+)\s*\)/); if (!m) return null;
      const v = m[1].replace(/[.$]/g, (c) => '\\' + c);
      return new RegExp(`clearTimeout\\(\\s*${v}\\s*\\)[\\s\\S]{0,300}?${v}\\s*=\\s*setTimeout\\(`).test(b) ? new RegExp(`${v}\\s*=\\s*setTimeout\\(`) : null;
    } },
  { id: 'backoff', cue: 'waits longer before each new try',
    line: /\*=\s*2\b|\*\*\s*[A-Za-z_]|\b2\s*\*\*|Math\.pow\(\s*2\b|<<\s*[A-Za-z_]\w*/,
    when: (b, loop) => loop && has(b, /\bcatch\b|\bexcept\b|\bretry|\.catch\(/i) && has(b, /setTimeout|sleep\(|\bdelay|\bwait/i) },
  { id: 'lru', cue: 'drops the entry used least recently',
    line: /\.keys\(\)\.next\(\)|move_to_end\(|popitem\(\s*last\s*=\s*False/, when: (b) => has(b, /\.delete\(|move_to_end|popitem/) },
  { id: 'string-hash', cue: 'mixes each character into a number',
    line: /(?:\*\s*(?:31|33|37|131|257|16777619)\b|<<\s*5\b)/, when: (b, loop) => loop && has(b, /charCodeAt|codePointAt|\bord\(|as u32|\bbyte/) },
  { id: 'ranking', cue: 'rare words weigh more than common ones',
    line: /\blog\w*\([^\n]*[+-]\s*0?\.5\b/, when: (b) => has(b, /\/|\*/) },
  { id: 'state-machine', cue: 'a variable remembers which stage it is in',
    whole: (b) => { const m = b.match(new RegExp(`switch\\s*\\(\\s*(${V})\\s*\\)`)); if (!m) return null; return new RegExp(`case\\b[\\s\\S]*\\b${m[1].replace(/\$/g, '\\$')}\\s*=(?!=)`).test(b) ? new RegExp(`switch\\s*\\(\\s*${m[1].replace(/\$/g, '\\$')}\\s*\\)`) : null; } },
  { id: 'tokenizer', cue: 'reads the text one character at a time',
    whole: (b, loop) => { const re = /\[\s*[A-Za-z_$][\w$]*\s*\]\s*[!=]==?\s*['"][^'"\\]['"]|\.charAt\(|\.charCodeAt\(|\b(?:ch|c|char)\s*[!=]==?\s*['"][^'"\\]['"]/; return loop && b.split('\n').filter((l) => re.test(l)).length >= 3 && /\+\+|\+=\s*1\b/.test(b) ? re : null; } },
  { id: 'shuffle', cue: 'swaps each item with a random earlier one',
    line: /random\(/, when: (b, loop) => loop && has(b, new RegExp(`\\[\\s*(${V})\\s*\\[[^\\]]+\\]\\s*,\\s*\\1\\s*\\[[^\\]]+\\]\\s*\\]\\s*=|(${V})\\[[^\\]]+\\]\\s*,\\s*\\2\\[[^\\]]+\\]\\s*=|\\.swap\\(`)) },
  { id: 'two-pointers', cue: 'moves inward from both ends',
    whole: (b) => { const m = b.match(new RegExp(`while\\s*\\(?\\s*(${V})\\s*<=?\\s*(${V})\\s*\\)?`)); if (!m) return null; const [, l, r] = m; return new RegExp(`\\b${l}\\s*(?:\\+\\+|\\+=\\s*1)|\\+\\+\\s*${l}\\b`).test(b) && new RegExp(`\\b${r}\\s*(?:--|-=\\s*1)|--\\s*${r}\\b`).test(b) ? new RegExp(`while\\s*\\(?\\s*${l}\\s*<`) : null; } },
  // Bit operators between values, after strings and regex literals are blanked out. "a | b" alone
  // is not counted (TypeScript and Python use it for union types); shifts, masks with numbers,
  // compound bit assignments and ~ are.
  { id: 'bits', cue: 'packs or tests flags in the bits of a number',
    whole: (b) => {
      const code = b.replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""').replace(/(^|[=(,:!&|?{};\s])\/(?![/*])(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\n\\[])+\/[gimsuy]*/g, '$1R');
      const shift = /\w\s*<<\s*\d|\w\s+<<\s+\w|\w\s*>>>?\s*[1-9]|\w\s+>>>?\s+[A-Za-z_]/g;
      const mask = /[&|^]\s*(?:0x[\da-f]+|0b[01]+|[1-9]\d*)\b|[&|^]=\s*\w|~\s*[\w(]|\w\s+\^\s+\w/gi;
      const n = (code.match(shift) || []).length, m = (code.match(mask) || []).length;
      return n + m >= 3 && (n >= 1 || /0x[\da-f]+|0b[01]+/i.test(code)) ? /<<|>>|[&|^]\s*(?:0x|0b|[1-9])|[&|^]=/ : null;
    } },
  { id: 'observer', cue: 'calls every function registered for this event',
    line: new RegExp(`for\\s*\\(\\s*(?:const|let|var)\\s+(${V})\\s+of\\s+[^)]+\\)\\s*\\{?\\s*\\1\\s*\\(|\\.forEach\\(\\s*\\(?\\s*(${V})\\s*\\)?\\s*=>\\s*\\2\\s*\\(|for\\s+(${V})\\s+in\\s+[^:]+:\\s*\\3\\s*\\(`) },
  { id: 'backtracking', cue: 'tries a choice, explores, then undoes it', needs: 'recursion',
    whole: (b) => { const m = b.match(new RegExp(`\\b(${V})\\.(?:push|append)\\(`)); return m && new RegExp(`\\b${m[1]}\\.pop\\(\\)`).test(b) ? new RegExp(`\\b${m[1]}\\.pop\\(\\)`) : null; } },
  { id: 'traversal', cue: 'remembers what it has already visited',
    whole: (b, loop) => { if (!loop) return null; const m = b.match(new RegExp(`\\b(${V})\\.(?:add|insert)\\(`)); if (!m) return null; const v = m[1]; return new RegExp(`\\b${v}\\.(?:has|contains)\\(|\\bin\\s+${v}\\b`).test(b) && /\.(shift|pop|popleft|pop_front)\(/.test(b) ? new RegExp(`\\b${v}\\.(?:has|contains)\\(|\\bin\\s+${v}\\b`) : null; } },
];

// Advanced concepts (search, clustering, caching, servers, parsers) add their own detectors.
const ALL = DETECT.concat(require('./advanced').DETECT_MORE);
const LOOP = /\b(for|while|loop|do)\b|\.forEach\(|\.map\(|\.reduce\(/;

// Hits for one function: [{ id, line, cue, needs? }], line is absolute in the file.
function detectIn(lines, fn, ext) {
  const start = fn.line, body = lines.slice(fn.line - 1, fn.end || fn.line);
  if (!body.length) return [];
  const kept = blankComments(body, ext);
  const b = kept.join('\n');
  const loop = LOOP.test(b);
  const out = [];
  for (const d of ALL) {
    let re = d.line;
    if (d.whole) { re = d.whole(b, loop); if (!re) continue; }
    else if (!re.test(b)) continue;
    if (d.when && !d.when(b, loop)) continue;
    const at = b.search(re);
    if (at < 0) continue;
    out.push({ id: d.id, line: start + b.slice(0, at).split('\n').length - 1, cue: d.cue, ...(d.needs ? { needs: d.needs } : {}) });
  }
  // BM25 is built on TF-IDF: a learner meeting one needs the other.
  const bm = out.find((h) => h.id === 'ranking');
  if (bm && !out.some((h) => h.id === 'tf-idf')) out.push({ id: 'tf-idf', line: bm.line, cue: 'weighs a word by how rare it is across documents' });
  return out;
}

// Adds fn.algos to every function of a parsed file (kept in the parse cache).
function annotate(file, src, ext) {
  if (!file?.functions?.length || !src) return;
  const lines = src.split('\n');
  for (const fn of file.functions) {
    const hits = detectIn(lines, fn, ext);
    if (hits.length) fn.algos = hits; else delete fn.algos;
  }
}

module.exports = { annotate, detectIn, DETECT };
