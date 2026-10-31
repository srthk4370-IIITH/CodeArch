// Local (no LLM) structural summaries: what a file exposes, holds and calls. Feeds the UI and the AI skeleton.
function roleOf(f, maxLayer) {
  if (f.entry) return 'entry point';
  if (f.dependents.length >= 5) return 'hub';
  if (!f.deps.length) return 'foundation';
  if (f.layer >= maxLayer - 1 && maxLayer > 1) return 'orchestrator';
  return 'module';
}

function summarizeFile(f, maxLayer) {
  const role = roleOf(f, maxLayer);
  const exp = Object.keys(f.exports);
  const parts = [];
  if (f.header) parts.push(f.header);
  parts.push(`${role}, layer ${f.layer}, ${f.loc} lines`);
  if (exp.length) parts.push(`exports ${exp.slice(0, 8).join(', ')}${exp.length > 8 ? ` +${exp.length - 8}` : ''}`);
  const st = Object.keys(f.state).filter((k) => !f.state[k].cls && f.state[k].mutable); // constants are not state
  if (st.length) parts.push(`state ${st.slice(0, 6).join(', ')}`);
  if (f.dependents.length) parts.push(`used by ${f.dependents.length} file${f.dependents.length > 1 ? 's' : ''}`);
  return { role, text: parts.join('. ') };
}

// Compact text block per file for the model: signatures + docs, no bodies.
function skeletonOf(f) {
  const lines = [`## ${f.path}  [${f.role}; layer ${f.layer}; ${f.loc} loc]`];
  if (f.header) lines.push(f.header);
  if (f.deps.length) lines.push(`imports: ${f.deps.join(', ')}`);
  const st = Object.entries(f.state).filter(([, v]) => !v.cls).map(([k, v]) => (v.mutable ? `let ${k}` : k));
  if (st.length) lines.push(`module state: ${st.slice(0, 12).join(', ')}`);
  for (const fn of f.functions.slice(0, 40)) {
    const calls = fn.out.length ? ` -> ${fn.out.slice(0, 6).map((x) => x.split('#')[1]).join(', ')}` : '';
    lines.push(`- ${fn.async ? 'async ' : ''}${fn.name}(${fn.params})${fn.exported ? ' [export]' : ''}${calls}${fn.doc ? `  // ${fn.doc.slice(0, 120)}` : ''}`);
  }
  if (f.functions.length > 40) lines.push(`- ... ${f.functions.length - 40} more functions`);
  return lines.join('\n');
}

function summarizeAll(graph) {
  const maxLayer = graph.stats.layers - 1;
  for (const f of Object.values(graph.files)) {
    const s = summarizeFile(f, maxLayer);
    f.role = s.role;
    f.summary = s.text;
  }
}

module.exports = { summarizeAll, skeletonOf };
