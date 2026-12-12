// Splitting file dependencies by what is actually used.
//
// A function f in file B is detachable when f, together with the helpers and module values
// that only f's group uses, touches nothing else in B. Moving that group to another file
// changes nothing, so "A depends on B" through f is a placement choice, not a real coupling:
// the edge becomes A -> B#f. B keeps its identity only for code that really shares B's state.
// Running SCC on this refined graph tells real cycles apart from placement cycles.

// Per file: root function name -> { fns: [names], state: [names] }.
function unitsOf(f, imported) {
  const fns = f.functions;
  if (fns.length < 2) return new Map(); // the only function in a file is the file
  const byName = new Map(fns.map((fn) => [fn.name, fn]));
  const users = new Map(); // top level name -> Set of functions using it
  const use = (name, by) => { if (!users.has(name)) users.set(name, new Set()); users.get(name).add(by); };
  for (const fn of fns) {
    for (const s of fn.usesState || []) use(s, fn.name);
    for (const g of fn.usesLocalFns || []) if (byName.has(g)) use(g, fn.name);
  }
  const out = new Map();
  for (const fn of fns) {
    if (fn.kind !== 'function' || fn.name === 'default') continue; // methods live with their class
    const group = new Set([fn.name]);
    const state = new Set();
    const q = [fn];
    for (let i = 0; i < q.length; i++) {
      for (const s of q[i].usesState || []) state.add(s);
      for (const g of q[i].usesLocalFns || []) {
        const h = byName.get(g);
        if (h && !group.has(g)) { group.add(g); q.push(h); }
      }
    }
    if (group.size >= fns.length) continue;
    const inside = (name) => [...(users.get(name) || [])].every((u) => group.has(u));
    // Helpers and values must be private to the group. The root itself may be used elsewhere in B.
    const helpersPrivate = [...group].every((g) => g === fn.name || inside(g));
    const statePrivate = [...state].every((s) => inside(s) && !imported.has(s) && !f.state[s]?.cls);
    if (helpersPrivate && statePrivate) out.set(fn.name, { fns: [...group], state: [...state] });
  }
  return out;
}

// files: analyzer files (with functions[].out); fileEdges: Map of { from, to, names, typeOnly }.
function splitGraph(files, fileEdges, importedNames) {
  const units = {}; // "B#f" -> { id, file, root, fns, state, usedBy }
  const unitOfFn = new Map(); // "B#g" -> unit id (roots only)
  const memberOf = new Map(); // "B#g" -> Set(unit ids) for every group member
  for (const f of Object.values(files)) {
    for (const [root, u] of unitsOf(f, importedNames.get(f.path) || new Set())) {
      const id = f.path + '#' + root;
      units[id] = { id, file: f.path, root, fns: u.fns, state: u.state, usedBy: [] };
      unitOfFn.set(id, id);
      for (const g of u.fns) { const k = f.path + '#' + g; if (!memberOf.has(k)) memberOf.set(k, new Set()); memberOf.get(k).add(id); }
    }
  }
  const fnByName = (p, name) => files[p]?.functions.find((x) => x.name === name);
  const edges = new Map(); // logical edges "a\0b"
  const add = (a, b) => { if (a !== b) edges.set(a + '\0' + b, { from: a, to: b }); };
  const split = new Map(); // file edge key -> { core, units }

  // Who in file `from` reaches `to`, and through which functions of `to`.
  for (const e of fileEdges.values()) {
    if (e.typeOnly) continue;
    const A = files[e.from], B = files[e.to];
    const targets = new Set();
    const callers = [];
    for (const fn of A.functions) {
      const hits = (fn.out || []).filter((t) => t.startsWith(e.to + '#'));
      if (hits.length) { callers.push(fn); hits.forEach((t) => targets.add(t)); }
    }
    let core = false;
    for (const n of e.names || []) {
      if (n === '*' || n === 'default') { if (!targets.size) core = true; continue; }
      if (fnByName(e.to, n)) targets.add(e.to + '#' + n); else core = true; // values and classes are real coupling
    }
    if (!targets.size) core = true;
    const via = new Set();
    for (const t of targets) { if (unitOfFn.has(t)) via.add(unitOfFn.get(t)); else core = true; }
    via.forEach((u) => units[u].usedBy.push(e.from));

    // Source side: if only detachable groups of A make the call, the edge leaves from those groups.
    const fromUnits = new Set();
    let fromCore = callers.length === 0;
    for (const fn of callers) {
      const own = memberOf.get(e.from + '#' + fn.name);
      if (own && own.size) own.forEach((u) => fromUnits.add(u)); else fromCore = true;
    }
    split.set(e.from + '\0' + e.to, { core, units: [...via], fromCore, fromUnits: [...fromUnits] });
    const sources = [...(fromCore ? [e.from] : []), ...fromUnits];
    const sinks = [...(core ? [e.to] : []), ...via];
    for (const s of sources) for (const t of sinks) add(s, t);
  }
  // Inside a file: the rest of B calling into its own detachable group.
  for (const f of Object.values(files)) for (const fn of f.functions) {
    const mine = memberOf.get(f.path + '#' + fn.name);
    for (const t of fn.out || []) {
      if (!t.startsWith(f.path + '#') || !unitOfFn.has(t)) continue;
      if (mine?.has(t)) continue;
      add(mine && mine.size ? [...mine][0] : f.path, t);
    }
  }
  for (const u of Object.values(units)) u.usedBy = [...new Set(u.usedBy)];
  return { units, edges: [...edges.values()], split };
}

module.exports = { splitGraph, unitsOf };
