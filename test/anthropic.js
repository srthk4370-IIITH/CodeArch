// The Anthropic agent loop through the real SDK against a local fake server (no key, no cost).
// Checks the request shape the live API will see, the tool round trip and budget accounting.
const http = require('http');
const path = require('path');
const assert = require('assert');

const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
function messageStream(res, blocks, { stop, usage }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, ...usage } } }));
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      res.write(ev('content_block_start', { index, content_block: { type: 'text', text: '' } }));
      for (const part of b.parts) res.write(ev('content_block_delta', { index, delta: { type: 'text_delta', text: part } }));
    } else {
      res.write(ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }));
      for (const part of b.parts) res.write(ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: part } }));
    }
    res.write(ev('content_block_stop', { index }));
  });
  res.write(ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage?.output_tokens || 0 } }));
  res.write(ev('message_stop', {}));
  res.end();
}

module.exports = async function anthropicTests(check) {
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-3-5-sonnet-20241022' }], has_more: false }));
    }
    let s = '';
    req.on('data', (d) => { s += d; });
    req.on('end', () => {
      const body = JSON.parse(s);
      seen.push({ body, betas: req.headers['anthropic-beta'] || '' });
      if (seen.length === 1) {
        return messageStream(res, [
          { type: 'text', parts: ['Looking. '] },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', parts: ['{"path"', ':"src/greet.ts"}'] },
          { type: 'tool_use', id: 'toolu_2', name: 'read_file', parts: ['{"path":"../../outside.txt"}'] },
          { type: 'tool_use', id: 'toolu_3', name: 'read_file', parts: ['{"pa'] }, // cut off mid-input
        ], { stop: 'tool_use', usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 10 } });
      }
      messageStream(res, [{ type: 'text', parts: ['Final ', 'answer.'] }], { stop: 'end_turn', usage: { input_tokens: 50, output_tokens: 5 } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const saved = { ...process.env };
  for (const k of ['OPENAI_API_KEY', 'CODEARCH_MODEL']) delete process.env[k];
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  process.env.CODEARCH_PROVIDER = 'anthropic';
  const providers = require('../src/providers');
  providers.reset();
  const ai = require('../src/ai');

  check('anthropic: a key turns AI on', () => assert(ai.available() && providers.current() === 'anthropic'));

  const root = path.join(__dirname, 'fixture');
  const graph = { files: {}, modules: [], tree: [] };
  let text = ''; const tools = []; const budget = { limit: 1e6, used: 0 };
  const messages = [{ role: 'user', content: 'What?' }];
  await ai.runAgent({ root, graph, system: [{ type: 'text', text: 'SYS' }], messages, budget, onText: (t) => { text += t; }, onTool: (n, i) => tools.push(i.path) });

  const first = seen[0].body;
  check('anthropic: streams text across turns', () => assert.strictEqual(text, 'Looking. Final answer.'));
  check('anthropic: default model is the current Opus', () => assert.strictEqual(first.model, 'claude-opus-5-5'));
  check('anthropic: asks for effort and a 32k output cap', () => assert(first.output_config.effort && first.max_tokens === 32000));
  check('anthropic: refusals fall back to another model server side', () => assert(first.fallbacks === 'default' && /server-side-fallback/.test(seen[0].betas)));
  check('anthropic: prompt caching requested', () => assert.strictEqual(first.cache_control.type, 'ephemeral'));
  check('anthropic: tool inputs stream as they are written', () => assert(first.tools.every((t) => t.eager_input_streaming)));
  check('anthropic: system prompt sent as a block', () => assert.strictEqual(first.system[0].text, 'SYS'));

  const results = seen[1].body.messages.at(-1).content;
  check('anthropic: every tool call is answered', () => assert.strictEqual(results.length, 3));
  check('anthropic: file tool reads the repo', () => assert(/greet/.test(results[0].content) && results[0].tool_use_id === 'toolu_1'));
  check('anthropic: file tool cannot leave the repo', () => assert(results[1].is_error && /outside repo/.test(results[1].content)));
  check('anthropic: a truncated tool input is refused, not guessed', () => assert(results[2].is_error && /incomplete input/.test(results[2].content)));
  check('anthropic: assistant turn replayed unchanged', () => assert(seen[1].body.messages[1].role === 'assistant' && seen[1].body.messages[1].content[0].type === 'text'));
  check('anthropic: budget counts usage, cache reads at 10%', () => assert.strictEqual(budget.used, 100 + 20 + 10 + 50 + 5));
  check('anthropic: final text readable by callers', () => assert.strictEqual(messages.at(-1).content[0].text, 'Final answer.'));

  // A model that predates effort and fallbacks must still get a valid request.
  process.env.CODEARCH_MODEL = 'claude-3-5-sonnet-20241022';
  providers.reset();
  seen.length = 0;
  await ai.runAgent({ root, graph, system: [{ type: 'text', text: 'SYS' }], messages: [{ role: 'user', content: 'Hi' }], onText: () => {} });
  check('anthropic: older model gets no effort, fallbacks or 32k cap', () => {
    const b = seen[0].body;
    assert(!b.output_config && !b.fallbacks && b.max_tokens === 8192 && !/server-side-fallback/.test(seen[0].betas));
  });

  const stop = await (async () => {
    const r = [];
    const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => messageStream(res, [{ type: 'text', parts: ['No.'] }], { stop: 'refusal', usage: {} })); });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${srv.address().port}`;
    providers.reset();
    await ai.runAgent({ root, graph, system: [{ type: 'text', text: 'SYS' }], messages: [{ role: 'user', content: 'Hi' }], onText: (t) => r.push(t) });
    srv.close();
    return r.join('');
  })();
  check('anthropic: a refusal is reported, not swallowed', () => assert(/declined/.test(stop)));

  server.close();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  providers.reset();
};
