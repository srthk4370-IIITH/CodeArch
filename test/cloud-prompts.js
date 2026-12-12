// Cloud explanation checks against a local fake OpenAI server (no key, no cost): guide sections,
// areas, labeled fallbacks with the real error, the forced final answer, and "Explain this function".
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const sse = (res, chunks) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
};
const delta = (d, finish = null) => ({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: finish }] });

module.exports = async function cloudPromptTests(check) {
  const saved = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CODEARCH_MODEL', 'CODEARCH_FAST_MODEL', 'CODEARCH_BUDGET']) delete process.env[k];
  const providers = require('../src/providers');
  const ai = require('../src/ai');
  const cloud = require('../src/cloud');
  const { analyze } = require('../src/analyze');
  const root = path.join(__dirname, 'fixture');
  const graph = await analyze(root);

  // Pure helpers.
  const messy = '## 1. What it is (overview)\nA tool.\n\n## How it is organized:\n- **a**\n\n## How It Works\n1. step\n\n## Where to start\n1. x\n\n## Watch out\nNothing notable.';
  const n = ai.normalizeTop(messy);
  check('guide: headings normalized to the exact five, in order', () => assert.deepStrictEqual(n.text.match(/^## .+$/gm), ai.TOP_SECTIONS.map((s) => '## ' + s)) || assert(!n.missing.length));
  check('guide: missing sections reported', () => assert.deepStrictEqual(ai.normalizeTop('## What it is\nx').missing, ai.TOP_SECTIONS.slice(1)));
  check('guide: prompt asks for the five sections', () => assert(ai.TOP_SECTIONS.every((s) => ai.STITCH_PROMPT.includes('## ' + s))));
  check('areas: modules stand in when areas are missing', () => assert.strictEqual(ai.areasOf({ ...graph, areas: undefined }).length, graph.modules.length));
  const withAreas = { ...graph, areas: [{ id: 0, name: 'Core', dir: 'src', modules: graph.modules.map((m) => m.id), files: 9, deps: [] }, { id: 1, name: 'Edge', dir: 'src/split', modules: [], files: 2, deps: [0] }] };
  check('areas: grouping fed to the guide', () => { const b = ai.areasBlock(withAreas); assert(/Core \(`src`, 9 files\)/.test(b) && /Edge .*uses Core/.test(b)); });
  check('fallback: labeled and gives the reason', () => assert(/Structural summary, not written by AI: boom/.test(ai.localSection(graph, graph.modules[0], 'boom'))));
  check('errors: key and request problems stop the run, passing ones do not', () => assert(ai.fatal({ status: 401 }) && ai.fatal({ status: 400 }) && !ai.fatal({ status: 500 }) && !ai.fatal({ status: 429, message: 'slow down' })));
  check('guide: no em dashes', () => assert.strictEqual(ai.noDash('- **x** (`d`) — the y — z'), '- **x** (`d`): the y, z'));
  check('agent: tool calls past the cap answer with a note', () => { const run = ai.capTools(() => 'code', 2); run(); run(); assert(/Tool limit reached/.test(run())); });
  const lines = ['function f(a) {', '  // note', '', '  const b = a + 1; /* x */', '  return b;', '}'];
  check('explain: code keeps its real line numbers', () => assert.deepStrictEqual(cloud.numberedCode(['', '', ...lines], 3, 8, 'js').split('\n').map((l) => l.split('|')[0]), ['3', '6', '7', '8']));

  // Fake server: mode decides the replies.
  let mode = 'ok';
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-x', created: 1 }] })); }
    let s = '';
    req.on('data', (d) => { s += d; });
    req.on('end', () => {
      const body = JSON.parse(s);
      seen.push(body);
      if (mode === 'fail') { res.writeHead(422, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"upstream said no"}}'); }
      if (mode === 'tools') return sse(res, body.tool_choice === 'none' ? [delta({ content: '### m\nDone.' }), delta({}, 'stop')]
        : [delta({ tool_calls: [{ index: 0, id: 'c' + seen.length, type: 'function', function: { name: 'read_file', arguments: '{"path":"src/greet.ts"}' } }] }), delta({}, 'tool_calls')]);
      const content = JSON.stringify({ what: 'Greets a person by name and counts how often it ran.', steps: [{ l: '4', t: 'Adds one to `counter`' }, { l: '4', t: 'Calls `frobnicate` on it' }, { l: '4-5', t: 'Returns the greeting with `add`' }], watch: '`counter` is shared, so every call changes it.', eg: 'greet("Ada") returns the greeting and adds one to `counter`.' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 300, completion_tokens: 60 } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.CODEARCH_PROVIDER = 'openai';
  process.env.CODEARCH_MODEL = 'gpt-x';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  providers.reset();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cloud-'));
  try {
    // The last allowed turn answers instead of reading more.
    mode = 'tools'; seen.length = 0;
    const messages = [{ role: 'user', content: 'Explain' }];
    await ai.runAgent({ root, graph, system: [{ type: 'text', text: 'S' }], messages, maxTurns: 3 });
    check('agent: last turn turns tools off and gets an answer', () => assert(seen.length === 3 && seen[2].tool_choice === 'none' && !seen[0].tool_choice && /Done/.test(messages.at(-1).content[0].text)));

    // Explain this function: steps with lines, why line, made up names dropped.
    mode = 'ok'; seen.length = 0;
    const g2 = await analyze(root);
    const ups = [];
    const cloud = require('../src/cloud');
    const est = await cloud.estimateOne({ root, graph: g2, cacheDir: tmp, id: 'src/greet.ts#greet' });
    const r = await ai.explainOne({ root, graph: g2, cacheDir: tmp, id: 'src/greet.ts#greet', onUpdate: (k, id, v) => ups.push(v) });
    const u = ups[0] || {};
    check('explain: one request with numbered code, callers and facts', () => assert(r.requests === 1 && seen.length === 1 && /4\| export function greet/.test(seen[0].messages[1].content) && /Called by: main/.test(seen[0].messages[1].content)));
    check('explain: what, steps with lines, the trap and an example', () => assert(/^Greets/.test(u.text) && /^1\. Adds one to `counter` \(line 4\)/.test(u.how) && /\(lines 4-5\)/.test(u.how) && /Watch out: `counter` is shared/.test(u.how) && /Example: greet/.test(u.how) && u.deep && u.read === 'cloud'));
    check('explain: a step naming something not in the code is dropped', () => assert(!/frobnicate/.test(u.how) && u.how.split('\n').filter((l) => /^\d\./.test(l)).length === 2));
    check('explain: context lines are kept short (no repository path, callee notes cut)', () => assert(!/Repository:/.test(seen[0].messages[1].content)));
    const again = await ai.explainOne({ root, graph: g2, cacheDir: tmp, id: 'src/greet.ts#greet', onUpdate: () => {} });
    check('explain: second open costs nothing', () => assert(again.cached && seen.length === 1));
    const est2 = await cloud.estimateOne({ root, graph: g2, cacheDir: tmp, id: 'src/greet.ts#greet' });
    check('estimate: tokens before the request, saved after', () => assert(est.tokens > 300 && est.tokens < 3000 && !est.saved && est2.saved && est2.tokens === 0, JSON.stringify([est, est2])));

    // A failing provider: labeled fallbacks carrying the real message, never a silent swap.
    mode = 'fail';
    const prog = [];
    const out = path.join(tmp, 'knowledge.md');
    const doc = await ai.buildKnowledge({ root, graph: await analyze(root), outFile: out, cacheDir: tmp, force: true, onProgress: (p) => prog.push(p) });
    check('build: failed module is labeled with the error', () => assert(/Structural summary, not written by AI: the AI call failed \(.*upstream said no/.test(doc)));
    check('build: errors reach progress', () => assert(prog.some((p) => p.step === 'module' && /upstream said no/.test(p.error || '')) && prog.some((p) => p.step === 'overview' && p.error)));
    check('build: overview note says why it is missing', () => assert(/Overview not written: .*upstream said no/.test(doc)));
    check('build: failures are not cached', () => assert(!fs.existsSync(path.join(tmp, 'modules')) || !fs.readdirSync(path.join(tmp, 'modules')).length));
  } finally {
    server.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    providers.reset();
  }
};
