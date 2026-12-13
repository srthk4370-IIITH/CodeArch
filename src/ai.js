// AI layer: builds knowledge.md from the structural skeleton and answers questions.
// The model starts with the DAG skeleton only and pulls code on demand through tools.
const fs = require('fs');
const path = require('path');
const { skeletonOf } = require('./summarize');
const { collectDocs, docsBlock } = require('./docs');
const { summarizeHard, explainOne } = require('./cloud');

// Project docs (README, ARCHITECTURE, CONTRIBUTING...) with text, read once per repo.
const docsCache = new Map();
const docsOf = (root, graph) => { if (!docsCache.has(root)) docsCache.set(root, collectDocs(root, graph.tree)); return docsCache.get(root); };
const DOCS_RULE = 'Project docs are included where available: use them for intent and vocabulary, the code for facts. If a doc contradicts the code, trust the code and point out the mismatch.';

const providers = require('./providers');
const available = providers.available;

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
  // Tool inputs stream in as they are generated, so they can arrive incomplete: check before running.
  const REQUIRED = { read_file: ['path'], read_function: ['path', 'name'], search: ['query'], file_links: ['path'], module_skeleton: ['name'] };
  return (name, input) => {
    if (!input || typeof input !== 'object') throw new Error('invalid input');
    for (const k of REQUIRED[name] || []) if (typeof input[k] !== 'string' || !input[k]) throw new Error(`incomplete input: ${k} is required`);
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

// A model told to read little can still ask for every file at once: past the cap, a tool answers
// with a note instead of code, so the run finishes from what it already has.
const capTools = (run, max) => { let n = 0; return (name, input) => (++n > max ? `Tool limit reached (${max}). Answer now from what you have.` : run(name, input)); };

// Tokens counted against a budget: cache reads cost ~10% of normal input.
const spend = (u = {}) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);

// Manual agentic loop with streaming text. onText receives text deltas, onTool tool activity.
// budget (optional): { limit, used }, updated in place; the loop stops once used >= limit.
async function runAgent(opts) {
  return providers.current() === 'openai' ? runOpenAI(opts) : runAnthropic(opts);
}

// Same loop for OpenAI. Callers keep Anthropic style messages; the final text is appended in that shape.
async function runOpenAI({ root, graph, system, messages, onText = () => {}, onTool = () => {}, maxTurns = 12, maxTools = Infinity, budget = null, tools: toolList = TOOLS, model: pick = null, signal }) {
  const c = providers.client('openai');
  const model = pick || (await providers.resolveModel('openai'));
  const runTool = capTools(makeToolRunner(root, graph), maxTools);
  const tools = toolList.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const finish = (text) => { messages.push({ role: 'assistant', content: [{ type: 'text', text }] }); return messages; };
  const chat = [{ role: 'system', content: system.map((b) => b.text).join('\n\n') }, ...messages.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type === 'text').map((b) => b.text).join('') }))];
  for (let turn = 0; turn < maxTurns; turn++) {
    if (signal?.aborted) return finish('');
    if (budget && budget.used >= budget.limit) { onText('\n\n(Token budget reached.)'); return finish(''); }
    // The last allowed turn must answer: tools stay declared (the history has tool messages) but are off.
    const last = turn === maxTurns - 1 && turn > 0;
    const stream = await providers.withReasoningRetry((o) => c.chat.completions.create({ model, messages: chat, tools, ...(last ? { tool_choice: 'none' } : {}), stream: true, stream_options: { include_usage: true }, ...o }, { signal }), providers.openaiOpts(model, 16000, { tools: true }));
    let text = '', reason = null;
    const calls = [];
    for await (const chunk of stream) {
      if (chunk.usage) {
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens || 0;
        if (budget) budget.used += (chunk.usage.prompt_tokens || 0) - 0.9 * cached + (chunk.usage.completion_tokens || 0);
        providers.track({ input: chunk.usage.prompt_tokens || 0, output: chunk.usage.completion_tokens || 0, cached }, model);
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) reason = choice.finish_reason;
      if (choice.delta?.content) { text += choice.delta.content; onText(choice.delta.content); }
      for (const d of choice.delta?.tool_calls || []) {
        const call = calls[d.index] || (calls[d.index] = { id: '', name: '', args: '' });
        if (d.id) call.id = d.id;
        if (d.function?.name) call.name += d.function.name;
        if (d.function?.arguments) call.args += d.function.arguments;
      }
    }
    if (reason === 'content_filter') { onText('\n\n(The model declined this request.)'); return finish(text); }
    if (reason === 'length') { onText('\n\n(Answer cut off at the token limit.)'); return finish(text); }
    const made = calls.filter(Boolean);
    if (!made.length) return finish(text);
    chat.push({ role: 'assistant', content: text || null, tool_calls: made.map((k) => ({ id: k.id, type: 'function', function: { name: k.name, arguments: k.args } })) });
    for (const k of made) {
      let content;
      try {
        const input = JSON.parse(k.args || '{}');
        onTool(k.name, input);
        content = String(runTool(k.name, input)).slice(0, 60000);
      } catch (e) { content = `Error: ${e.message}`; }
      chat.push({ role: 'tool', tool_call_id: k.id, content });
    }
  }
  onText('\n\n(Stopped after the maximum number of steps.)');
  return finish('');
}

async function runAnthropic({ root, graph, system, messages, onText = () => {}, onTool = () => {}, maxTurns = 12, maxTools = Infinity, budget = null, tools: toolList = TOOLS, model: pick = null, signal }) {
  const c = providers.client('anthropic');
  const model = pick || (await providers.resolveModel('anthropic'));
  const cap = providers.capsOf(model);
  const runTool = capTools(makeToolRunner(root, graph), maxTools);
  const tools = toolList.map((t) => ({ ...t, eager_input_streaming: true }));
  for (let turn = 0; turn < maxTurns; turn++) {
    if (signal?.aborted) return messages;
    if (budget && budget.used >= budget.limit) { onText('\n\n(Token budget reached.)'); return messages; }
    const last = turn === maxTurns - 1 && turn > 0;
    const stream = c.beta.messages.stream({
      ...(last ? { tool_choice: { type: 'none' } } : {}),
      model, max_tokens: cap.maxTokens, cache_control: { type: 'ephemeral' },
      // A refusal is retried on another model server side; older models reject both of these.
      ...(cap.fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
      ...(cap.effort ? { output_config: { effort: 'medium' } } : {}),
      system, tools, messages,
    }, { signal });
    stream.on('text', onText);
    const msg = await stream.finalMessage();
    if (budget) budget.used += spend(msg.usage);
    const mu = msg.usage || {};
    providers.track({ input: (mu.input_tokens || 0) + (mu.cache_creation_input_tokens || 0), output: mu.output_tokens || 0, cached: mu.cache_read_input_tokens || 0 }, model);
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

const skeletonCache = new WeakMap();
// Summaries from the local model change the skeleton: drop the cached one when they land.
const invalidate = (graph) => skeletonCache.delete(graph);
function skeleton(graph) {
  if (skeletonCache.has(graph)) return skeletonCache.get(graph);
  const text = buildSkeleton(graph);
  skeletonCache.set(graph, text);
  return text;
}
function buildSkeleton(graph) {
  // Foundations first, so each file is read after what it depends on.
  const parts = graph.comps.slice().sort((a, b) => a.layer - b.layer).map((c) => {
    const head = c.files.length > 1 ? `\n# Cycle group (layer ${c.layer}): ${c.files.join(', ')}` : '';
    return head + '\n' + c.files.map((p) => skeletonOf(graph.files[p])).join('\n\n');
  });
  const ext = Object.entries(graph.externals).sort((a, b) => b[1].length - a[1].length).slice(0, 25).map(([k, v]) => `${k} (${v.length})`);
  return `Repository: ${graph.root}\nFiles: ${graph.stats.logic} logic files, ${graph.stats.functions} functions, ${graph.stats.layers} layers (0 = foundation).\nExternal packages: ${ext.join(', ')}\n${parts.join('\n')}`.slice(0, 400000);
}

const MODULE_PROMPT = `You explain one module of a codebase to someone new to it: a new teammate or a first time open source contributor.
You get the module's skeleton (files, signatures, call edges, state), notes on the modules it depends on, and project docs. ${DOCS_RULE}
Accuracy comes first. Every name, file and claim must come from the skeleton or from code you read. When the skeleton does not show how something works, read it (read_function, or read_file with a line range) before describing it. Notes marked "local guess" come from a small model and may be wrong: check one in the code before using it. If something stays unclear, say so in a few words instead of guessing.

Reply in Markdown only, at most 200 words, in exactly this shape:
### <module name>
One or two plain sentences: what this part does for the program and why it exists, in words a newcomer knows.

**How it works**
- 2 to 5 short bullets that follow the data: which function gets what, what it does with it, where the result goes. Name files and functions in backticks.

**Connects to** one line: what it uses and what uses it, by module name.
No filler, no advice, no closing summary, no em dashes.`;

// The overview already has every module note: it may check one function, never reread whole files.
const STITCH_TOOLS = TOOLS.filter((t) => ['read_function', 'search', 'file_links'].includes(t.name));
const TOP_SECTIONS = ['What it is', 'How it is organized', 'How it works', 'Where to start', 'Watch out'];
const STITCH_PROMPT = `You write the opening of a guide to a codebase for someone new to it: a new teammate or a first time open source contributor.
You get repository facts, the outer areas of the code with the modules in each, project docs, and a note on every module (foundations first). ${DOCS_RULE}
State only what the facts, notes, docs or code you read support; never invent files, functions or features. The module notes were written from the code: do not reread files they cover. Use a tool only when one step of the main flow is unclear, at most two calls. Plain language first, then specifics.

Reply in Markdown only: exactly these five sections, in this order, with these exact headings, nothing before or after them.
## What it is
2 to 4 plain sentences: what problem it solves and for whom, then what kind of program it is. No file names here.
## How it is organized
One bullet per area: **name** (\`dir\`) and what it is for, in one sentence. Name a main module or file only when it helps.
## How it works
3 to 6 numbered steps following one typical run from the entry point to the result: what comes in, what each step does with it, what comes out. Each step names the files or functions involved in backticks. Follow the data, do not tour the files.
## Where to start
A short numbered reading order (a file or function, and why to read it at that point), then 1 to 3 good first places to contribute: small files few others depend on (never a file listed under Watch out), and why each is a safe start.
## Watch out
Only real risks shown by the facts or notes: cycles, files many others depend on, surprising couplings, broken imports, untested hubs. One bullet each, saying what to be careful about. If there are none, write "Nothing notable."
Keep it under 450 words. No em dashes.`;

// The outer areas of the code (graph.areas), or the modules themselves when areas are not there.
function areasOf(graph) {
  const mods = graph.modules || [];
  const modById = new Map(mods.map((m, i) => [m.id ?? i, m]));
  if (Array.isArray(graph.areas) && graph.areas.length) {
    const byId = new Map(graph.areas.map((a, i) => [a.id ?? i, a]));
    return graph.areas.map((a) => {
      const modules = (a.modules || []).map((x) => (typeof x === 'object' ? x : modById.get(x))).filter(Boolean);
      const files = Array.isArray(a.files) ? a.files.length : a.files || modules.reduce((n, m) => n + m.files.length, 0);
      const deps = (a.deps || []).map((d) => byId.get(typeof d === 'object' ? d.to : d)?.name).filter(Boolean);
      return { name: a.name || a.dir || 'area', dir: a.dir || '.', modules, files, deps };
    });
  }
  return mods.map((m) => ({ name: m.name, dir: m.dir, modules: [m], files: m.files.length, deps: (m.deps || []).map((d) => modById.get(d.to)?.name).filter(Boolean) }));
}
const areasBlock = (graph) => areasOf(graph).map((a) => `- ${a.name} (\`${a.dir}\`, ${a.files} files)${a.modules.length > 1 || a.modules[0]?.name !== a.name ? `: modules ${a.modules.map((m) => m.name).join(', ')}` : ''}${a.deps.length ? `; uses ${a.deps.join(', ')}` : ''}`).join('\n');

// The guide never uses em dashes (a UI rule); the model sometimes does anyway.
const noDash = (t) => String(t || '').replace(/(\*\*|\)|`)\s+—\s+/g, '$1: ').replace(/\s*—\s*/g, ', ');

// Puts the top sections under their exact headings, in order, whatever small variations the model
// used ("## 1. What it is (overview)"). Returns the text and the headings it could not find.
function normalizeTop(text) {
  const key = (h) => h.toLowerCase().replace(/^[\d.\s]+/, '').replace(/\(.*?\)|[^a-z ]/g, '').trim();
  const parts = new Map();
  let cur = null;
  for (const line of noDash(text).split('\n')) {
    const m = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    const hit = m && TOP_SECTIONS.find((s) => key(m[1]).startsWith(key(s)));
    if (hit) { cur = hit; parts.set(cur, []); continue; }
    if (cur) parts.get(cur).push(line);
  }
  const missing = TOP_SECTIONS.filter((s) => !parts.has(s));
  if (missing.length === TOP_SECTIONS.length) return { text: noDash(text).trim(), missing };
  return { text: TOP_SECTIONS.filter((s) => parts.has(s)).map((s) => `## ${s}\n${parts.get(s).join('\n').trim()}`).join('\n\n'), missing };
}

// Errors every later call would hit too (bad key, no access, unknown model, rejected request, no
// credit) end the run with the real message; a passing one costs only the part it hit.
const fatal = (e) => [400, 401, 403, 404].includes(e?.status) || (e?.status === 429 && /quota|billing|credit/i.test(e?.message || ''));

const finalText = (messages) => {
  const last = messages[messages.length - 1];
  return Array.isArray(last?.content) ? last.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim() : '';
};
const moduleSkeleton = (graph, m) => m.files.map((p) => skeletonOf(graph.files[p])).join('\n\n').slice(0, 150000);
// Structural fallback when the budget runs out: still useful, and honest about what it is.
const FALLBACK = 'Structural summary, not written by AI';
const localSection = (graph, m, reason = 'the AI budget was used up before this module') => `### ${m.name}\n_${FALLBACK}: ${reason}._\n\n${m.files.length} files in \`${m.dir}\`. Key files: ${m.files.slice().sort((a, b) => graph.files[b].impact - graph.files[a].impact).slice(0, 4).map((p) => `\`${p}\``).join(', ')}.`;

// Explains each module (foundations first, cached per module), then writes the top sections.
// budgetTokens caps the whole run; cached modules cost nothing on reruns.
async function buildKnowledge({ root, graph, outFile, cacheDir, dataDir, onText = () => {}, onTool, onProgress = () => {}, onSummary = () => {}, includeEasy = false, force = false, signal, budgetTokens = Number(process.env.CODEARCH_BUDGET) || 600000 }) {
  const budget = { limit: budgetTokens, used: 0 };
  // Stage 1: the functions that need a strong reader, in small batches on a fast model. Module
  // explanations below then start from these summaries and only read code where they must.
  onProgress({ step: 'functions', i: 0, n: 0, name: 'functions' });
  // Upfront only the most important ones; the rest are explained when a learner opens them.
  const limit = Number(process.env.CODEARCH_UPFRONT) || Math.max(25, Math.round(Object.values(graph.files).reduce((n, f) => n + f.functions.length, 0) * 0.06));
  const fnPass = await summarizeHard({ root, graph, cacheDir: dataDir || cacheDir || path.dirname(outFile), budget, includeEasy, limit, signal, onUpdate: onSummary,
    onProgress: (i, n) => onProgress({ step: 'functions', i, n, name: 'functions' }) });
  if (fnPass.errors?.length) onProgress({ step: 'functions', i: fnPass.functions, n: fnPass.functions, name: 'functions', error: fnPass.errors.join('; ') });
  invalidate(graph);
  const docs = docsOf(root, graph);
  const dir = path.join(cacheDir || path.dirname(outFile), 'modules');
  fs.mkdirSync(dir, { recursive: true });
  const minLayer = (m) => Math.min(...m.files.map((p) => graph.files[p].layer));
  const order = graph.modules.slice().sort((a, b) => minLayer(a) - minLayer(b) || b.files.length - a.files.length);
  const sections = new Map();
  // The same for every module call, so the provider caches it once per run: instructions and root docs.
  const rootDocs = docsBlock(docs, 12000, (d) => d.priority >= 100);
  const moduleSystem = [{ type: 'text', text: MODULE_PROMPT + (rootDocs ? `\n\nProject docs (root):\n${rootDocs}` : '') }];
  // Modules run three at a time; each starts once the modules it depends on are explained, so the
  // notes it builds on are there (foundations still come first).
  const doneOf = new Map();
  let finishedCount = 0;
  const explainModule = async (m) => {
    // Only modules earlier in the order: modules can depend on each other in a loop.
    const pos = order.indexOf(m);
    await Promise.all(m.deps.filter((d) => order.findIndex((x) => x.id === d.to) < pos).map((d) => doneOf.get(d.to)).filter(Boolean));
    // Cache key: model plus the module's file list and sizes, so edits or a new model trigger a refresh.
    const key = require('crypto').createHash('sha1').update(MODULE_PROMPT + providers.current() + providers.modelLabel() + m.files.map((p) => `${p}:${graph.files[p].loc}`).join('|')).digest('hex').slice(0, 12);
    const cached = path.join(dir, `${key}.md`);
    let error = null;
    if (!force && fs.existsSync(cached)) sections.set(m.id, fs.readFileSync(cached, 'utf8'));
    else if (budget.used >= budget.limit) sections.set(m.id, localSection(graph, m));
    else {
      const depNotes = m.deps.map((d) => sections.get(d.to)).filter(Boolean).map((s) => s.split('\n').slice(0, 3).join(' ').slice(0, 400));
      // Only this module's own docs here; the root docs sit in the cached system prompt.
      const near = docsBlock(docs, 8000, (d) => d.priority < 100 && d.dir !== '.' && (d.dir === m.dir || d.dir.startsWith(m.dir + '/')));
      const messages = [{ role: 'user', content: `Repository: ${graph.root}\nModule: ${m.name} (${m.files.length} files, mostly in ${m.dir})\n\nDepends on:\n${depNotes.join('\n') || '(nothing inside the repo)'}\n\n${near ? `Project docs:\n${near}\n\n` : ''}Skeleton:\n${moduleSkeleton(graph, m)}` }];
      // Small modules need few tool reads; the cap keeps a run from wandering.
      try {
        await runAgent({ root, graph, system: moduleSystem, messages, onTool, maxTurns: Math.max(3, Math.min(8, 2 + Math.ceil(m.files.length / 3))), maxTools: Math.min(12, 2 + m.files.length), budget, signal });
      } catch (e) {
        if (fatal(e)) throw e;
        error = providers.friendlyError(e);
      }
      const got = error ? '' : noDash(finalText(messages));
      const text = got || localSection(graph, m, error ? `the AI call failed (${error})` : budget.used >= budget.limit ? 'the AI budget was used up' : 'the model returned no text');
      if (!got && !error) error = budget.used >= budget.limit ? 'AI budget used up' : 'The model returned no text';
      sections.set(m.id, text);
      if (got) fs.writeFileSync(cached, text);
    }
    onProgress({ step: 'module', i: ++finishedCount, n: order.length, name: m.name, ...(error ? { error } : {}) });
  };
  let nextModule = 0;
  await Promise.all(Array.from({ length: Math.min(3, order.length) }, async () => {
    while (nextModule < order.length) { const m = order[nextModule++]; const p = explainModule(m); doneOf.set(m.id, p); await p; }
  }));
  onProgress({ step: 'overview', i: order.length, n: order.length, name: 'overview' });
  const F = graph.findings || {};
  const modName = (id) => graph.modules.find((x) => x.id === id)?.name || graph.modules[id]?.name || String(id);
  const facts = [
    `Repository: ${graph.root}`,
    `${graph.stats.logic} logic files, ${graph.stats.functions} functions, ${graph.stats.layers} layers. Languages: ${JSON.stringify(graph.languages || {})}`,
    `Entry points: ${Object.values(graph.files).filter((f) => f.entry).slice(0, 15).map((f) => f.path).join(', ') || 'none detected'}`,
    `Cycles: ${(F.cycles || []).length ? F.cycles.slice(0, 5).map((c) => c.join(' <-> ')).join('; ') : 'none'}`,
    `Broken imports: ${(F.broken || []).length ? F.broken.slice(0, 5).map((b) => `${b.file} -> ${b.spec}`).join(', ') : 'none'}. Most depended on: ${(F.hubs || []).slice(0, 5).map((h) => `${h.file} (${h.impact} files depend on it)`).join(', ') || 'none'}`,
    (F.untested || []).length && `Widely used but untested: ${F.untested.slice(0, 5).join(', ')}`,
    (F.starter || []).length && `Small, low risk files: ${F.starter.slice(0, 5).join(', ')}`,
    `Module dependencies: ${graph.modules.map((m) => `${m.name} -> ${m.deps.map((d) => modName(d.to)).join(', ') || 'none'}`).join('; ')}`,
  ].filter(Boolean).join('\n');
  const body = order.map((m) => sections.get(m.id)).join('\n\n');
  let top = '', topNote = '(Overview skipped: the AI budget was used up. Module notes below.)';
  if (budget.used < budget.limit) {
    const repoDocs = docsBlock(docs, 50000);
    const messages = [{ role: 'user', content: `${facts}\n\nAreas of the code:\n${areasBlock(graph)}\n\n${repoDocs ? `Project docs:\n${repoDocs}\n\n` : ''}Modules, foundations first:\n\n${body.slice(0, 300000)}` }];
    try {
      await runAgent({ root, graph, system: [{ type: 'text', text: STITCH_PROMPT }], messages, onText, onTool, maxTurns: 3, maxTools: 2, budget, tools: STITCH_TOOLS, signal });
      const n = normalizeTop(finalText(messages));
      top = n.text;
      if (top && n.missing.length) onProgress({ step: 'overview', i: order.length, n: order.length, name: 'overview', error: `Missing sections: ${n.missing.join(', ')}` });
      if (!top) topNote = '(Overview not written: the model returned no text. Module notes below.)';
    } catch (e) {
      if (fatal(e)) throw e;
      const msg = providers.friendlyError(e);
      topNote = `(Overview not written: ${msg} Module notes below.)`;
      onProgress({ step: 'overview', i: order.length, n: order.length, name: 'overview', error: msg });
    }
  }
  const doc = `# ${graph.root}\n\n${top || topNote}\n\n## Components\n\n${body}\n`;
  fs.writeFileSync(outFile, doc);
  onProgress({ step: 'done', used: Math.round(budget.used), limit: budget.limit, functions: fnPass });
  return doc;
}

// Q&A context: whole skeleton for small repos; module list plus a tool for big ones (keeps every question cheap).
// Q&A context in two parts. The system prompt is stable (instructions, docs, explanation, a map of
// the modules) so the provider caches it across questions; a tiny repo's whole skeleton fits there
// too. What a question needs goes with the question (askContext): the files it is about.
// The same text is reused for ten minutes (summaries landing meanwhile do not change it): an identical
// prefix is what lets the provider serve it from its cache (Anthropic cache_control, OpenAI automatic).
const sysMemo = new WeakMap();
function askSystem(graph, knowledge, root) {
  const sig = (knowledge || '').length + ':' + (root || ''), m = sysMemo.get(graph);
  if (m && m.sig === sig && Date.now() - m.at < 600000) return m.blocks;
  const blocks = buildAskSystem(graph, knowledge, root).map((b, i, a) => (i === a.length - 1 ? { ...b, cache_control: { type: 'ephemeral' } } : b));
  sysMemo.set(graph, { sig, at: Date.now(), blocks });
  return blocks;
}
function buildAskSystem(graph, knowledge, root) {
  const sk = skeleton(graph);
  const map = graph.modules.map((m) => `${m.name} (${m.files.length} files in ${m.dir}): ${m.llm || m.summary || ''}\n  ${m.files.join(', ')}`).join('\n');
  const ctx = sk.length < 16000 ? `<skeleton>\n${sk}\n</skeleton>`
    : `<modules>\n${map}\n</modules>\nEach question comes with the files it most likely concerns. Use module_skeleton, read_function and read_file for anything else.`;
  const docs = root ? docsBlock(docsOf(root, graph), 30000) : '';
  return [{ type: 'text', text: `You answer questions about the repository "${graph.root}" for a developer exploring it. Use tools to read real code before claiming details; cite files as \`path:line\`. Be concise and direct. Markdown allowed. ${DOCS_RULE}\n\n${docs ? `<docs>\n${docs}\n</docs>\n\n` : ''}<knowledge>\n${knowledge || '(not generated yet)'}\n</knowledge>\n\n${ctx}` }];
}

// A quick question about the function in view goes to the fast model with a small prompt: no
// docs, no repo map, only the slice around the function (askContext with lean). The agent can
// still read more with its tools.
function askSystemLean(graph) {
  return [{ type: 'text', text: `You answer a quick question about code in the repository "${graph.root}" for a developer exploring it. Summaries of the relevant code come with the question; use read_function or read_file to see real code before stating details. Cite files as \`path:line\`. Answer in at most 120 words. Markdown allowed.` }];
}

// The slice of the repo a question is about: the file or function in view, then the files the
// question's words point to, each as its skeleton (signatures, summaries, facts), within a cap.
// retrieved (optional): { block } from rag.contextBlock, the best code chunks for the question.
// With it the context is those chunks plus the file in view, a fraction of whole-file skeletons.
function askContext(graph, question, focus, maxChars = 20000, lean = false, retrieved = null) {
  if (!lean && skeleton(graph).length < 16000) return ''; // already in the system prompt
  if (retrieved?.block) {
    const head = focus?.file && graph.files[focus.file] ? skeletonOf(graph.files[focus.file]).slice(0, 2500) + '\n\n' : '';
    return `<relevant>\n${(head + retrieved.block).slice(0, maxChars).trim()}\n</relevant>\n\n`;
  }
  const files = [];
  const add = (p) => { if (graph.files[p] && !files.includes(p)) files.push(p); };
  if (focus?.file) { add(focus.file); for (const p of graph.files[focus.file]?.deps || []) add(p); }
  for (const h of search(graph, String(question || '')).slice(0, 8)) add(h.file);
  let out = '', used = 0;
  for (const p of files) {
    let block = skeletonOf(graph.files[p]);
    const room = maxChars - used;
    if (room < 400) break;
    if (block.length > room) block = block.slice(0, room).replace(/\n[^\n]*$/, '') + '\n- ... (more in this file: use read_file or read_function)';
    out += block + '\n\n'; used += block.length;
  }
  return out ? `<relevant>\n${out.trim()}\n</relevant>\n\n` : '';
}

// Which model answers a question. Short lookups about the function in view ("what does this
// return", "where is it called") go to the fast model; explanations of how and why stay on the
// main model. CODEARCH_ROUTE=off sends everything to the main model.
// 'local' (only when the caller says a local model is ready): where / which / what-does lookups and
// short focused questions, answered from retrieved code by the local model, cloud only if unsure.
function routeQuestion(question, focus, history = [], { local = false } = {}) {
  if (process.env.CODEARCH_ROUTE === 'off' || history.length) return 'main';
  const q = String(question || '').trim();
  if (q.length > 140) return 'main';
  const deep = /\b(why|how (does|do|is|are|can|would|should)|explain|architecture|design|flow|compare|refactor|bug|fix|review|test|improve|security|performance|diff)\b/i;
  if (local && !deep.test(q) && (/^(where|which|who)\b/i.test(q) || /^what (does|is|are|do)\b/i.test(q) || (focus?.file && q.length <= 90))) return 'local';
  if (deep.test(q)) return 'main';
  if (focus?.file && /^(what|where|which|who|does|is|are|list|show|find)\b/i.test(q)) return 'fast';
  return 'main';
}

module.exports = { routeQuestion, askContext, explainOne, invalidate, available, runAgent, buildKnowledge, askSystem, askSystemLean, search,
  MODULE_PROMPT, STITCH_PROMPT, TOP_SECTIONS, areasOf, areasBlock, normalizeTop, localSection, fatal, noDash, capTools };
