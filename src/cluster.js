// Finds real modules: Louvain community detection on the undirected, weighted file graph.
// Weights: runtime import 1, type only import 0.3, each resolved call +0.5 (capped), and a weak
// same-folder pull (0.25) so folders act as a prior, not a rule.
const path = require('path').posix;

function louvain(n, adj) {
  // adj: array of Map(neighbor -> weight), symmetric. Returns community id per node.
  let comm = [...Array(n).keys()];
  let nodesAdj = adj, size = n, mapping = [...Array(n).keys()]; // mapping: original -> current super node
  for (let level = 0; level < 10; level++) {
    const k = nodesAdj.map((m) => [...m.values()].reduce((s, w) => s + w, 0));
    const m2 = k.reduce((s, x) => s + x, 0);
    if (!m2) break;
    const c = [...Array(size).keys()];
    const tot = k.slice();
    let moved = true, any = false, rounds = 0;
    while (moved && rounds++ < 20) {
      moved = false;
      for (let i = 0; i < size; i++) {
        const ci = c[i];
        const links = new Map();
        for (const [j, w] of nodesAdj[i]) if (j !== i) links.set(c[j], (links.get(c[j]) || 0) + w);
        tot[ci] -= k[i];
        let best = ci, bestGain = (links.get(ci) || 0) - tot[ci] * k[i] / m2;
        for (const [cj, w] of links) {
          const gain = w - tot[cj] * k[i] / m2;
          if (gain > bestGain + 1e-12) { best = cj; bestGain = gain; }
        }
        tot[best] += k[i];
        if (best !== ci) { c[i] = best; moved = true; any = true; }
      }
    }
    if (!any) break;
    // Aggregate communities into super nodes.
    const ids = new Map();
    for (const x of c) if (!ids.has(x)) ids.set(x, ids.size);
    const next = [...Array(ids.size)].map(() => new Map());
    for (let i = 0; i < size; i++) for (const [j, w] of nodesAdj[i]) {
      const a = ids.get(c[i]), b = ids.get(c[j]);
      next[a].set(b, (next[a].get(b) || 0) + w);
    }
    mapping = mapping.map((s) => ids.get(c[s]));
    nodesAdj = next;
    size = ids.size;
  }
  comm = mapping;
  return comm;
}

function clusterGraph(graph) {
  const paths = Object.keys(graph.files);
  const idx = new Map(paths.map((p, i) => [p, i]));
  const adj = paths.map(() => new Map());
  const add = (a, b, w) => {
    if (a === b) return;
    adj[a].set(b, (adj[a].get(b) || 0) + w);
    adj[b].set(a, (adj[b].get(a) || 0) + w);
  };
  for (const e of graph.edges) add(idx.get(e.from), idx.get(e.to), e.typeOnly ? 0.3 : 1);
  const calls = new Map();
  for (const e of graph.fnEdges) {
    const a = e.from.split('#')[0], b = e.to.split('#')[0];
    if (a === b) continue;
    const key = a < b ? a + '\0' + b : b + '\0' + a;
    calls.set(key, (calls.get(key) || 0) + 1);
  }
  for (const [key, n] of calls) { const [a, b] = key.split('\0'); add(idx.get(a), idx.get(b), Math.min(2.5, 0.5 * n)); }
  const byDir = new Map();
  for (const p of paths) { const d = path.dirname(p); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(idx.get(p)); }
  for (const list of byDir.values()) {
    if (list.length <= 30) { for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) add(list[i], list[j], 0.25); }
    else for (let i = 1; i < list.length; i++) add(list[i - 1], list[i], 0.25);
  }

  const comm = louvain(paths.length, adj);
  const groups = new Map();
  comm.forEach((c, i) => { if (!groups.has(c)) groups.set(c, []); groups.get(c).push(paths[i]); });

  const clusters = [...groups.values()].sort((a, b) => b.length - a.length).map((files, id) => {
    const dirs = files.map((p) => path.dirname(p));
    const counts = {};
    dirs.forEach((d) => { counts[d] = (counts[d] || 0) + 1; });
    const mainDir = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    let prefix = dirs[0].split('/');
    for (const d of dirs) { const s = d.split('/'); let i = 0; while (i < prefix.length && prefix[i] === s[i]) i++; prefix = prefix.slice(0, i); }
    const common = prefix.join('/');
    let internal = 0, external = 0;
    const set = new Set(files);
    const inner = {};
    for (const p of files) for (const [j, w] of adj[idx.get(p)]) {
      if (set.has(paths[j])) { internal += w / 2; inner[p] = (inner[p] || 0) + w; } else external += w;
    }
    // Central = most connected inside the module (a better name than the most imported utility).
    const central = files.slice().sort((a, b) => (inner[b] || 0) - (inner[a] || 0) || graph.files[b].impact - graph.files[a].impact)[0];
    return { id, files, dir: common && common !== '.' ? common : mainDir, mainDir, hub: central, cohesion: +(internal / Math.max(1e-9, internal + external)).toFixed(2) };
  });
  // Names: the dominant folder; if two modules share it, add the central file.
  const GENERIC = /^(src|lib|source|crates|packages|internal|pkg|app|main|java|kotlin|\.)$/;
  const folderName = (d) => d.split('/').filter((s) => s && !GENERIC.test(s)).slice(-1)[0];
  const stemOf = (p) => path.basename(p).replace(/\.[^.]+$/, '');
  const seen = {};
  for (const c of clusters) {
    c.name = folderName(c.mainDir) || folderName(c.dir) || stemOf(c.hub) || 'root';
    seen[c.name] = (seen[c.name] || 0) + 1;
  }
  for (const c of clusters) if (seen[c.name] > 1 && c.name !== stemOf(c.hub)) c.name = `${c.name} · ${stemOf(c.hub)}`;

  const clusterOf = new Map();
  clusters.forEach((c) => c.files.forEach((p) => clusterOf.set(p, c.id)));
  // Module level dependency edges.
  const mEdges = new Map();
  for (const e of graph.edges) {
    if (e.typeOnly) continue;
    const a = clusterOf.get(e.from), b = clusterOf.get(e.to);
    if (a === b) continue;
    mEdges.set(a + '>' + b, (mEdges.get(a + '>' + b) || 0) + 1);
  }
  for (const c of clusters) c.deps = [...mEdges.keys()].filter((k) => +k.split('>')[0] === c.id).map((k) => ({ to: +k.split('>')[1], weight: mEdges.get(k) }));

  // Misplaced: the file's folder says one module, its connections say another.
  const misplaced = [];
  for (const p of paths) {
    const c = clusters[clusterOf.get(p)];
    const d = path.dirname(p);
    if (d === c.mainDir || c.files.length < 3) continue;
    const own = byDir.get(d).filter((i) => clusterOf.get(paths[i]) === c.id).length;
    if (own / byDir.get(d).length > 0.5) continue; // most of its folder moved with it: folder and module agree
    let inC = 0, total = 0;
    for (const [j, w] of adj[idx.get(p)]) { total += w; if (clusterOf.get(paths[j]) === c.id && path.dirname(paths[j]) !== d) inC += w; }
    if (total >= 2 && inC / total >= 0.6) misplaced.push({ file: p, module: c.name, moduleDir: c.mainDir, strength: +(inC / total).toFixed(2) });
  }
  return { clusters, clusterOf, misplaced: misplaced.sort((a, b) => b.strength - a.strength) };
}

module.exports = { clusterGraph, louvain };
