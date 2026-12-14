#!/usr/bin/env node
// End to end check of every AI feature through the running app's HTTP API, with token use per step.
//
//   node scripts/test-ai.js [repo]            real calls with the key in .env (costs a little)
//   node scripts/test-ai.js [repo] --full     also runs "Explain with AI" for the whole repo (costs more)
//   node scripts/test-ai.js [repo] --fake     no key, no cost: a local stand-in for the Anthropic API
//
// The fake run checks the wiring (requests, guards, caching, routing); the real run checks quality,
// so read the printed answers too. Keys are never printed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const args = process.argv.slice(2);
const FAKE = args.includes('--fake'), FULL = args.includes('--full');
const repoArg = args.find((a) => !a.startsWith('--'));
const ROOT = path.resolve(repoArg || path.join(__dirname, '..'));

// ---------- the stand-in API (only with --fake) ----------
function fakeAnthropic() {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const answer = (sys, user) => {
    if (/Reply with only a JSON array, one object per function/.test(sys)) {
      const ids = [...user.matchAll(/### id: (\S+)/g)].map((m) => m[1]);
      return JSON.stringify(ids.map((id) => ({ id, purpose: 'Groups the items that all reach each other so cycles can be reported.', how: 'Walks depth first and keeps the lowest reachable index; equal indexes close a group.' })));
    }
    if (/List the concepts they need/.test(sys)) return JSON.stringify([{ name: "Tarjan's algorithm", area: 'Algorithms', what: 'Finds groups of nodes that reach each other.', query: 'tarjan scc' }, { name: 'Adjacency list', area: 'Data structures', what: 'Each node keeps the list of nodes it links to.', query: 'adjacency list' }]);
    if (/carries out a known idea/.test(sys)) { const n = (user.match(/^(\d+)\|/m) || [, '1'])[1]; return `Line ${n} starts the walk; the lowest reachable index is kept as it goes, and a group closes when it equals the node's own index.`; }
    return 'Caching lives in `src/fingerprint.js` and `src/filecache.js`: the fingerprint decides when a saved analysis can be reused.';
  };
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }], has_more: false })); }
    let s = ''; req.on('data', (d) => { s += d; });
    req.on('end', () => {
      const body = JSON.parse(s || '{}');
      const sys = (Array.isArray(body.system) ? body.system.map((b) => b.text).join('\n') : body.system) || '';
      const last = body.messages?.at(-1);
      const user = typeof last?.content === 'string' ? last.content : (last?.content || []).map((c) => c.text || c.content || '').join('\n');
      const text = answer(sys, user);
      const usage = { input_tokens: Math.ceil((sys.length + user.length) / 4), output_tokens: Math.ceil(text.length / 4) };
      if (!body.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage })); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(ev('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } } }));
      res.write(ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
      res.write(ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }));
      res.write(ev('content_block_stop', { index: 0 }));
      res.write(ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }));
      res.write(ev('message_stop', {}));
      res.end();
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// ---------- small HTTP helpers ----------
const req = (url, method = 'GET', data) => new Promise((ok, fail) => {
  const u = new URL(url);
  const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: data ? { 'Content-Type': 'application/json' } : {} }, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => ok({ status: res.statusCode, text: s }));
  });
  r.on('error', fail); if (data) r.write(JSON.stringify(data)); r.end();
});
const getJson = async (url) => JSON.parse((await req(url)).text);
const postJson = async (url, data) => { const r = await req(url, 'POST', data); try { return { status: r.status, ...JSON.parse(r.text) }; } catch { return { status: r.status, error: r.text.slice(0, 200) }; } };
const postSse = async (url, data) => {
  const r = await req(url, 'POST', data);
  const events = [...r.text.matchAll(/event: (\w+)\ndata: (.*)\n\n/g)].map((m) => ({ event: m[1], data: JSON.parse(m[2]) }));
  return { status: r.status, events, text: events.filter((e) => e.event === 'text').map((e) => e.data).join(''), meta: Object.assign({}, ...events.filter((e) => e.event === 'meta').map((e) => e.data)), error: events.find((e) => e.event === 'error')?.data || (r.status >= 400 ? r.text.slice(0, 200) : null), tools: events.filter((e) => e.event === 'tool').length };
};

// ---------- the run ----------
module.exports = { fakeAnthropic };
if (require.main === module) (async () => {
  let fake;
  // Never the real ~/.codearch: usage, memory and caches of this run go to a temp folder (keys still come from the environment or the repo .env).
  if (!process.env.CODEARCH_HOME) process.env.CODEARCH_HOME = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ca-ai-run-'));
  if (FAKE) {
    fake = await fakeAnthropic();
    // An empty home folder: the run must not touch the real memory, usage or caches.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-ai-home-'));
    process.env.USERPROFILE = home; process.env.HOME = home;
    process.env.ANTHROPIC_API_KEY = 'fake-key';
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
    process.env.CODEARCH_PROVIDER = 'anthropic';
    delete process.env.OPENAI_API_KEY;
  }
  process.env.CODEARCH_LOCAL = '0';
  process.env.CODEARCH_SETUP_DONE = '1';
  const { startServer } = require('../src/server');
  const { server, url } = await startServer({ root: ROOT, port: 0 });
  const results = [];
  let lastTokens = 0;
  const tokens = async () => { const u = (await getJson(url + '/api/status')).usage?.session || {}; return (u.input || 0) + (u.output || 0) + (u.cached || 0); };
  const step = async (name, fn) => {
    const t0 = Date.now();
    let ok = false, note = '';
    try { const r = await fn(); ok = r.ok; note = r.note || ''; } catch (e) { note = String(e.message || e).slice(0, 300); }
    const now = await tokens(); const used = now - lastTokens; lastTokens = now;
    results.push({ name, ok, used, ms: Date.now() - t0 });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${used} tokens, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    if (note) console.log('      ' + note.replace(/\n/g, '\n      '));
  };

  for (;;) { const s = await getJson(url + '/api/status'); if (s.phase === 'ready') break; if (s.phase === 'error') throw new Error(s.error); await new Promise((r) => setTimeout(r, 100)); }
  const status = await getJson(url + '/api/status');
  console.log(`Repo: ${ROOT}\nProvider: ${status.provider} (${status.model})${FAKE ? ', fake API' : ''}\n`);
  if (!status.ai) { console.log('No API key found. Add one with the onboarder (python onboarding/onboard.py) or in .env, or run with --fake.'); server.close(); fake?.close(); process.exit(1); }
  const G = await getJson(url + '/api/graph');

  // Pick the functions to test with: an important hard one, and one where an algorithm was found.
  const fns = Object.values(G.files).flatMap((f) => f.functions.map((fn) => ({ id: `${f.path}#${fn.name}`, f, fn })));
  const hard = fns.filter((x) => x.fn.tier === 'hard').sort((a, b) => (b.fn.in || 0) - (a.fn.in || 0))[0];
  const algo = fns.find((x) => x.fn.conceptAt && Object.keys(x.fn.conceptAt).some((k) => G.concepts[k]?.steps));

  await step('Explain one function (fast model, with its callees)', async () => {
    if (!hard) return { ok: false, note: 'no hard function in this repo' };
    const r = await postJson(url + '/api/explain-fn', { id: hard.id });
    const u = (r.updates || []).find((x) => x.id === hard.id);
    return { ok: !!u?.text && u.by === 'cloud', note: `${hard.id}\npurpose: ${u?.text || r.error}\nhow: ${u?.how || '-'}` };
  });
  await step('Same function again comes from the cache (no tokens)', async () => {
    const before = await tokens();
    const r = await postJson(url + '/api/explain-fn', { id: hard.id });
    return { ok: !!(r.updates || []).length && (await tokens()) === before };
  });
  await step('Find concepts with AI (mapped onto the offline lessons)', async () => {
    const target = algo || hard;
    const r = await postJson(url + '/api/concepts/explain', { id: target.id, known: target.fn.concepts || [] });
    if (r.error) return { ok: false, note: r.error };
    return { ok: Array.isArray(r.concepts), note: `${target.id}\n` + r.concepts.map((c) => `${c.name}${c.lesson ? ` -> lesson "${c.lesson.name}"${c.lesson.video ? ' with video' : ''}` : ''}: ${c.what}`).join('\n') };
  });
  await step('Show how this function does it (algorithm mapped to its lines)', async () => {
    if (!algo) return { ok: true, note: 'no algorithm detected in this repo; skipped' };
    const key = Object.keys(algo.fn.conceptAt).find((k) => G.concepts[k]?.steps);
    const r = await postJson(url + '/api/concepts/apply', { id: algo.id, concept: key });
    if (r.error) return { ok: false, note: r.error };
    const lines = [...r.text.matchAll(/\blines? (\d+)/gi)].map((m) => +m[1]);
    const inside = lines.every((n) => n >= algo.fn.line && n <= (algo.fn.end || algo.fn.line));
    return { ok: lines.length > 0 && inside, note: `${algo.id} / ${G.concepts[key].name}\n${r.text}${inside ? '' : '\n(cites lines outside the function)'}` };
  });
  await step('Same explanation again comes from memory (no tokens)', async () => {
    if (!algo) return { ok: true, note: 'skipped' };
    const key = Object.keys(algo.fn.conceptAt).find((k) => G.concepts[k]?.steps);
    const r = await postJson(url + '/api/concepts/apply', { id: algo.id, concept: key });
    return { ok: r.cached === true };
  });
  const someFn = (hard || fns[0]).fn.name.split('.').pop();
  await step('Exact question answered from the code map (no AI)', async () => {
    const r = await postSse(url + '/api/ask', { question: `who calls ${someFn}` });
    return { ok: r.meta.local === true, note: r.text.split('\n').slice(0, 4).join('\n') };
  });
  const Q = 'How does this project avoid redoing work when the same repository is opened again?';
  await step('Question to the AI (main model, may read files)', async () => {
    const r = await postSse(url + '/api/ask', { question: Q });
    if (r.error) return { ok: false, note: r.error };
    const cites = [...r.text.matchAll(/`([^`]+\.[a-z]{1,4})(?::\d+)?`/g)].map((m) => m[1]).filter((p) => G.files[p] || G.tree.includes(p));
    return { ok: r.text.length > 40, note: `model: ${r.meta.model}, files read: ${r.tools}, real files cited: ${[...new Set(cites)].join(', ') || 'none'}\n${r.text.slice(0, 700)}${r.text.length > 700 ? ' ...' : ''}` };
  });
  await step('Same question again gives the saved answer (no tokens)', async () => {
    const r = await postSse(url + '/api/ask', { question: Q });
    return { ok: r.meta.cached === true };
  });
  await step('Short question about one function goes to the fast model', async () => {
    const r = await postSse(url + '/api/ask', { question: 'What does this return?', focus: { file: (hard || fns[0]).f.path, fn: (hard || fns[0]).fn.name } });
    return { ok: r.meta.route === 'fast' && r.text.length > 0, note: `model: ${r.meta.model}\n${r.text.slice(0, 300)}` };
  });
  if (FULL) {
    await step('Explain with AI: hard functions, modules, overview', async () => {
      const r = await postSse(url + '/api/knowledge', { force: true });
      if (r.error) return { ok: false, note: r.error };
      const k = await getJson(url + '/api/knowledge');
      const stages = [...new Set(r.events.filter((e) => e.event === 'progress').map((e) => e.data.step))].filter(Boolean);
      return { ok: k.text.length > 200, note: `stages: ${stages.join(' > ') || '-'}\nknowledge: ${k.text.length} chars\n${k.text.slice(0, 500)} ...` };
    });
  }

  const total = results.reduce((s, r) => s + r.used, 0);
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed, ${total} tokens in total${FAKE ? ' (fake API, nothing billed)' : ''}.`);
  server.close(); fake?.close();
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
