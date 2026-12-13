// Cloud pass for the functions that need it. Only functions labelled hard (by rules, the local
// model, or the hallucination check) are sent, with their code; everything they call goes as a
// one line summary instead. Several functions share one request, so the instructions are paid once
// per batch, and a fast, cheap model does the work. With no local model, the easy functions ride
// along for a purpose line too (they are short, so they cost little).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');
const { tarjan } = require('./analyze');
const { describe } = require('./behavior');
const { stripComments, invented, compact } = require('./local');

const SYSTEM = `You explain functions to a developer who is learning an unfamiliar codebase.
For each function you get exact facts from static analysis (trust them), one line summaries of the functions it calls, sometimes a draft from a small local model (it may be wrong), and its code.
Reply with only a JSON array, one object per function, in the order given:
{"id": "<id as given>", "purpose": "what it is for in the program, at most 20 words", "how": "for functions marked hard: the key steps or the subtle part a reader must get, at most 45 words; empty string otherwise"}
Plain words. Do not restate the facts. Do not invent names that are not in the code.`;

const MAX_FNS = 10, MAX_CHARS = 24000, MAX_LINES = 120;
const hash = (...p) => crypto.createHash('sha1').update(p.join('\u0000')).digest('hex').slice(0, 16);
// First sentence, at most n words: context lines cost input tokens on every request.
const short = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim().split(/(?<=[a-z)'"`][.?!])\s/)[0]; const w = s.split(' '); return w.length > n ? w.slice(0, n).join(' ') + '...' : s; };

// The cloud answer takes the place of the local model's line, which is kept (llmLocal) in case the
// cloud one turns out worse: a cloud line that only restates the function's name loses to a local
// line that says more. The "how" and the read mark go to the cloud either way.
function adopt(fn, text, how, name, deep = false) {
  const { restates } = require('./local');
  const prev = fn.llmBy === 'cloud' ? null : fn.llm;
  if (prev && prev !== text) fn.llmLocal = prev;
  const worse = text && prev && restates(text, name) && !restates(prev, name);
  if (text && !worse) { fn.llm = text; fn.llmBy = 'cloud'; }
  if (how) fn.how = how;
  fn.read = 'cloud';
  fn.needsCloud = false;
  if (deep) fn.deep = true; // the full write-up (steps, trap, example), not the batch line
}

function parseArray(text) {
  const s = String(text || ''), a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return [];
  try { const v = JSON.parse(s.slice(a, b + 1)); return Array.isArray(v) ? v : []; } catch { return []; }
}

// budget: { limit, used } shared with the rest of the explanation run; share: the part this pass may use.
// How much a learner needs this function: many callers, on an entry path, in a widely used file.
function importance(graph, p, fn) {
  const f = graph.files[p];
  return 2 * (fn.in || 0) + (f.entry ? 4 : 0) + Math.min(10, f.dependents.length) + (fn.exported ? 2 : 0) + Math.min(6, (fn.complexity || 1) / 5);
}

// Which functions the upfront cloud pass will cover: the same ranking summarizeHard uses. The local
// model uses it to skip a second read of functions the cloud explains anyway.
const wanted = (fn, includeEasy) => fn.tier === 'hard' || fn.needsCloud || (includeEasy && fn.tier === 'easy' && !fn.llm);
function cloudCandidates(graph, { includeEasy = false, limit = Infinity } = {}) {
  const all = [];
  for (const f of Object.values(graph.files)) for (const fn of f.functions) if (wanted(fn, includeEasy)) all.push({ id: `${f.path}#${fn.name}`, p: f.path, fn });
  all.sort((a, b) => importance(graph, b.p, b.fn) - importance(graph, a.p, a.fn));
  return new Set(all.slice(0, limit).map((x) => x.id));
}

// Upfront the run covers only the most important hard functions (limit); the rest are explained
// when a learner opens them (ids), so cloud cost follows what is actually read.
async function summarizeHard({ root, graph, cacheDir, budget = { limit: Infinity, used: 0 }, share = 0.35, includeEasy = false, limit = Infinity, ids = null, onUpdate = () => {}, onProgress = () => {}, signal }) {
  const sums = require('./sums'), cache = sums.cloudCache(cacheDir); // <repo>/.codearch/summaries.json[.gz]
  const model = await providers.fastModel();
  const cap = budget.used + (budget.limit - budget.used) * share;

  const fns = new Map();
  for (const f of Object.values(graph.files)) for (const fn of f.functions) fns.set(`${f.path}#${fn.name}`, { f, fn });
  const adj = new Map([...fns.keys()].map((id) => [id, new Set()]));
  for (const e of graph.fnEdges) if (adj.has(e.from) && fns.has(e.to)) adj.get(e.from).add(e.to);
  let chosen;
  if (ids) chosen = new Set(ids.filter((id) => fns.has(id)));
  else chosen = cloudCandidates(graph, { includeEasy, limit });
  const order = tarjan([...fns.keys()], adj).flat().filter((id) => chosen.has(id));
  const seenCode = new Map(); // id -> code and callees shown to the model, for the check
  const sources = new Map();
  const linesOf = (p) => { if (!sources.has(p)) { try { sources.set(p, fs.readFileSync(path.join(root, p), 'utf8').split('\n')); } catch { sources.set(p, []); } } return sources.get(p); };

  const calleeLine = (c) => { const t = fns.get(c).fn; return t.llm || describe(t.behavior || {}, t) || 'no summary'; };
  const block = (id) => {
    const { f, fn } = fns.get(id);
    let body = compact(stripComments(linesOf(f.path).slice(fn.line - 1, fn.end || fn.line), path.extname(f.path).slice(1)));
    if (body.length > MAX_LINES) body = [...body.slice(0, 85), `  ... ${body.length - MAX_LINES} lines omitted ...`, ...body.slice(-35)];
    const code = body.join('\n');
    // Callees are listed by name here; their one line summaries go once per batch (see below).
    const callIds = [...new Set(fn.out)].filter((c) => c !== id && fns.has(c)).slice(0, 10);
    const calls = callIds.map((c) => `- ${c.split('#')[1]} (${path.basename(c.split('#')[0])}): ${calleeLine(c)}`);
    const facts = describe(fn.behavior || {}, fn);
    const text = `### id: ${id}  [${fn.tier}${fn.tier === 'hard' ? `: ${(fn.tierWhy || []).join(', ')}` : ''}]\n${facts ? `Facts: ${facts}\n` : ''}${callIds.length ? `Calls: ${callIds.map((c) => c.split('#')[1]).join(', ')}\n` : ''}${fn.llm ? `Local draft: ${fn.llm}\n` : ''}\`\`\`${path.extname(f.path).slice(1)}\n${code}\n\`\`\``;
    seenCode.set(id, { code, callees: [...new Set(fn.out)] });
    // Content hash: the code and the NAMES of what it calls, not their summary text or tier, so a
    // changed neighbour or a tier flip does not pay again. The old key is read once as a fallback.
    const names = [...new Set(callIds.map((c) => c.split('#')[1]))].sort();
    return { id, text, callIds, key: hash('c2', model, code.replace(/[ \t]+$/gm, ''), names.join(',')), legacy: hash(model, code, calls.join('\n'), fn.tier) };
  };

  // The same check as for the local model: names the code does not contain mean the answer is
  // partly made up. A bad purpose is not shown; a bad "how" is dropped and the purpose kept.
  let rejected = 0;
  const apply = (id, r) => {
    const { fn } = fns.get(id);
    if (!r?.purpose) return;
    const seen = seenCode.get(id);
    if (seen && invented(r.purpose, seen.code, seen.callees).length) { rejected++; return; }
    const how = String(r.how || '').trim();
    adopt(fn, String(r.purpose).trim(), how && !(seen && invented(how, seen.code, seen.callees).length) ? how : null, fn.name);
    onUpdate('fn', id, { text: fn.llm, how: fn.how || null, by: fn.llmBy, read: fn.read, local: fn.llmLocal || null });
  };

  let done = 0, sent = 0, spent = 0, migrated = false;
  const errors = [];
  const pending = [];
  for (const id of order) {
    const b = block(id);
    if (!cache[b.key] && cache[b.legacy]) { cache[b.key] = cache[b.legacy]; migrated = true; } // old key: moved to the new one
    if (cache[b.key]) { apply(id, cache[b.key]); done++; continue; }
    pending.push(b);
  }
  if (migrated) sums.save(cacheDir);
  onProgress(done, order.length);
  // Batches first, then up to three in flight. A batch waits only for the batches holding
  // functions it calls, so callers still see their callees' cloud summaries.
  const batches = [];
  for (let i = 0; i < pending.length;) {
    const batch = [];
    let chars = 0;
    while (i < pending.length && batch.length < MAX_FNS && (!batch.length || chars + pending[i].text.length <= MAX_CHARS)) { chars += pending[i].text.length; batch.push(pending[i++]); }
    batches.push(batch);
  }
  const home = new Map();
  batches.forEach((bt, k) => bt.forEach((b) => home.set(b.id, k)));
  const finished = batches.map(() => null);
  const runBatch = async (k) => {
    const batch = batches[k];
    const deps = [...new Set(batch.flatMap((b) => b.callIds).map((c) => home.get(c)).filter((j) => j != null && j < k))];
    await Promise.all(deps.map((j) => finished[j]));
    if (signal?.aborted || budget.used >= cap) return;
    // Functions called in this batch, each summarized once, however many callers mention it.
    const shared = [...new Set(batch.flatMap((b) => b.callIds))];
    const ref = shared.length ? `Functions called below:\n${shared.map((c) => `- ${c.split('#')[1]} (${path.basename(c.split('#')[0])}): ${calleeLine(c)}`).join('\n')}\n\n` : '';
    let text, usage;
    try {
      ({ text, usage } = await providers.complete({ system: SYSTEM, user: `Repository: ${graph.root}\n\n${ref}${batch.map((b) => b.text).join('\n\n')}`, model, maxTokens: 160 * batch.length + 200 }));
    } catch (e) {
      // A key, model or request problem repeats on every call: stop and say so. A passing one
      // (rate limit, outage) costs only this batch; the run goes on and reports it.
      if (fatal(e)) throw e;
      errors.push(providers.friendlyError(e));
      done += batch.length; onProgress(done, order.length);
      return;
    }
    const cost = usage.input + usage.output + 0.1 * usage.cached;
    budget.used += cost; spent += cost; sent++;
    const arr = parseArray(text);
    const got = new Map(arr.filter((r) => r && r.id).map((r) => [String(r.id).trim(), r]));
    batch.forEach((b, j) => {
      const r = got.get(b.id) || arr[j]; // fall back to position when an id is mangled
      if (r?.purpose) { cache[b.key] = { purpose: r.purpose, how: r.how || '' }; apply(b.id, r); }
      done++;
    });
    onProgress(done, order.length);
    sums.save(cacheDir);
  };
  let nextBatch = 0;
  const lanes = Array.from({ length: Math.min(3, batches.length) }, async () => {
    while (nextBatch < batches.length && !signal?.aborted) { const k = nextBatch++; finished[k] = runBatch(k); await finished[k]; }
  });
  await Promise.all(lanes);
  return { functions: order.length, requests: sent, tokens: Math.round(spent), model, rejected, errors: [...new Set(errors)] };
}

// Errors that every following call would hit too (bad key, no access, unknown model, a rejected
// request shape, no credit): retrying them per item only wastes time and hides the cause.
const fatal = (e) => [400, 401, 403, 404].includes(e?.status) || (e?.status === 429 && /quota|billing|credit/i.test(e?.message || ''));

// One function the learner opened: what it does, how (steps tied to its lines) and why it matters
// here (who relies on it). The model gets what is already known (static facts, callers, callee
// notes, a local draft) so it reads only the code. Hard callees with no cloud summary yet ride
// along in the same request, briefly, since the function reads better once they are explained.
// Who calls it, what its file feeds and what it changes are shown from static analysis next to the
// answer, so the model spends its words only on what reading the code can tell: the steps (each
// tied to lines the app shows beside it), the trap, and one worked example.
const ONE_SYSTEM = `Explain one function of a real codebase to a newcomer. Facts and notes given are exact; a small-model draft may be wrong. [callee] functions come first.
Reply with only a JSON array in the order given.
[callee]: {"id":"<id>","purpose":"<=20 words","how":"key steps, <=30 words"}
[target]: {"id":"<id>","what":"what it does and what for, <=25 words","steps":[{"l":"N or N-M","t":"what those lines do and why, <=16 words"}],"watch":"the subtle part, edge case or trap a reader would miss, <=22 words, empty if none","eg":"one concrete call and its result or effect, <=22 words, empty if unclear"}
2 to 6 steps in run order, line numbers only from those shown. Use only names in the code, callers or notes. Plain words, no markdown, no em dashes.`;

// Code with its real line numbers; comments and blank lines dropped, long lines shortened.
function numberedCode(lines, start, end, lang, max = 150) {
  const kept = [];
  const body = stripComments(lines.slice(start - 1, end), lang);
  let j = start - 1;
  for (const l of body) {
    // Each kept line is found in the original from where the last one was, so numbers stay real
    // even when an inline comment was cut from it.
    const probe = l.trim().slice(0, 24);
    let k = j;
    while (k < end && !lines[k].includes(probe)) k++;
    if (k < end) j = k;
    kept.push(`${j + 1}| ${compact([l])[0]}`); j++;
  }
  if (kept.length <= max) return kept.join('\n');
  const head = Math.round(max * 0.7);
  return [...kept.slice(0, head), `   ... ${kept.length - max} lines omitted ...`, ...kept.slice(-(max - head))].join('\n');
}
const firstObject = (text) => { const s = String(text || ''), a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b <= a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; } };

// The stable part of a write-up request: the instructions, then what is known of the whole repository
// (knowledge.md, when it was built). Identical byte for byte on every call, so the provider caches it
// (Anthropic: cache_control on the system block; OpenAI: automatic prefix caching). Only the function's own
// facts and code come after it.
const KNOWLEDGE_MAX = 6000;
const stablePrefix = (knowledge) => (knowledge && String(knowledge).trim().length > 200 ? `${ONE_SYSTEM}

<repository>
${String(knowledge).trim().slice(0, KNOWLEDGE_MAX)}
</repository>` : ONE_SYSTEM);

async function explainOne({ root, graph, cacheDir, id, onUpdate = () => {}, knowledge = '' }) {
  const [p, name] = id.split('#');
  const f = graph.files[p];
  const fn = f?.functions.find((x) => x.name === name);
  if (!fn) throw new Error('unknown function');
  // Already explained by the cloud (this session or restored from disk): answer from what is known.
  if (fn.deep) { onUpdate('fn', id, { text: fn.llm, how: fn.how || null, by: fn.llmBy, read: 'cloud', deep: true }); return { functions: 1, requests: 0, tokens: 0, cached: true }; }
  const { lang, code, lookup, callers, callees, extra, extraCode, user } = oneRequest({ root, graph, id });
  const model = await providers.resolveModel();
  const cache = require('./sums').cloudCache(cacheDir), cacheFile = cacheDir;
  const key = 'one2:' + hash(model, user);
  let got = cache[key], usage = { input: 0, output: 0, cached: 0 };
  if (!got) {
    const out = await providers.complete({ system: stablePrefix(knowledge), user, model, maxTokens: 460 + 110 * extra.length, kind: 'explain' });
    usage = out.usage;
    // A lone object (its "steps" array would look like the reply) is the target's answer.
    let arr = parseArray(out.text).filter((x) => x && typeof x === 'object');
    if (!arr.length || String(out.text).trim().startsWith('{')) { const o = firstObject(out.text); if (o) arr = [{ id, ...o }]; }
    got = Object.fromEntries(arr.filter((x) => x && x.id).map((x) => [String(x.id).trim(), x]));
    if (!got[id] && arr.length) got[id] = arr[arr.length - 1]; // an id the model mangled: the target is last
  }
  return finishOne({ id, fn, name, got, usage, model, key, cache, cacheFile, code, lookup, callers, callees, extra, extraCode, onUpdate });
}

// The request for one function's full write-up, built once for the call and for its cost estimate.
function oneRequest({ root, graph, id }) {
  const [p, name] = id.split('#');
  const f = graph.files[p];
  const fn = f?.functions.find((x) => x.name === name);
  if (!fn) throw new Error('unknown function');
  const lang = path.extname(p).slice(1);
  let lines = [];
  try { lines = fs.readFileSync(path.join(root, p), 'utf8').split('\n'); } catch { throw new Error(`Could not read ${p}`); }
  const code = numberedCode(lines, fn.line, fn.end || fn.line, lang);
  const lookup = (c) => { const [cp, cn] = c.split('#'); return graph.files[cp]?.functions.find((x) => x.name === cn); };
  const callers = [...new Set((graph.fnEdges || []).filter((e) => e.to === id && e.from !== id).map((e) => e.from))];
  const callees = [...new Set(fn.out || [])].filter((c) => c !== id && lookup(c)).slice(0, 10);
  // Notes are cut to their first sentence: the model needs the gist of a callee, not its essay.
  const note = (t) => short(t.llm || describe(t.behavior || {}, t) || 'no summary', 16);
  const facts = describe(fn.behavior || {}, fn);
  const extra = callees.filter((c) => { const t = lookup(c); return t.tier === 'hard' && t.llmBy !== 'cloud'; }).slice(0, 4);
  const codeOf = (c) => { const t = lookup(c); const cp = c.split('#')[0]; let ls = []; try { ls = fs.readFileSync(path.join(root, cp), 'utf8').split('\n'); } catch {} return numberedCode(ls, t.line, t.end || t.line, path.extname(cp).slice(1), 60); };
  const extraCode = new Map(extra.map((c) => [c, codeOf(c)]));
  const user = [
    ...extra.map((c) => `### id: ${c}  [callee]\n\`\`\`\n${extraCode.get(c)}\n\`\`\``),
    `### id: ${id}  [target]`,
    `${name} in ${p}${fn.exported ? ', exported' : ''}${f.entry ? ', entry file' : ''}`,
    facts && `Facts: ${facts}`,
    `Called by: ${callers.length ? callers.slice(0, 6).map((c) => `${c.split('#')[1]} (${path.basename(c.split('#')[0])})`).join(', ') + (callers.length > 6 ? ` +${callers.length - 6}` : '') : 'nothing in the repo'}`,
    callees.length && `Calls:\n${callees.map((c) => `- ${c.split('#')[1]}: ${note(lookup(c))}`).join('\n')}`,
    fn.llm && `Draft: ${short(fn.llm, 25)}`,
    `\`\`\`${lang}\n${code}\n\`\`\``,
  ].filter(Boolean).join('\n');
  return { p, name, f, fn, lang, code, lookup, callers, callees, extra, extraCode, user };
}

// Tokens a request will use, roughly (about 3.6 characters a token for code and English), and
// whether a saved answer makes it free. Output is counted at about two thirds of its cap.
const tokensOf = (text) => Math.ceil(String(text || '').length / 3.6);
async function estimateOne({ root, graph, cacheDir, id }) {
  const fn = graph.files[id.split('#')[0]]?.functions.find((x) => x.name === id.split('#')[1]);
  if (!fn) return null;
  if (fn.deep) return { tokens: 0, saved: true };
  const { user, extra } = oneRequest({ root, graph, id });
  let saved = false;
  try { const model = await providers.resolveModel(); saved = !!require('./sums').cloudCache(cacheDir)['one2:' + hash(model, user)]; } catch {}
  return saved ? { tokens: 0, saved: true } : { tokens: tokensOf(ONE_SYSTEM) + tokensOf(user) + Math.round((460 + 110 * extra.length) * 0.65) };
}

function finishOne({ id, fn, name, got, usage, model, key, cache, cacheFile, code, lookup, callers, callees, extra, extraCode, onUpdate }) {
  const r = got[id] || {};
  r.what = r.what || r.purpose;
  if (!r.what) throw new Error('The model did not return an explanation. Try again.');
  const clean = (t) => String(t || '').replace(/\s*—\s*/g, ', ').trim();
  // Callees explained on the way, with the same check against made up names.
  for (const c of extra) {
    const x = got[c], t = lookup(c);
    if (!x?.purpose || invented(x.purpose, extraCode.get(c), t.out || []).length) continue;
    const h = clean(x.how);
    adopt(t, clean(x.purpose), h && !invented(h, extraCode.get(c), t.out || []).length ? h : null, c.split('#')[1]);
    onUpdate('fn', c, { text: t.llm, how: t.how || null, by: t.llmBy, read: t.read });
  }
  // Names the code, callers and callees do not contain mean that part is made up: drop it.
  const known = [...callees, ...callers, ...(fn.out || [])];
  const ok = (t) => t && !invented(t, code, known).length;
  const what = clean(r.what);
  if (!ok(what)) throw new Error('The answer did not match the code. Try again.');
  // Steps come as {l, t} (lines, text); older or looser replies as strings ending in their lines.
  const steps = (Array.isArray(r.steps) ? r.steps : []).map((s) => (s && typeof s === 'object' ? (clean(s.t) && `${clean(s.t)}${s.l ? ` (line${/\d\s*-\s*\d/.test(s.l) ? 's' : ''} ${String(s.l).replace(/\s+/g, '')})` : ''}`) : clean(s))).filter(ok).slice(0, 6);
  const watch = ok(clean(r.watch)) ? clean(r.watch) : '';
  const eg = ok(clean(r.eg)) ? clean(r.eg) : '';
  const why = ok(clean(r.why)) ? clean(r.why) : '';
  const plain = !steps.length && ok(clean(r.how)) ? clean(r.how) : ''; // a short answer without steps
  if (!cache[key]) cache[key] = got; // saved by the store, debounced
  // "how" carries the steps and the labelled lines, so the view and the saved summaries keep them all.
  const how = [steps.length ? steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : plain, watch && `Watch out: ${watch}`, eg && `Example: ${eg}`, why && `Why it matters here: ${why}`].filter(Boolean).join('\n') || null;
  adopt(fn, what, how, name, true);
  onUpdate('fn', id, { text: fn.llm, how: fn.how || null, by: fn.llmBy, read: fn.read, deep: true, local: fn.llmLocal || null });
  return { functions: 1 + extra.length, requests: usage.input ? 1 : 0, tokens: Math.round(usage.input + usage.output + 0.1 * usage.cached), model, cached: !usage.input };
}

module.exports = { stablePrefix, cloudCandidates, summarizeHard, explainOne, importance, parseArray, SYSTEM, ONE_SYSTEM, numberedCode };

// Concepts the catalog does not cover: the fast model names what a learner needs to know to read
// this function, in plain words, with a search query (links are built locally, so they never
// break). Remembered in ~/.codearch/concepts.json across repositories.
const CONCEPT_SYSTEM = `You help a beginner read one function of an unfamiliar codebase.
List the concepts they need to understand it that are NOT already in the given list: algorithms, data structures, protocols, library ideas, domain terms. At most 4, only ones that really matter here.
Reply with only a JSON array: [{"name": "short name", "area": "Algorithms | Data structures | Web | Runtime | Library | Domain | Language", "what": "one or two plain sentences", "query": "a web search query to learn it"}]. Empty array if nothing is missing.`;

// The catalog entry an AI-named concept matches, if any ("Tarjan's algorithm" -> scc).
const ALIASES = { scc: ['tarjan', 'strongly connected'], lru: ['lru'], observer: ['event emitter', 'pub sub', 'publish subscribe', 'listener'], traversal: ['bfs', 'dfs', 'breadth first', 'depth first', 'graph traversal'],
  ranking: ['bm25', 'tf idf', 'tfidf'], memoization: ['memoize', 'memoisation', 'caching results'], 'state-machine': ['finite state', 'fsm', 'state machine'], tokenizer: ['lexer', 'lexing', 'tokenizer', 'tokenization', 'tokenizing'],
  heap: ['priority queue', 'heap'], 'union-find': ['disjoint set', 'dsu', 'union find'], 'shortest-path': ['dijkstra', 'shortest path'], 'topo-sort': ['topological'], debounce: ['debounce', 'debouncing'],
  backoff: ['backoff', 'retry'], 'fixed-point': ['fixed point', 'until stable', 'convergence'], 'string-hash': ['rolling hash', 'rabin karp', 'string hash'], shuffle: ['fisher yates', 'shuffle'],
  'dynamic-programming': ['dynamic programming'], 'divide-conquer': ['merge sort', 'divide and conquer'], recursion: ['recursion', 'recursive'], backtracking: ['backtracking'], 'binary-search': ['binary search', 'bisect'] };
function catalogId(name) {
  const { CATALOG } = require('./concepts');
  const hit = require('./kb').findConcept(name); if (hit && CATALOG[hit]) return hit;
  const norm = (x) => String(x).toLowerCase().replace(/'s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const n = norm(name);
  for (const [id, c] of Object.entries(CATALOG)) {
    const aliases = [c.name, c.name.replace(/\(.*?\)/g, ''), ...(c.name.match(/\(([^)]+)\)/)?.[1].split(/,\s*/) || []), id.replace(/-/g, ' ')].map(norm).filter((x) => x.length >= 4);
    if (aliases.some((al) => n === al || (al.length >= 6 && n.includes(al)))) return id;
  }
  for (const [id, list] of Object.entries(ALIASES)) if (list.some((al) => ` ${n} `.includes(` ${al} `))) return id;
  return null;
}
module.exports.catalogId = catalogId;

async function explainConcepts({ root, graph, id, memoryFile, known = [] }) {
  const [p, name] = id.split('#');
  const fn = graph.files[p]?.functions.find((x) => x.name === name);
  if (!fn) throw new Error('unknown function');
  let body = stripComments(fs.readFileSync(path.join(root, p), 'utf8').split('\n').slice(fn.line - 1, fn.end || fn.line), path.extname(p).slice(1));
  if (body.length > 120) body = [...body.slice(0, 85), '  ...', ...body.slice(-35)];
  const code = body.join('\n');
  let mem = { byName: {}, byFn: {} };
  try { mem = JSON.parse(fs.readFileSync(memoryFile, 'utf8')); } catch {}
  const key = hash(graph.root, id, code);
  if (mem.byFn[key]) return { concepts: mem.byFn[key].map((n) => ({ name: n, ...mem.byName[n] })).filter((c) => c.what), cached: true };
  const model = await providers.fastModel();
  const { text } = await providers.complete({ system: CONCEPT_SYSTEM, model, maxTokens: 700,
    user: `Already explained: ${known.join(', ') || 'nothing'}\nFile: ${p}\n\`\`\`${path.extname(p).slice(1)}\n${code}\n\`\`\`` });
  const list = parseArray(text).filter((c) => c && c.name && c.what).slice(0, 4).map((c) => ({ name: String(c.name).slice(0, 60), area: String(c.area || 'Domain').slice(0, 30), what: String(c.what).slice(0, 400), query: String(c.query || c.name).slice(0, 120) }));
  // A name the catalog knows gets its offline lesson (steps, links, video) instead of a one liner.
  for (const c of list) { const id = catalogId(c.name); if (id) c.id = id; }
  for (const c of list) mem.byName[c.name] = { area: c.area, what: c.what, query: c.query, seen: (mem.byName[c.name]?.seen || 0) + 1 };
  mem.byFn[key] = list.map((c) => c.name);
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, JSON.stringify(mem));
  return { concepts: list, cached: false };
}
module.exports.explainConcepts = explainConcepts;

// How one function carries out a concept, mapped to its own lines: the general steps from the
// catalog (or the learned explanation) next to the numbered code, so the answer points at real
// lines. One small request, remembered per function and code version.
const APPLY_SYSTEM = `You teach a beginner how one function of a real codebase carries out a known idea.
You get the idea with its general steps, and the function's code with line numbers.
Reply in at most 90 words of plain sentences: say which lines do which step, as "line N". Mention anything this code does differently from the textbook version. If the code does not really use the idea, say so in one sentence. No headings, no code blocks, no names that are not in the code.`;

async function applyConcept({ root, graph, id, concept, memoryFile }) {
  const { CATALOG } = require('./concepts');
  const [p, name] = id.split('#');
  const fn = graph.files[p]?.functions.find((x) => x.name === name);
  if (!fn) throw new Error('unknown function');
  let mem = { byName: {}, byFn: {}, applied: {} };
  try { mem = { applied: {}, ...JSON.parse(fs.readFileSync(memoryFile, 'utf8')) }; } catch {}
  const c = CATALOG[concept] || (mem.byName[concept] && { name: concept, what: mem.byName[concept].what });
  if (!c) throw new Error('unknown concept');
  const lines = fs.readFileSync(path.join(root, p), 'utf8').split('\n');
  const end = Math.min(fn.end || fn.line, fn.line + 140);
  const code = lines.slice(fn.line - 1, end).map((l, i) => `${fn.line + i}| ${l.length > 200 ? l.slice(0, 200) + '...' : l}`).join('\n');
  const key = hash(graph.root, id, concept, code);
  if (mem.applied[key]) return { text: mem.applied[key], cached: true };
  const at = fn.conceptAt?.[concept];
  const model = await providers.fastModel();
  const { text } = await providers.complete({ system: APPLY_SYSTEM, model, maxTokens: 260,
    user: `Idea: ${c.name}. ${c.what}\n${c.steps ? `General steps:\n${c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : ''}${at ? `Static analysis saw it at line ${at.line} (${at.cue}).\n` : ''}\nFile: ${p}\n\`\`\`\n${code}\n\`\`\`` });
  let out = String(text || '').trim().replace(/^#+\s.*$/gm, '').trim();
  // Same check as for summaries: invented names mean the answer is not about this code.
  if (!out || invented(out, code, fn.out || []).length > 1) throw new Error('The answer did not match the code. Try again.');
  mem.applied[key] = out;
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, JSON.stringify(mem));
  return { text: out, cached: false };
}
module.exports.applyConcept = applyConcept;

// Whole-repository concept scan, only when the learner asks: one request on the fast model with the
// map of the repository (sections, file summaries, libraries, what was already found, and the
// catalog ideas its words suggest). It names the ideas a newcomer needs, with the files that show
// each. Catalog ideas come back with their offline lessons; new ones are explained and remembered.
const SCAN_SYSTEM = `You help a newcomer learn an unfamiliar codebase. From the map of the repository, list the programming ideas they must understand to work in it: algorithms, data structures, design patterns, architecture, protocols, concurrency, data and storage ideas, security, testing approaches, and domain ideas.
Prefer ids from the candidate list when one fits. Name an idea only when the files listed really show it. At most 25, the most important first.
Reply with only JSON: {"concepts": [{"id": "catalog id or empty", "name": "short name", "files": ["paths from the map"], "why": "one plain sentence on where and how this repo uses it", "what": "for ideas without an id: one plain sentence explaining it"}]}`;
async function scanConcepts({ graph, cacheDir, onlyCached = false }) {
  const kb = require('./kb'), { CATALOG } = require('./concepts');
  const notes = require('./sums').notesOf(cacheDir); // <repo>/.codearch/notes.json[.gz]
  const files = Object.values(graph.files).sort((a, b) => (b.dependents?.length || 0) - (a.dependents?.length || 0)).slice(0, 90);
  const key = hash('scan1', files.map((f) => f.path + ':' + f.loc).join('|'));
  { const c = notes.get('scan', 'v'); if (c && c.key === key) return { ...c.result, cached: true }; }
  if (onlyCached) return null;
  // Candidates: catalog ideas the code's words suggest, strongest across files first.
  const tally = new Map();
  for (const f of Object.values(graph.files)) for (const [id, n] of f.kb?.cand || []) tally.set(id, (tally.get(id) || 0) + n);
  const found = Object.keys(graph.concepts || {}).filter((id) => !graph.concepts[id].behind);
  const cands = [...tally].sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => CATALOG[id] && !found.includes(id)).slice(0, 120);
  const sum = (x) => String(x || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s/)[0].slice(0, 140);
  const evidence = [];
  for (const pe of (graph.possible || []).filter((x) => !x.checked?.ok).slice(0, 12)) {
    const p = pe.files[0]; let lines = [];
    try { lines = fs.readFileSync(path.join(graph.root, p), 'utf8').split('\n'); } catch { continue; }
    const keep = kb.evidenceLines(lines, [pe.id], 5);
    if (keep.length) evidence.push(`${pe.id} in ${p}:\n${keep.map((i) => `  ${i + 1}: ${lines[i].trim().slice(0, 140)}`).join('\n')}`);
  }
  const user = [
    `Repository: ${graph.root}`,
    `Sections:\n${(graph.modules || []).slice(0, 30).map((m) => `- ${m.name}: ${sum(m.llm || m.summary)}`).join('\n')}`,
    `Files (most used first):\n${files.map((f) => `- ${f.path}: ${sum(f.llm || f.summary)}`).join('\n')}`,
    `Libraries: ${Object.values(graph.libraries || {}).slice(0, 40).map((l) => l.name).join(', ') || 'none known'}`,
    `Already found: ${found.slice(0, 80).map((id) => CATALOG[id]?.name || id).join(', ') || 'nothing'}`,
    `Candidate ids: ${cands.map((id) => `${id} (${CATALOG[id].name})`).join(', ')}`,
    // The lines behind the strongest candidates, so the answer rests on code and not on file names.
    ...(evidence.length ? [`Code behind the strongest candidates (confirm only what these lines really do):\n${evidence.join('\n')}`] : []),
  ].join('\n\n');
  const model = await providers.fastModel();
  const { text } = await providers.complete({ system: SCAN_SYSTEM, model, maxTokens: 3500, user });
  const o = firstObject(text) || {};
  const out = [];
  for (const c of Array.isArray(o.concepts) ? o.concepts : []) {
    if (!c || !c.name) continue;
    const id = (c.id && CATALOG[String(c.id).toLowerCase()] ? String(c.id).toLowerCase() : null) || kb.findConcept(c.name) || catalogId(c.name);
    const fs2 = (Array.isArray(c.files) ? c.files : []).map(String).filter((p) => graph.files[p]).slice(0, 12);
    out.push({ id, name: String(c.name).slice(0, 60), files: fs2, why: String(c.why || '').slice(0, 300), what: String(c.what || '').slice(0, 400) });
  }
  const result = { concepts: out.slice(0, 30), model };
  notes.set('scan', 'v', { key, result });
  return result;
}
module.exports.scanConcepts = scanConcepts;

// Libraries, when asked: what each one is for, what this repository uses it for (from the names
// it imports), and the ideas a user of it must know. Libraries the catalog already explains only
// get the "used for" line. Cached per repository and remembered across repositories by name.
// Static analysis already knows each library's version, files and imported names, and often what
// it is (catalog, installed package): the model is asked only for what it cannot know, and the
// words saved on "what" buy a gloss for each name the code takes from it.
const LIBS_SYSTEM = `Explain the libraries a repository uses to a developer new to it. Reply with only JSON:
{"libs":[{"id":"<id>","what":"what it is, <=15 words; empty when a description is given","usedFor":"what this repository does with it, from its names and files, <=22 words","names":{"<imported name>":"what it does, <=7 words"},"ideas":["up to 3 textbook ideas needed to use it"]}]}
Gloss up to 5 imported names, the least obvious first. Plain words.`;
async function describeLibs({ graph, cacheDir, homeDir, onlyCached = false }) {
  const kb = require('./kb');
  const libs = (graph.deps?.libs || []).filter((l) => !l.std && (l.fileCount || l.status === 'elsewhere')).slice(0, 60);
  if (!libs.length) return { libs: {} };
  const notes = require('./sums').notesOf(cacheDir);
  const key = hash('libs2', libs.map((l) => l.id + ':' + l.names.join(',')).join('|'));
  { const c = notes.get('libs', 'v'); if (c && c.key === key) return { ...c.result, cached: true }; }
  if (onlyCached) return null;
  const user = `Repository: ${path.basename(graph.root || '')}\n${libs.map((l) => `- ${l.id}${l.dev ? ' (dev)' : ''}${l.what ? ` = ${short(l.what, 12)}` : ''}; names: ${l.names.slice(0, 8).join(', ') || 'none'}; in: ${l.files.slice(0, 3).map((f) => path.basename(f)).join(', ') || (l.elsewhere ? path.basename(l.elsewhere.file) : 'none')}`).join('\n')}`;
  const model = await providers.fastModel();
  const { text } = await providers.complete({ system: LIBS_SYSTEM, model, maxTokens: 4000, user });
  const o = firstObject(text) || {};
  const out = {};
  for (const x of Array.isArray(o.libs) ? o.libs : []) {
    const l = libs.find((y) => y.id === String(x?.id)); if (!l) continue;
    const ideas = (Array.isArray(x.ideas) ? x.ideas : []).map(String).slice(0, 3);
    const names = Object.fromEntries(Object.entries(x.names && typeof x.names === 'object' ? x.names : {}).filter(([n, t]) => l.names.includes(n) && t).slice(0, 6).map(([n, t]) => [n, String(t).slice(0, 80)]));
    out[l.id] = { what: l.what ? '' : String(x.what || '').slice(0, 300), usedFor: String(x.usedFor || '').slice(0, 300), names, ideas, ids: [...new Set(ideas.map((n) => kb.findConcept(n)).filter(Boolean))] };
  }
  const result = { libs: out, model };
  notes.set('libs', 'v', { key, result });
  // Remembered across repositories: the next repository using the same library starts with its line.
  if (homeDir) {
    const mem = path.join(homeDir, 'libraries.json');
    let m = {}; try { m = JSON.parse(fs.readFileSync(mem, 'utf8')); } catch {}
    for (const [id, v] of Object.entries(out)) if (v.what) m[id] = { what: v.what, ideas: v.ideas };
    try { fs.mkdirSync(homeDir, { recursive: true }); fs.writeFileSync(mem, JSON.stringify(m)); } catch {}
  }
  return result;
}
module.exports.describeLibs = describeLibs;

// What "Explain with AI" on the libraries would cost, or nothing when the saved answer still fits.
function estimateLibs({ graph, cacheDir }) {
  const libs = (graph.deps?.libs || []).filter((l) => !l.std && (l.fileCount || l.status === 'elsewhere')).slice(0, 60);
  if (!libs.length) return { tokens: 0 };
  const key = hash('libs2', libs.map((l) => l.id + ':' + l.names.join(',')).join('|'));
  try { if (require('./sums').notesOf(cacheDir).get('libs', 'v', false)?.key === key) return { tokens: 0, saved: true }; } catch {}
  const user = libs.map((l) => `- ${l.id}; names: ${l.names.slice(0, 8).join(', ')}; in: ${l.files.slice(0, 3).map((f) => path.basename(f)).join(', ')}`).join('\n');
  return { tokens: tokensOf(LIBS_SYSTEM) + tokensOf(user) + libs.length * 55 };
}
module.exports.estimateLibs = estimateLibs;
module.exports.estimateOne = estimateOne;
