// Builds file + function dependency graphs, SCC condensation (DAG), metrics and findings.
const path = require('path');
const fs = require('fs');
const { scan, tree } = require('./scan');
const { parseFile } = require('./parse');
const { makeResolver } = require('./resolve');
const { langOf, parseFileTS } = require('./lang/treesitter');
const { link } = require('./lang/link');
const { clusterGraph } = require('./cluster');
const metrics = require('./metrics');
const { collectDocs } = require('./docs');

// Iterative Tarjan. adj: Map<node, Iterable<node>>. Returns array of components (arrays).
function tarjan(nodes, adj) {
  let index = 0;
  const nb = new Map();
  const nbrsOf = (v) => { if (!nb.has(v)) nb.set(v, [...(adj.get(v) || [])]); return nb.get(v); };
  const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], comps = [];
  for (const start of nodes) {
    if (idx.has(start)) continue;
    const work = [[start, 0]];
    idx.set(start, index); low.set(start, index++); stack.push(start); onStack.add(start);
    while (work.length) {
      const top = work[work.length - 1];
      const [v] = top;
      const nbrs = nbrsOf(v);
      if (top[1] < nbrs.length) {
        const w = nbrs[top[1]++];
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index++); stack.push(w); onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      } else {
        work.pop();
        if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u), low.get(v))); }
        if (low.get(v) === idx.get(v)) {
          const comp = [];
          let w;
          do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
          comps.push(comp);
        }
      }
    }
  }
  return comps;
}

async function analyze(root, { onProgress = () => {} } = {}) {
  onProgress('scan');
  const scanned = scan(root);
  const logic = scanned.filter((f) => f.kind === 'logic');
  const tests = scanned.filter((f) => f.kind === 'test' && f.src);
  const fileSet = new Set(scanned.map((f) => f.path));
  const resolve = makeResolver(root, fileSet);
  const allPaths = tree(root);

  onProgress('parse');
  const files = {};
  for (const f of logic) {
    const lang = langOf(f.path);
    try { files[f.path] = { path: f.path, ...(lang ? await parseFileTS(f.path, f.src, lang) : parseFile(f.path, f.src)) }; }
    catch (e) { files[f.path] = { path: f.path, error: String(e.message), imports: [], reexports: [], exports: {}, state: {}, functions: [], strings: [], loc: 0 }; }
  }

  metrics.addComplexity(files, new Map(logic.map((f) => [f.path, f.src])));
  onProgress('resolve');
  const externals = {};
  const broken = [];
  const fileEdges = new Map(); // "a\0b" -> { from, to, names:Set, typeOnly }
  for (const f of Object.values(files)) {
    if (f.lang) continue; // Tree-sitter languages are linked by lang/link.js
    f.deps = new Set();
    for (const imp of f.imports) {
      const r = resolve(f.path, imp.spec);
      imp.target = r.file;
      if (r.file && files[r.file]) {
        if (r.file === f.path) continue;
        f.deps.add(r.file);
        const k = f.path + '\0' + r.file;
        const e = fileEdges.get(k) || { from: f.path, to: r.file, names: new Set(), typeOnly: true, dynamic: false };
        imp.names.forEach((n) => e.names.add(n.imported));
        e.typeOnly = e.typeOnly && !!imp.typeOnly;
        e.dynamic = e.dynamic || !!imp.dynamic;
        fileEdges.set(k, e);
      } else if (r.file) {
        imp.nonLogic = true; // resolves to a test/config/etc file
      } else if (r.internal) {
        imp.asset = true; // package.json "imports" alias to a non-logic or conditional target
      } else if (r.local) {
        // Not broken: assets/json/css that exist on disk, or build output that only exists after a build.
        const abs = path.resolve(root, path.posix.dirname(f.path), imp.spec.split('?')[0]);
        if (fs.existsSync(abs)) imp.asset = true;
        else if (/(^|\/)(dist|build|out|esm|cjs|generated)\//.test(imp.spec)) imp.asset = true;
        else broken.push({ file: f.path, spec: imp.spec, line: imp.line });
      } else if (!r.builtin && r.pkg) {
        (externals[r.pkg] ||= new Set()).add(f.path);
      }
    }
  }

  // Export lookup that follows re-export chains: (file, name) -> function id or null.
  const fnIndex = new Map();
  for (const f of Object.values(files)) for (const fn of f.functions) fnIndex.set(f.path + '#' + fn.name, fn);
  const lookupExport = (file, name, depth = 0) => {
    const f = files[file];
    if (!f || depth > 8) return null;
    const local = f.exports[name];
    if (local && fnIndex.has(file + '#' + local)) return file + '#' + local;
    if (local && f.state[local]?.cls) return { cls: file + '#' + local };
    for (const re of f.reexports) {
      const tgt = resolve(file, re.spec).file;
      if (!tgt) continue;
      if (re.names === '*') { const hit = lookupExport(tgt, name, depth + 1); if (hit) return hit; }
      else for (const n of re.names) if (n.exported === name) return lookupExport(tgt, n.imported, depth + 1);
    }
    return null;
  };

  onProgress('functions');
  const fnEdges = [];
  const importedNames = new Map(); // file -> Set(names imported by others)
  for (const f of Object.values(files)) {
    if (f.lang) continue;
    const binding = {}; // local name -> { file, imported }
    for (const imp of f.imports) {
      if (!imp.target || !files[imp.target]) continue;
      for (const n of imp.names) {
        binding[n.local] = { file: imp.target, imported: n.imported };
        if (!importedNames.has(imp.target)) importedNames.set(imp.target, new Set());
        // Namespace import: count only members actually accessed, unless the namespace object itself escapes.
        const mu = n.imported === '*' && f.memberUses?.[n.local];
        const escapes = !mu || (f.idCount[n.local] || 0) - 1 > (f.memberCount[n.local] || 0);
        if (mu && !escapes) mu.forEach((m) => importedNames.get(imp.target).add(m));
        else importedNames.get(imp.target).add(n.imported);
      }
      if (imp.reexport) {
        const re = f.reexports.find((r) => r.spec === imp.spec);
        if (!importedNames.has(imp.target)) importedNames.set(imp.target, new Set());
        if (re?.names === '*') importedNames.get(imp.target).add('*');
        else re?.names.forEach((n) => importedNames.get(imp.target).add(n.imported));
      }
    }
    f.binding = binding;
    for (const fn of f.functions) {
      const id = f.path + '#' + fn.name;
      fn.id = id;
      fn.out = [];
      for (const c of fn.calls) {
        let target = null;
        const [head, tail] = c.includes('.') ? [c.slice(0, c.indexOf('.')), c.slice(c.indexOf('.') + 1)] : [c, null];
        if (fnIndex.has(f.path + '#' + c)) target = f.path + '#' + c;
        else if (binding[head]) {
          const b = binding[head];
          let hit;
          if (b.imported === '*' && tail) hit = lookupExport(b.file, tail);
          else if (!tail) hit = lookupExport(b.file, b.imported);
          else { const cls = lookupExport(b.file, b.imported); hit = cls?.cls && fnIndex.has(`${cls.cls}.${tail}`) ? `${cls.cls}.${tail}` : null; }
          if (hit?.cls) hit = fnIndex.has(hit.cls + '.constructor') ? hit.cls + '.constructor' : null;
          target = hit;
        } else if (tail && fnIndex.has(`${f.path}#${c}`)) target = `${f.path}#${c}`;
        else if (!tail && f.state[c]?.cls && fnIndex.has(`${f.path}#${c}.constructor`)) target = `${f.path}#${c}.constructor`;
        if (target && target !== id) { fn.out.push(target); fnEdges.push({ from: id, to: target }); }
      }
    }
  }
  link({ root, files, allPaths, fileEdges, externals, broken, fnIndex, fnEdges });
  const fnIn = new Map();
  for (const e of fnEdges) fnIn.set(e.to, (fnIn.get(e.to) || 0) + 1);

  onProgress('graph');
  const nodes = Object.keys(files);
  // Cycles and layers use runtime edges only: type-only imports are erased at compile time.
  const adj = new Map(nodes.map((n) => [n, new Set()]));
  for (const e of fileEdges.values()) if (!e.typeOnly) adj.get(e.from).add(e.to);
  const comps = tarjan(nodes, adj);
  const compOf = new Map();
  comps.forEach((c, i) => c.forEach((n) => compOf.set(n, i)));
  const dagAdj = comps.map(() => new Set());
  for (const e of fileEdges.values()) {
    const a = compOf.get(e.from), b = compOf.get(e.to);
    if (a !== b && !e.typeOnly) dagAdj[a].add(b);
  }
  // Layer = longest path to a sink (0 = foundation, max = entry/orchestrator).
  const depthMemo = new Array(comps.length).fill(-1);
  const depthOf = (c) => {
    if (depthMemo[c] >= 0) return depthMemo[c];
    depthMemo[c] = 0; // tarjan output is reverse-topological, so recursion terminates on a DAG
    let d = 0;
    for (const n of dagAdj[c]) d = Math.max(d, depthOf(n) + 1);
    return (depthMemo[c] = d);
  };
  comps.forEach((_, i) => depthOf(i));

  const inDeg = new Map(nodes.map((n) => [n, 0]));
  for (const e of fileEdges.values()) inDeg.set(e.to, inDeg.get(e.to) + 1);

  // Entry points: package.json main/bin/exports + files nobody imports that import others.
  const pj = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return {}; } })();
  const declared = new Set();
  const addDecl = (v) => {
    if (typeof v === 'string') {
      // Build output paths (dist/index.js) map back to source (src/index.ts).
      const rel = './' + v.replace(/^\.\//, '');
      const cands = [rel, ...['src', 'source', 'lib', '.'].map((d) => rel.replace(/^\.\/(dist|distribution|build|out|lib|esm|cjs)\//, './' + d + '/').replace(/\.d\.ts$/, ''))];
      for (const c of cands) { const r = resolve('index.js', c).file; if (r && files[r]) { declared.add(r); break; } }
    }
    else if (v && typeof v === 'object') Object.values(v).forEach(addDecl);
  };
  [pj.main, pj.module, pj.source, pj.bin, pj.exports].forEach(addDecl);
  if (!declared.size) for (const c of ['src/index', 'source/index', 'index', 'src/main', 'src/app', 'lib/index']) { const r = resolve('index.js', './' + c).file; if (r && files[r]) { declared.add(r); break; } }
  const ENTRY_NAME = /(^|\/)(index|main|app|server|cli|bin|_app|layout|page|__main__|manage|wsgi|asgi|program|startup|lib)\.[^/]+$/i;
  const hasMain = (f) => f.functions.some((fn) => /^(main|Main|\w+\.main|\w+\.Main)$/.test(fn.name));
  const isRoute = (p) => /(^|\/)(pages|app|routes)\//.test(p);

  // Transitive dependents (impact) via reverse BFS.
  const rev = new Map(nodes.map((n) => [n, []]));
  for (const e of fileEdges.values()) rev.get(e.to).push(e.from);
  const reach = (start, g) => { const seen = new Set([start]); const q = [start]; while (q.length) { for (const m of g.get(q.shift()) || []) if (!seen.has(m)) { seen.add(m); q.push(m); } } seen.delete(start); return seen; };

  // Tests that touch each file (direct import from a test file).
  const testsOf = {};
  for (const t of tests) {
    if (langOf(t.path)) {
      // Other languages: map tests by naming convention (test_foo.py, foo_test.go, FooTest.java, foo_spec.rb).
      const stem = path.basename(t.path).replace(/\.[^.]+$/, '').replace(/^test_|_test$|_spec$|Tests?$|Spec$|\.test$/g, '').toLowerCase();
      for (const p of Object.keys(files)) if (path.basename(p).replace(/\.[^.]+$/, '').toLowerCase() === stem) (testsOf[p] ||= []).push(t.path);
      continue;
    }
    let parsed; try { parsed = parseFile(t.path, t.src); } catch { continue; }
    for (const imp of parsed.imports) {
      const r = resolve(t.path, imp.spec).file;
      if (r && files[r]) (testsOf[r] ||= []).push(t.path);
    }
  }

  onProgress('findings');
  const out = { root: path.basename(root), files: {}, edges: [], comps: [], fnEdges, externals: {}, findings: {} };
  for (const n of nodes) {
    const f = files[n];
    const c = compOf.get(n);
    const used = importedNames.get(n) || new Set();
    const entry = declared.has(n) || (f.lang && hasMain(f)) || (inDeg.get(n) === 0 && (f.deps.size > 0 || ENTRY_NAME.test(n) || isRoute(n)));
    // Unused exports need explicit export semantics, so only JS/TS reports them.
    const unusedExports = f.lang || entry || used.has('*') ? [] : Object.keys(f.exports).filter((x) => !used.has(x));
    const fns = f.functions.map((fn) => ({
      name: fn.name, line: fn.line, end: fn.end, params: fn.params, complexity: fn.complexity || 1, doc: fn.doc, async: fn.async, kind: fn.kind,
      out: fn.out, in: fnIn.get(fn.id) || 0, exported: Object.values(f.exports).includes(fn.name) || Object.values(f.exports).includes(fn.name.split('.')[0]),
      usesState: fn.usesState, usesMutable: fn.usesMutable, usesLocalFns: fn.usesLocalFns,
      // Detachable: touches no module state, so it could live in any file.
      detachable: fn.kind !== 'method' && fn.usesState.length === 0,
    }));
    out.files[n] = {
      path: n, loc: f.loc, complexity: f.complexity || 0, maxComplexity: f.maxComplexity || 0, header: f.header, error: f.error, comp: c, layer: depthMemo[c],
      deps: [...f.deps], dependents: rev.get(n), impact: reach(n, rev).size, entry,
      exports: f.exports, unusedExports, state: f.state, functions: fns, strings: f.strings,
      imports: f.imports.map((i) => ({ spec: i.spec, line: i.line, target: i.target || null, names: i.names.map((x) => x.imported) })),
      tests: [...new Set(testsOf[n] || [])],
    };
  }
  // File edges, with "incidental" flag: every function behind this edge is detachable
  // (so the file-level coupling is a placement choice, not a data dependency).
  // Go files in one directory form one package: mutual references inside it are normal, not a cycle.
  const pkgGroup = (i) => comps[i].length > 1 && comps[i].every((p) => files[p].lang === 'go' && path.posix.dirname(p) === path.posix.dirname(comps[i][0]));
  for (const e of fileEdges.values()) {
    const callers = out.files[e.from].functions.filter((fn) => fn.out.some((t) => t.startsWith(e.to + '#')));
    const incidental = callers.length > 0 && callers.every((fn) => fn.detachable)
      && Object.keys(files[e.from].state).length > 0;
    out.edges.push({ from: e.from, to: e.to, names: [...e.names], typeOnly: e.typeOnly, dynamic: e.dynamic, calls: callers.map((c) => c.name), incidental, cycle: !e.typeOnly && compOf.get(e.from) === compOf.get(e.to) && !pkgGroup(compOf.get(e.from)) });
  }
  out.comps = comps.map((c, i) => ({ id: i, files: c, layer: depthMemo[i], next: [...dagAdj[i]], package: pkgGroup(i) }));
  for (const [k, v] of Object.entries(externals)) out.externals[k] = [...v];

  const list = Object.values(out.files);
  out.findings = {
    cycles: out.comps.filter((c) => c.files.length > 1 && !c.package).map((c) => c.files),
    broken,
    unusedExports: list.filter((f) => f.unusedExports.length).map((f) => ({ file: f.path, names: f.unusedExports })),
    orphans: list.filter((f) => !f.deps.length && !f.dependents.length && !f.entry).map((f) => f.path),
    hubs: [...list].sort((a, b) => b.impact - a.impact).slice(0, 10).filter((f) => f.impact > 0).map((f) => ({ file: f.path, impact: f.impact })),
    untested: list.filter((f) => !f.tests.length && f.impact >= 3).sort((a, b) => b.impact - a.impact).slice(0, 15).map((f) => f.path),
    incidental: out.edges.filter((e) => e.incidental).map((e) => ({ from: e.from, to: e.to, calls: e.calls })),
    deadFunctions: list.flatMap((f) => f.functions.filter((fn) => !fn.in && !fn.exported && fn.kind === 'function' && fn.name !== 'default'
      && (files[f.path].idCount?.[fn.name] || 0) <= 1).map((fn) => ({ file: f.path, name: fn.name, line: fn.line }))),
    starter: list.filter((f) => !f.entry && f.impact <= 2 && f.loc < 150 && f.functions.length).sort((a, b) => a.loc - b.loc).slice(0, 8).map((f) => f.path),
  };
  const commits = metrics.churn(root);
  if (commits) for (const f of list) f.commits = commits[f.path] || 0;
  out.findings.complexFunctions = list.flatMap((f) => f.functions.map((fn) => ({ file: f.path, name: fn.name, line: fn.line, complexity: fn.complexity })))
    .filter((x) => x.complexity >= 15).sort((a, b) => b.complexity - a.complexity).slice(0, 15);
  out.findings.hotspots = metrics.hotspots(list, commits);
  out.stats = {
    churn: !!commits,
    scanned: scanned.length, logic: logic.length,
    skipped: scanned.reduce((m, f) => { if (f.kind !== 'logic') m[f.kind] = (m[f.kind] || 0) + 1; return m; }, {}),
    functions: list.reduce((s, f) => s + f.functions.length, 0), edges: out.edges.length, loc: list.reduce((s, f) => s + f.loc, 0),
    layers: Math.max(0, ...out.comps.map((c) => c.layer)) + 1,
  };
  out.skipped = scanned.filter((f) => f.kind !== 'logic').map((f) => ({ path: f.path, kind: f.kind }));
  out.tree = allPaths;
  out.docs = collectDocs(root, allPaths).map(({ text, ...meta }) => meta); // text stays server side
  out.languages = Object.values(files).reduce((m, f) => { const l = f.lang || 'javascript'; m[l] = (m[l] || 0) + 1; return m; }, {});
  // Reading order: foundations first (reverse topological), ties broken by importance.
  // Modules: communities in the dependency + call graph (folders are only a prior).
  const mod = clusterGraph(out);
  out.modules = mod.clusters.map((c) => ({ id: c.id, name: c.name, dir: c.mainDir, files: c.files, hub: c.hub, cohesion: c.cohesion, deps: c.deps }));
  for (const [p, id] of mod.clusterOf) out.files[p].module = id;
  out.findings.misplaced = mod.misplaced;
  out.readingOrder = [...list].sort((a, b) => a.layer - b.layer || b.impact - a.impact).map((f) => f.path);
  return out;
}

module.exports = { analyze, tarjan };
