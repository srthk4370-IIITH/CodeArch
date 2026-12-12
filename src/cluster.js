// Finds real modules: Louvain community detection on the undirected, weighted file graph.
// Weights: runtime import 1, type only import 0.3, each resolved call +0.5 (capped), and a weak
// same-folder pull (0.25) so folders act as a prior, not a rule.
const path = require('path').posix;

function louvain(n, adj, gamma = 1) {
  // adj: array of Map(neighbor -> weight), symmetric. Returns community id per node.
  // gamma: resolution; above 1 favors more, smaller communities.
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
        let best = ci, bestGain = (links.get(ci) || 0) - gamma * tot[ci] * k[i] / m2;
        for (const [cj, w] of links) {
          const gain = w - gamma * tot[cj] * k[i] / m2;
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

const GENERIC = /^(src|lib|source|crates|packages|internal|pkg|app|main|java|kotlin|\.)$/;
const folderName = (d) => d.split('/').filter((s) => s && !GENERIC.test(s)).slice(-1)[0];
const topFolder = (d) => d.split('/').filter((s) => s && !GENERIC.test(s))[0] || '';
const stemOf = (p) => path.basename(p).replace(/\.[^.]+$/, '');

// Splits nodes 0..n-1 into lo..hi groups: Louvain at a few resolutions, then folds the smallest
// group into its strongest neighbor while there are too many. Returns arrays of node indices.
function groupInto(n, adj, lo, hi, size) {
  const toGroups = (comm) => { const m = new Map(); comm.forEach((c, i) => { if (!m.has(c)) m.set(c, []); m.get(c).push(i); }); return [...m.values()]; };
  let best = null, bestDist = Infinity;
  for (const g of [1, 1.5, 2, 3, 0.7, 0.5]) {
    const groups = toGroups(louvain(n, adj, g));
    const k = groups.length, dist = k < lo ? lo - k : k > hi ? k - hi : 0;
    if (dist < bestDist) { best = groups; bestDist = dist; }
    if (!dist) break;
  }
  return fold(best, adj, hi, size);
}

function fold(groups, adj, hi, size) {
  groups = groups.map((g) => g.slice());
  const weight = (g) => g.reduce((s, i) => s + size[i], 0);
  while (groups.length > hi) {
    const order = groups.map((g, i) => i).sort((a, b) => weight(groups[a]) - weight(groups[b]) || a - b);
    const small = order[0];
    const of = new Map(); groups.forEach((g, gi) => g.forEach((i) => of.set(i, gi)));
    const link = new Map();
    for (const i of groups[small]) for (const [j, w] of adj[i]) { const gj = of.get(j); if (gj !== small) link.set(gj, (link.get(gj) || 0) + w); }
    let into = -1, bw = 0;
    for (const [gj, w] of link) if (w > bw || (w === bw && gj < into)) { into = gj; bw = w; }
    if (into < 0) { // isolated: join another isolated group if any, else the next smallest
      const lone = order.slice(1).find((gi) => !groups[gi].some((i) => [...adj[i].keys()].some((j) => of.get(j) !== gi)));
      into = lone !== undefined ? lone : order[1];
    }
    groups[into].push(...groups[small]);
    groups[into].sort((a, b) => a - b);
    groups.splice(small, 1);
  }
  return groups;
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
  const areas = buildAreas(clusters, adj, idx, mEdges);
  for (const c of clusters) if (c.files.length > 14) c.parts = buildParts(c, adj, idx, graph);
  return { clusters, clusterOf, areas, misplaced: misplaced.sort((a, b) => b.strength - a.strength) };
}

// Areas: the outer level. Modules grouped by how much they talk to each other, folders as a prior.
function buildAreas(clusters, adj, idx, mEdges) {
  const n = clusters.length;
  const of = new Map();
  clusters.forEach((c) => c.files.forEach((p) => of.set(idx.get(p), c.id)));
  const madj = clusters.map(() => new Map());
  const add = (a, b, w) => { if (a === b) return; madj[a].set(b, (madj[a].get(b) || 0) + w); madj[b].set(a, (madj[b].get(a) || 0) + w); };
  for (const c of clusters) for (const p of c.files) for (const [j, w] of adj[idx.get(p)]) { const b = of.get(j); if (b > c.id) add(c.id, b, w); }
  const byTop = new Map();
  for (const c of clusters) { const t = topFolder(c.mainDir); if (!t) continue; if (!byTop.has(t)) byTop.set(t, []); byTop.get(t).push(c.id); }
  for (const list of byTop.values()) for (let i = 1; i < list.length; i++) add(list[0], list[i], 1);
  const size = clusters.map((c) => c.files.length);
  const hi = n <= 4 ? 3 : 8, lo = n <= 4 ? 1 : 3;
  let groups = groupInto(n, madj, lo, hi, size);
  if (n > 4 && (groups.length === 1 || groups.length === n)) {
    const m = new Map();
    for (const c of clusters) { const t = topFolder(c.mainDir) || c.name; if (!m.has(t)) m.set(t, []); m.get(t).push(c.id); }
    groups = fold([...m.values()], madj, hi, size);
  }
  const areas = groups.map((mods) => mods.slice().sort((a, b) => a - b))
    .map((mods) => ({ modules: mods, files: mods.reduce((s, i) => s + size[i], 0) }))
    .sort((a, b) => b.files - a.files || a.modules[0] - b.modules[0]);
  areas.forEach((a, id) => { a.id = id; a.modules.forEach((m) => { clusters[m].area = id; }); });
  // Name: walk down the folders while most (60%) of its files agree; the deepest meaningful one
  // names it. A generic root (src, lib) falls back to its biggest module.
  for (const a of areas) {
    const dirs = a.modules.flatMap((m) => clusters[m].files.map((p) => path.dirname(p).split('/').filter((x) => x && x !== '.')));
    const prefix = [];
    for (;;) {
      const counts = new Map();
      for (const d of dirs) if (d.length > prefix.length && prefix.every((x, i) => d[i] === x)) counts.set(d[prefix.length], (counts.get(d[prefix.length]) || 0) + 1);
      const top = [...counts].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0];
      if (!top || top[1] < 0.6 * dirs.length) break;
      prefix.push(top[0]);
    }
    const big = clusters[a.modules[0]];
    let name = folderName(prefix.join('/')), dir = prefix.join('/') || '.';
    if (!name) { // no clear majority: a meaningful folder holding at least 40% of the files still names it best
      const counts = new Map();
      for (const d of dirs) { const i = d.findIndex((x) => !GENERIC.test(x)); if (i >= 0) { const k = d.slice(0, i + 1).join('/'); counts.set(k, (counts.get(k) || 0) + 1); } }
      const top = [...counts].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0];
      if (top && top[1] >= 0.4 * dirs.length) { dir = top[0]; name = folderName(dir); }
    }
    a.name = name || big.name.split(' · ')[0];
    a.dir = dir;
    a.lead = big;
  }
  const seen = {};
  for (const a of areas) seen[a.name] = (seen[a.name] || 0) + 1;
  for (const a of areas) if (seen[a.name] > 1) { const alt = a.lead.name.split(' · ').pop(); a.name = alt !== a.name ? `${a.name} · ${alt}` : `${a.name} · ${stemOf(a.lead.hub)}`; }
  const ae = new Map();
  for (const [k, w] of mEdges) { const [x, y] = k.split('>').map(Number); const a = clusters[x].area, b = clusters[y].area; if (a !== b) ae.set(a + '>' + b, (ae.get(a + '>' + b) || 0) + w); }
  return areas.map((a) => ({ id: a.id, name: a.name, dir: a.dir, modules: a.modules, files: a.files,
    deps: [...ae].filter(([k]) => +k.split('>')[0] === a.id).map(([k, w]) => ({ to: +k.split('>')[1], weight: w })).sort((x, y) => y.weight - x.weight || x.to - y.to) }));
}

// Parts: the inner split of a big module, from its own file subgraph (subfolders as a fallback).
function buildParts(c, adj, idx, graph) {
  const files = c.files, local = new Map(files.map((p, i) => [idx.get(p), i]));
  const sub = files.map(() => new Map());
  files.forEach((p, i) => { for (const [j, w] of adj[idx.get(p)]) if (local.has(j)) sub[i].set(local.get(j), w); });
  const size = files.map(() => 1);
  let groups = groupInto(files.length, sub, 2, 6, size);
  if (groups.length < 2 || groups.length === files.length) {
    const m = new Map();
    files.forEach((p, i) => { const d = path.dirname(p); if (!m.has(d)) m.set(d, []); m.get(d).push(i); });
    groups = fold([...m.values()], sub, 6, size);
  }
  if (groups.length < 2) { // no structure at all: even slices in path order
    const k = Math.min(6, Math.ceil(files.length / 10)), per = Math.ceil(files.length / k);
    groups = [...Array(k)].map((_, g) => files.map((_, i) => i).slice(g * per, (g + 1) * per)).filter((g) => g.length);
  }
  const parts = groups.map((g) => g.slice().sort((a, b) => a - b)).sort((a, b) => b.length - a.length || a[0] - b[0]).map((g) => {
    const ps = g.map((i) => files[i]), set = new Set(g);
    const inner = g.map((i) => [...sub[i]].reduce((s, [j, w]) => s + (set.has(j) ? w : 0), 0));
    const central = g.map((i, k) => k).sort((x, y) => inner[y] - inner[x] || (graph.files[ps[y]].impact || 0) - (graph.files[ps[x]].impact || 0) || x - y).map((k) => ps[k])[0];
    const counts = {};
    ps.forEach((p) => { const d = path.dirname(p); counts[d] = (counts[d] || 0) + 1; });
    const [d, cnt] = Object.entries(counts).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0];
    const f = folderName(d);
    const name = cnt * 2 > ps.length && d !== c.mainDir && f && f !== c.name ? f : stemOf(central);
    return { name, files: ps, central };
  });
  const seen = {};
  for (const p of parts) seen[p.name] = (seen[p.name] || 0) + 1;
  for (const p of parts) if (seen[p.name] > 1 && p.name !== stemOf(p.central)) p.name = `${p.name} · ${stemOf(p.central)}`;
  return parts.map(({ name, files }) => ({ name, files }));
}

module.exports = { clusterGraph, louvain, buildParts };
