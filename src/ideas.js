// Ideas: the several things a codebase does ("worker pool", "config loading"), each with the
// functions and files that carry it. No model: communities in the call graph, named by the words
// their functions share, kept apart from generic words. A function may sit in up to two ideas.
const path = require('path').posix;
const { louvain } = require('./cluster');

const STOP = new Set(('get set init initialize handle handler data tmp temp new make create build run do on off is has can to of for the and or in at by with from into this that it an a fn func function method util utils helper helpers common index main app lib src ' +
  'read add show name all item items value values result results obj object list arr array str string num number val res req err error cb callback args opts options ctx context self cls type types base impl internal private public static test spec mock').split(/\s+/));

const stem = (w) => (w.length > 4 && /[^s]s$/.test(w) && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w);
function wordsOf(id) {
  return String(id).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem).filter((w) => !STOP.has(w));
}

function findIdeas(graph, { max = null } = {}) {
  const ids = [], at = new Map(), info = [];
  for (const f of Object.values(graph.files || {})) for (const fn of f.functions || []) {
    const id = `${f.path}#${fn.name}`;
    at.set(id, ids.length); ids.push(id); info.push({ id, file: f.path, fn, f });
  }
  const N = ids.length;
  if (N < 6) return [];

  // Call graph, undirected and weighted. Calls into very widely used helpers say little: weak.
  const indeg = info.map((x) => x.fn.in || 0);
  const hub = Math.max(8, N * 0.05);
  const calls = new Map(); // a|b -> weight
  const out = info.map(() => new Set());
  const into = info.map(() => new Set());
  for (const e of graph.fnEdges || []) {
    const a = at.get(e.from), b = at.get(e.to);
    if (a == null || b == null || a === b) continue;
    out[a].add(b); into[b].add(a);
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (calls.has(k)) continue;
    calls.set(k, indeg[b] > hub ? 0.25 : 1);
  }
  const adj = info.map(() => new Map());
  const link = (a, b, w) => { adj[a].set(b, (adj[a].get(b) || 0) + w); adj[b].set(a, (adj[b].get(a) || 0) + w); };
  for (const [k, w] of calls) { const [a, b] = k.split('|').map(Number); link(a, b, w); }

  // Words: from the function name, its file name (half) and its doc comment (half).
  const fw = info.map((x) => {
    const m = new Map();
    const add = (ws, v) => { for (const w of ws) m.set(w, Math.max(m.get(w) || 0, v)); };
    add(wordsOf(x.fn.name.split('.').pop()), 1);
    add(wordsOf(path.basename(x.file).replace(/\.[^.]+$/, '')), 0.5);
    if (x.fn.doc) add(wordsOf(String(x.fn.doc).slice(0, 160)), 0.4);
    return m;
  });
  const df = new Map();
  for (const m of fw) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
  // A shared rare word is a weak bond between functions that never call each other.
  const byWord = new Map();
  fw.forEach((m, i) => { for (const [w, v] of m) if (v >= 1 && df.get(w) >= 2 && df.get(w) <= 10) (byWord.get(w) || byWord.set(w, []).get(w)).push(i); });
  for (const list of byWord.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) link(list[i], list[j], 0.3);
  // The README's own headings: words they use name ideas first.
  const headWords = new Set((graph.docs || []).flatMap((d) => (d.headings || []).flatMap(wordsOf)));

  const connected = ids.map((_, i) => i).filter((i) => adj[i].size);
  if (connected.length < 6) return [];
  const sub = (nodes, gamma) => {
    const idx = new Map(nodes.map((n, i) => [n, i]));
    const a = nodes.map((n) => { const m = new Map(); for (const [j, w] of adj[n]) if (idx.has(j)) m.set(idx.get(j), w); return m; });
    const comm = louvain(nodes.length, a, gamma);
    const groups = new Map();
    comm.forEach((c, i) => (groups.get(c) || groups.set(c, []).get(c)).push(nodes[i]));
    return [...groups.values()];
  };
  const giant = Math.max(30, N * 0.3);
  let groups = sub(connected, 1.2);
  for (let pass = 0; pass < 2; pass++) groups = groups.flatMap((g) => (g.length > giant ? sub(g, 2.5) : [g]));
  groups = groups.filter((g) => g.length >= 3 && g.length <= Math.max(giant, N * 0.5));

  // A function that leans on another idea as much as on its own joins that one too.
  const member = new Map(); // fn -> group index list
  groups.forEach((g, gi) => g.forEach((n) => member.set(n, [gi])));
  const extra = groups.map(() => []);
  for (const [n, [home]] of member) {
    if (indeg[n] > hub) continue;
    const w = new Map(); let total = 0;
    for (const j of [...out[n], ...into[n]]) { total++; const g = member.get(j)?.[0]; if (g != null && g !== home) w.set(g, (w.get(g) || 0) + 1); }
    const best = [...w].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= 2 && best[1] / total >= 0.4) { extra[best[0]].push(n); member.get(n).push(best[0]); }
  }
  const sets = groups.map((g, gi) => [...new Set([...g, ...extra[gi]])]);

  const importance = (n) => (info[n].fn.in || 0) * 2 + (info[n].fn.tier === 'hard' ? 3 : info[n].fn.tier === 'trivial' ? -2 : 0) + Math.min(3, (info[n].fn.complexity || 1) / 5) + (info[n].f.entry ? 1 : 0) + out[n].size * 0.3;

  const ideas = sets.map((nodes, gi) => {
    const set = new Set(nodes);
    // Words: how many of its functions carry each word, against how common the word is overall.
    const tf = new Map();
    for (const n of nodes) for (const [w, v] of fw[n]) tf.set(w, (tf.get(w) || 0) + v);
    const scored = [...tf].filter(([w, c]) => c >= 2 || nodes.length < 5).map(([w, c]) => {
      const idf = Math.log(1 + N / df.get(w));
      return [w, (c / nodes.length) * idf * (headWords.has(w) ? 1.5 : 1) * (1 + Math.min(c, 8) / 8), c];
    }).sort((a, b) => b[1] - a[1]);
    const top = scored.slice(0, 5).map((x) => x[0]);
    // Two words name it. Their order follows a real identifier when one holds both.
    let name = top.slice(0, scored.length > 1 && scored[1][1] > scored[0][1] * 0.45 ? 2 : 1);
    if (name.length === 2) {
      const hit = nodes.map((n) => wordsOf(info[n].fn.name.split('.').pop())).find((ws) => ws.includes(name[0]) && ws.includes(name[1]));
      if (hit && hit.indexOf(name[1]) < hit.indexOf(name[0])) name = [name[1], name[0]];
    }
    const ordered = [...nodes].sort((a, b) => importance(b) - importance(a));
    // Start: called from outside the idea but not (only) from inside it; else the most important caller.
    const reach = (s) => { const seen = new Set([s]), q = [s]; while (q.length) { const x = q.shift(); for (const y of out[x]) if (set.has(y) && !seen.has(y)) { seen.add(y); q.push(y); } } return seen.size; };
    const entries = nodes.filter((n) => ![...into[n]].some((c) => set.has(c)) && (info[n].f.entry || [...into[n]].some((c) => !set.has(c)) || !into[n].size));
    const pool = entries.length ? entries : nodes.filter((n) => out[n].size);
    const start = (pool.length ? pool : nodes).slice().sort((a, b) => reach(b) * 2 + importance(b) - (reach(a) * 2 + importance(a)))[0];
    // Reading order: start first, then calls in source order, depth first, inside the idea only.
    const seen = new Set(), order = [];
    const walk = (n, d) => { if (seen.has(n) || d > 40) return; seen.add(n); order.push(n); for (const m of [...out[n]].filter((m) => set.has(m))) walk(m, d + 1); };
    walk(start, 0);
    for (const n of ordered) if (!seen.has(n)) walk(n, 0);
    // Flow: what the start does, step by step: its calls inside the idea in the order the code makes
    // them, leaving out helpers everyone calls (a log line is not a step). With too few, follow the
    // call that leads to the most of the idea instead.
    const step = (m) => set.has(m) && indeg[m] <= hub && info[m].fn.tier !== 'trivial';
    let flow = [start, ...[...out[start]].filter(step)].slice(0, 8);
    if (flow.length < 3) {
      flow = [start]; const used = new Set([start]);
      while (flow.length < 8) {
        const cand = [...out[flow[flow.length - 1]]].filter((m) => step(m) && !used.has(m));
        const nxt = cand.sort((a, b) => reach(b) - reach(a) || importance(b) - importance(a))[0];
        if (nxt == null) break;
        flow.push(nxt); used.add(nxt);
      }
    }
    const files = [...new Set(ordered.map((n) => info[n].file))];
    const fileCount = new Map(); for (const n of nodes) fileCount.set(info[n].file, (fileCount.get(info[n].file) || 0) + 1);
    files.sort((a, b) => fileCount.get(b) - fileCount.get(a));
    // Edges inside versus leaving the idea.
    let inside = 0, leaving = 0;
    for (const n of nodes) for (const m of out[n]) set.has(m) ? inside++ : leaving++;
    const cohesion = inside + leaving ? inside / (inside + leaving) : 0;
    const concepts = Object.entries(graph.concepts || {}).filter(([, c]) => !c.behind).map(([id, c]) => {
      const byFn = (c.fns || []).filter((f) => at.has(f) && set.has(at.get(f))).length;
      const byFile = (c.files || []).filter((p) => fileCount.has(p)).length;
      return [id, byFn * 2 + byFile];
    }).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id]) => id);
    // Files that change together with this idea's files in git history.
    const co = new Map();
    for (const p of files) for (const t of graph.files[p].together || []) if (!fileCount.has(t.file)) co.set(t.file, (co.get(t.file) || 0) + 1);
    const related = [...co].filter(([, c]) => c >= 2 || (c >= 1 && files.length <= 2)).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p]) => p);
    const areaN = new Map();
    for (const p of files) { const m = (graph.modules || []).find((x) => x.id === graph.files[p].module); if (m && m.area != null) areaN.set(m.area, (areaN.get(m.area) || 0) + fileCount.get(p)); }
    const sections = [...areaN].sort((a, b) => b[1] - a[1]).map(([a]) => a);
    const weight = ordered.reduce((s, n) => s + Math.max(0.5, importance(n)), 0);
    return {
      words: top, name: name.join(' ') || path.basename(files[0]).replace(/\.[^.]+$/, ''),
      functions: ordered.map((n) => ids[n]), study: [...order.filter((n) => indeg[n] <= hub), ...order.filter((n) => indeg[n] > hub)].map((n) => ids[n]), start: ids[start], flow: flow.map((n) => ids[n]), // study: helpers everyone calls go last
      files, related, concepts, sections, cohesion: Math.round(cohesion * 100) / 100,
      score: Math.round(weight * (0.5 + cohesion) * 10) / 10,
    };
  });

  // Keep the strongest; two ideas with one name get the next word or a file name to tell them apart.
  const keep = max || Math.max(4, Math.min(15, Math.round(Math.sqrt(N) / 1.6)));
  const list = ideas.sort((a, b) => b.score - a.score).slice(0, keep);
  const taken = new Set();
  for (const idea of list) {
    let nm = idea.name;
    if (taken.has(nm)) { const extra = idea.words.find((w) => !nm.split(' ').includes(w)); nm = extra ? `${nm} ${extra}` : `${nm} (${path.basename(idea.files[0])})`; }
    taken.add(idea.name = nm);
  }
  list.forEach((idea, i) => { idea.id = `i${i}`; });
  return list.map(({ id, name, ...rest }) => ({ id, name, ...rest }));
}

module.exports = { findIdeas, wordsOf };
