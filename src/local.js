// Local model summaries: a small model on this machine reads every function's code and says what
// it does, so understanding a repo costs no API tokens and the cloud model later starts from these
// summaries instead of source.
//
// Order matters. Functions are summarized bottom-up over the call graph (callees before callers),
// so each prompt carries short summaries of the functions it calls instead of their code. Then each
// file from its functions, then each module from its files. Results are cached by prompt and model.
// Links (why file A uses file B), module links and areas are explained from those summaries.
//
// Works with any OpenAI compatible local server: Ollama (default, port 11434), LM Studio,
// llama.cpp's llama-server. CODEARCH_LOCAL_URL and CODEARCH_LOCAL_MODEL override; CODEARCH_LOCAL=0 turns it off.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tarjan } = require('./analyze');
const { describe } = require('./behavior');
const { settle, settleVotes, isMiddle, canBeHard } = require('./triage');
const { Governor } = require('./memory');

const DEFAULT_URL = 'http://127.0.0.1:11434';
const config = () => ({ url: (process.env.CODEARCH_LOCAL_URL || DEFAULT_URL).replace(/\/+$/, ''), model: process.env.CODEARCH_LOCAL_MODEL || '', off: process.env.CODEARCH_LOCAL === '0' });
// Speed vs quiet (CODEARCH_LOCAL_PACE): 'quiet' (default) leaves half the processor free, reads one
// function at a time, unloads the model soon after and pauses the background read while the app is
// not open. 'fast' uses the whole machine.
const pace = () => (process.env.CODEARCH_LOCAL_PACE === 'fast' ? 'fast' : 'quiet');
// The options Ollama loads the model with. They must be the same on every request: a different
// context size or thread count makes Ollama reload the model (about 15s of disk and CPU each time).
// The context is chosen once per job from the largest prompt it will send (startJob: 2048 or 4096) and
// kept on the target, so asks and the job share one loaded model. Its KV cache is most of what the
// context costs: about 0.11 MB a token for qwen3:1.7b, so 8192 held ~0.9 GB, 4096 holds ~0.45 GB.
// A request that would not fit is trimmed in the middle of its code, never cut by the server.
const CTX = 4096, CTX_MAX = 4096;
const ctxOf = (target) => Number(process.env.CODEARCH_LOCAL_CTX) || target?.ctx || CTX;
function runnerOptions(target) {
  const threads = Number(process.env.CODEARCH_LOCAL_THREADS) || (pace() === 'quiet' ? Math.max(2, Math.floor(require('os').cpus().length / 2)) : 0);
  return { num_ctx: ctxOf(target), ...(threads ? { num_thread: threads } : {}), ...(target.cpu ? { num_gpu: 0 } : {}) };
}
// A caller that needs more room (a question with many excerpts) raises the target's context once, up to
// CTX_MAX; it is never lowered while the model is loaded (that would reload it).
function needCtx(target, want) {
  if (!want || process.env.CODEARCH_LOCAL_CTX) return;
  const c = Math.min(CTX_MAX, want <= 2048 ? 2048 : 4096);
  if (c > ctxOf(target)) target.ctx = c;
}
// Code is about 3 characters a token. A prompt longer than the context keeps its head and its tail.
function fitPrompt(system, user, ctx, reserve) {
  const room = Math.floor((ctx - reserve - 64) * 3) - String(system).length;
  if (user.length <= room || room < 600) return user;
  const headLen = Math.floor(room * 0.6), tailLen = room - headLen - 40;
  const head = user.slice(0, headLen), tail = user.slice(-tailLen);
  return `${head.slice(0, Math.max(head.lastIndexOf('\n'), 1))}\n  ... cut to fit ...\n${tail.slice(tail.indexOf('\n') + 1)}`;
}
const keepAlive = () => (pace() === 'fast' ? '15m' : '5m');

// Picked by benchmark (scripts/bench-results.md): quality first on a GPU, the small model on a CPU.
// Whichever is installed is used; sizes are Ollama Q4 downloads.
const LADDER = [
  { id: 'qwen3:1.7b', size: '1.4 GB', note: 'best: reasons on hard functions, wants a GPU' },
  { id: 'qwen3.5:0.8b', size: '1.3 GB', note: 'middle: close to best, lighter' },
  { id: 'qwen3:0.6b', size: '0.5 GB', note: 'small: fast on a CPU' },
];
const LIGHT = 'qwen3:0.6b';
// Benchmarked to call nearly every function hard: their difficulty vote is ignored, the static tier stays.
const NO_TIER = /qwen3:0\.6b/i;
const sizeOf = (name) => { const m = String(name).match(/(\d+(?:\.\d+)?)\s*b\b/i); return m ? +m[1] : null; };
function pickModel(ids) {
  const usable = ids.filter((id) => !/embed|minilm|bge-|arctic|rerank|whisper|clip|tts/i.test(id));
  const norm = (id) => id.replace(/:latest$/, '');
  for (const l of LADDER) { const hit = usable.find((id) => norm(id) === l.id || norm(id).startsWith(l.id + '-')); if (hit) return hit; }
  // Anything else: code trained and small first; big models make a full pass slow.
  const score = (id) => { const s = sizeOf(id); return (/coder|code/i.test(id) ? 0 : 10) + (s == null ? 5 : s < 0.4 ? 6 : s <= 4 ? s : 4 + s); };
  return usable.sort((a, b) => score(a) - score(b))[0] || null;
}

// Ollama gets its native API: thinking off, a small context window (the default on new models can
// be huge and eat memory) and a GPU check. Other servers get the OpenAI compatible API.
async function detect() {
  const c = config();
  if (c.off) return { ok: false, reason: 'off' };
  if (require('./engine').mode() === 'on') { const t = await engineFallback(c, true); if (t) return t; } // tests and comparisons: the built-in engine first
  c.url = require('./ollama').route(c.url); // CodeArch's own lean Ollama, when it runs one beside the person's (src/ollama.js)
  const get = async (p) => { const r = await fetch(c.url + p, { signal: AbortSignal.timeout(2000) }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  let ids, kind = 'openai';
  try { await get('/api/version'); ids = ((await get('/api/tags')).models || []).map((m) => m.name); kind = 'ollama'; }
  catch {
    try { ids = ((await get('/v1/models')).data || []).map((m) => m.id); }
    catch { return (await engineFallback(c)) || { ok: false, url: c.url, reason: 'no local model server running' }; }
  }
  if (!ids.length) return (await engineFallback(c)) || { ok: false, url: c.url, kind, reason: 'no models installed' };
  const want = c.model && ids.find((id) => id === c.model || id === c.model + ':latest');
  // The chosen model is gone (removed, or never pulled): use an installed one rather than none.
  const model = want || pickModel(ids);
  if (!model) return (await engineFallback(c)) || { ok: false, url: c.url, kind, models: ids, reason: c.model ? `model ${c.model} not installed` : 'no suitable model' };
  return { ok: true, url: c.url, kind, model, models: ids, ...(c.model && !want ? { note: `${c.model} is not installed, using ${model}` } : {}) };
}

// No Ollama (not installed, not running, or without a usable model): CodeArch's built-in engine, when it is
// installed (src/engine.js). Not when the person pointed CodeArch at another server (CODEARCH_LOCAL_URL).
async function engineFallback(c, forced = false) {
  const E = require('./engine');
  if (!E.usable() || (!forced && process.env.CODEARCH_LOCAL_URL)) return null;
  let url; try { url = await E.start(); } catch (e) { return { ok: false, engine: true, reason: e.message }; }
  const ids = E.installedModels(), want = c.model && ids.find((id) => id === String(c.model).replace(/:latest$/, ''));
  const model = want || pickModel(ids);
  if (!model) return { ok: false, url, kind: 'openai', engine: true, models: ids, reason: 'no suitable model' };
  return { ok: true, url, kind: 'openai', engine: true, model, models: ids, ...(c.model && !want ? { note: `${c.model} is not installed, using ${model}` } : {}) };
}

// GPU memory the model needs at the job's context: its weights (the download size), the KV cache (about
// 0.11 MB a token for a 1.7b model, scaled by size) and a margin for the runtime. In MB.
async function vramNeedMB(target) {
  let mb = 1300;
  try {
    const tags = await (await fetch(`${target.url}/api/tags`, { signal: AbortSignal.timeout(2000) })).json();
    const m = (tags.models || []).find((x) => x.name === target.model || x.model === target.model);
    if (m?.size) mb = m.size / 2 ** 20;
  } catch {}
  return Math.round(mb + (ctxOf(target) * 0.11 * Math.max(0.5, mb / 1300)) + 250);
}

// Where Ollama placed the model after loading it: all on the GPU, split, or CPU only.
async function placement(target) {
  if (target.engine) return require('./engine').adapter.device(target.model);
  if (target.kind !== 'ollama') return null;
  try {
    const ps = await (await fetch(`${target.url}/api/ps`, { signal: AbortSignal.timeout(2000) })).json();
    const m = (ps.models || []).find((x) => x.name === target.model || x.model === target.model);
    if (!m || !m.size) return null;
    const share = (m.size_vram || 0) / m.size;
    return share > 0.95 ? 'GPU' : share > 0.05 ? 'GPU and CPU' : 'CPU';
  } catch { return null; }
}

const clean = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^["'`\s]+|["'`\s]+$/g, '')
  .replace(/^(this|the) (function|method|file|module|code|part|section|area)\s+/i, '').replace(/\s+/g, ' ').trim()
  .replace(/^\w/, (c) => c.toUpperCase());

// json: a JSON schema the answer must follow (constrained decoding where the server supports it);
// the raw JSON text is returned then. think: let a model that can reason do so first (the second read
// of hard functions); its reasoning gets its own token room and is never part of the answer.
const THINK_ROOM = 1024;
const unthink = (t) => String(t || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*<\/think>/, '').trim();
async function chatRaw(target, system, user, { maxTokens = 120, signal, json = null, think = false, ctx = 0, model: pick = null, stats = null } = {}) {
  const { url, kind } = target, model = pick || target.model;
  needCtx(target, ctx);
  if (kind === 'ollama' || target.engine) user = fitPrompt(system, user, ctxOf(target), maxTokens + (think ? THINK_ROOM : 0)); // the built-in engine runs a fixed 4096 context
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000);
  const post = (p, body) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: sig });
  if (kind === 'ollama') {
    const r = await post('/api/chat', { model, messages, stream: false, think: !!think, keep_alive: keepAlive(), ...(json ? { format: json } : {}), options: { temperature: think ? 0.6 : 0, num_predict: maxTokens + (think ? THINK_ROOM : 0), ...runnerOptions(target) } });
    if (!r.ok) throw new Error(`local model answered ${r.status}`);
    const d = await r.json();
    if (d.eval_count && d.eval_duration) target.speed = Math.round(d.eval_count / (d.eval_duration / 1e9));
    if (stats) Object.assign(stats, { inTok: d.prompt_eval_count, outTok: d.eval_count, loadMs: Math.round((d.load_duration || 0) / 1e6), firstMs: Math.round(((d.load_duration || 0) + (d.prompt_eval_duration || 0)) / 1e6) }); // this call's own numbers, for telemetry
    return json ? unthink(d.message?.content) : clean(unthink(d.message?.content));
  }
  // OpenAI compatible: both common ways of turning thinking off; servers ignore what they do not know.
  const r = await post('/v1/chat/completions', { model, messages, temperature: think ? 0.6 : 0, max_tokens: maxTokens + (think ? THINK_ROOM : 0), stream: false, reasoning_effort: think ? 'low' : 'none', chat_template_kwargs: { enable_thinking: !!think },
    ...(json ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: json } } } : {}) });
  if (!r.ok) throw new Error(`local model answered ${r.status}`);
  const d = await r.json();
  // llama.cpp's server (the built-in engine) reports its own timings; other servers report usage at most.
  if (d.timings?.predicted_per_second) target.speed = Math.round(d.timings.predicted_per_second);
  if (stats) Object.assign(stats, { inTok: d.usage?.prompt_tokens ?? d.timings?.prompt_n, outTok: d.usage?.completion_tokens ?? d.timings?.predicted_n, firstMs: d.timings?.prompt_ms != null ? Math.round(d.timings.prompt_ms) : undefined });
  const text = unthink(d.choices?.[0]?.message?.content);
  return json ? text : clean(text);
}

// Every call is measured (src/telemetry.js): how long, how many tokens, which kind of question.
function kindOf(system) {
  if (system === FN_SYSTEM || system === FN_SYSTEM_STRICT || system === BATCH_SYSTEM) return 'fn';
  if (system === HOW_SYSTEM) return 'how';
  if (system === FILE_SYSTEM || system === MODULE_SYSTEM) return 'file';
  if (system === 'Reply with OK.') return 'load';
  return 'note';
}
async function chat(target, system, user, opts = {}) {
  const tel = require('./telemetry'), kind = opts.kind || kindOf(system), t = tel.start({ kind, tier: 'local', model: opts.model || target.model, ...(opts.items ? { items: opts.items } : {}) });
  const l = {}; // per call: two chats at once (an ask beside the job) never swap their numbers
  try {
    const r = await chatRaw(target, system, user, { ...opts, stats: l });
    t.end({ inTok: l.inTok, outTok: l.outTok, ok: true, ...(l.firstMs != null ? { firstTokenMs: l.firstMs } : {}), ...(l.loadMs > 1500 ? { loaded: l.loadMs } : {}) });
    if (l.loadMs > 1500 && kind !== 'load') tel.record({ kind: 'load', tier: 'local', model: opts.model || target.model, ms: l.loadMs });
    return r;
  } catch (e) { t.end({ ok: false }); throw e; }
}

// The same call, streamed: onText gets the answer as it is written (reasoning, if any, never shows).
// -> the whole text. Measured like chat(): firstTokenMs is when the first words arrived.
async function chatStream(target, system, user, { maxTokens = 400, signal, ctx = 0, onText = () => {}, model: pick = null } = {}) {
  const tel = require('./telemetry'), model = pick || target.model, t = tel.start({ kind: 'ask', tier: 'local', model, stream: true });
  needCtx(target, ctx);
  if (target.kind === 'ollama' || target.engine) user = fitPrompt(system, user, ctxOf(target), maxTokens);
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000);
  let all = '', hold = '', inThink = false, inTok, outTok;
  // <think>...</think> blocks (servers that ignore the switch) are dropped while streaming.
  const feed = (piece) => {
    hold += piece;
    for (;;) {
      if (inThink) { const e = hold.indexOf('</think>'); if (e < 0) { hold = hold.slice(-8); return; } hold = hold.slice(e + 8); inThink = false; continue; }
      const s = hold.indexOf('<think>');
      if (s >= 0) { emit(hold.slice(0, s)); hold = hold.slice(s + 7); inThink = true; continue; }
      const keep = /<(t(h(i(n(k)?)?)?)?)?$/.exec(hold); // a tag may be split across pieces
      emit(keep ? hold.slice(0, keep.index) : hold); hold = keep ? hold.slice(keep.index) : ''; return;
    }
  };
  const emit = (s) => { if (!s) return; all += s; t.first(); onText(s); };
  try {
    const ollama = target.kind === 'ollama';
    const body = ollama
      ? { model, messages, stream: true, think: false, keep_alive: keepAlive(), options: { temperature: 0, num_predict: maxTokens, ...runnerOptions(target) } }
      : { model, messages, temperature: 0, max_tokens: maxTokens, stream: true, reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } };
    const r = await fetch(target.url + (ollama ? '/api/chat' : '/v1/chat/completions'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: sig });
    if (!r.ok || !r.body) throw new Error(`local model answered ${r.status}`);
    const dec = new TextDecoder(); let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
        if (!line) continue;
        if (!ollama) { if (!line.startsWith('data:')) continue; line = line.slice(5).trim(); if (line === '[DONE]') continue; }
        let d; try { d = JSON.parse(line); } catch { continue; }
        const piece = ollama ? d.message?.content : d.choices?.[0]?.delta?.content;
        if (piece) feed(piece);
        if (ollama && d.done) { inTok = d.prompt_eval_count; outTok = d.eval_count; }
      }
    }
    if (hold && !inThink) { emit(hold); hold = ''; }
    t.end({ ok: true, inTok, outTok });
    return all.trim();
  } catch (e) { t.end({ ok: false }); throw e; }
}

// Whether the model can reason before answering: Ollama says so in its capabilities; other servers
// are not asked (they get the plain answer). CODEARCH_LOCAL_THINK=off turns reasoning off.
async function canThink(target) {
  if (process.env.CODEARCH_LOCAL_THINK === 'off') return false;
  if (target.thinks != null && target.thinksFor === target.model) return target.thinks;
  let ok = false;
  if (target.kind === 'ollama') {
    try { const r = await fetch(`${target.url}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: target.model }), signal: AbortSignal.timeout(5000) }); ok = ((await r.json()).capabilities || []).includes('thinking'); } catch {}
  } else ok = process.env.CODEARCH_LOCAL_THINK === 'on';
  target.thinks = ok; target.thinksFor = target.model;
  return ok;
}

// Static analysis already states the exact facts (effects, returns, changes, errors). The small model
// is asked only what it cannot: what the function is for, and whether it is hard to follow. A 1.5b
// model copies the shape of an example far better than it follows rules, so one worked example
// sets the length and the angle (the job in the program, not a tour of the syntax).
const FN_SYSTEM = `You explain one function to a developer new to this codebase. Reply in JSON.
"purpose": one sentence, 8 to 20 words: the job this function does for the program. Say what it is for, not how the syntax works. Do not start with "Takes" or "Returns", do not repeat the function name. Plain words, no backticks.
"difficulty": "hard" if it needs more than one careful read (subtle logic, many cases, order that matters), else "easy".

Example input:
Function: retryFetch
File: src/net.js
Called by: loadUser, loadFeed
Facts: talks to the network. It waits on async work.
Code:
async function retryFetch(url, n) {
  for (let i = 0; i < n; i++) { try { return await fetch(url); } catch { await sleep(2 ** i * 100); } }
  throw new Error('offline');
}
Example answer: {"purpose":"Keeps user and feed data loading through brief network drops by retrying with growing waits.","difficulty":"easy"}`;
// Second opinion on a "hard" vote: same task, stricter wording, so a lucky first answer is not enough.
const FN_SYSTEM_STRICT = FN_SYSTEM.replace(/"difficulty": "hard" if[^\n]*/, '"difficulty": "hard" only if a developer would have to read it several times: tricky ordering, many interacting cases or easy to get wrong. Plain loops, lookups, formatting and wiring are "easy". When unsure say "easy".');
const FN_SCHEMA = { type: 'object', properties: { purpose: { type: 'string' }, difficulty: { type: 'string', enum: ['easy', 'hard'] } }, required: ['purpose', 'difficulty'] };

// Small, plain functions are read together: 5 to 7 in one prompt, one answer each. What comes back is
// checked per item exactly like a single answer; a missing id, a made up name or a generic line sends just
// that function to its own call. Middle, hard and asked-for functions are always read one at a time.
const BATCH_MAX = 7, BATCH_MIN = 3;
const batching = () => process.env.CODEARCH_LOCAL_BATCH !== 'off';
const BATCH_SYSTEM = `You explain several small functions to a developer new to this codebase. Reply in JSON: {"items":[{"id","purpose","difficulty"}, ...]} with one item per function, id copied from its "### id" heading.
"purpose": one sentence, 8 to 20 words: the job this function does for the program. Say what it is for, not how the syntax works. Do not start with "Takes" or "Returns", do not repeat the function name. Plain words, no backticks.
"difficulty": "hard" only if it needs several careful reads, else "easy".
Example answer for two functions: {"items":[{"id":"1","purpose":"Keeps user and feed data loading through brief network drops by retrying with growing waits.","difficulty":"easy"},{"id":"2","purpose":"Decides whether a saved login is still fresh enough to skip asking the server again.","difficulty":"easy"}]}`;
const BATCH_SCHEMA = { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, purpose: { type: 'string' }, difficulty: { type: 'string', enum: ['easy', 'hard'] } }, required: ['id', 'purpose', 'difficulty'] } } }, required: ['items'] };
// Small and plain: trivial one liners, and middle band functions with little code and few branches.
const smallFn = (fn) => fn.tier === 'trivial' || (!fn.tierFloor && ((fn.end || fn.line) - fn.line + 1) <= 24 && (fn.complexity || 1) <= 6);

// Which installed model reads which band. A model chosen by the user is used for everything. On a CPU the
// 0.6b model reads the easy band (plain functions) and the 1.7b model the middle band and the second vote;
// with a GPU a 4b model takes everything when installed. Whatever is missing falls back to the model picked.
const norm = (id) => String(id).replace(/:latest$/, '');
function ladder(target, device, chosen = false) {
  const inst = (target.models || []).map(norm);
  const find = (re) => inst.find((m) => re.test(m));
  const base = target.model, out = { easy: base, mid: base, vote: base };
  if (chosen || (target.kind !== 'ollama' && !target.engine)) return out;
  if (device === 'CPU') {
    const mid = find(/^qwen3:1\.7b/) || base, tiny = find(/^qwen3:0\.6b/);
    return { easy: tiny && /1\.7b|0\.8b/.test(mid) ? tiny : mid, mid, vote: mid };
  }
  const big = device === 'GPU' && find(/^qwen3(\.5)?:4b/);
  return big ? { easy: big, mid: big, vote: big } : out;
}

// Second read of a hard function, once the whole repository has a line: who calls it (with what they
// do), what it calls and its file are all known now, so the model can say how it works, not just what.
const HOW_SYSTEM = `You explain one hard function to a developer new to this codebase. Reply in JSON.
"purpose": one sentence, 8 to 20 words: the job it does for the program. Do not repeat the function name.
"how": 2 or 3 short sentences, at most 40 words: the key steps in order and the part a reader could get wrong. Use only names from the code or the notes. Plain words, no backticks.`;
const HOW_SCHEMA = { type: 'object', properties: { purpose: { type: 'string' }, how: { type: 'string' } }, required: ['purpose', 'how'] };
function howPrompt({ id, f, fn, fns, callers = [], lines, maxLines = 90, lang }) {
  const base = fnPrompt({ id, f, fn, fns, callers: [], lines, maxLines, lang });
  const by = [...new Set(callers)].slice(0, 4).map((c) => { const t = fns.get(c); return `- ${c.split('#')[1]}: ${firstSentence(t?.fn.llm || 'no summary', 18)}`; });
  const file = firstSentence(f.llm || f.header || '', 22);
  const user = `${file ? `Its file: ${file}\n` : ''}${by.length ? `Called by:\n${by.join('\n')}\n` : ''}${base.user}`;
  return { system: HOW_SYSTEM, user, code: base.code, callees: base.callees };
}

const firstSentence = (t, words = 25) => { const s = String(t || '').replace(/\s+/g, ' ').trim().split(/(?<=[a-z)'"`][.?!])\s/)[0]; const w = s.split(' '); return w.length > words ? w.slice(0, words).join(' ') + '...' : s; };
// One function's prompt: name, file (with the author's one line note on the file when there is one),
// who calls it, static facts, what its callees do, then the code without comments.
function fnPrompt({ id, f, fn, fns, callers = [], lines, maxLines = 45, lang }) {
  const callees = [...new Set(fn.out)].filter((c) => c !== id && fns.has(c));
  const code = excerpt(lines, fn.line, fn.end || fn.line, lang, maxLines);
  const short = (c) => c.split('#')[1];
  const calls = callees.slice(0, 6).map((c) => { const t = fns.get(c); return `- ${short(c)} (${path.basename(c.split('#')[0])}): ${firstSentence(t.fn.llm || describe(t.fn.behavior || {}, t.fn) || 'no summary', 22)}`; });
  const by = [...new Set(callers.map(short))].slice(0, 5);
  // The file's note helps only when the file is about this one function; otherwise the model copies it.
  const about = f.functions.filter((x) => x.tier !== 'trivial').length <= 2 ? firstSentence(f.header || f.llm || '', 20) : '';
  const facts = describe(fn.behavior || {}, fn);
  const user = `Function: ${fn.name}\nFile: ${f.path}\n${about ? `The whole file: ${about}\n` : ''}${by.length ? `Called by: ${by.join(', ')}\n` : ''}${facts ? `Facts: ${facts}\n` : ''}${calls.length ? `Calls:\n${calls.join('\n')}\n` : ''}Code:\n${code}`;
  return { system: FN_SYSTEM, user, code, callees, calls };
}

const GENERIC = /^(it )?(handles?|processes?|manages?|performs?|does|executes?|runs?|implements?|provides?|is used for)( the| some| all)? (data|logic|stuff|things|operations?|tasks?|functionality|work|processing|input|code)\.?$/i;
// Syntax tours ("takes a string and returns..."), not purposes.
const SYNTAX = /^(takes|accepts|receives|defines|declares|is a (function|method))\b|\b(as (input|an? argument|a parameter)|parameters? \w+ and returns)\b/i;
const STOP = new Set('a an the and or of to in on for from with by it its is are be as at this that into their them then than when if each every all any given'.split(' '));
const words = (t) => String(t).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
const nameWords = (n) => words(String(n || '').split('.').pop().replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' '));
const near = (a, b) => (a.length < 5 || b.length < 5 ? a === b || a === b + 's' || b === a + 's' : a.slice(0, 5) === b.slice(0, 5));
// Only restates the name ("Parses the answer." for parseAnswer): fewer than three words beyond it.
function restates(purpose, name) {
  const nw = nameWords(name);
  if (!nw.length) return false;
  return words(purpose).filter((w) => !nw.some((n) => near(w, n))).length < 3;
}
// Lenient read of a JSON answer: small models sometimes wrap it in text or code fences, or run out
// of tokens mid sentence (then the first whole sentence is kept).
function parseAnswer(raw, name = '') {
  let o = null;
  try { o = JSON.parse(raw); } catch { const m = String(raw).match(/\{[\s\S]*\}/); if (m) try { o = JSON.parse(m[0]); } catch {} }
  if (!o) {
    const m = String(raw).match(/"purpose"\s*:\s*"((?:\\.|[^"\\])*)/);
    const cut = m && m[1].match(/^.*?[a-z)][.!](?=\s|$)/);
    if (cut) o = { purpose: cut[0].replace(/\\(.)/g, '$1'), difficulty: /hard/.test(String(raw).slice(m.index + m[0].length)) ? 'hard' : 'easy' };
  }
  if (!o || typeof o !== 'object') return null;
  let purpose = clean(String(o.purpose || '')).replace(/`/g, '');
  // Long winded answers: the first sentence carries the purpose, the rest is a code tour.
  const first = purpose.split(/(?<=[a-z0-9)'"][.!])\s/)[0];
  if (first.split(/\s+/).length >= 5) purpose = first;
  purpose = whole(purpose, 60);
  // An answer that would fit any function says nothing: keep the static facts instead.
  if (!purpose || purpose.split(/\s+/).length < 4 || GENERIC.test(purpose) || SYNTAX.test(purpose) || restates(purpose, name)) return null;
  return { purpose, difficulty: /hard/i.test(String(o.difficulty)) ? 'hard' : 'easy' };
}

// Hallucination guard: every code-like name in the answer must exist in the code it was shown or
// among the functions it calls. A miss means the model invented something.
function invented(text, code, callees = []) {
  const known = new Set([...(String(code).match(/[A-Za-z_$][\w$]*/g) || []), ...callees.map((c) => c.split('#').pop().split('.').pop())]);
  const names = [...String(text).matchAll(/`([^`]+)`|\b([a-z]+[A-Z][\w$]*|[a-z]+_[a-z_]+)\b|\b([A-Za-z_$][\w$]*)\(\)/g)]
    .map((m) => (m[1] || m[2] || m[3] || '').replace(/\(\)$/, '').split('.').pop());
  return names.filter((n) => n && !known.has(n));
}

const FILE_SYSTEM = `You explain what one source file is responsible for, for a developer new to the codebase.
You get the file's place in the program and what its functions do.
Write one or two plain sentences, at most 45 words: its job in the program, then how it does it. Say what it is for, not how the syntax works. Do not start with "This file". No markdown.
Example: Keeps the user's session alive across page loads. It stores the login token, refreshes it before expiry and signs the user out when refresh fails.`;
const MODULE_SYSTEM = `You explain what one part of a program does, for a developer new to the codebase.
You get the files in it with their summaries.
Write one plain sentence, at most 35 words, on what this part is for in the program. Do not start with "This module". No markdown.
Example: Turns raw payment events into ledger entries and keeps account balances consistent when events arrive twice or out of order.`;
// Links: what A gets from B, in the learner's words, not "A imports B".
const LINK_SYSTEM = `You explain why file A uses file B, for a developer new to the codebase.
Write one plain sentence, at most 25 words, starting with "Uses it to": what A needs from B. Do not describe A itself. No markdown, no file names.
Example: Uses it to check the user's login token before any page data is loaded.`;
const MLINK_SYSTEM = `You explain why one part of a program depends on another, for a developer new to the codebase.
You get both parts' summaries and the file links between them.
Write one plain sentence, at most 25 words, starting with "Relies on it to": what the first part needs from the second. Do not describe the first part itself. No markdown.
Example: Relies on it to load and validate settings before any request is served.`;
const CALL_SYSTEM = `You explain why one function calls another at a specific place, for a developer new to the codebase.
You get the caller, the callee and the lines where the call happens.
Write one plain sentence, at most 22 words, starting with "Calls it to": what the caller needs from this call at that point. No markdown.
Example: Calls it to turn the raw request body into settings before the job is queued.`;
const AREA_SYSTEM = `You explain what one large section of a program does, for a developer new to the codebase.
You get the parts inside it with their summaries.
Write one or two plain sentences, at most 40 words, on what this section is for and how its parts work together. Do not start with "This section". No markdown.
Example: Everything the browser shows: pages render data from the API client, and shared components keep forms and tables consistent.`;

const IDEA_SYSTEM = `You name and explain one idea of a program: a group of functions that together implement one thing.
You get the functions with their summaries, and the words they share.
Reply in JSON: name is two to four plain lowercase words, what is one sentence of at most 28 words on what it does and how the pieces work together.
Example: {"name": "worker pool", "what": "Starts a fixed set of threads that take jobs from a shared queue and report results back."}`;
const IDEA_SCHEMA = { type: 'object', properties: { name: { type: 'string' }, what: { type: 'string' } }, required: ['name', 'what'] };

// Concepts: the local model names the ideas a function uses in its own words (small models judge a
// list badly: they say yes or no to everything), then each name is matched to the stored catalog and
// kept only when the code carries that idea's own words: two of them, or one when the catalog
// already suggested the idea for this file. Names copied from nowhere in the code never pass.
const CONC_SYSTEM = `You read one function and name the well known techniques it implements, using their standard textbook names. Only what the code really does, at most 3. An empty list when it is plain code.
Example: a function that walks a graph with a queue and a set of visited nodes -> {"ideas": ["breadth-first search"]}
Example: a function that reads a file and returns its lines -> {"ideas": []}`;
const CONC_SCHEMA = { type: 'object', properties: { ideas: { type: 'array', items: { type: 'string' } } }, required: ['ideas'] };
// The functions of a file worth asking about: the hard ones first, then the longest.
function concTargets(f, max = 3) {
  return f.functions.filter((fn) => fn.tier !== 'trivial' && (fn.end || fn.line) - fn.line >= 4)
    .sort((a, b) => (b.tier === 'hard') - (a.tier === 'hard') || ((b.end - b.line) - (a.end - a.line))).slice(0, max);
}
function concPrompt(f, fn, lines, maxLines = 50) {
  const body = stripComments(lines.slice(fn.line - 1, fn.end || fn.line), path.extname(f.path).slice(1)).slice(0, maxLines);
  return { system: CONC_SYSTEM, user: `Function ${fn.name} in ${f.path}:\n${body.join('\n')}`, schema: CONC_SCHEMA, body };
}
// Names -> catalog ids, checked against the function's own text. Returns [{ id, line, name }].
function parseConc(raw, f, fn, lines) {
  const kb = require('./kb'), { CATALOG, canon, REDIRECT } = require('./concepts');
  let o = null;
  try { o = JSON.parse(raw); } catch { const m = String(raw).match(/\{[\s\S]*\}/); if (m) try { o = JSON.parse(m[0]); } catch {} }
  const names = (Array.isArray(o?.ideas) ? o.ideas : []).map(String).slice(0, 4);
  const sugg = new Set((f.kb?.cand || []).map(([id]) => canon(id)));
  const span = lines.slice(fn.line - 1, fn.end || fn.line);
  const flat = (t) => t.toLowerCase().replace(/[\s_-]/g, '');
  const low = flat(span.join(' '));
  const words = (id) => { const own = [id, ...Object.keys(REDIRECT).filter((k) => REDIRECT[k] === id)].map((k) => kb.concept(k)).filter(Boolean); return [...new Set(own.flatMap((c) => c.keywords))]; };
  const out = [];
  for (const n of names) {
    const raw0 = kb.findConcept(n); if (!raw0) continue;
    const id = canon(raw0); if (!CATALOG[id] || out.some((x) => x.id === id)) continue;
    const ws = words(id).filter((w) => w.length >= 3 && low.includes(flat(w)));
    // One of its words is enough, except for the idea in the prompt example (small models repeat it).
    if (!ws.length || (id === 'traversal' && ws.length < 2 && !sugg.has(id))) continue;
    const at = span.findIndex((l) => ws.some((w) => flat(l).includes(flat(w))));
    out.push({ id, line: fn.line + Math.max(0, at), name: n, fn: fn.name });
  }
  return out;
}

// Static analysis and the local model together: the catalog's words point at an idea a file might
// use ("possibly used"). A small model asked "does this use X?" says yes to everything, so it is not
// told the idea: it names the techniques in the functions holding those words (the same question
// as the per-file pass, so answers are shared), and the idea counts only when one of its names maps
// back to it and the function carries its words. Data, comments and strings outside functions never count.
function checkTargets(f, id, lines, max = 2) {
  const kb = require('./kb');
  const hits = kb.evidenceLines(lines, [id], 400).map((i) => i + 1);
  const score = new Map();
  for (const fn of f?.functions || []) {
    if (fn.tier === 'trivial' || (fn.end || fn.line) - fn.line < 3) continue;
    const n = hits.filter((h) => h >= fn.line && h <= (fn.end || fn.line)).length;
    if (n) score.set(fn, n);
  }
  return [...score].sort((a, b) => b[1] - a[1] || ((a[0].end - a[0].line) - (b[0].end - b[0].line))).slice(0, max).map(([fn]) => fn);
}
function checkAnswer(raw, id, f, fn, lines) {
  const { canon } = require('./concepts');
  const hit = parseConc(raw, { ...f, kb: { cand: [[id, 9]] } }, fn, lines).find((x) => canon(x.id) === canon(id));
  return hit ? { ok: true, line: hit.line } : { ok: false };
}
// A library the catalog does not know and whose own metadata is not installed: one sentence from
// its name and how this repository uses it (marked as the local model's reading).
const LIB_SYSTEM = `You tell a developer what a software library is for, in one plain sentence starting with a verb. Only what you know. If you do not know the library, reply with only: unknown.
Example: library "zod" (npm), used names z, object, string -> Validates data against schemas declared in code.`;
function libPrompt(l) {
  return { system: LIB_SYSTEM, user: `Library: "${l.name}" (${l.eco})${l.names.length ? `, used names ${l.names.slice(0, 8).join(', ')}` : ''}${l.files.length ? `, imported in ${l.files.slice(0, 3).join(', ')}` : ''}` };
}

// One plain sentence or two, checked: long answers keep their first sentences, empty or generic ones are dropped.
// Link answers often name the files anyway ("A uses B to..."); they are read next to the arrow, so "Uses it to".
// Whole sentences only: an answer cut by the token limit loses its unfinished last sentence, and a
// long answer keeps as many whole sentences as fit. Nothing ends mid word.
function whole(t, maxWords) {
  t = String(t || '').trim();
  if (!/[.!?)"']$/.test(t)) {
    const m = t.match(/^[\s\S]*[a-z0-9)'"][.!?](?=\s|$)/i);
    if (m) t = m[0];
    else { const c = t.match(/^[\s\S]*[,;:](?=\s)/); t = (c ? c[0].slice(0, -1) : t).trim() + '.'; }
  }
  if (t.split(/\s+/).length > maxWords) {
    let out = '';
    for (const x of t.split(/(?<=[a-z0-9)'"][.!?])\s+/)) { if ((out + ' ' + x).trim().split(/\s+/).length > maxWords) break; out = (out + ' ' + x).trim(); }
    if (out) t = out;
  }
  return t;
}
function tidy(text, maxSentences = 1) {
  let t = clean(text).replace(/\*\*|`/g, '').replace(/^#+\s*/, '')
    .replace(/^(?:the )?(?:first (?:file|part)|A|[\w./-]+\.\w+)(?:,[^,]*,)? (uses|relies on) (?:the )?(?:second (?:file|part)|B|[\w./-]+\.\w+)(?:,[^,]*,)? (to|for)\b/i, (m, v, p) => `${v[0].toUpperCase()}${v.slice(1).toLowerCase()} it ${p}`);
  const parts = t.split(/(?<=[a-z0-9)'"][.!?])\s+/);
  t = whole(parts.slice(0, maxSentences).join(' '), 70);
  const w = t.split(/\s+/);
  if (w.length < 5 || GENERIC.test(t)) return '';
  return t;
}

const hash = (...parts) => crypto.createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 16);
// The model reads code, not the author's notes: comments and blank lines are dropped, which also
// keeps prompts short on machines without a GPU.
function stripComments(lines, lang) {
  const hash = /^(py|pyi|rb|sh)$/.test(lang);
  const out = []; let inBlock = false;
  for (const l of lines) {
    let t = l;
    if (inBlock) { const e = t.indexOf('*/'); if (e < 0) continue; t = t.slice(e + 2); inBlock = false; }
    t = t.replace(/\/\*.*?\*\//g, '');
    const s = t.indexOf('/*'); if (s >= 0 && !/["'`]/.test(t.slice(0, s))) { t = t.slice(0, s); inBlock = true; }
    if (/^\s*(\/\/|--)/.test(t) || (hash && /^\s*#/.test(t)) || !t.trim()) continue;
    out.push(t.replace(/\s+$/, ''));
  }
  return out;
}
// Long string literals and very long lines (data, embedded text, minified bits) cost prompt tokens
// without helping anyone understand the logic: they are shortened, the code shape stays.
function compact(lines) {
  return lines.map((l) => {
    let t = l.replace(/(['"`])((?:\\.|(?!\1)[^\\]){60,}?)\1/g, (m, q, body) => `${q}${body.slice(0, 40)}...${q}`);
    if (t.length > 150) t = t.slice(0, 147) + '...';
    return t;
  });
}
function excerpt(lines, start, end, lang, maxLines) {
  const body = compact(stripComments(lines.slice(start - 1, end), lang));
  if (body.length <= maxLines) return body.join('\n');
  const head = Math.round(maxLines * 0.7), tail = maxLines - head;
  return [...body.slice(0, head), `  ... ${body.length - maxLines} lines omitted ...`, ...body.slice(-tail)].join('\n');
}

// Prompts for links, module links and areas, from what is already on the graph. Each returns null
// when the thing does not exist (a stale id from the UI).
const fileNote = (f) => firstSentence(f?.llm || f?.header || f?.summary || '', 30);
function linkPrompt(graph, key) {
  const i = key.indexOf('>'), a = key.slice(0, i), b = key.slice(i + 1);
  const A = graph.files[a], B = graph.files[b];
  if (!A || !B || a === b) return null;
  const e = (graph.edges || []).find((x) => x.from === a && x.to === b);
  const sites = (graph.fnEdges || []).filter((x) => x.from.startsWith(a + '#') && x.to.startsWith(b + '#'));
  if (!e && !sites.length) return null;
  // What A takes from B (functions it calls first, then other imported names) and where in A.
  const fnOf = (n) => B.functions.find((x) => x.name === n);
  const taken = [...new Set([...sites.map((s) => s.to.split('#')[1]), ...(e?.uses || []).map((u) => u.to), ...(e?.names || [])])].filter((n) => n && n !== '*' && n !== 'default').slice(0, 5);
  const where = [...new Set([...sites.map((s) => s.from.split('#')[1]), ...(e?.uses || []).map((u) => u.from)])].filter(Boolean).slice(0, 4);
  const A1 = path.basename(a), B1 = path.basename(b);
  const user = `A: ${A1}, ${fileNote(A)}\nB: ${B1}, ${fileNote(B)}\n${taken.length ? `A takes from B:\n${taken.map((n) => { const fn = fnOf(n); const s = fn ? firstSentence(fn.llm || fn.summary || '', 16) : ''; return `- ${n}${s ? `: ${s}` : ''}`; }).join('\n')}\n` : ''}${where.length ? `Used inside A by: ${where.join(', ')}\n` : ''}${e?.typeOnly ? 'Only types are imported.\n' : ''}`;
  return { system: LINK_SYSTEM, user };
}
// One call site: why the caller calls the callee there. key is "callerId>calleeId" (ids are path#name).
const splitCall = (key) => { const m = String(key).match(/^(.+?#[^>]+)>(.+#.+)$/); return m ? [m[1], m[2]] : [null, null]; };
function callPrompt(graph, key, lines) {
  const [a, b] = splitCall(key);
  if (!a || !b || a === b) return null;
  const fnOf = (id) => { const i = id.indexOf('#'); return graph.files[id.slice(0, i)]?.functions.find((x) => x.name === id.slice(i + 1)); };
  const A = fnOf(a), B = fnOf(b);
  if (!A || !B || !(A.out || []).includes(b)) return null;
  const short = B.name.split('.').pop();
  const body = (lines || []).slice(A.line - 1, A.end || A.line);
  const at = body.map((l, i) => (new RegExp(`\\b${short.replace(/[$]/g, '\\$')}\\s*\\(`).test(l) ? i : -1)).filter((i) => i >= 0).slice(0, 2);
  const sites = at.map((i) => body.slice(Math.max(0, i - 1), i + 2).map((l) => l.trim()).filter(Boolean).join('\n')).join('\n...\n');
  const use = (A.outUse || {})[b];
  const user = `Caller: ${A.name}, ${firstSentence(A.llm || A.summary || '', 22)}\nCallee: ${B.name}(${B.params || ''}), ${firstSentence(B.llm || B.summary || '', 22)}\n${use?.length ? `The caller ${use.join(', ')} the result.\n` : ''}${sites ? `Where:\n${compact(sites.split('\n')).join('\n')}\n` : ''}`;
  return { system: CALL_SYSTEM, user };
}
const modNote = (m) => firstSentence(m?.llm || m?.summary || '', 30);
function mlinkPrompt(graph, key) {
  const [x, y] = key.split('>');
  const A = graph.modules?.find((m) => String(m.id) === x), B = graph.modules?.find((m) => String(m.id) === y);
  if (!A || !B || A === B) return null;
  const inB = new Set(B.files);
  const links = (graph.edges || []).filter((e) => A.files.includes(e.from) && inB.has(e.to)).slice(0, 5)
    .map((e) => `- ${path.basename(e.from)} uses ${path.basename(e.to)}${e.names?.length && e.names[0] !== '*' ? ` (${e.names.slice(0, 4).join(', ')})` : ''}`);
  const user = `First part: ${A.name}\nIt does: ${modNote(A)}\nSecond part: ${B.name}\nIt does: ${modNote(B)}\n${links.length ? `File links:\n${links.join('\n')}\n` : ''}`;
  return { system: MLINK_SYSTEM, user };
}
function areaPrompt(graph, area) {
  const mods = (area.modules || []).map((id) => graph.modules?.find((m) => m.id === id || String(m.id) === String(id))).filter(Boolean);
  if (!mods.length) return null;
  const nameOf = (id) => graph.areas.find((a) => String(a.id) === String(id))?.name;
  const deps = (area.deps || []).map((d) => nameOf(d.to)).filter(Boolean).slice(0, 5);
  const user = `Section: ${area.name || area.dir || area.id}${area.dir ? ` (${area.dir})` : ''}\nParts:\n${mods.slice(0, 12).map((m) => `- ${m.name}: ${modNote(m)}`).join('\n')}\n${deps.length ? `Relies on sections: ${deps.join(', ')}\n` : ''}`;
  return { system: AREA_SYSTEM, user };
}

const NL = String.fromCharCode(10);
function ideaPrompt(graph, idea) {
  const lines = (idea.study || idea.functions).slice(0, 12).map((id) => {
    const p = id.slice(0, id.indexOf('#')), fn = graph.files[p]?.functions.find((x) => x.name === id.slice(id.indexOf('#') + 1));
    return fn ? `- ${fn.name} (${path.basename(p)}): ${fn.llm || fn.summary || 'no summary'}`.slice(0, 200) : null;
  }).filter(Boolean);
  if (!lines.length) return null;
  return { system: IDEA_SYSTEM, user: `Shared words: ${(idea.words || []).join(', ')}${NL}Functions:${NL}${lines.join(NL)}${NL}` };
}
// Two lines: name, then the sentence. Anything else is dropped.
function parseIdea(text) {
  // JSON first ({name, what}); two plain lines still accepted.
  try {
    const o = JSON.parse(String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[^{]*/, '').replace(/[^}]*$/, ''));
    const name = String(o.name || '').toLowerCase().replace(/[_]/g, ' ').replace(/[^a-z0-9 -]/g, '').trim(), what = tidy(String(o.what || ''), 1);
    if (name && name.split(' ').length <= 5 && what) return { name, what };
  } catch {}
  const parts = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').split(/\r?\n/).map((x) => x.replace(/^[\s"'`*#\-\d.)]+|["'`*\s]+$/g, '').trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts[0].toLowerCase().replace(/^(name|idea)\s*:\s*/, '').replace(/[^a-z0-9 -]/g, '').trim();
  const what = tidy(parts.slice(1).join(' '), 1);
  return name && name.split(' ').length <= 5 && what ? { name, what } : null;
}

// The local pass is a queue: what the learner looks at goes first (focus), then everything else in
// callee-first order, on its own, on a GPU or a CPU (CODEARCH_LOCAL_BACKGROUND=off reads only what is
// opened). Hard functions get a draft after the middle band, one liners come last.
function startJob({ root, graph, cacheDir, target, onUpdate = () => {}, onProgress = () => {}, signal, concurrency = null, background = null, cloudIds = null }) {
  // Answers are kept in <repo>/.codearch/summaries.json[.gz] (src/sums.js); `cache[key]` reads and writes them.
  const sums = require('./sums');
  const cache = sums.localCache(cacheDir);
  let dirty = 0;
  const save = () => { if (!dirty) return; sums.save(cacheDir); dirty = 0; }; // the store writes debounced and atomic, never per item
  const ask = async (key, system, user, maxTokens, json = null, think = false, ctx = 0, alt = null, model = null) => {
    if (cache[key]) return cache[key];
    if (alt && cache[alt]) { cache[key] = cache[alt]; dirty++; return cache[key]; } // older key: moved to the content key
    const t = await chat(target, system, user, { maxTokens, signal, json, think, ctx, model });
    if (t) { cache[key] = t; if (++dirty >= 10) save(); }
    return t;
  };

  // Counts of what the cascade did: second votes, retries, what was left to the cloud.
  const stats = target.stats = { votes: 0, confirmed: 0, overruled: 0, retried: 0, rescued: 0, needsCloud: 0, deepenSkipped: 0, batches: 0, batched: 0, batchMissed: 0 };
  const fns = new Map();
  for (const f of Object.values(graph.files)) for (const fn of f.functions) fns.set(`${f.path}#${fn.name}`, { f, fn });
  const adj = new Map([...fns.keys()].map((id) => [id, new Set()]));
  const callersOf = new Map();
  for (const e of graph.fnEdges) if (adj.has(e.from) && fns.has(e.to)) { adj.get(e.from).add(e.to); if (!callersOf.has(e.to)) callersOf.set(e.to, []); callersOf.get(e.to).push(e.from); }
  const order = tarjan([...fns.keys()], adj).flat();
  const calleeFirst = order.filter((id) => fns.get(id).fn.tier !== 'trivial');
  // Middle band first (only the local model judges those), hard floor after. The one liners are read
  // last, after the notes and concepts, so every function gets read, the ones that matter soonest.
  const sweep = [...calleeFirst.filter((id) => !fns.get(id).fn.tierFloor), ...calleeFirst.filter((id) => fns.get(id).fn.tierFloor)];
  const tail = order.filter((id) => fns.get(id).fn.tier === 'trivial');
  // The background read covers the functions most of the code leans on (callers, importing files, rule floored
  // as hard); the rest are read when someone opens them. CODEARCH_LOCAL_SWEEP=all reads every function.
  const everything = process.env.CODEARCH_LOCAL_SWEEP === 'all';
  const planned = new Set();
  {
    const all = [...sweep, ...tail], cap = Math.min(250, Math.max(40, Math.round(all.length * 0.35)));
    const weight = (id) => { const { f, fn } = fns.get(id); return (callersOf.get(id)?.length || 0) * 2 + (f.dependents?.length || 0) + (fn.tierFloor ? 3 : 0) + Math.min(fn.complexity || 1, 15) / 5 + (fn.tier === 'trivial' ? -2 : 0); };
    const top = everything || all.length <= 60 ? all : [...all].sort((a, b) => weight(b) - weight(a)).slice(0, cap);
    for (const id of top) planned.add(id);
  }
  const sweepP = sweep.filter((id) => planned.has(id)), tailP = tail.filter((id) => planned.has(id));
  let total = sweepP.length + tailP.length;
  stats.planned = total; stats.functions = sweep.length + tail.length;
  const state = new Map(); // id -> 'busy' | 'done' | 'failed' (the model never answered; nothing saved)
  const retries = new Map(), deferred = []; // functions whose call failed: asked again later, with backoff
  let done = 0;
  const tick = () => onProgress(done, total);

  // Source is read when a prompt needs it and kept in a small LRU (200 files or about 8 MB), not the
  // whole repository for the whole run.
  const sources = new Map(); let srcBytes = 0;
  const LRU_FILES = Number(process.env.CODEARCH_LOCAL_LRU_FILES) || 200, LRU_BYTES = (Number(process.env.CODEARCH_LOCAL_LRU_MB) || 8) * 2 ** 20;
  const linesOf = (p) => {
    let v = sources.get(p);
    if (v) { sources.delete(p); sources.set(p, v); return v.lines; }
    let text = ''; try { text = fs.readFileSync(path.join(root, p), 'utf8'); } catch {}
    v = { lines: text.split('\n'), bytes: text.length * 2 + 64 };
    sources.set(p, v); srcBytes += v.bytes;
    while (sources.size > 1 && (sources.size > LRU_FILES || srcBytes > LRU_BYTES)) { const [k, o] = sources.entries().next().value; sources.delete(k); srcBytes -= o.bytes; }
    return v.lines;
  };
  target.srcCache = () => ({ files: sources.size, bytes: srcBytes });
  const fileLang = (p) => path.extname(p).slice(1);
  let fast = false, maxLines = 45, failures = 0;
  // Five failed calls in a row stop the pass only when the server itself is gone, not for one bad function.
  const alive = async () => { try { return (await fetch(target.url + (target.kind === 'ollama' ? '/api/version' : '/v1/models'), { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; } };

  const summarizeFn = async (id) => {
    if (state.has(id) || signal?.aborted) return;
    const { f, fn } = fns.get(id);
    state.set(id, 'busy');
    // Already read by the cloud model (this session or a saved one): its line stays, nothing to ask.
    if (fn.llmBy === 'cloud') { state.set(id, 'done'); done++; tick(); onUpdate('fn', id, { read: fn.read || 'cloud' }); await fileIfReady(f); return; }
    const lang = fileLang(f.path), lines = linesOf(f.path), callers = callersOf.get(id) || [];
    const first = fnPrompt({ id, f, fn, fns, callers, lines, maxLines, lang });
    const easyBand = smallFn(fn), m = easyBand ? (target.easyModel || target.model) : target.model; // the model of this band
    // Content key: the code and the NAMES of what it calls. A changed neighbour summary or a tier flip
    // does not ask again; the old key (whole prompt) is read once as a fallback.
    const body = compact(stripComments(lines.slice(fn.line - 1, fn.end || fn.line), lang)).map((l) => l.trim()).join('\n');
    const names = [...new Set(first.callees.map((c) => c.split('#')[1]))].sort().join(',');
    const tryAsk = async (p, tag, system, think = false, ctx = 0, legacy = null, model = m) => {
      const raw = await ask(hash(tag, model, body, names), system, p.user, 160, FN_SCHEMA, think, ctx, legacy, model);
      const a = parseAnswer(raw, fn.name);
      return a && !invented(a.purpose, p.code, p.callees).length ? { a, bad: null } : { a: null, bad: a ? 'invented' : 'unreadable' };
    };
    let ans = null, bad = null, p = first, threw = 0, answered = false;
    try { const r = await tryAsk(first, 'fn5', FN_SYSTEM, false, 0, hash('fn4', m, first.user)); ans = r.a; bad = r.bad; answered = true; failures = 0; }
    catch (e) { if (signal?.aborted) return; threw++; if (++failures >= 5) { if (!(await alive())) throw e; failures = 0; } } // one bad answer should not stop the pass
    if (signal?.aborted) return;
    // Nothing usable (unreadable, made up names, or the call failed): one more try with reasoning when
    // the model can, over more of the code. Not a loop: after that the function is left for the cloud.
    if (!ans && fn.tier !== 'trivial') {
      stats.retried++;
      p = fnPrompt({ id, f, fn, fns, callers, lines, maxLines: Math.max(maxLines * 2, 120), lang });
      try { const r = await tryAsk(p, 'fn5t', FN_SYSTEM, await canThink(target), 0, null, target.model); ans = r.a; bad = r.bad; answered = true; if (ans) { stats.rescued++; failures = 0; } }
      catch (e) { if (signal?.aborted) return; threw++; if (++failures >= 5) { if (!(await alive())) throw e; failures = 0; } }
      if (signal?.aborted) return;
    }
    // The model never answered (timeout, server busy or reloading): nothing is marked or saved. The
    // function goes back in the queue for later (30 s, 60 s, 120 s), then is left unread.
    if (!ans && threw && !answered) {
      const n = (retries.get(id) || 0) + 1; retries.set(id, n);
      if (n <= 3) { state.delete(id); deferred.push({ id, at: Date.now() + (Number(process.env.CODEARCH_LOCAL_RETRY_MS) || 30000) * 2 ** (n - 1) }); stats.deferred = (stats.deferred || 0) + 1; return; }
      state.set(id, 'failed'); done++; tick(); await fileIfReady(f); return;
    }
    if (!ans && fn.tier !== 'trivial') {
      if (!fn.needsCloud && fn.llmBy !== 'cloud') { fn.needsCloud = true; stats.needsCloud++; }
      if (bad === 'invented') { fn.tier = 'hard'; fn.tierBy = 'check'; fn.tierWhy = ['the local summary named things not in the code']; } // made something up: static facts stay, the stronger model reads it
    }
    if (ans && fn.llmBy !== 'cloud') {
      if (isMiddle(fn) && !NO_TIER.test(m)) {
        // A "hard" vote must survive a second, stricter ask (never for trivial or rule floored functions).
        let second;
        if (ans.difficulty === 'hard' && canBeHard(fn)) {
          stats.votes++;
          try { const r = await tryAsk(p, 'fn5s', FN_SYSTEM_STRICT, false, 0, null, target.vote || target.model); second = r.a ? r.a.difficulty : 'easy'; } // an unreadable second answer is not agreement
          catch (e) { if (signal?.aborted) return; second = 'easy'; }
        }
        const verdict = settleVotes(fn, ans.difficulty, second);
        if (verdict) stats[verdict]++;
      }
      fn.llm = ans.purpose;
    }
    // Read, whatever came of it: the app counts what is left from this mark.
    if (!fn.read) fn.read = 'local';
    for (const x of f.functions) if (x.name === fn.name && !x.read) x.read = fn.read; // overloads share one id
    onUpdate('fn', id, { text: fn.llmBy === 'cloud' ? null : fn.llm || null, tier: fn.tier, tierBy: fn.tierBy, tierWhy: fn.tierWhy, read: fn.read });
    state.set(id, 'done'); done++; tick();
    await fileIfReady(f);
  };
  // Second pass on one hard function: a better purpose (kept only when it passes the same checks) and
  // how it works. A cloud answer that lands meanwhile is never replaced.
  const deepen = async (id) => {
    const { f, fn } = fns.get(id);
    if (fn.llmBy === 'cloud' || fn.howLocal) return;
    const p = howPrompt({ id, f, fn, fns, callers: callersOf.get(id) || [], lines: linesOf(f.path), maxLines: fast ? 120 : 70, lang: fileLang(f.path) });
    // Few functions and the hardest ones: a model that can reason does so first. An answer lost to the
    // reasoning (ran out of room, no JSON) is asked again without it.
    const think = await canThink(target);
    const parse = (raw) => { try { return JSON.parse(raw); } catch { const m = String(raw || '').match(/\{[\s\S]*\}/); if (m) try { return JSON.parse(m[0]); } catch {} } return null; };
    let o = null;
    try { o = parse(await ask(hash(think ? 'how2t' : 'how1', target.model, p.user), p.system, p.user, 200, HOW_SCHEMA, think)); } catch (e) { if (signal?.aborted) return; }
    if (!o?.purpose && think && !signal?.aborted) { try { o = parse(await ask(hash('how1', target.model, p.user), p.system, p.user, 200, HOW_SCHEMA, false)); } catch { return; } }
    if (!o || fn.llmBy === 'cloud') return;
    const purpose = parseAnswer(JSON.stringify({ purpose: o.purpose, difficulty: 'hard' }), fn.name)?.purpose;
    const how = tidy(String(o.how || '').replace(/`/g, ''), 3);
    const good = (t) => t && !invented(t, p.code, p.callees).length;
    const upd = {};
    if (good(purpose)) { fn.llm = purpose; upd.text = purpose; }
    if (good(how) && how.split(/\s+/).length >= 8) { fn.howLocal = how; upd.howLocal = how; }
    if (Object.keys(upd).length) onUpdate('fn', id, upd);
  };

  // A file is summarized once its functions are; a module once its files are.
  const fileDone = new Set();
  const fileIfReady = async (f) => {
    if (fileDone.has(f.path) || !f.functions.every((x) => x.tier === 'trivial' || !planned.has(`${f.path}#${x.name}`) || /^(done|failed)$/.test(state.get(`${f.path}#${x.name}`) || ''))) return;
    fileDone.add(f.path);
    const items = f.functions.filter((fn) => fn.llm || fn.summary).slice(0, 25).map((fn) => `- ${fn.name}: ${firstSentence(fn.llm || fn.summary, 22)}`);
    const st = Object.entries(f.state).filter(([, v]) => !v.cls && v.mutable).map(([k]) => k);
    const list = (xs) => (xs.length ? xs.slice(0, 8).join(', ') + (xs.length > 8 ? ` and ${xs.length - 8} more` : '') : 'nothing in the repo');
    const about = firstSentence(f.header || '', 25);
    const user = `File: ${f.path}\n${about ? `Author's note: ${about}\n` : ''}Role: ${f.role}, layer ${f.layer} (0 = foundation)\nUses: ${list(f.deps)}\nUsed by: ${list(f.dependents)}\n${st.length ? `Shared state: ${st.join(', ')}\n` : ''}Functions:\n${items.join('\n') || '(none)'}`;
    // A failed call (timeout, reload) does not stop the job: the file is tried again at the end of the pass.
    let text = '';
    try { text = tidy(await ask(hash('file3', target.model, user), FILE_SYSTEM, user, 180), 2); }
    catch (e) { if (signal?.aborted) return; fileDone.delete(f.path); return; }
    if (text) { f.llm = text; onUpdate('file', f.path, text); }
    const m = graph.modules?.[f.module];
    if (m && m.files.every((p) => fileDone.has(p))) {
      const mu = `Part: ${m.name}${m.dir ? ` (${m.dir})` : ''}\nFiles:\n${m.files.slice(0, 20).map((p) => `- ${p}: ${firstSentence(graph.files[p].llm || graph.files[p].summary, 25)}`).join('\n')}`;
      let mt = '';
      try { mt = tidy(await ask(hash('mod3', target.model, mu), MODULE_SYSTEM, mu, 140)); } catch (e) { if (signal?.aborted) return; }
      if (mt) { m.llm = mt; onUpdate('mod', String(m.id), mt); }
    }
  };

  // Links, module links and areas: one sentence each from the summaries already on the graph.
  const notes = new Set(); // 'link:a>b' | 'mlink:3>5' | 'area:2' already explained or tried
  const explain = async (nid) => {
    if (notes.has(nid) || signal?.aborted) return;
    notes.add(nid);
    const c = nid.indexOf(':'), kind = nid.slice(0, c), key = nid.slice(c + 1);
    if (kind === 'conc') {
      const f = graph.files[key];
      if (!f || f.llmConcepts) return; // done, or restored from an earlier session
      const { addFound } = require('./concepts');
      const lines = linesOf(key), items = [];
      for (const fn of concTargets(f, fast ? 4 : 2)) {
        if (signal?.aborted) return;
        const pr = concPrompt(f, fn, lines, fast ? 70 : 45);
        let raw;
        try { raw = await ask(hash('conc2', target.model, pr.user), pr.system, pr.user, 70, pr.schema); }
        catch (e) { notes.delete(nid); return; }
        for (const x of parseConc(raw, f, fn, lines)) if (!items.some((y) => y.id === x.id)) items.push(x);
      }
      f.llmConcepts = items;
      onUpdate('conc', key, { items, entries: addFound(graph, key, items, 'local') });
      return;
    }
    if (kind === 'check') {
      const pe = (graph.possible || []).find((x) => x.id === key);
      if (!pe || pe.checked) return;
      const { addFound } = require('./concepts');
      for (const file of pe.files.slice(0, 3)) for (const fn of checkTargets(graph.files[file], key, linesOf(file))) {
        if (signal?.aborted) return;
        const lines = linesOf(file), f = graph.files[file];
        const pr = concPrompt(f, fn, lines, fast ? 70 : 45);
        let raw;
        try { raw = await ask(hash('conc2', target.model, pr.user), pr.system, pr.user, 70, pr.schema); }
        catch (e) { notes.delete(nid); return; }
        const r = checkAnswer(raw, key, f, fn, lines);
        if (r.ok) {
          pe.checked = { ok: true, file, line: r.line };
          const items = [{ id: key, line: r.line, why: 'the local model checked the lines the catalog pointed at' }];
          const f = graph.files[file]; if (f) f.llmConcepts = [...(f.llmConcepts || []), ...items];
          onUpdate('check', key, { ok: true, file, line: r.line, entries: addFound(graph, file, items, 'local') });
          return;
        }
      }
      pe.checked = { ok: false };
      onUpdate('check', key, { ok: false });
      return;
    }
    if (kind === 'lib') {
      const l = (graph.deps?.libs || []).find((x) => x.id === key);
      if (!l || l.what || l.llm) return;
      const p = libPrompt(l);
      let text = '';
      try { text = tidy(await ask(hash('lib1', target.model, p.user), p.system, p.user, 60), 1); }
      catch (e) { if (signal?.aborted) return; notes.delete(nid); return; }
      if (!text || /^unknown\b|i (do not|don't) know/i.test(text)) { l.llm = null; onUpdate('lib', key, null); return; }
      l.llm = text;
      onUpdate('lib', key, text);
      return;
    }
    if (kind === 'call') {
      if (graph.callNotes?.[key]) { onUpdate('call', key, graph.callNotes[key]); return; }
      const [a] = splitCall(key);
      const p = a && callPrompt(graph, key, linesOf(a.slice(0, a.indexOf('#'))));
      if (!p) return;
      let text = '';
      try { text = tidy(await ask(hash('call1', target.model, p.user), p.system, p.user, 90), 1); }
      catch (e) { if (signal?.aborted) return; notes.delete(nid); return; }
      if (!text) return;
      (graph.callNotes ||= {})[key] = text;
      onUpdate('call', key, text);
      return;
    }
    if (kind === 'idea') {
      const idea = (graph.ideas || []).find((x) => x.id === key);
      if (!idea) return;
      const had = graph.ideaNotes?.[key];
      if (had) { onUpdate('idea', key, had); return; }
      const p = ideaPrompt(graph, idea);
      if (!p) return;
      let r = null;
      try { r = parseIdea(await ask(hash('idea2', target.model, p.user), p.system, p.user, 160, IDEA_SCHEMA)); }
      catch (e) { if (signal?.aborted) return; notes.delete(nid); return; }
      if (!r) return;
      (graph.ideaNotes ||= {})[key] = r;
      onUpdate('idea', key, r);
      return;
    }
    const area = kind === 'area' ? (graph.areas || []).find((a) => String(a.id) === key) : null;
    // Already on the graph (restored from an earlier session): send it again, no model call.
    const had = kind === 'link' ? graph.linkNotes?.[key] : kind === 'mlink' ? graph.moduleLinkNotes?.[key] : area?.llm;
    if (had) { onUpdate(kind, key, had); return; }
    const p = kind === 'link' ? linkPrompt(graph, key) : kind === 'mlink' ? mlinkPrompt(graph, key) : area ? areaPrompt(graph, area) : null;
    if (!p) return;
    let text = '';
    try { text = tidy(await ask(hash(kind + '2', target.model, p.user), p.system, p.user, kind === 'area' ? 160 : 120), kind === 'area' ? 2 : 1); }
    catch (e) { if (signal?.aborted) return; notes.delete(nid); return; }
    if (!text) return;
    if (kind === 'link') (graph.linkNotes ||= {})[key] = text;
    else if (kind === 'mlink') (graph.moduleLinkNotes ||= {})[key] = text;
    else area.llm = text;
    onUpdate(kind, key, text);
  };
  const isNote = (id) => /^(link|mlink|area|conc|check|lib|call|idea):./.test(id);

  // Focus: the asked function, after up to three of its own unread callees (it reads better then).
  // Ids prefixed link:, mlink: or area: ask for that explanation.
  const urgent = [];
  let wake = null, finished = false, late = null;
  const focus = (ids) => {
    const add = [];
    for (const id of ids) {
      if (isNote(id)) { if (!notes.has(id)) add.push(id); continue; }
      if (!fns.has(id) || state.has(id)) continue;
      for (const c of [...new Set(fns.get(id).fn.out)].filter((c) => fns.has(c) && !state.has(c) && fns.get(c).fn.tier !== 'trivial').slice(0, 3)) add.push(c);
      add.push(id);
    }
    urgent.unshift(...add.filter((id, i) => add.indexOf(id) === i));
    if (wake) { const w = wake; wake = null; w(); }
    // The pass already ended (everything swept): serve what is asked one at a time.
    if (finished && !late && !signal?.aborted) late = (async () => { try { let id; while (!signal?.aborted && (await ease(), id = pick())) await run(id); } catch {} finally { late = null; save(); } })();
  };
  // What the model is reading right now, and what waits (shown live in the app).
  target.now = new Set();
  const run = async (id) => { target.now.add(id); target.queued = urgent.length; try { return await (isNote(id) ? explain(id) : summarizeFn(id)); } finally { target.now.delete(id); } };
  let next = 0, fromSweep = false;
  const pick = () => {
    fromSweep = false;
    while (urgent.length) { const id = urgent.shift(); if (isNote(id) ? !notes.has(id) : !state.has(id)) return id; }
    for (let i = 0, now = Date.now(); i < deferred.length; i++) if (deferred[i].at <= now) { const { id } = deferred.splice(i, 1)[0]; if (!state.has(id)) return id; i--; }
    if (finished) return null;
    if (!background) return null;
    while (next < sweepP.length) { const id = sweepP[next++]; if (!state.has(id)) { fromSweep = true; return id; } }
    return null;
  };

  // Batching: before reading a small function from the background queue, the next small ones are read in
  // the same prompt and their answers parked in the cache under each function's own key. The normal path
  // then finds them there (and goes on to its checks and second votes); whatever the batch got wrong or
  // left out is simply not in the cache, so it is asked on its own.
  const prefetched = new Set();
  const keyOf = (id, model) => {
    const { f, fn } = fns.get(id), lang = fileLang(f.path), lines = linesOf(f.path);
    const p = fnPrompt({ id, f, fn, fns, callers: callersOf.get(id) || [], lines, maxLines: 24, lang });
    const body = compact(stripComments(lines.slice(fn.line - 1, fn.end || fn.line), lang)).map((l) => l.trim()).join('\n');
    return { p, key: hash('fn5', model, body, [...new Set(p.callees.map((c) => c.split('#')[1]))].sort().join(',')) };
  };
  const prefetch = async (list, from, id0) => {
    if (!batching() || signal?.aborted) return;
    const model = target.easyModel || target.model;
    const group = [];
    const take = (id) => {
      if (prefetched.has(id) || state.has(id) || !fns.has(id) || !smallFn(fns.get(id).fn) || fns.get(id).fn.llmBy === 'cloud') return false;
      const o = new Set(fns.get(id).fn.out);
      // Its callees are read first (their lines go into its prompt): not worth batching ahead of them.
      if (id !== id0 && [...o].some((c) => c !== id && fns.has(c) && planned.has(c) && fns.get(c).fn.tier !== 'trivial' && state.get(c) !== 'done')) return false;
      if (group.some((g) => o.has(g) || fns.get(g).fn.out.includes(id))) return false; // a caller and its callee: the callee goes first, alone
      group.push(id); return true;
    };
    if (id0 != null && !take(id0)) return;
    for (let i = from; i < list.length && i < from + 60 && group.length < BATCH_MAX; i++) take(list[i]);
    if (group.length < BATCH_MIN) return;
    const items = [];
    for (const id of group) { prefetched.add(id); const k = keyOf(id, model); if (!cache[k.key]) items.push({ id, ...k }); }
    if (items.length < BATCH_MIN) return;
    const user = items.map((x, i) => `### ${i + 1}
${x.p.user}`).join('\n\n');
    let raw;
    try { raw = await chat(target, BATCH_SYSTEM, user, { maxTokens: 75 * items.length + 40, signal, json: BATCH_SCHEMA, model, items: items.length }); }
    catch { return; }
    let arr = null;
    try { const o = JSON.parse(raw); arr = Array.isArray(o) ? o : o.items; } catch { const m = String(raw).match(/\[\s\S]*\]/); if (m) try { arr = JSON.parse(m[0]); } catch {} }
    stats.batches++;
    for (const [i, x] of items.entries()) {
      const it = Array.isArray(arr) ? arr.find((r) => String(r?.id).replace(/\D/g, '') === String(i + 1)) : null;
      const a = it && parseAnswer(JSON.stringify({ purpose: it.purpose, difficulty: it.difficulty }), fns.get(x.id).fn.name);
      if (a && !invented(a.purpose, x.p.code, x.p.callees).length) { cache[x.key] = JSON.stringify({ purpose: a.purpose, difficulty: a.difficulty }); dirty++; stats.batched++; }
      else stats.batchMissed++;
    }
    if (dirty >= 10) save();
  };

  // Background work waits while the machine is short of memory or busy (src/memory.js: absolute
  // thresholds held for a while, the model unloaded during a long pause, a smaller model first on a CPU).
  // Asked-for work waits only when memory is critically low.
  const ol = target.kind === 'ollama' ? require('./ollama') : target.engine ? require('./engine').adapter : null;
  const gov = target.gov = new Governor({ target, ollama: ol, small: LIGHT });
  const wakeUp = () => { if (wake) { const w = wake; wake = null; w(); } };
  const ease = async () => {
    let why;
    // Quiet pace: the background read also waits while nobody has the app open (target.away, set by the server).
    while (!signal?.aborted && (why = (await gov.check({ urgent: urgent.length > 0, device: target.device })) || (!urgent.length && pace() === 'quiet' && target.away?.() ? 'away' : null))) {
      target.paused = why; target.mem = gov.view();
      await new Promise((r) => { const t = setTimeout(r, 5000); wake = () => { clearTimeout(t); r(); }; signal?.addEventListener('abort', r, { once: true }); });
    }
    target.paused = null; target.mem = gov.view();
  };
  const done$ = (async () => {
    // One context size for the whole job, from the largest prompt it will send (see runnerOptions).
    if (!target.ctx && target.kind === 'ollama') target.ctx = jobCtx([...planned].map((id) => fns.get(id).fn), await canThink(target));
    if (ol) await ol.use(target.url, target.model);
    // Load the model once, see where it landed, and use the lighter model on a CPU if it is installed.
    // The first load can be slow (a cold disk, a busy machine): one more try before giving up.
    try { await chat(target, 'Reply with OK.', 'OK', { maxTokens: 2, signal }); }
    catch (e) { if (signal?.aborted) throw e; try { await chat(target, 'Reply with OK.', 'OK', { maxTokens: 2, signal }); } catch (e2) { if (/timeout|aborted/i.test(String(e2.message))) throw new Error(`${target.model} took too long to load. Try again once it has started`); throw e2; } }
    target.device = await placement(target);
    // The hardware ladder: which installed model reads which band (see ladder above).
    {
      const lad = ladder(target, target.device, !!config().model), prev = target.model, prevDevice = target.device;
      if (lad.mid !== prev) {
        target.model = lad.mid;
        if (ol) await ol.use(target.url, lad.mid);
        try { await chat(target, 'Reply with OK.', 'OK', { maxTokens: 2, signal }); target.device = await placement(target); } catch (e) { if (signal?.aborted) throw e; target.model = prev; target.device = prevDevice; }
        if (target.model !== prev && prevDevice === 'GPU' && target.device !== 'GPU') { target.model = prev; target.device = prevDevice; } // the bigger model does not fit the GPU: keep the smaller one
      }
      target.easyModel = target.model === lad.mid ? lad.easy : target.model; target.vote = target.model;
      if (ol && target.easyModel !== target.model) await ol.use(target.url, target.easyModel);
    }
    fast = target.device === 'GPU' || (target.device == null && target.kind !== 'ollama');
    maxLines = fast ? 90 : 30;
    if (concurrency == null) concurrency = fast && pace() === 'fast' ? 2 : 1; // two at once only on a GPU, and only when asked for speed
    if (background == null) { const env = process.env.CODEARCH_LOCAL_BACKGROUND; background = env !== 'off'; } // reads the whole repository on its own, one request at a time on a CPU
    target.background = background;
    tick();
    const worker = async () => {
      while (!signal?.aborted) {
        if (target.hold) await target.hold; // waiting for the person to choose what to do about a busy GPU
        await ease();
        const id = pick();
        if (id) { if (fromSweep) await prefetch(sweepP, next, id); await run(id); continue; }
        if (background && next >= sweepP.length && !deferred.length) return; // swept everything
        // Wait for an asked-for item, or until the next failed function is due again.
        const due = deferred.length ? Math.max(500, Math.min(...deferred.map((d) => d.at)) - Date.now()) : 0;
        await new Promise((r) => { const t = due ? setTimeout(r, due) : null; wake = () => { if (t) clearTimeout(t); r(); }; signal?.addEventListener('abort', r, { once: true }); });
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    if (background && !signal?.aborted) {
      // Files made only of trivial functions (or none) never trigger above: close them out.
      for (const f of Object.values(graph.files)) { if (signal?.aborted) break; await fileIfReady(f); }
      // Then how the parts depend on each other, and what each outer section does.
      for (const m of graph.modules || []) for (const d of m.deps || []) { if (signal?.aborted) break; await ease(); await explain(`mlink:${m.id}>${d.to}`); }
      // The ideas the code is made of: their names and one line each show on the Ideas tab.
      for (const x of graph.ideas || []) { if (signal?.aborted) break; await ease(); await explain(`idea:${x.id}`); }
      // Every file link, the ones most of the code goes through first: the map explains each arrow.
      for (const e of (graph.edges || []).filter((x) => !x.typeOnly && x.from !== x.to).sort((x, y) => (graph.files[y.to]?.dependents?.length || 0) - (graph.files[x.to]?.dependents?.length || 0))) {
        if (signal?.aborted) break;
        let u; while (!signal?.aborted && (u = pick())) await run(u);
        await ease();
        await explain(`link:${e.from}>${e.to}`);
      }
      for (const a of graph.areas || []) { if (signal?.aborted) break; await ease(); await explain(`area:${a.id}`); }
      // Which catalog ideas each file really uses, most depended on files first.
      for (const f of Object.values(graph.files).filter((x) => concTargets(x).length).sort((a, b) => (b.dependents?.length || 0) - (a.dependents?.length || 0))) { if (signal?.aborted) break; await ease(); await explain(`conc:${f.path}`); }
      // Ideas the catalog's words suggest: checked against those lines. Then libraries nothing describes.
      for (const p of (graph.possible || []).slice(0, 10)) { if (signal?.aborted) break; await ease(); await explain(`check:${p.id}`); }
      for (const l of (graph.deps?.libs || []).filter((x) => !x.std && !x.what && x.fileCount).slice(0, 25)) { if (signal?.aborted) break; await ease(); await explain(`lib:${l.id}`); }
      // The one liners, with anything asked meanwhile served first.
      for (const [i, id] of tailP.entries()) { if (signal?.aborted) break; let u; while (!signal?.aborted && (u = pick())) await run(u); if (!state.has(id)) { await ease(); await prefetch(tailP, i + 1, id); await run(id); } }
      // Second read of the hard functions, now that everything around them has a line.
      // The cloud covers some of them upfront (same ranking as cloud.js) or will on demand: no second local read for those.
      let covered = new Set();
      try { covered = typeof cloudIds === 'function' ? new Set(cloudIds(graph)) : cloudIds ? new Set(cloudIds) : new Set(); } catch {}
      const second = [...fns.keys()].filter((id) => {
        const x = fns.get(id).fn;
        if (!planned.has(id)) return false; // read when opened
        if (x.tier !== 'hard' || x.llmBy === 'cloud' || x.howLocal) return false;
        if (covered.has(id) || x.needsCloud) { stats.deepenSkipped++; return false; }
        return true;
      });
      total += second.length; tick();
      for (const id of second) {
        if (signal?.aborted) break;
        let u; while (!signal?.aborted && (u = pick())) await run(u);
        await ease();
        target.now.add(id);
        try { await deepen(id); } finally { target.now.delete(id); }
        done++; tick();
      }
      // Links asked for while the sweep ran, and functions whose call failed and are due again.
      let id; while (!signal?.aborted && (id = pick())) await run(id);
      while (!signal?.aborted && deferred.length) {
        await new Promise((r) => { const t = setTimeout(r, Math.max(200, Math.min(...deferred.map((d) => d.at)) - Date.now())); wake = () => { clearTimeout(t); r(); }; signal?.addEventListener('abort', r, { once: true }); });
        while (!signal?.aborted && (await ease(), id = pick())) await run(id);
      }
    }
    finished = true;
    if (urgent.length) focus([]);
    save();
  })();
  // From the status pill: switch to another installed model for the rest of the session ("Use the
  // smaller model"), or wake a paused read at once ("Run anyway").
  const useModel = async (model) => { if (ol) await ol.use(target.url, model); await gov.useModel(model, 'asked'); target.mem = gov.view(); wakeUp(); };
  done$.catch(() => {}); // a caller that looks later still sees the error; nobody looking never crashes the process
  return { focus, done: done$, save, stats, useModel, poke: wakeUp, gov };
}

// The context a job needs: its largest function prompt (code lines up to the retry's limit, about
// 11 tokens a line, plus the prompt around it), the answer, and reasoning room when the model reasons.
function jobCtx(fnList, thinks) {
  let lines = 0;
  for (const fn of fnList) if (fn.tier !== 'trivial') lines = Math.max(lines, Math.min(120, (fn.end || fn.line) - fn.line + 1));
  const need = lines * 11 + 700 + 200 + (thinks ? THINK_ROOM : 0);
  return need <= 2048 ? 2048 : CTX_MAX;
}

// Whole sweep, waiting for the end: tests and the benchmark.
async function summarizeRepo(opts) {
  const job = startJob({ ...opts, background: true });
  await job.done.catch((e) => { if (!opts.signal?.aborted) throw e; });
}

module.exports = { chatStream, ladder, smallFn, BATCH_SYSTEM, BATCH_SCHEMA, pace, runnerOptions, FN_SYSTEM_STRICT, fitPrompt, jobCtx, ctxOf, vramNeedMB, callPrompt, splitCall, CALL_SYSTEM, canThink, howPrompt, HOW_SYSTEM, HOW_SCHEMA, checkTargets, checkAnswer, libPrompt, concPrompt, parseConc, concTargets, CONC_SYSTEM, compact, FN_SYSTEM, FN_SCHEMA, fnPrompt, linkPrompt, mlinkPrompt, areaPrompt, ideaPrompt, parseIdea, restates, tidy, excerpt, parseAnswer, invented, detect, summarizeRepo, startJob, pickModel, chat, config, placement, stripComments, LADDER, LIGHT };
