// Data shapes: the main structs, classes, interfaces and records of a repo, and which functions
// create, change or only read each one. Regex and light brace matching, no AI. Never throws.
const EXT = { c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', ts: 'ts', tsx: 'ts', js: 'ts', jsx: 'ts', mjs: 'ts', cjs: 'ts', mts: 'ts', cts: 'ts', py: 'py', go: 'go', rs: 'rs', java: 'java', cs: 'java', kt: 'kt' };
const MAX_FIELDS = 30, MAX_SHAPES = 40, MAX_LIST = 15, MAX_SRC = 600000;
const KW = new Set(['extends', 'implements', 'struct', 'class', 'enum', 'union', 'new', 'as', 'is', 'in', 'of', 'from', 'const', 'where', 'by', 'return', 'typeof', 'instanceof', 'interface', 'type', 'impl', 'for', 'mut', 'pub', 'static', 'let', 'var', 'val', 'import', 'export', 'default', 'case', 'else', 'void', 'public', 'private']);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function matchBrace(src, open, limit = 40000) {
  let d = 0;
  const end = Math.min(src.length, open + limit);
  for (let i = open; i < end; i++) { const c = src.charCodeAt(i); if (c === 123) d++; else if (c === 125 && --d === 0) return i; }
  return -1;
}
// Lines of a block that start at nesting depth 0 (so nested bodies and method bodies are skipped).
function topLines(body) {
  const out = []; let d = 0;
  for (const raw of body.split('\n')) {
    const l = raw.replace(/\/\/.*$/, '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    if (d <= 0 && l.trim()) out.push(l.trim());
    for (const ch of l) { if (ch === '{' || ch === '(' || ch === '[') d++; else if (ch === '}' || ch === ')' || ch === ']') d--; }
    if (d < 0) d = 0;
  }
  return out;
}
// Split on a separator outside any brackets.
function splitTop(s, sep) {
  const out = []; let d = 0, cur = '';
  for (const ch of s) {
    if ('({[<'.includes(ch)) d++; else if (')}]>'.includes(ch)) d = Math.max(0, d - 1);
    if (ch === sep && d === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
const clean = (s) => s.replace(/\s+/g, ' ').trim().slice(0, 60);
const stripC = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '');

function docAbove(lines, i) {
  let k = i - 1;
  while (k >= 0 && /^\s*(@\w|#\[|\[[A-Z]\w*)/.test(lines[k]) && !/^\s*#\s/.test(lines[k])) k--;
  if (k < 0) return '';
  const t = lines[k].trim();
  const pick = (s) => s.replace(/^\s*(\/\*\*?|\*\/?|\/\/\/?!?|#+)\s?/, '').replace(/\*\/\s*$/, '').trim();
  if (/\*\/\s*$/.test(t)) {
    let j = k; while (j > 0 && !/\/\*/.test(lines[j]) && k - j < 12) j--;
    for (let x = j; x <= k; x++) { const p = pick(lines[x]); if (p && !/^[@\/*]/.test(p)) return p.slice(0, 140); }
    return '';
  }
  if (/^(\/\/|#(?!\[))/.test(t)) {
    let j = k; while (j > 0 && /^\s*(\/\/|#(?!\[))/.test(lines[j - 1]) && k - j < 10) j--;
    return pick(lines[j]).slice(0, 140);
  }
  return '';
}

function cFields(body, isEnum) {
  const s = stripC(body), out = [];
  if (isEnum) { for (const p of splitTop(s, ',')) { const m = /^\s*(\w+)/.exec(p); if (m) out.push({ name: m[1], type: '' }); if (out.length >= MAX_FIELDS) break; } return out; }
  for (const st of splitTop(s, ';')) {
    let t = st.trim().replace(/^(public|private|protected)\s*:\s*/, '').replace(/^\w+\s*:\s*(?!:)/, (m) => (/^(public|private|protected)/.test(m) ? '' : m));
    if (!t || /^(typedef|using|friend|template|static_assert)\b/.test(t)) continue;
    const fp = /\(\s*\*\s*(\w+)\s*\)/.exec(t);
    if (fp) { out.push({ name: fp[1], type: 'function pointer' }); continue; }
    if (/\(/.test(t)) continue;
    t = t.replace(/\s*=.*$/, '');
    for (const part of splitTop(t, ',')) {
      const m = /(\w+)\s*(\[[^\]]*\])?\s*(?::\s*\d+)?\s*$/.exec(part);
      if (!m) continue;
      const first = out.length && part === t ? '' : '';
      const type = clean(part.slice(0, m.index).trim() + (m[2] || '') + first);
      out.push({ name: m[1], type: type || (out.length ? out[out.length - 1].type : '') });
    }
    if (out.length >= MAX_FIELDS) break;
  }
  return out.slice(0, MAX_FIELDS);
}

function extC(src, lines, at) {
  const out = [], re = /^[ \t]*(typedef\s+)?(struct|union|enum(?:\s+class|\s+struct)?|class)\s+(?:(\w+)\s*)?(?:final\s*)?(?::[^{;]*)?\{/gm;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1, close = matchBrace(src, open);
    if (close < 0) continue;
    let name = m[3];
    if (m[1]) { const a = /^\s*\*?\s*(\w+)/.exec(src.slice(close + 1, close + 80)); if (a) name = a[1]; }
    if (!name) continue;
    const kind = m[2].startsWith('enum') ? 'enum' : m[2];
    const line = at(m.index + m[0].search(/\S/)), body = src.slice(open + 1, close);
    out.push({ name, line, kind: m[1] && kind === 'struct' ? 'struct' : kind, fields: cFields(body, kind === 'enum'), doc: docAbove(lines, line - 1) });
  }
  return out;
}

function tsField(l, cls) {
  let m;
  if (!cls) {
    if ((m = /^(?:readonly\s+)?['"]?([\w$]+)['"]?\??\s*:\s*(.*?)[;,]?$/.exec(l))) return { name: m[1], type: clean(/[{(]$/.test(m[2]) ? m[2] + '..}' : m[2]) };
    return null;
  }
  if (/^(constructor|get|set|async|static\s*\{|return|if|for|while|\/\/|\*|\/\*|@)/.test(l)) return null;
  if (/^[^=:]*\(/.test(l)) return null;
  if ((m = /^(?:(?:public|private|protected|readonly|static|declare|override|abstract|accessor)\s+)*(#?[\w$]+)[?!]?\s*(?::\s*([^=;]+?))?\s*(?:=.*)?;?$/.exec(l)) && (/[:=;]/.test(l))) return { name: m[1], type: clean(m[2] || '') };
  return null;
}
function extTS(src, lines, at) {
  const out = [];
  const add = (m, kind, open) => {
    const close = matchBrace(src, open); if (close < 0) return;
    const body = src.slice(open + 1, close), fields = [];
    if (kind === 'enum') { for (const p of splitTop(stripC(body), ',')) { const x = /^\s*['"]?([\w$]+)/.exec(p); if (x) fields.push({ name: x[1], type: '' }); } }
    else {
      for (const l0 of topLines(body)) { for (const l of kind === 'class' ? [l0] : splitTop(l0, ';').map((x) => x.trim())) { const f = l && tsField(l, kind === 'class'); if (f) fields.push(f); } if (fields.length >= MAX_FIELDS) break; }
      if (kind === 'class') {
        const ci = body.search(/\bconstructor\s*\(/);
        if (ci >= 0) {
          const bo = body.indexOf('{', body.indexOf(')', ci)), bc = bo >= 0 ? matchBrace(body, bo) : -1;
          const ct = bc > 0 ? body.slice(bo, bc) : '';
          for (const x of ct.matchAll(/\bthis\.([\w$#]+)\s*(?::\s*[^=]+?)?=(?!=)/g)) if (!fields.some((f) => f.name === x[1]) && fields.length < MAX_FIELDS) fields.push({ name: x[1], type: '' });
          const ps = body.slice(body.indexOf('(', ci) + 1, body.indexOf(')', ci));
          for (const p of splitTop(ps, ',')) { const x = /^\s*(?:@\w+\s+)?(?:public|private|protected|readonly)\s+(?:readonly\s+)?([\w$]+)\??\s*(?::\s*(.+?))?\s*(?:=.*)?$/.exec(p); if (x && fields.length < MAX_FIELDS && !fields.some((f) => f.name === x[1])) fields.push({ name: x[1], type: clean(x[2] || '') }); }
        }
      }
    }
    const line = at(m.index + m[0].search(/\S/));
    out.push({ name: m[2] || m[1], line, kind, fields: fields.slice(0, MAX_FIELDS), doc: docAbove(lines, line - 1) });
  };
  let m;
  const r1 = /^[ \t]*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(interface|class|enum)\s+([\w$]+)[^{;\n]*\{/gm;
  while ((m = r1.exec(src))) add({ index: m.index, 0: m[0], 1: m[2], 2: m[2] }, m[1], m.index + m[0].length - 1);
  const r2 = /^[ \t]*(?:export\s+)?(?:declare\s+)?type\s+([\w$]+)[^=;{\n]*=\s*\{/gm;
  while ((m = r2.exec(src))) add({ index: m.index, 0: m[0], 1: m[1], 2: m[1] }, 'type', m.index + m[0].length - 1);
  return out;
}

function extPy(src, lines, at) {
  const out = [], re = /^class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/gm;
  let m;
  while ((m = re.exec(src))) {
    const li = at(m.index) - 1;
    let k = li + 1, base = -1; const body = [];
    for (; k < lines.length; k++) {
      const l = lines[k];
      if (!l.trim()) { body.push(l); continue; }
      const ind = /^\s*/.exec(l)[0].length;
      if (ind === 0) break;
      if (base < 0) base = ind;
      if (ind < base) break;
      body.push(l);
    }
    const bases = m[2] || '', isEnum = /\bEnum\b|\bIntEnum\b|\bStrEnum\b/.test(bases);
    let isDc = false; for (let j = li - 1; j >= 0 && /^\s*@/.test(lines[j]); j--) if (/dataclass|attr\.s|attrs\.define/.test(lines[j])) isDc = true;
    const fields = [];
    const pad = ' '.repeat(Math.max(1, base));
    for (let i = 0; i < body.length && fields.length < MAX_FIELDS; i++) {
      const l = body[i];
      if (!l.startsWith(pad) || /^\s/.test(l.slice(pad.length))) continue;
      let x;
      if (isEnum) { if ((x = /^(\w+)\s*=/.exec(l.trim()))) fields.push({ name: x[1], type: '' }); }
      else if ((x = /^(\w+)\s*:\s*([^=#]+?)\s*(?:=.*)?(?:#.*)?$/.exec(l.trim())) && !KW.has(x[1])) fields.push({ name: x[1], type: clean(x[2]) });
    }
    if (!isEnum) {
      const bt = body.join('\n'), ii = bt.search(/def\s+__init__\s*\(/);
      if (ii >= 0) {
        const rest = bt.slice(ii + 1), nx = rest.search(/\n {0,8}def\s/);
        for (const x of (nx > 0 ? rest.slice(0, nx) : rest).matchAll(/\bself\.(\w+)\s*(?::\s*([^=\n]+?))?\s*=(?!=)/g)) if (fields.length < MAX_FIELDS && !fields.some((f) => f.name === x[1])) fields.push({ name: x[1], type: clean(x[2] || '') });
      }
    }
    let doc = '';
    const d = /^\s*(?:r?"""|r?''')\s*(.*)/.exec(body.find((l) => l.trim()) || '');
    if (d && d[1]) doc = d[1].replace(/["']{3}.*$/, '').trim().slice(0, 140);
    if (!doc) doc = docAbove(lines, li);
    out.push({ name: m[1], line: li + 1, kind: isEnum ? 'enum' : isDc ? 'dataclass' : 'class', fields, doc });
  }
  return out;
}

function extGo(src, lines, at) {
  const out = [], re = /^type\s+(\w+)(?:\[[^\]]*\])?\s+struct\s*\{/gm;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1, close = matchBrace(src, open); if (close < 0) continue;
    const fields = [];
    for (const l of topLines(src.slice(open + 1, close))) {
      let x;
      if ((x = /^(\w+(?:\s*,\s*\w+)*)\s+([^\s`/][^`]*?)\s*(?:`.*)?$/.exec(l))) for (const n of x[1].split(/\s*,\s*/)) fields.push({ name: n, type: clean(x[2]) });
      else if ((x = /^\*?([\w.]+)\s*(?:`.*)?$/.exec(l))) fields.push({ name: x[1].split('.').pop(), type: clean(x[1]) });
      if (fields.length >= MAX_FIELDS) break;
    }
    const line = at(m.index);
    out.push({ name: m[1], line, kind: 'struct', fields: fields.slice(0, MAX_FIELDS), doc: docAbove(lines, line - 1) });
  }
  return out;
}

function extRs(src, lines, at) {
  const out = [], re = /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|union)\s+(\w+)\s*(?:<[^{;(]*>)?\s*(?:where[^{;]*)?([{(;])/gm;
  let m;
  while ((m = re.exec(src))) {
    const fields = [], line = at(m.index + m[0].search(/\S/));
    if (m[3] === '{') {
      const open = m.index + m[0].length - 1, close = matchBrace(src, open); if (close < 0) continue;
      for (const l of topLines(src.slice(open + 1, close))) {
        let x;
        if (m[1] === 'enum') { if ((x = /^(\w+)\s*(.*?),?$/.exec(l))) fields.push({ name: x[1], type: clean(x[2]) }); }
        else if ((x = /^(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:\s*(.+?),?$/.exec(l))) fields.push({ name: x[1], type: clean(x[2]) });
        if (fields.length >= MAX_FIELDS) break;
      }
    } else if (m[3] === '(') {
      const close = src.indexOf(')', m.index + m[0].length);
      if (close > 0) splitTop(src.slice(m.index + m[0].length, close), ',').forEach((p, i) => { if (fields.length < MAX_FIELDS) fields.push({ name: String(i), type: clean(p.replace(/^\s*pub(\([^)]*\))?\s+/, '')) }); });
    }
    out.push({ name: m[2], line, kind: m[1], fields, doc: docAbove(lines, line - 1) });
  }
  return out;
}

function params(p, kt) {
  const fields = [];
  for (const part of splitTop(p, ',')) {
    let x;
    if (kt) { if ((x = /^\s*(?:@\w+\s+)*(?:(?:private|public|internal|override|open)\s+)*(?:val|var)\s+(\w+)\s*:\s*(.+?)\s*(?:=.*)?$/.exec(part))) fields.push({ name: x[1], type: clean(x[2]) }); }
    else if ((x = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:final\s+)?([\w<>\[\],.?\s]+?)\s+(\w+)\s*$/.exec(part))) fields.push({ name: x[2], type: clean(x[1]) });
    if (fields.length >= MAX_FIELDS) break;
  }
  return fields;
}
function extJava(src, lines, at) {
  const out = [], re = /^[ \t]*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|readonly|record)\s+)*(class|interface|record|enum|struct)\s+(\w+)(?:<[^>{(]*>)?\s*(\([^)]*\))?[^{;]*\{/gm;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1, close = matchBrace(src, open); if (close < 0) continue;
    let fields = m[3] ? params(m[3].slice(1, -1)) : [];
    const body = src.slice(open + 1, close);
    if (m[1] === 'enum') { for (const p of splitTop(body.split(';')[0].replace(/\/\/.*$/gm, ''), ',')) { const x = /^\s*(?:@\w+\s*)*(\w+)/.exec(p); if (x && fields.length < MAX_FIELDS) fields.push({ name: x[1], type: '' }); } }
    else for (const l of topLines(body)) {
      const x = /^(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|internal|static|final|readonly|volatile|const|required|transient|new)\s+)*([\w<>\[\],.?]+(?:\s*<[^>]*>)?)\s+(\w+)\s*(?:=[^;]*)?(?:;|\{\s*(?:get|set|init))/.exec(l);
      if (x && !/^(return|throw|else|new|class|import|package|using)$/.test(x[1]) && !/\(/.test(l.split('=')[0]) && fields.length < MAX_FIELDS) fields.push({ name: x[2], type: clean(x[1]) });
    }
    const line = at(m.index + m[0].search(/\S/));
    out.push({ name: m[2], line, kind: m[1], fields: fields.slice(0, MAX_FIELDS), doc: docAbove(lines, line - 1) });
  }
  return out;
}
function extKt(src, lines, at) {
  const out = [], re = /^[ \t]*(?:@\w+\s*)*(?:(?:public|private|internal|data|enum|sealed|open|abstract|inner|value)\s+)*(class|interface|object)\s+(\w+)(?:<[^>]*>)?\s*(?:(?:private\s+|internal\s+)?constructor\s*)?(\((?:[^()]|\([^()]*\))*\))?[^{\n]*(\{)?/gm;
  let m;
  while ((m = re.exec(src))) {
    let fields = m[3] ? params(m[3].slice(1, -1), true) : [];
    if (m[4]) {
      const open = m.index + m[0].length - 1, close = matchBrace(src, open);
      if (close > 0) for (const l of topLines(src.slice(open + 1, close))) { const x = /^(?:(?:private|public|internal|override|lateinit|const)\s+)*(?:val|var)\s+(\w+)\s*(?::\s*([^=]+?))?\s*(?:=.*)?$/.exec(l); if (x && fields.length < MAX_FIELDS) fields.push({ name: x[1], type: clean(x[2] || '') }); }
    }
    const line = at(m.index + m[0].search(/\S/));
    out.push({ name: m[2], line, kind: /\bdata\s/.test(m[0]) ? 'data class' : /\benum\s/.test(m[0]) ? 'enum' : m[1], fields: fields.slice(0, MAX_FIELDS), doc: docAbove(lines, line - 1) });
  }
  return out;
}
const EXTRACT = { c: extC, ts: extTS, py: extPy, go: extGo, rs: extRs, java: extJava, kt: extKt };

// Every shape defined in one file's text.
function shapesIn(path, src) {
  const lang = EXT[(path.split('.').pop() || '').toLowerCase()];
  if (!lang || !src || src.length > MAX_SRC) return [];
  try {
    const offs = [0];
    for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) offs.push(i + 1);
    const at = (idx) => { let lo = 0, hi = offs.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offs[mid] <= idx) lo = mid; else hi = mid - 1; } return lo + 1; };
    const seen = new Set();
    return EXTRACT[lang](src, src.split('\n'), at).filter((s) => s.name.length >= 3 && !seen.has(s.name) && seen.add(s.name)).slice(0, 60).map((s) => ({ ...s, file: path }));
  } catch { return []; }
}

const OWN_CTOR = /^(constructor|__init__|init|new)$/;
function patterns(sh) {
  if (sh._p) return sh._p;
  const n = esc(sh.name);
  const make = new RegExp(`\\bnew\\s+${n}\\b|(?<![.\\w])${n}\\s*\\(|(?<!\\b(?:struct|class|impl|enum|interface|trait|for|type|union)\\s+)\\b${n}\\s*\\{|sizeof\\s*\\(\\s*(?:struct\\s+)?${n}\\b|\\b${n}::(?:new|default|from|create)\\b|\\b${n}\\s*[*&]*\\s*\\w+\\s*=\\s*\\{|:\\s*${n}\\s*=\\s*\\{`);
  const decl = [new RegExp(`\\b${n}(?!\\w)\\s*[*&]*\\s*(\\w+)\\b`, 'g'), new RegExp(`\\b(\\w+)\\s*\\??\\s*:\\s*(?:&\\s*)?(?:mut\\s+)?\\*?${n}\\b`, 'g'), new RegExp(`\\b(\\w+)\\s+\\*?${n}\\b`, 'g'), new RegExp(`\\b(\\w+)\\s*=\\s*(?:new\\s+)?${n}\\s*[({]`, 'g')];
  return (sh._p = { make, decl, own: new RegExp(`^${n}(\\.|::)`) });
}
const ASSIGN = '(?:\\.|->)[\\w$]+(?:\\[[^\\]]*\\])*(?:(?:\\.|->)[\\w$]+)*\\s*(?:=(?!=)|[-+*/|&^%]=|<<=|>>=|\\+\\+|--)';
function classify(txt, fnName, sh) {
  const p = patterns(sh);
  const own = p.own.test(fnName);
  if (own) {
    if (OWN_CTOR.test(fnName.replace(p.own, '')) || fnName.replace(p.own, '') === sh.name) return 'created';
    return new RegExp(`(?<![\\w.])(?:this|self)${ASSIGN}`).test(txt) ? 'changed' : 'read';
  }
  const vars = new Set();
  let from = 0, seen = 0;
  for (let i = txt.indexOf(sh.name); i >= 0 && seen < 10; i = txt.indexOf(sh.name, from), seen++) {
    from = i + sh.name.length;
    if (/\w/.test(txt[i - 1] || ' ') || /\w/.test(txt[from] || ' ')) continue;
    const ctx = txt.slice(Math.max(0, i - 50), from + 90);
    if (p.make.test(ctx)) return 'created';
    for (const re of p.decl) { re.lastIndex = 0; let m; while ((m = re.exec(ctx)) && vars.size < 12) if (!KW.has(m[1])) vars.add(m[1]); }
  }
  if (vars.size) {
    const v = [...vars].map(esc).join('|');
    if (new RegExp(`(?<![\\w$.])(?:${v})${ASSIGN}|(?:\\+\\+|--)(?:${v})(?:\\.|->)`).test(txt)) return 'changed';
  }
  return 'read';
}

// files: [{path, src}]; graphFiles: the output files object (functions with line/end).
function addShapes(graphFiles, files) {
  try {
    const all = [];
    const texts = new Map();
    for (const f of files) {
      try { const src = f.src; if (!src || src.length > MAX_SRC) continue; texts.set(f.path, src); all.push(...shapesIn(f.path, src)); } catch { /* skip file */ }
    }
    if (!all.length) return [];
    const byName = new Map();
    for (const s of all) (byName.get(s.name) || byName.set(s.name, []).get(s.name)).push(s);
    for (const s of all) s.use = { created: [], changed: [], read: [], files: new Set(), n: { created: 0, changed: 0, read: 0 } };
    const nameRe = new RegExp('(?<![\\w$])(?:' + [...byName.keys()].sort((x, y) => y.length - x.length).map(esc).join('|') + ')(?![\\w$])', 'g');
    const dir = (p) => p.slice(0, p.lastIndexOf('/') + 1);
    for (const [path, src] of texts) {
      const gf = graphFiles[path]; if (!gf) continue;
      try {
        const offs = [0];
        for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) offs.push(i + 1);
        const present = [...new Set(src.match(nameRe) || [])];
        if (!present.length) continue;
        for (const fn of gf.functions) {
          const a = offs[(fn.line || 1) - 1]; if (a == null) continue;
          const b = offs[Math.min(offs.length - 1, (fn.end || fn.line + 40))] ?? src.length;
          const txt = src.slice(a, b);
          for (const w of present) {
            let hit = false;
            for (let i = txt.indexOf(w); i >= 0; i = txt.indexOf(w, i + w.length)) if (!/\w/.test(txt[i - 1] || ' ') && !/\w/.test(txt[i + w.length] || ' ')) { hit = true; break; }
            if (!hit) continue;
            let c = byName.get(w);
            if (c.length > 1) { const same = c.filter((s) => s.file === path); const near = same.length ? same : c.filter((s) => dir(s.file) === dir(path)); c = near.length ? near : c.length <= 2 ? c : []; }
            for (const sh of c) {
              const how = classify(txt, fn.name, sh), id = `${path}#${fn.name}`;
              sh.use.n[how]++; sh.use.files.add(path);
              if (sh.use[how].length < MAX_LIST) sh.use[how].push(id);
            }
          }
        }
      } catch { /* skip file */ }
    }
    return all.map((s) => {
      const { created, changed, read, n } = s.use;
      const score = n.created * 2 + n.changed * 2 + n.read + s.use.files.size * 3 + Math.min(s.fields.length, 10) * 0.2;
      return { name: s.name, file: s.file, line: s.line, kind: s.kind, fields: s.fields, doc: s.doc, createdBy: created, changedBy: changed, readBy: read, counts: n, score: Math.round(score * 10) / 10 };
    }).filter((s) => s.score >= 1 && (s.fields.length || s.counts.created + s.counts.changed + s.counts.read))
      .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name)).slice(0, MAX_SHAPES);
  } catch { return []; }
}

module.exports = { addShapes, shapesIn };
