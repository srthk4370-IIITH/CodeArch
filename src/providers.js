// AI providers: which one is active, its client, its model, and key verification.
const PROVIDERS = {
  anthropic: { name: 'Anthropic', env: 'ANTHROPIC_API_KEY', defaultModel: 'claude-opus-5-5' },
  openai: { name: 'OpenAI', env: 'OPENAI_API_KEY', defaultModel: null }, // picked from the key's model list
};
// A key is saved (whatever the privacy mode); hasKey is false in local-only mode so no cloud call is ever made.
const keyPresent = (p) => !!process.env[PROVIDERS[p].env] || (p === 'anthropic' && !!process.env.ANTHROPIC_AUTH_TOKEN);
const localOnly = () => process.env.CODEARCH_LOCAL_ONLY === '1';
const hasKey = (p) => !localOnly() && keyPresent(p);

// Request features a model accepts. Older Claude models reject effort, server-side fallbacks
// and a 32k output cap, so a user who picks one from the model list still gets a working run.
const MODERN = /claude-(fable|mythos)-5|claude-opus-(5|4-[678])|claude-sonnet-(5|4-6)|claude-haiku-5-5/;
const capsOf = (model) => {
  const modern = MODERN.test(String(model || ''));
  return { effort: modern, fallbacks: modern, maxTokens: modern ? 32000 : 8192 };
};

// Saved choice first; otherwise whichever provider has a key.
function current() {
  const p = process.env.CODEARCH_PROVIDER;
  if (PROVIDERS[p]) return p;
  return !keyPresent('anthropic') && keyPresent('openai') ? 'openai' : 'anthropic';
}
const available = () => hasKey(current());

function makeClient(p, apiKey, opts = {}) {
  if (p === 'openai') {
    const OpenAI = require('openai');
    return new (OpenAI.default || OpenAI)({ ...(apiKey ? { apiKey } : {}), ...opts });
  }
  const Anthropic = require('@anthropic-ai/sdk');
  return new (Anthropic.default || Anthropic)({ ...(apiKey ? { apiKey } : {}), ...opts });
}
const clients = {};
const client = (p = current()) => clients[p] || (clients[p] = makeClient(p));

// A model saved for the other provider must not be sent to this one.
function savedModel(p = current()) {
  const m = process.env.CODEARCH_MODEL;
  if (!m) return null;
  return (p === 'anthropic') === /claude/i.test(m) ? m : null;
}
const modelLabel = (p = current()) => savedModel(p) || PROVIDERS[p].defaultModel || 'auto';

const NOT_CHAT = /audio|realtime|transcribe|tts|image|search|embedding|instruct|moderation|dall|whisper|sora|codex|deep-research/i;
async function listModels(p, apiKey) {
  const c = makeClient(p, apiKey, { timeout: 15000, maxRetries: 0 });
  const out = [];
  for await (const m of c.models.list()) out.push(m);
  if (p === 'anthropic') return out.map((m) => m.id);
  return out.filter((m) => /^(gpt-|chatgpt|o\d)/.test(m.id) && !NOT_CHAT.test(m.id))
    .sort((a, b) => (b.created || 0) - (a.created || 0)).map((m) => m.id);
}
const OPENAI_MAIN = 'gpt-5.4-mini', OPENAI_FAST = 'gpt-5.4-nano';
// Reasoning on OpenAI models costs output tokens. gpt-5.1 and later accept "none" (and need it when
// function tools are sent through chat completions); gpt-5 accepts "minimal"; o-series "low".
// effort: 'none' by default (summaries, tool loops); 'low' where a little thinking pays (one explanation).
function openaiOpts(m, maxTokens, { tools = false, effort = 'none' } = {}) {
  const id = String(m || '');
  let e = null;
  if (/^gpt-5\.\d/.test(id)) e = tools ? 'none' : effort;
  else if (/^gpt-5/.test(id)) e = tools ? null : effort === 'none' ? 'minimal' : effort;
  else if (/^o\d/.test(id)) e = 'low';
  return { ...(e ? { reasoning_effort: e } : {}), max_completion_tokens: maxTokens + (e && e !== 'none' ? 2000 : 0) };
}
// A model that rejects the reasoning setting: try again with "none", then with none sent at all.
async function withReasoningRetry(make, opts) {
  try { return await make(opts); } catch (e) {
    if (e?.status !== 400 || !/reasoning/i.test(e?.message || '')) throw e;
    if (opts.reasoning_effort && opts.reasoning_effort !== 'none') try { return await make({ ...opts, reasoning_effort: 'none' }); } catch (e2) { if (e2?.status !== 400) throw e2; }
    const { reasoning_effort, ...rest } = opts;
    return make(rest);
  }
}
function pickDefault(p, models) {
  if (p === 'anthropic') return models.includes(PROVIDERS.anthropic.defaultModel) ? PROVIDERS.anthropic.defaultModel : models[0];
  // gpt-5.4-mini by default: good explanations at a fraction of the full model's price.
  if (models.includes(OPENAI_MAIN)) return OPENAI_MAIN;
  return models.find((m) => /^gpt-/.test(m) && !/-\d{4}-\d{2}-\d{2}$/.test(m) && !/mini|nano|preview/.test(m)) || models[0];
}
let autoModel = null;
async function resolveModel(p = current()) {
  const m = savedModel(p) || PROVIDERS[p].defaultModel;
  if (m) return m;
  if (!autoModel) autoModel = pickDefault(p, await listModels(p));
  if (!autoModel) throw new Error('This OpenAI key has no chat models available.');
  return autoModel;
}

async function verify(p, key) {
  try {
    const models = await listModels(p, key || process.env[PROVIDERS[p].env]);
    if (!models.length) return { ok: false, error: 'The key works, but it has no chat models available.' };
    const saved = savedModel(p);
    return { ok: true, models, model: models.includes(saved) ? saved : pickDefault(p, models) };
  } catch (e) { return { ok: false, error: e?.status === 401 ? PROVIDERS[p].name + ' rejected this key.' : friendlyError(e, p) }; }
}

function friendlyError(e, p = current()) {
  const name = PROVIDERS[p].name;
  const s = e?.status;
  if (s === 401) return `${name} rejected the key. Check it in Settings.`;
  if (s === 403) return `This ${name} key does not have access to that model. Choose another in Settings.`;
  if (s === 404) return `Model not found on ${name}. Choose another in Settings.`;
  if (s === 429) return /quota|billing|credit/i.test(e.message || '') ? `${name} says this account is out of credit.` : `${name} rate limit reached. Try again shortly.`;
  if (s >= 500) return `${name} is having trouble. Try again shortly.`;
  if (e?.name === 'APIConnectionError' || e?.name === 'APIConnectionTimeoutError') return `Could not reach ${name}. Check your connection.`;
  return require('./redact').redact(String(e?.message || e));
}

// Cheap, fast model for bulk work (summarizing the functions the local pass marked hard): the
// main model is kept for explanations and questions. CODEARCH_FAST_MODEL overrides.
let fastAuto = null;
async function fastModel(p = current()) {
  const env = process.env.CODEARCH_FAST_MODEL;
  if (env && (p === 'anthropic') === /claude/i.test(env)) return env;
  if (p === 'anthropic') return 'claude-haiku-5-5';
  if (!fastAuto) {
    try { const list = await listModels(p); fastAuto = list.includes(OPENAI_FAST) ? OPENAI_FAST : list.find((m) => /^gpt-.*mini/.test(m) && !/-\d{4}-\d{2}-\d{2}$/.test(m)) || null; } catch {}
    fastAuto = fastAuto || (await resolveModel(p));
  }
  return fastAuto;
}

// One request, no tools: returns { text, usage } with usage as { input, output, cached }.
// Every cloud request is measured (src/telemetry.js).
async function complete(opts) {
  const t = require('./telemetry').start({ kind: opts.kind || 'cloud', tier: 'cloud', model: opts.model || undefined });
  try { const r = await completeRaw(opts); t.end({ inTok: r.usage?.input, outTok: r.usage?.output, cachedTok: r.usage?.cached || undefined, ok: true }); return r; } catch (e) { t.end({ ok: false }); throw e; }
}
async function completeRaw({ system, user, maxTokens = 4000, model = null, effort = 'none' }) {
  const p = current();
  const m = model || (await resolveModel(p));
  if (p === 'openai') {
    const r = await withReasoningRetry((o) => client('openai').chat.completions.create({ model: m, ...o, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }), openaiOpts(m, maxTokens, { effort }));
    const u = r.usage || {};
    const used = { input: u.prompt_tokens || 0, output: u.completion_tokens || 0, cached: u.prompt_tokens_details?.cached_tokens || 0 };
    track(used, m);
    return { text: r.choices?.[0]?.message?.content || '', usage: used };
  }
  const r = await client('anthropic').messages.create({ model: m, max_tokens: maxTokens, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: user }] });
  const u = r.usage || {};
  const used = { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0, cached: u.cache_read_input_tokens || 0 };
  track(used, m);
  return { text: r.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), usage: used };
}

// Token use: this session and per day, kept in ~/.codearch/usage.json so the cost of using the
// app stays visible. Counts only; prices change too often to hard code.
const usage = { session: { input: 0, output: 0, cached: 0, calls: 0 } };
function track(u, model = '') {
  if (!u) return;
  const add = (o) => { o.input += u.input || 0; o.output += u.output || 0; o.cached += u.cached || 0; o.calls += 1; };
  add(usage.session);
  try {
    const fs = require('fs'), path = require('path'), os = require('os');
    const file = path.join(process.env.CODEARCH_HOME || path.join(os.homedir(), '.codearch'), 'usage.json');
    let d = {}; try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const day = new Date().toISOString().slice(0, 10);
    const t = (d[day] ||= { input: 0, output: 0, cached: 0, calls: 0, models: {} });
    add(t); if (model) t.models[model] = (t.models[model] || 0) + (u.input || 0) + (u.output || 0);
    for (const k of Object.keys(d).sort().slice(0, -60)) delete d[k]; // keep two months
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(d));
    usage.today = t;
  } catch {}
}

function reset() { for (const k of Object.keys(clients)) delete clients[k]; autoModel = null; fastAuto = null; }

module.exports = { openaiOpts, withReasoningRetry, OPENAI_MAIN, OPENAI_FAST, usage, track, PROVIDERS, current, available, hasKey, keyPresent, localOnly, client, savedModel, modelLabel, resolveModel, fastModel, complete, capsOf, verify, friendlyError, reset };
