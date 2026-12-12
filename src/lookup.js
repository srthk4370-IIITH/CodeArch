// Questions the code map can answer exactly, with no model: where something is defined, who calls
// it, what it calls, what uses a file, what a file needs. Instant and free; anything else goes to
// the AI. Returns Markdown, or null when the question is not one of these.

const ident = '([A-Za-z_$][\\w$.]*)';
const PATTERNS = [
  { re: new RegExp(`^(?:where|in which file)\\s+(?:is|are)\\s+\`?${ident}\`?\\s+(?:defined|declared|implemented|written)\\??$`, 'i'), kind: 'where' },
  { re: new RegExp(`^where\\s+(?:is|are)\\s+\`?${ident}\`?\\??$`, 'i'), kind: 'where' },
  { re: new RegExp(`^(?:who|what)\\s+(?:calls|uses)\\s+\`?${ident}\`?(?:\\(\\))?\\??$`, 'i'), kind: 'callers' },
  { re: new RegExp(`^where\\s+(?:is|are)\\s+\`?${ident}\`?\\s+(?:called|used)\\??$`, 'i'), kind: 'callers' },
  { re: new RegExp(`^what\\s+does\\s+\`?${ident}\`?(?:\\(\\))?\\s+call\\??$`, 'i'), kind: 'callees' },
  { re: new RegExp(`^what\\s+(?:does|is)\\s+\`?${ident}\`?(?:\\(\\))?\\s*(?:do|for)?\\??$`, 'i'), kind: 'what' },
  { re: new RegExp(`^(?:what|which files?)\\s+(?:imports?|depends? on|uses?)\\s+\`?([\\w./-]+\\.[a-z]+)\`?\\??$`, 'i'), kind: 'dependents' },
  { re: new RegExp(`^what\\s+does\\s+\`?([\\w./-]+\\.[a-z]+)\`?\\s+(?:import|depend on|use)\\??$`, 'i'), kind: 'deps' },
];

function findFns(graph, name) {
  const short = name.split('.').pop();
  const out = [];
  for (const f of Object.values(graph.files)) for (const fn of f.functions) {
    if (fn.name === name || fn.name.split('.').pop() === short) out.push({ id: `${f.path}#${fn.name}`, f, fn });
  }
  return out.slice(0, 8);
}
const findFile = (graph, name) => graph.files[name] ? name : Object.keys(graph.files).find((p) => p.endsWith('/' + name) || p === name);
const line = (id, graph) => { const [p, n] = [id.slice(0, id.indexOf('#')), id.slice(id.indexOf('#') + 1)]; const fn = graph.files[p]?.functions.find((x) => x.name === n); return `- \`${n}\` in \`${p}:${fn?.line || 1}\``; };

function localAnswer(graph, question) {
  const q = String(question || '').trim().replace(/\s+/g, ' ');
  for (const { re, kind } of PATTERNS) {
    const m = q.match(re);
    if (!m) continue;
    const name = m[1];
    if (kind === 'dependents' || kind === 'deps') {
      const p = findFile(graph, name);
      if (!p) return null;
      const list = kind === 'deps' ? graph.files[p].deps : graph.files[p].dependents;
      return list.length ? `\`${p}\` ${kind === 'deps' ? 'imports' : 'is imported by'}:\n${list.map((x) => `- \`${x}\``).join('\n')}` : `\`${p}\` ${kind === 'deps' ? 'imports nothing inside the repository' : 'is not imported by any file in the repository'}.`;
    }
    const hits = findFns(graph, name);
    if (!hits.length) return null; // not a function name: let the AI answer
    if (kind === 'where') return `${hits.length > 1 ? `${hits.length} definitions` : 'Defined'}:\n${hits.map((h) => `- \`${h.fn.name}(${h.fn.params.length > 50 ? h.fn.params.slice(0, 47) + '...' : h.fn.params})\` in \`${h.f.path}:${h.fn.line}\`${h.fn.summary ? `: ${String(h.fn.llm || h.fn.summary).split('. ')[0]}.` : ''}`).join('\n')}`;
    // What a function does, from what is already known about it; the learner can still ask the AI.
    if (kind === 'what') {
      if (hits.length !== 1) return null;
      const { f, fn } = hits[0];
      const by = fn.llmBy === 'cloud' ? 'the cloud model' : fn.llm ? 'the local model' : null;
      const parts = [`**\`${fn.name}(${fn.params.length > 50 ? fn.params.slice(0, 47) + '...' : fn.params})\`** in \`${f.path}:${fn.line}\``];
      if (fn.llm) parts.push(`${fn.llm}${by ? ` *(${by})*` : ''}`);
      if (fn.how) parts.push(`How it works: ${fn.how}`);
      const facts = fn.summary || require('./behavior').describe(fn.behavior || {}, fn);
      if (facts) parts.push(`From the code: ${facts}`);
      if (fn.tier === 'hard' && !fn.how) parts.push('This one is worth studying; ask the AI for a full explanation.');
      return parts.join('\n\n');
    }
    const ids = new Set(hits.map((h) => h.id));
    if (kind === 'callers') {
      const callers = [...new Set(graph.fnEdges.filter((e) => ids.has(e.to)).map((e) => e.from))];
      return callers.length ? `\`${name}\` is called from:\n${callers.slice(0, 30).map((c) => line(c, graph)).join('\n')}${callers.length > 30 ? `\n- and ${callers.length - 30} more` : ''}` : `No calls to \`${name}\` were found in the repository. It may be exported for other code, passed around as a value, or unused.`;
    }
    if (kind === 'callees') {
      const out = [...new Set(hits.flatMap((h) => h.fn.out))];
      return out.length ? `\`${name}\` calls:\n${out.slice(0, 30).map((c) => line(c, graph)).join('\n')}` : `\`${name}\` calls no other function in the repository.`;
    }
  }
  return null;
}

module.exports = { localAnswer };
