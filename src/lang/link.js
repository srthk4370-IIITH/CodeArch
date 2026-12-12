// Links Tree-sitter languages: resolves imports to files and calls to functions.
// Strategy per call, most precise first: same file > imported names/modules > same package/namespace
// > (C, C++, Ruby, Swift only) a name defined in exactly one file of the repo.
const fs = require('fs');
const path = require('path');

const P = path.posix;
const readText = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
const BUILTIN = {
  python: new Set('os sys re json math time datetime typing collections itertools functools pathlib subprocess logging argparse asyncio unittest abc io random string copy enum dataclasses inspect threading shutil glob tempfile hashlib base64 uuid traceback contextlib warnings struct socket http urllib csv pickle sqlite3 platform signal queue types weakref operator textwrap decimal fractions statistics heapq bisect array zipfile tarfile gzip configparser getpass pprint codecs locale gettext ast dis importlib pkgutil __future__ ssl select email html xml concurrent multiprocessing secrets hmac numbers'.split(' ')),
};

function link({ root, files, allPaths, fileEdges, externals, broken, fnIndex, fnEdges }) {
  const ts = Object.values(files).filter((f) => f.lang);
  if (!ts.length) return;
  const logic = new Set(Object.keys(files));
  const byDir = new Map(), fqn = new Map(), pkgFiles = new Map(), typeFiles = new Map(), topFn = new Map(), pyMod = new Map();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const f of ts) {
    push(byDir, `${f.lang}:${P.dirname(f.path)}`, f.path);
    if (f.pkg) {
      const pk = f.pkg.replace(/\\/g, '.');
      push(pkgFiles, `${f.lang}:${pk}`, f.path);
      for (const t of f.types) fqn.set(`${pk}.${t}`, f.path);
      for (const fn of f.functions) if (fn.kind === 'function') fqn.set(`${pk}.${fn.name}`, f.path);
    }
    for (const t of f.types) push(typeFiles, `${f.lang}:${t}`, f.path);
    for (const fn of f.functions) if (fn.kind === 'function') push(topFn, `${f.lang}:${fn.name}`, f.path);
    if (f.lang === 'python') {
      const parts = f.path.replace(/\.pyi?$/, '').replace(/\/__init__$/, '').split('/');
      for (let i = 0; i < parts.length; i++) push(pyMod, parts.slice(i).join('.'), f.path);
    }
  }
  const shortest = (list) => (list && list.length ? list.slice().sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0] : null);
  const suffixHit = (suffix, lang) => shortest(allPaths.filter((p) => (p === suffix || p.endsWith('/' + suffix)) && logic.has(p) && (!lang || files[p].lang === lang)));
  const allSet = new Set(allPaths);
  let sawNonLogic = false; // a candidate exists on disk but is a test/generated/etc file: not "broken"
  const tryPaths = (cands) => {
    for (const c of cands) { const n = P.normalize(c).replace(/^\.\//, ''); if (logic.has(n)) return n; if (allSet.has(n)) sawNonLogic = true; }
    return null;
  };

  // Project metadata.
  const goMods = allPaths.filter((p) => p.endsWith('go.mod')).map((p) => ({ dir: P.dirname(p), mod: (readText(root, p) || '').match(/^module\s+(\S+)/m)?.[1] })).filter((m) => m.mod);
  const cargoRoots = allPaths.filter((p) => p.endsWith('Cargo.toml')).map((p) => P.dirname(p));
  const pubspec = allPaths.filter((p) => p.endsWith('pubspec.yaml')).map((p) => ({ dir: P.dirname(p), name: (readText(root, p) || '').match(/^name:\s*(\S+)/m)?.[1] }));
  const psr4 = [];
  for (const p of allPaths.filter((x) => x.endsWith('composer.json'))) {
    try { for (const [ns, dir] of Object.entries(JSON.parse(readText(root, p)).autoload?.['psr-4'] || {})) for (const d of [].concat(dir)) psr4.push({ ns: ns.replace(/\\+$/, ''), dir: P.join(P.dirname(p), d) }); } catch {}
  }
  const rustModDir = (file) => (/(^|\/)(main|lib|mod)\.rs$/.test(file) ? P.dirname(file) : file.replace(/\.rs$/, ''));
  const rustCrateDir = (file) => { const r = cargoRoots.filter((d) => d === '.' || file.startsWith(d + '/')).sort((a, b) => b.length - a.length)[0]; return r === undefined ? P.dirname(file) : P.join(r, 'src'); };

  // -> { files: [...], scope?: true } | { pkg } | { builtin: true } | { missing: true }
  function resolveImport(f, imp) {
    const dir = P.dirname(f.path);
    const s = imp.spec;
    switch (f.lang) {
      case 'python': {
        const dots = s.match(/^\.*/)[0].length;
        const rest = s.slice(dots);
        const out = [];
        if (dots) {
          let base = dir;
          for (let i = 1; i < dots; i++) base = P.dirname(base);
          const p = rest ? P.join(base, rest.replace(/\./g, '/')) : base;
          const mod = tryPaths([`${p}.py`, `${p}/__init__.py`]);
          if (mod) out.push(mod);
          for (const n of imp.names || []) { const sub = tryPaths([`${p}/${n.imported}.py`, `${p}/${n.imported}/__init__.py`]); if (sub) out.push(sub); }
          return out.length ? { files: out } : { missing: true };
        }
        const mod = shortest(pyMod.get(rest));
        if (mod) out.push(mod);
        for (const n of imp.names || []) { const sub = shortest(pyMod.get(`${rest}.${n.imported}`)); if (sub) out.push(sub); }
        if (out.length) return { files: out };
        const top = rest.split('.')[0];
        return BUILTIN.python.has(top) ? { builtin: true } : { pkg: top };
      }
      case 'go': {
        const m = goMods.find((g) => s === g.mod || s.startsWith(g.mod + '/'));
        if (m) {
          const d = P.join(m.dir, s.slice(m.mod.length).replace(/^\//, '')).replace(/^\.\//, '');
          const list = byDir.get(`go:${d === '' ? '.' : d}`);
          return list ? { files: list, scope: true } : { missing: true };
        }
        return s.split('/')[0].includes('.') ? { pkg: s.split('/').slice(0, 3).join('/') } : { builtin: true };
      }
      case 'java': case 'kotlin': case 'scala': {
        if (s.endsWith('.*') || s.endsWith('._')) { const list = pkgFiles.get(`${f.lang}:${s.slice(0, -2)}`); return list ? { files: list, scope: true } : extJvm(s); }
        const parts = s.split('.');
        for (let i = parts.length; i > 1; i--) { const hit = fqn.get(parts.slice(0, i).join('.')); if (hit) return { files: [hit] }; }
        const hit = suffixHit(parts.join('/') + ({ java: '.java', kotlin: '.kt', scala: '.scala' }[f.lang]), f.lang);
        return hit ? { files: [hit] } : extJvm(s);
      }
      case 'csharp': {
        const list = pkgFiles.get(`csharp:${s.replace(/^static\s+/, '').replace(/^\w+\s*=\s*/, '')}`);
        return list ? { files: list, scope: true } : /^(System|Microsoft)\b/.test(s) ? { builtin: true } : { pkg: s.split('.').slice(0, 2).join('.') };
      }
      case 'php': {
        if (imp.relative) { const hit = tryPaths([P.join(dir, s), s]) || suffixHit(s.replace(/^[./]+/, ''), 'php'); return hit ? { files: [hit] } : { missing: true }; }
        const dotted = s.replace(/^\\/, '').replace(/\\/g, '.');
        const hit = fqn.get(dotted);
        if (hit) return { files: [hit] };
        for (const m of psr4) if (dotted.startsWith(m.ns.replace(/\\/g, '.') + '.')) {
          const h = tryPaths([P.join(m.dir, dotted.slice(m.ns.length + 1).replace(/\./g, '/') + '.php')]);
          if (h) return { files: [h] };
        }
        const suf = suffixHit(dotted.split('.').slice(-2).join('/') + '.php', 'php');
        return suf ? { files: [suf] } : { pkg: dotted.split('.').slice(0, 2).join('\\') };
      }
      case 'rust': {
        if (s.startsWith('mod:')) { const n = s.slice(4); const md = rustModDir(f.path); const hit = tryPaths([`${md}/${n}.rs`, `${md}/${n}/mod.rs`]); return hit ? { files: [hit] } : { missing: true }; }
        const segs = s.split('::');
        let base;
        if (segs[0] === 'crate') base = rustCrateDir(f.path);
        else if (segs[0] === 'super') base = P.dirname(rustModDir(f.path));
        else if (segs[0] === 'self') base = rustModDir(f.path);
        else return /^(std|core|alloc)$/.test(segs[0]) ? { builtin: true } : { pkg: segs[0] };
        let rest = segs.slice(1);
        while (rest[0] === 'super') { base = P.dirname(base); rest = rest.slice(1); }
        for (let i = rest.length; i >= 1; i--) {
          const p = P.join(base, ...rest.slice(0, i));
          const hit = tryPaths([`${p}.rs`, `${p}/mod.rs`]);
          if (hit) return { files: [hit] };
        }
        const rootFile = tryPaths([`${base}/lib.rs`, `${base}/main.rs`, `${base}/mod.rs`]);
        return rootFile && rootFile !== f.path ? { files: [rootFile] } : { builtin: true };
      }
      case 'c': case 'cpp': {
        const hit = (!imp.system && tryPaths([P.join(dir, s)])) || suffixHit(s);
        return hit ? { files: [hit] } : { builtin: true }; // system headers and generated headers are not reported
      }
      case 'ruby': {
        const withExt = s.endsWith('.rb') ? s : s + '.rb';
        const hit = imp.relative ? tryPaths([P.join(dir, withExt)]) : (tryPaths([`lib/${withExt}`, withExt]) || suffixHit(withExt, 'ruby'));
        return hit ? { files: [hit] } : imp.relative ? { missing: true } : { pkg: s.split('/')[0] };
      }
      case 'swift': {
        const list = [...byDir.entries()].filter(([k]) => k.startsWith('swift:') && (k.endsWith('/' + s) || k.includes('/' + s + '/'))).flatMap(([, v]) => v);
        return list.length ? { files: list, scope: true } : { builtin: true };
      }
      case 'zig': {
        if (!/\.zig$/.test(s)) return { builtin: true };
        const hit = tryPaths([P.join(dir, s)]);
        return hit ? { files: [hit] } : { missing: true };
      }
      case 'lua': {
        const p = s.replace(/\./g, '/');
        const hit = tryPaths([`${p}.lua`, `${p}/init.lua`, P.join(dir, `${p}.lua`)]) || suffixHit(`${p}.lua`, 'lua');
        return hit ? { files: [hit] } : { pkg: s.split('.')[0] };
      }
      case 'dart': {
        if (s.startsWith('dart:')) return { builtin: true };
        const m = s.match(/^package:([^/]+)\/(.*)$/);
        if (m) {
          const own = pubspec.find((p) => p.name === m[1]);
          if (!own) return { pkg: m[1] };
          const hit = tryPaths([P.join(own.dir, 'lib', m[2])]);
          return hit ? { files: [hit] } : { missing: true };
        }
        const hit = tryPaths([P.join(dir, s)]);
        return hit ? { files: [hit] } : { missing: true };
      }
    }
    return { builtin: true };
  }
  function extJvm(s) {
    return /^(java|javax|kotlin|kotlinx|scala|android|jdk|sun)\./.test(s) ? { builtin: true } : { pkg: s.split('.').slice(0, 2).join('.') };
  }

  const addEdge = (from, to, name, typeOnly = false, dynamic = false) => {
    if (from === to || !files[to]) return;
    files[from].deps.add(to);
    const k = from + '\0' + to;
    const e = fileEdges.get(k);
    if (!e) fileEdges.set(k, { from, to, names: new Set(name ? [name] : []), typeOnly, dynamic });
    else { if (name) e.names.add(name); e.typeOnly = e.typeOnly && typeOnly; e.dynamic = e.dynamic && dynamic; }
  };
  const fnIn = (file, name) => (fnIndex.has(`${file}#${name}`) ? `${file}#${name}` : null);
  const methodIn = (filesList, method) => {
    const hits = [];
    for (const file of filesList) for (const fn of files[file].functions) if (fn.kind === 'method' && fn.name.endsWith('.' + method)) hits.push(`${file}#${fn.name}`);
    return hits.length === 1 ? hits[0] : null;
  };
  const ctorIn = (file, type) => fnIn(file, `${type}.${type}`) || fnIn(file, `${type}.__init__`) || fnIn(file, `${type}.constructor`) || fnIn(file, `${type}.new`) || fnIn(file, `${type}.init`) || fnIn(file, `${type}.initialize`);
  const GLOBAL_LANGS = new Set(['c', 'cpp', 'ruby', 'swift']);

  for (const f of ts) {
    f.deps = new Set();
    const binding = {}; // local -> { files, imported, module }
    const scope = new Set();
    for (const imp of f.imports) {
      sawNonLogic = false;
      const r = resolveImport(f, imp);
      if (r.missing && sawNonLogic) { imp.nonLogic = true; continue; }
      imp.target = r.files && r.files.length === 1 ? r.files[0] : null;
      if (r.files) {
        if (r.scope) r.files.forEach((x) => scope.add(x));
        else r.files.forEach((x) => addEdge(f.path, x, (imp.names || []).map((n) => n.imported).filter((n) => n !== '*')[0], !!imp.typeOnly, !!imp.dynamic));
        for (const n of imp.names || []) {
          if (n.local === '*') r.files.forEach((x) => scope.add(x));
          else binding[n.local] = { files: r.files, imported: n.imported, module: n.module || n.imported === '*' };
        }
        // `from pkg import sub` where sub is a module: bind sub to its own file.
        if (f.lang === 'python') for (const n of imp.names || []) { const sub = r.files.find((x) => P.basename(x).replace(/\.pyi?$/, '') === n.imported || x.endsWith(`/${n.imported}/__init__.py`)); if (sub) binding[n.local] = { files: [sub], imported: '*', module: true }; }
      } else if (r.pkg) (externals[r.pkg] ||= new Set()).add(f.path);
      else if (r.missing) broken.push({ file: f.path, spec: imp.spec, line: imp.line });
    }
    const L = f.lang;
    const samePkg = [...(byDir.get(`${L}:${P.dirname(f.path)}`) || []), ...(f.pkg ? pkgFiles.get(`${L}:${f.pkg.replace(/\\/g, '.')}`) || [] : [])].filter((x) => x !== f.path);
    const scopeFiles = [...new Set([...scope, ...(['go', 'java', 'kotlin', 'scala', 'csharp', 'php', 'swift'].includes(L) ? samePkg : [])])];
    const known = [...new Set([...f.deps, ...scopeFiles])];
    const uniqueTop = (name) => { const l = topFn.get(`${L}:${name}`); return l && l.length === 1 ? `${l[0]}#${name}` : null; };
    const typeFile = (t, pool) => { const l = (typeFiles.get(`${L}:${t}`) || []).filter((x) => !pool || pool.includes(x)); return l.length === 1 ? l[0] : null; };

    const resolveCall = (c, cls) => {
      if (fnIn(f.path, c)) return fnIn(f.path, c);
      const dot = c.lastIndexOf('.');
      if (dot < 0) {
        if (cls && fnIn(f.path, `${cls}.${c}`)) return fnIn(f.path, `${cls}.${c}`);
        const b = binding[c];
        if (b) {
          for (const file of b.files) { const hit = fnIn(file, b.imported) || ctorIn(file, b.imported); if (hit) return hit; }
          return { file: b.files[0] };
        }
        for (const file of scopeFiles) { const hit = fnIn(file, c); if (hit) return hit; }
        const t = typeFile(c, known);
        if (t) return ctorIn(t, c) || { file: t };
        if (GLOBAL_LANGS.has(L)) return uniqueTop(c);
        return null;
      }
      const head = c.slice(0, dot).split('.').pop(), tail = c.slice(dot + 1);
      const b = binding[head];
      if (b) {
        for (const file of b.files) { const hit = b.module ? fnIn(file, tail) || methodIn([file], tail) : fnIn(file, `${b.imported}.${tail}`); if (hit) return hit; }
        return { file: b.files[0] };
      }
      if (fnIn(f.path, c)) return fnIn(f.path, c);
      const t = typeFile(head, known) || (GLOBAL_LANGS.has(L) || ['java', 'kotlin', 'scala', 'csharp', 'php'].includes(L) ? typeFile(head) : null);
      if (t) return fnIn(t, `${head}.${tail}`) || { file: t };
      return methodIn(known, tail);
    };

    for (const fn of f.functions) {
      const id = `${f.path}#${fn.name}`;
      fn.id = id;
      fn.out = [];
      const cls = fn.kind === 'method' ? fn.name.slice(0, fn.name.lastIndexOf('.')) : null;
      for (const c of fn.calls) {
        const hit = resolveCall(c, cls);
        if (!hit) continue;
        if (typeof hit === 'string') {
          if (hit === id) continue;
          fn.out.push(hit);
          fnEdges.push({ from: id, to: hit });
          if (fn.callUse?.[c]) (fn.outUse ||= {})[hit] = [...new Set([...(fn.outUse[hit] || []), ...fn.callUse[c]])];
          addEdge(f.path, hit.split('#')[0], hit.split('#')[1]);
        } else addEdge(f.path, hit.file);
      }
    }
    // Type references into scope files (same package, namespace or wildcard imports) also create edges.
    for (const s of scopeFiles) for (const t of files[s].types) if (f.idCount[t]) { addEdge(f.path, s, t); break; }
  }
}

module.exports = { link };
