// Which functions need a model at all, and which need a strong one.
//
// Rules decide first, from facts that cannot be wrong (size, branches, effects, shared state,
// recursion, fan-out). They settle the two ends:
//   trivial: small, pure, no branching: the static description is complete; no model is asked.
//   hard:    a floor the local model cannot lower: many branches, long, several kinds of effects,
//            shared state changed alongside effects, recursion, or a coordinator of many calls.
// Everything between is the local model's call (it answers easy or hard with its summary); with
// no local model a rule score splits it. Hard functions go to the cloud model in small batches.
// The same labels tell a learner what can be skimmed and what is worth studying.
const { tarjan } = require('./analyze');

const LABEL = { trivial: 'Simple', easy: 'Straightforward', hard: 'Worth studying' };

function inCycle(graph) {
  const ids = [];
  for (const f of Object.values(graph.files)) for (const fn of f.functions) ids.push(`${f.path}#${fn.name}`);
  const adj = new Map(ids.map((id) => [id, new Set()]));
  const self = new Set();
  for (const e of graph.fnEdges) { if (e.from === e.to) self.add(e.from); else adj.get(e.from)?.add(e.to); }
  const out = new Set(self);
  for (const c of tarjan(ids, adj)) if (c.length > 1) c.forEach((id) => out.add(id));
  return out;
}

// One function: { tier: 'trivial' | 'hard' | null (undecided), why: [reasons], score }.
function ruleTier(fn, cyc = false) {
  const b = fn.behavior || {};
  const lines = (fn.end || fn.line) - fn.line + 1;
  const fx = (b.effects || []).length;
  const callees = new Set(fn.out || []).size;
  const shared = (fn.usesMutable || []).length;
  // Dense syntax (patterns, generators, promises) is not simple for a newcomer even when short.
  const dense = (b.features || []).some((x) => x === 'regex' || x === 'generator' || x === 'promise');
  if (lines <= 5 && (fn.complexity || 1) <= 2 && !fx && !shared && !(b.changesArgs || []).length && callees <= 1 && !(b.throws || []).length && !cyc && !dense) {
    return { tier: 'trivial', why: ['short, no branches, no side effects'], score: 0 };
  }
  const why = [];
  if (fn.complexity >= 12) why.push(`${fn.complexity} branches`);
  if (lines > 60) why.push(`${lines} lines`);
  if (fx >= 3) why.push(`${fx} kinds of side effects`);
  if (shared && fx) why.push('changes shared state and has side effects');
  if (cyc) why.push('recursive');
  if (callees >= 8) why.push(`coordinates ${callees} functions`);
  // Score for the middle band, used only when no local model is there to judge.
  const score = Math.min(fn.complexity || 1, 15) / 3 + lines / 20 + fx + (shared ? 1 : 0) + ((b.changesArgs || []).length ? 1 : 0) + callees / 4;
  if (why.length) return { tier: 'hard', why, score };
  return { tier: null, why: [], score };
}

// Labels every function. Called after analysis; the local model may later settle the middle band.
function triageAll(graph) {
  const cyc = inCycle(graph);
  const counts = { trivial: 0, easy: 0, hard: 0 };
  for (const f of Object.values(graph.files)) for (const fn of f.functions) {
    const r = ruleTier(fn, cyc.has(`${f.path}#${fn.name}`));
    fn.tier = r.tier || (r.score >= 4 ? 'hard' : 'easy');
    fn.tierWhy = r.tier ? r.why : [r.score >= 4 ? 'several moving parts' : 'reads in one pass'];
    fn.tierBy = r.tier ? 'rules' : 'score';
    fn.tierFloor = r.tier === 'hard'; // the model may not lower this
    counts[fn.tier]++;
  }
  graph.stats.tiers = counts;
  return counts;
}

// Only the middle band is the local model's call: trivial and rule floored functions are fixed.
const isMiddle = (fn) => fn.tier !== 'trivial' && !fn.tierFloor;
// A small function with no effects cannot be voted hard: that would send it to the paid model for nothing.
function canBeHard(fn) {
  const lines = (fn.end || fn.line) - fn.line + 1;
  return !(lines <= 8 && (fn.complexity || 1) <= 3 && !(fn.behavior?.effects || []).length);
}

// The local model's verdict, respecting the rules' floor.
function settle(fn, modelSays) {
  if (fn.tier === 'trivial' || fn.tierFloor) return fn.tier;
  if (modelSays === 'hard' && !canBeHard(fn)) modelSays = 'easy';
  fn.tier = modelSays === 'hard' ? 'hard' : 'easy';
  fn.tierBy = 'model';
  fn.tierWhy = [fn.tier === 'hard' ? 'the local model found it subtle' : 'the local model read it in one pass'];
  return fn.tier;
}

// Self-consistency: a "hard" vote on a middle band function counts only when a second, differently
// phrased ask agrees. second is undefined when it was not asked (a first "easy" never needs one).
// Disagreement keeps it easy and says why. Returns 'confirmed', 'overruled' or null (no second vote).
function settleVotes(fn, first, second) {
  if (first !== 'hard' || second === undefined) { settle(fn, first); return null; }
  if (second === 'hard') { settle(fn, 'hard'); return 'confirmed'; }
  settle(fn, 'easy');
  if (fn.tierBy === 'model') fn.tierWhy = [...fn.tierWhy, 'the local model was unsure'];
  return 'overruled';
}

module.exports = { ruleTier, triageAll, settle, settleVotes, isMiddle, canBeHard, inCycle, LABEL };
