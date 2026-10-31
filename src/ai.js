// AI layer: builds knowledge.md from the structural skeleton and answers questions.
// The model starts with the DAG skeleton only and pulls code on demand through tools.
const fs = require('fs');
const path = require('path');
const { skeletonOf } = require('./summarize');
const { collectDocs, docsBlock } = require('./docs');

// Project docs (README, ARCHITECTURE, CONTRIBUTING...) with text, read once per repo.
const docsCache = new Map();
const docsOf = (root, graph) => { if (!docsCache.has(root)) docsCache.set(root, collectDocs(root, graph.tree)); return docsCache.get(root); };
const DOCS_RULE = 'Project docs are included where available: use them for intent and vocabulary, the code for facts. If a doc contradicts the code, trust the code and point out the mismatch.';

const MODEL = process.env.CODEARCH_MODEL || 'claude-opus-5-5';
let client = null;
function getClient() {
  if (client) return client;
  const Anthropic = require('@anthropic-ai/sdk');
  client = new (Anthropic.default || Anthropic)();
  return client;
}
function available() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.CODEARCH_AI === '1');
}

const TOOLS = [
  { name: 'read_file', description: 'Read a repo file, optionally a line range. Use for code you need to see; prefer ranges for big files.',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer' }, end: { type: 'integer' } }, required: ['path'] } },
  { name: 'read_function', description: 'Read the source of one function by file path and name (e.g. "Ky.fetch" for methods).',
    input_schema: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string' } }, required: ['path', 'name'] } },
  { name: 'search', description: 'Find files, functions and string literals (routes, UI labels, errors) matching a text query.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'file_links', description: 'Dependencies, dependents, impact count and tests of a file.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'module_skeleton', description: 'Files, signatures, call edges and state of one module, by module name.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
];

const { search } = require('./rank');

function makeToolRunner(root, graph) {
  const safe = (p) => {
    const abs = path.resolve(root, String(p || ''));
    if (abs !== path.resolve(root) && !abs.startsWith(path.resolve(root) + path.sep)) throw new Error('path outside repo');
    return abs;
  };
  const numbered = (src, start) => src.map((l, i) => `${start + i}: ${l}`).join('\n');
  return (name, input) => {
    if (!input || typeof input !== 'object') throw new Error('invalid input');
    if (name === 'read_file') {
      const lines = fs.readFileSync(safe(input.path), 'utf8').split('\n');
      const s = Math.max(1, input.start || 1), e = Math.min(lines.length, input.end || Math.min(lines.length, s + 399));
      return numbered(lines.slice(s - 1, e), s) + (e < lines.length ? `\n... (${lines.length} lines total)` : '');
    }
    if (name === 'read_function') {
      const f = graph.files[input.path];
      const fn = f?.functions.find((x) => x.name === input.name);
      if (!fn) return `No function ${input.name} in ${input.path}. Known: ${f ? f.functions.map((x) => x.name).slice(0, 40).join(', ') : 'file not indexed'}`;
      const lines = fs.readFileSync(safe(input.path), 'utf8').split('\n');
      return numbered(lines.slice(fn.line - 1, fn.end), fn.line);
    }
    if (name === 'search') return JSON.stringify(search(graph, String(input.query || '')));
    if (name === 'module_skeleton') {
      const m = graph.modules.find((x) => x.name.toLowerCase() === String(input.name || '').toLowerCase());
      return m ? moduleSkeleton(graph, m) : `Unknown module. Modules: ${graph.modules.map((x) => x.name).join(', ')}`;
    }
    if (name === 'file_links') {
      const f = graph.files[input.path];
      if (!f) return 'Not an indexed logic file.';
      return JSON.stringify({ deps: f.deps, dependents: f.dependents, impact: f.impact, tests: f.tests, unusedExports: f.unusedExports });
    }
    throw new Error('unknown tool ' + name);
  };
}

// Tokens counted against a budget: cache reads cost ~10% of normal input.
const spend = (u = {}) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);

// Manual agentic loop with streaming text. onText receives text deltas, onTool tool activity.
// budget (optional): { limit, used }, updated in place; the loop stops once used >= limit.
async function runAgent({ root, graph, system, messages, onText = () => {}, onTool = () => {}, maxTurns = 12, budget = null, tools: toolList = TOOLS }) {
  const c = getClient();
  const runTool = makeToolRunner(root, graph);
  const tools = toolList.map((t) => ({ ...t, eager_input_streaming: true }));
  for (let turn = 0; turn < maxTurns; turn++) {
    if (budget && budget.used >= budget.limit) { onText('\n\n(Token budget reached.)'); return messages; }
    const stream = c.beta.messages.stream({
      model: MODEL, max_tokens: 32000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'medium' }, cache_control: { type: 'ephemeral' },
      system, tools, messages,
    });
    stream.on('text', onText);
    const msg = await stream.finalMessage();
    if (budget) budget.used += spend(msg.usage);
    messages.push({ role: 'assistant', content: msg.content });
    if (msg.stop_reason === 'refusal') { onText('\n\n(The model declined this request.)'); return messages; }
    if (msg.stop_reason === 'max_tokens') { onText('\n\n(Answer cut off at the token limit.)'); return messages; }
    if (msg.stop_reason !== 'tool_use') return messages;
    const results = [];
    for (const b of msg.content) {
      if (b.type !== 'tool_use') continue;
      onTool(b.name, b.input);
      try { results.push({ type: 'tool_result', tool_use_id: b.id, content: String(runTool(b.name, b.input)).slice(0, 60000) }); }
      catch (e) { results.push({ type: 'tool_result', tool_use_id: b.id, content: String(e.message), is_error: true }); }
    }
    messages.push({ role: 'user', content: results });
  }
  onText('\n\n(Stopped after the maximum number of steps.)');
  return messages;
}

function skeleton(graph) {
  // Foundations first, so each file is read after what it depends on.
  const parts = graph.comps.slice().sort((a, b) => a.layer - b.layer).map((c) => {
    const head = c.files.length > 1 ? `\n# Cycle group (layer ${c.layer}): ${c.files.join(', ')}` : '';
    return head + '\n' + c.files.map((p) => skeletonOf(graph.files[p])).join('\n\n');
  });
  const ext = Object.entries(graph.externals).sort((a, b) => b[1].length - a[1].length).slice(0, 25).map(([k, v]) => `${k} (${v.length})`);
  return `Repository: ${graph.root}\nFiles: ${graph.stats.logic} logic files, ${graph.stats.functions} functions, ${graph.stats.layers} layers (0 = foundation).\nExternal packages: ${ext.join(', ')}\n${parts.join('\n')}`.slice(0, 400000);
}

const MODULE_PROMPT = `You explain one module of an unfamiliar codebase to a developer joining it.
You get the module's structural skeleton (files, signatures, call edges, module state), short notes on the modules it depends on, and relevant project docs. ${DOCS_RULE} Read code with the tools wherever the skeleton is not enough to be accurate. Do not guess.

Reply with Markdown only, starting with "### <module name>", then:
- What it does and why it exists (2 to 4 sentences)
- How it works: the main types and functions and how data moves through them, citing \`path\` and function names
- How it connects to the modules around it
Be concrete and compact. No filler, no closing summary.`;

const STITCH_PROMPT = `You write the top of knowledge.md for an unfamiliar codebase, for a developer joining it.
You get repository facts, the project docs, and an explanation of every module, written foundations first. ${DOCS_RULE} Use the tools only to check a flow end to end when the module notes are not enough.

Reply with Markdown only, exactly these sections:
## What it is (2 to 4 sentences)
## Architecture (layers and modules, how data flows from entry points down)
## Key flows (2 to 5 important execution paths, step by step with file and function names)
## Where to start (reading order and good first areas for a contributor)
## Risks and oddities (cycles, hubs, surprising couplings, dead code worth a look)
Be concrete and compact. No filler.`;

const finalText = (messages) => {
  const last = messages[messages.length - 1];
  return Array.isArray(last?.content) ? last.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() : '';
};
const moduleSkeleton = (graph, m) => m.files.map((p) => skeletonOf(graph.files[p])).join('\n\n').slice(0, 150000);
// Structural fallback when the budget runs out: still useful, and honest about what it is.
const localSection = (graph, m) => `### ${m.name}\n${m.files.length} files in \`${m.dir}\`. Key files: ${m.files.slice().sort((a, b) => graph.files[b].impact - graph.files[a].impact).slice(0, 4).map((p) => `\`${p}\``).join(', ')}. (Structural summary; AI budget was used up before this module.)`;

// Explains each module (foundations first, cached per module), then writes the top sections.
// budgetTokens caps the whole run; cached modules cost nothing on reruns.
async function buildKnowledge({ root, graph, outFile, cacheDir, onText = () => {}, onTool, onProgress = () => {}, budgetTokens = Number(process.env.CODEARCH_BUDGET) || 600000 }) {
  const budget = { limit: budgetTokens, used: 0 };
  const docs = docsOf(root, graph);
  const dir = path.join(cacheDir || path.dirname(outFile), 'modules');
  fs.mkdirSync(dir, { recursive: true });
  const minLayer = (m) => Math.min(...m.files.map((p) => graph.files[p].layer));
  const order = graph.modules.slice().sort((a, b) => minLayer(a) - minLayer(b) || b.files.length - a.files.length);
  const sections = new Map();
  for (let i = 0; i < order.length; i++) {
    const m = order[i];
    onProgress({ step: 'module', i: i + 1, n: order.length, name: m.name });
    // Cache key: the module's file list and sizes, so edits to its files trigger a refresh.
    const key = require('crypto').createHash('sha1').update(m.files.map((p) => `${p}:${graph.files[p].loc}`).join('|')).digest('hex').slice(0, 12);
    const cached = path.join(dir, `${key}.md`);
    if (fs.existsSync(cached)) { sections.set(m.id, fs.readFileSync(cached, 'utf8')); continue; }
    if (budget.used >= budget.limit) { sections.set(m.id, localSection(graph, m)); continue; }
    const depNotes = m.deps.map((d) => sections.get(d.to)).filter(Boolean).map((s) => s.split('\n').slice(0, 3).join(' ').slice(0, 400));
    // Docs for this module: READMEs in its folders, plus the root README for vocabulary.
    const near = docsBlock(docs, 12000, (d) => d.priority >= 100 || (d.dir !== '.' && (d.dir === m.dir || d.dir.startsWith(m.dir + '/') || d.dir === m.mainDir)));
    const messages = [{ role: 'user', content: `Repository: ${graph.root}\nModule: ${m.name} (${m.files.length} files, mostly in ${m.dir})\n\nDepends on:\n${depNotes.join('\n') || '(nothing inside the repo)'}\n\n${near ? `Project docs:\n${near}\n\n` : ''}Skeleton:\n${moduleSkeleton(graph, m)}` }];
    await runAgent({ root, graph, system: [{ type: 'text', text: MODULE_PROMPT }], messages, onTool, maxTurns: 8, budget });
    const text = finalText(messages) || localSection(graph, m);
    sections.set(m.id, text);
    if (!text.includes('(Structural summary')) fs.writeFileSync(cached, text);
  }
  onProgress({ step: 'overview', i: order.length, n: order.length, name: 'overview' });
  const F = graph.findings;
  const facts = `Repository: ${graph.root}\n${graph.stats.logic} logic files, ${graph.stats.functions} functions, ${graph.stats.layers} layers. Languages: ${JSON.stringify(graph.languages || {})}\nEntry points: ${Object.values(graph.files).filter((f) => f.entry).slice(0, 15).map((f) => f.path).join(', ')}\nCycles: ${F.cycles.length}. Broken imports: ${F.broken.length}. Highest impact: ${F.hubs.slice(0, 5).map((h) => `${h.file} (${h.impact})`).join(', ')}\nModule dependencies: ${graph.modules.map((m) => `${m.name} -> ${m.deps.map((d) => graph.modules[d.to].name).join(', ') || 'none'}`).join('; ')}`;
  const body = order.map((m) => sections.get(m.id)).join('\n\n');
  let top = '';
  if (budget.used < budget.limit) {
    const repoDocs = docsBlock(docs, 50000);
    const messages = [{ role: 'user', content: `${facts}\n\n${repoDocs ? `Project docs:\n${repoDocs}\n\n` : ''}Modules, foundations first:\n\n${body.slice(0, 300000)}` }];
    await runAgent({ root, graph, system: [{ type: 'text', text: STITCH_PROMPT }], messages, onText, onTool, maxTurns: 6, budget });
    top = finalText(messages);
  }
  const doc = `# ${graph.root}\n\n${top || '(Overview skipped: AI budget used up. Module notes below.)'}\n\n## Components\n\n${body}\n`;
  fs.writeFileSync(outFile, doc);
  onProgress({ step: 'done', used: Math.round(budget.used), limit: budget.limit });
  return doc;
}

// Q&A context: whole skeleton for small repos; module list plus a tool for big ones (keeps every question cheap).
function askSystem(graph, knowledge, root) {
  const sk = skeleton(graph);
  const ctx = sk.length < 120000 ? `<skeleton>\n${sk}\n</skeleton>`
    : `<modules>\n${graph.modules.map((m) => `${m.name}: ${m.files.length} files in ${m.dir}; key ${m.hub}`).join('\n')}\n</modules>\nUse module_skeleton to see a module's files and signatures.`;
  const docs = root ? docsBlock(docsOf(root, graph), 30000) : '';
  return [{ type: 'text', text: `You answer questions about the repository "${graph.root}" for a developer exploring it. Use tools to read real code before claiming details; cite files as \`path:line\`. Be concise and direct. Markdown allowed. ${DOCS_RULE}\n\n${docs ? `<docs>\n${docs}\n</docs>\n\n` : ''}<knowledge>\n${knowledge || '(not generated yet)'}\n</knowledge>\n\n${ctx}` }];
}

module.exports = { available, runAgent, buildKnowledge, askSystem, search, MODEL };
