// Local summaries of every function, file and module, built from what the code does.
// Function names and comments are not used to guess meaning: a function is described by its
// effects, the data it walks, what it builds, changes, returns and throws (src/behavior.js), and
// by what it calls and who calls it. Comments are kept apart, as what the author says.
// When a local model is running, src/local.js replaces these with model written summaries
// (fn.llm, f.llm, m.llm); these remain the fallback and the facts the model is given.
const { describe } = require('./behavior');
const { triageAll, inCycle } = require('./triage');
const { conceptsAll } = require('./concepts');

function roleOf(f, maxLayer) {
  if (f.entry) return 'entry point';
  if (f.dependents.length >= 5) return 'hub';
  if (!f.deps.length) return 'foundation';
  if (f.layer >= maxLayer - 1 && maxLayer > 1) return 'orchestrator';
  return 'module';
}

const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const listMore = (xs, n = 3) => (xs.length > n ? `${xs.slice(0, n).join(', ')} and ${xs.length - n} more` : listOf(xs));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// Sentences joined without doubling punctuation.
const sentences = (xs) => xs.filter(Boolean).map((s) => cap(s.trim())).map((s) => (/[.!?]$/.test(s) ? s : s + '.')).join(' ');
const firstSentence = (t, max = 160) => {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^(.+?[.!?])(\s|$)/);
  const out = (m ? m[1] : s).replace(/[.:;,\s]+$/, '');
  return out.length > max ? out.slice(0, max - 1).replace(/\s+\S*$/, '') + '...' : out;
};

function summarizeFunction(fn, file) {
  const what = describe(fn.behavior || {}, fn);
  const callees = [...new Set(fn.out || [])].map((id) => {
    const [p, n] = id.split('#');
    return p === file.path ? n : `${n} (${p.split('/').pop()})`;
  });
  const facts = [];
  if (callees.length) facts.push(`Relies on ${listMore(callees)}`);
  if (fn.complexity >= 15) facts.push(`Many branches (complexity ${fn.complexity})`);
  const used = fn.in ? `Called from ${fn.in} place${fn.in > 1 ? 's' : ''}` : fn.exported ? 'Exported for other code' : fn.refs ? 'Passed around as a value in this file' : fn.refs === 0 && !file.entry ? 'Not called anywhere in the repo' : '';
  facts.push(used);
  return sentences([what || (callees.length ? '' : 'Computes a value from its inputs'), ...facts]);
}

// Effects across a set of functions, most common first: what this code touches.
function effectTally(fns) {
  const t = new Map();
  for (const fn of fns) for (const e of fn.behavior?.effects || []) t.set(e, (t.get(e) || 0) + 1);
  return [...t].sort((a, b) => b[1] - a[1]).map(([e]) => e);
}

function summarizeFile(f, maxLayer) {
  const role = roleOf(f, maxLayer);
  const parts = [];
  const fx = effectTally(f.functions);
  const exp = f.functions.filter((x) => x.exported || x.in).map((x) => x.name);
  if (fx.length) parts.push(`Its code ${listOf(fx.slice(0, 3))}`);
  if (exp.length) parts.push(`Offers ${listMore(exp, 4)}`);
  else if (f.functions.length) parts.push(`${f.functions.length} function${f.functions.length > 1 ? 's' : ''}, none used elsewhere`);
  const roleText = { 'entry point': 'Entry point', hub: `Shared by ${f.dependents.length} files`, foundation: 'Foundation: depends on nothing else here', orchestrator: 'Ties other parts together', module: '' }[role];
  if (roleText) parts.push(roleText);
  const st = Object.keys(f.state).filter((k) => !f.state[k].cls && f.state[k].mutable); // constants are not state
  if (st.length) parts.push(`Keeps shared state ${listOf(st.slice(0, 4).map((x) => `\`${x}\``))}`);
  parts.push(`${f.loc} lines`);
  return { role, text: sentences(parts) };
}

// Compact text block per file for the model: signatures and summaries, no bodies.
function skeletonOf(f) {
  const lines = [`## ${f.path}  [${f.role}; layer ${f.layer}; ${f.loc} loc]`];
  if (f.llm) lines.push(f.llm);
  else if (f.header) lines.push(`comment: ${f.header}`);
  if (f.deps.length) lines.push(`imports: ${f.deps.join(', ')}`);
  const st = Object.entries(f.state).filter(([, v]) => !v.cls).map(([k, v]) => (v.mutable ? `let ${k}` : k));
  if (st.length) lines.push(`module state: ${st.slice(0, 12).join(', ')}`);
  // Simple functions are named, not described: their facts say little and cost tokens. Facts of
  // the others are clipped; hard ones keep everything.
  const simple = f.functions.filter((fn) => fn.tier === 'trivial');
  const rest = f.functions.filter((fn) => fn.tier !== 'trivial');
  for (const fn of rest.slice(0, 40)) {
    const calls = fn.out.length ? ` -> ${[...new Set(fn.out)].slice(0, 6).map((x) => x.split('#')[1]).join(', ')}` : '';
    // Exact facts and model text kept apart, and the model text labelled by who wrote it.
    let facts = describe(fn.behavior || {}, fn);
    if (fn.tier !== 'hard' && facts.length > 160) facts = facts.slice(0, 157).replace(/\s+\S*$/, '') + '...';
    const purpose = fn.llm ? (fn.llmBy === 'cloud' ? `purpose: ${fn.llm}${fn.how ? ` How: ${fn.how}` : ''}` : `local guess: ${fn.llm}`) : '';
    const note = [purpose, facts && `facts: ${facts}`].filter(Boolean).join(' | ');
    lines.push(`- ${fn.async ? 'async ' : ''}${fn.name}(${fn.params})${fn.exported ? ' [export]' : ''}${fn.tier === 'hard' ? ' [hard]' : ''}${calls}${note ? `  // ${note}` : ''}`);
  }
  if (rest.length > 40) lines.push(`- ... ${rest.length - 40} more functions`);
  if (simple.length) lines.push(`- simple helpers: ${simple.slice(0, 30).map((fn) => fn.name).join(', ')}${simple.length > 30 ? ` and ${simple.length - 30} more` : ''}`);
  return lines.join('\n');
}

function summarizeAll(graph) {
  const maxLayer = graph.stats.layers - 1;
  triageAll(graph);
  conceptsAll(graph, inCycle(graph));
  try { graph.ideas = require('./ideas').findIdeas(graph); } catch (e) { graph.ideas = []; graph.ideasError = String(e.message); }
  for (const f of Object.values(graph.files)) {
    const s = summarizeFile(f, maxLayer);
    f.role = s.role;
    f.summary = s.text;
    for (const fn of f.functions) fn.summary = summarizeFunction(fn, f);
  }
  for (const m of graph.modules || []) {
    const fns = m.files.flatMap((p) => graph.files[p].functions);
    const fx = effectTally(fns);
    const entry = m.files.filter((p) => graph.files[p].entry).map((p) => p.split('/').pop());
    m.summary = sentences([
      fx.length ? `Its code ${listOf(fx.slice(0, 3))}` : 'Pure computation, no outside effects',
      entry.length ? `Starts at ${listOf(entry)}` : '',
      `${m.files.length} file${m.files.length > 1 ? 's' : ''}, ${fns.length} function${fns.length === 1 ? '' : 's'}`,
    ]);
  }
}

module.exports = { summarizeAll, skeletonOf, summarizeFunction, firstSentence, sentences, listOf };
