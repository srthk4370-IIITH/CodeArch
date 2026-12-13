// Builds file + function dependency graphs, SCC condensation (DAG), metrics and findings.
const path = require('path');
const fs = require('fs');
const { scanAsync, tree } = require('./scan');
const { parseFile } = require('./parse');
const { makeResolver } = require('./resolve');
const { langOf, parseFileTS } = require('./lang/treesitter');
const { link } = require('./lang/link');
const { clusterGraph } = require('./cluster');
const metrics = require('./metrics');
const { collectDocs } = require('./docs');
const { splitGraph } = require('./detach');
const { effectsOfCalls } = require('./behavior');
const { detectSetup } = require('./guide');
const { FileCache } = require('./filecache');
const algorithms = require('./algorithms');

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

// cacheFile (optional): per-file cache so a repeat analysis only parses files that changed.
async function analyze(root, { onProgress = () => {}, cacheFile = null } = {}) {
  onProgress('scan');
  const cache = new FileCache(cacheFile);
  const scanned = await scanAsync(root, cacheFile ? cache : null);
  const logic = scanned.filter((f) => f.kind === 'logic');
  const tests = scanned.filter((f) => f.kind === 'test' && f.src);
  const fileSet = new Set(scanned.map((f) => f.path));
  const resolve = makeResolver(root, fileSet);
  const allPaths = tree(root);

  onProgress('parse');
  const files = {};
  const fresh = [];
  for (const f of logic) {
    if (f.cached?.parsed) { files[f.path] = { path: f.path, ...structuredClone(f.cached.parsed) }; continue; }
    fresh.push(f);
  }
  // Each new file: parsed, then complexity, algorithms and patterns from its code's shape, catalog
  // concepts (API calls and words worth checking), TODO notes and style. Big first runs use several
  // threads; a failing thread falls back to one.
  const { parseMany, parseOne } = require('./parseone');
  let recs;
  try { recs = await parseMany(fresh.map((f) => ({ path: f.path, src: f.src })), (n) => onProgress('parse', { done: n, total: fresh.length })); }
  catch { recs = []; for (const f of fresh) recs.push(await parseOne(f.path, f.src)); }
  fresh.forEach((f, i) => { files[f.path] = recs[i]; });
  // Remember parse results before later steps add links to them.
  if (cacheFile) for (const f of fresh) if (f.st && !files[f.path].error) { const { path: _p, ...parsed } = files[f.path]; cache.set(f.path, f.st, { parsed: structuredClone(parsed) }); }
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
        if (target && target !== id) {
          fn.out.push(target); fnEdges.push({ from: id, to: target });
          if (fn.callUse?.[c]) (fn.outUse ||= {})[target] = [...new Set([...(fn.outUse?.[target] || []), ...fn.callUse[c]])];
        }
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

  // Refined graph: file edges split by the detachable functions they actually use.
  const logical = splitGraph(files, fileEdges, importedNames);
  const lNodes = [...nodes, ...Object.keys(logical.units)];
  const lAdj = new Map(lNodes.map((n) => [n, new Set()]));
  for (const e of logical.edges) lAdj.get(e.from)?.add(e.to);
  const lComp = new Map();
  tarjan(lNodes, lAdj).forEach((c, i) => c.forEach((n) => lComp.set(n, i)));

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
  // Queue walked with an index: shift() is O(n) and this runs once per file.
  const reach = (start, g) => { const seen = new Set([start]); const q = [start]; for (let i = 0; i < q.length; i++) for (const m of g.get(q[i]) || []) if (!seen.has(m)) { seen.add(m); q.push(m); } seen.delete(start); return seen; };

  // Tests that touch each file (direct import from a test file).
  const testsOf = {};
  for (const t of tests) {
    if (langOf(t.path)) {
      // Other languages: map tests by naming convention (test_foo.py, foo_test.go, FooTest.java, foo_spec.rb).
      const stem = path.basename(t.path).replace(/\.[^.]+$/, '').replace(/^test_|_test$|_spec$|Tests?$|Spec$|\.test$/g, '').toLowerCase();
      for (const p of Object.keys(files)) if (path.basename(p).replace(/\.[^.]+$/, '').toLowerCase() === stem) (testsOf[p] ||= []).push(t.path);
      continue;
    }
    let specs = t.cached?.testSpecs;
    if (!specs) {
      let parsed; try { parsed = parseFile(t.path, t.src); } catch { continue; }
      specs = parsed.imports.map((i) => i.spec);
      if (cacheFile && t.st) cache.set(t.path, t.st, { testSpecs: specs });
    }
    for (const imp of specs.map((spec) => ({ spec }))) {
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
      outUse: fn.outUse || {}, // callee id -> what this function does with its result
      usesState: fn.usesState, usesMutable: fn.usesMutable, usesLocalFns: fn.usesLocalFns, returns: fn.returns, throws: fn.throws, strs: fn.strs || [],
      behavior: fn.behavior || { effects: effectsOfCalls(fn.calls, f.lang), loops: [], builds: [], changesArgs: [], returns: fn.returns ? ['a value'] : [], returnKeys: [], throws: [], guards: 0, awaits: 0, catches: false },
      // Mentions besides its own definition: passed as a callback counts as use, not only direct calls.
      refs: f.idCount ? Math.max(0, (f.idCount[fn.name.split('.').pop()] || 0) - 1) : null,
      // Detachable: it and its private helpers share nothing else in this file, so it could live anywhere.
      detachable: !!logical.units[n + '#' + fn.name],
      ...(fn.algos ? { algos: fn.algos } : {}),
    }));
    out.files[n] = {
      path: n, loc: f.loc, complexity: f.complexity || 0, maxComplexity: f.maxComplexity || 0, header: f.header, error: f.error, comp: c, layer: depthMemo[c],
      deps: [...f.deps], dependents: rev.get(n), impact: reach(n, rev).size, entry,
      exports: f.exports, unusedExports, state: f.state, functions: fns, strings: f.strings, kb: f.kb, todos: f.todos, style: f.style, env: f.env, ways: f.ways,
      imports: f.imports.map((i) => ({ spec: i.spec, line: i.line, target: i.target || null, names: i.names.map((x) => x.imported) })),
      tests: [...new Set(testsOf[n] || [])],
    };
  }
  // File edges, with "incidental" flag: everything used through this edge is detachable
  // (so the file-level coupling is a placement choice, not a data dependency).
  // Go files in one directory form one package: mutual references inside it are normal, not a cycle.
  const pkgGroup = (i) => comps[i].length > 1 && comps[i].every((p) => files[p].lang === 'go' && path.posix.dirname(p) === path.posix.dirname(comps[i][0]));
  for (const e of fileEdges.values()) {
    const callers = out.files[e.from].functions.filter((fn) => fn.out.some((t) => t.startsWith(e.to + '#')));
    const sp = logical.split.get(e.from + '\0' + e.to);
    const incidental = !!sp && !sp.core && sp.units.length > 0;
    // How e.from uses e.to, call by call: the plain words of the link.
    const uses = callers.flatMap((fn) => [...new Set(fn.out)].filter((t) => t.startsWith(e.to + '#')).map((t) => ({ from: fn.name, to: t.split('#')[1], how: (fn.outUse || {})[t] || ['uses'] }))).slice(0, 12);
    out.edges.push({ from: e.from, to: e.to, uses, names: [...e.names], typeOnly: e.typeOnly, dynamic: e.dynamic, calls: callers.map((c) => c.name), incidental, via: sp ? sp.units : [], core: sp ? sp.core : true, cycle: !e.typeOnly && compOf.get(e.from) === compOf.get(e.to) && !pkgGroup(compOf.get(e.from)) });
  }
  out.units = Object.values(logical.units).filter((u) => u.usedBy.length);
  out.logicalEdges = logical.edges;
  out.comps = comps.map((c, i) => ({ id: i, files: c, layer: depthMemo[i], next: [...dagAdj[i]], package: pkgGroup(i) }));
  for (const [k, v] of Object.entries(externals)) out.externals[k] = [...v];

  const list = Object.values(out.files);
  out.findings = {
    // A file cycle whose files fall apart once detachable functions are split off is a placement
    // cycle: moving those functions removes it. Only the rest are real design cycles.
    cycles: out.comps.filter((c) => c.files.length > 1 && !c.package && new Set(c.files.map((p) => lComp.get(p))).size < c.files.length).map((c) => c.files),
    placementCycles: out.comps.filter((c) => c.files.length > 1 && !c.package && new Set(c.files.map((p) => lComp.get(p))).size === c.files.length)
      .map((c) => ({ files: c.files, move: [...new Set(out.edges.filter((e) => e.cycle && c.files.includes(e.from)).flatMap((e) => {
        const sp = logical.split.get(e.from + '\0' + e.to) || {};
        return [...(sp.core ? [] : sp.units || []), ...(sp.fromCore ? [] : sp.fromUnits || [])];
      }))] })),
    broken,
    unusedExports: list.filter((f) => f.unusedExports.length).map((f) => ({ file: f.path, names: f.unusedExports })),
    orphans: list.filter((f) => !f.deps.length && !f.dependents.length && !f.entry).map((f) => f.path),
    hubs: [...list].sort((a, b) => b.impact - a.impact).slice(0, 10).filter((f) => f.impact > 0).map((f) => ({ file: f.path, impact: f.impact })),
    untested: list.filter((f) => !f.tests.length && f.impact >= 3).sort((a, b) => b.impact - a.impact).slice(0, 15).map((f) => f.path),
    incidental: out.edges.filter((e) => e.incidental).map((e) => ({ from: e.from, to: e.to, calls: e.calls, via: e.via })),
    deadFunctions: list.flatMap((f) => f.functions.filter((fn) => !fn.in && !fn.exported && fn.kind === 'function' && fn.name !== 'default'
      && (files[f.path].idCount?.[fn.name] || 0) <= 1).map((fn) => ({ file: f.path, name: fn.name, line: fn.line }))),
    starter: list.filter((f) => !f.entry && f.impact <= 2 && f.loc < 150 && f.functions.length).sort((a, b) => a.loc - b.loc).slice(0, 8).map((f) => f.path),
  };
  const commits = metrics.churn(root);
  if (commits) for (const f of list) f.commits = commits[f.path] || 0;
  out.findings.complexFunctions = list.flatMap((f) => f.functions.map((fn) => ({ file: f.path, name: fn.name, line: fn.line, complexity: fn.complexity })))
    .filter((x) => x.complexity >= 15).sort((a, b) => b.complexity - a.complexity).slice(0, 15);
  out.findings.hotspots = metrics.hotspots(list, commits);
  const own = metrics.owners(root);
  if (own) for (const f of list) f.owners = own[f.path] || [];
  // Files that change together in history; pairs with no import between them are hidden links.
  const together = metrics.coChange(root, new Set(allPaths));
  if (together) {
    for (const f of list) if (together[f.path]) f.together = together[f.path];
    const linked = (a, b) => out.files[a]?.deps.includes(b) || out.files[b]?.deps.includes(a);
    const seenPair = new Set();
    out.findings.hiddenLinks = list.flatMap((f) => (f.together || []).filter((t) => out.files[t.file] && !linked(f.path, t.file) && !seenPair.has([t.file, f.path].join('\0')) && seenPair.add([f.path, t.file].join('\0')))
      .map((t) => ({ a: f.path, b: t.file, n: t.n }))).sort((x, y) => y.n - x.n).slice(0, 15);
  }
  // Widely used files that one person wrote almost all of.
  out.findings.oneOwner = own ? list.filter((f) => f.impact >= 3 && f.owners?.length && f.owners[0].commits >= 3 && f.owners[0].commits / f.owners.reduce((s, o) => s + o.commits, 0) >= 0.8)
    .sort((a, b) => b.impact - a.impact).slice(0, 15).map((f) => ({ file: f.path, owner: f.owners[0].name, impact: f.impact })) : [];
  out.stats = {
    churn: !!commits,
    scanned: scanned.length, logic: logic.length,
    skipped: scanned.reduce((m, f) => { if (f.kind !== 'logic') m[f.kind] = (m[f.kind] || 0) + 1; return m; }, {}),
    functions: list.reduce((s, f) => s + f.functions.length, 0), edges: out.edges.length, loc: list.reduce((s, f) => s + f.loc, 0),
    layers: Math.max(0, ...out.comps.map((c) => c.layer)) + 1,
  };
  out.skipped = scanned.filter((f) => f.kind !== 'logic').map((f) => ({ path: f.path, kind: f.kind }));
  out.tree = allPaths;
  out.docs = collectDocs(root, allPaths).map(({ text, ...meta }) => ({ ...meta, headings: [...text.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1].replace(/[`*_]/g, '').trim()).slice(0, 40) })); // text stays server side
  out.languages = Object.values(files).reduce((m, f) => { const l = f.lang || 'javascript'; m[l] = (m[l] || 0) + 1; return m; }, {});
  // Reading order: foundations first (reverse topological), ties broken by importance.
  // Modules: communities in the dependency + call graph (folders are only a prior).
  const mod = clusterGraph(out);
  out.modules = mod.clusters.map((c) => ({ id: c.id, name: c.name, dir: c.mainDir, files: c.files, hub: c.hub, cohesion: c.cohesion, deps: c.deps, area: c.area, ...(c.parts ? { parts: c.parts } : {}) }));
  out.areas = mod.areas;
  for (const [p, id] of mod.clusterOf) out.files[p].module = id;
  out.findings.misplaced = mod.misplaced;
  out.setup = detectSetup(root);
  // Every library: manifests joined with the imports in the code (no AI).
  try { out.deps = require('./deps').inventory(root, files, allPaths); } catch (e) { out.deps = { manifests: [], libs: [], error: String(e.message) }; }
  // Settings it reads, ways in, project files, its own vocabulary.
  try { require('./facts').addAll(out, root, files); } catch (e) { out.factsError = String(e.message); }
  // Main data types and who makes, changes and reads them (no AI).
  try { out.shapes = require('./shapes').addShapes(out.files, logic); } catch { out.shapes = []; }
  // Main data types and who makes, changes and reads them (no AI).
  try { out.shapes = require('./shapes').addShapes(out.files, logic); } catch { out.shapes = []; }
  cache.save(new Set(scanned.map((f) => f.path)));
  out.readingOrder = [...list].sort((a, b) => a.layer - b.layer || b.impact - a.impact).map((f) => f.path);
  return out;
}

module.exports = { analyze, tarjan };
