// AI provider checks through the real OpenAI SDK against a local fake server (no key, no cost).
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

module.exports = async function aiTests(check) {
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) {
      if (req.headers.authorization !== 'Bearer good-key') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":{"message":"bad key"}}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [
        { id: 'gpt-old', created: 1 }, { id: 'gpt-new', created: 9 }, { id: 'gpt-new-2030-01-01', created: 10 }, { id: 'gpt-new-mini', created: 11 }, { id: 'text-embedding-3', created: 12 }, { id: 'gpt-new-audio', created: 13 },
      ] }));
    }
    let s = '';
    req.on('data', (d) => { s += d; });
    req.on('end', () => {
      const body = JSON.parse(s);
      seen.push(body);
      if (seen.length === 1) {
        return sse(res, [
          delta({ role: 'assistant', content: 'Checking. ' }),
          delta({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] }),
          delta({ tool_calls: [{ index: 0, function: { arguments: 'th":"src/greet.ts"}' } }] }),
          delta({ tool_calls: [{ index: 1, id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"path":"../../outside.txt"}' } }] }),
          delta({}, 'tool_calls'),
          { id: 'x', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 50 } } },
        ]);
      }
      sse(res, [delta({ content: 'Final ' }), delta({ content: 'answer.' }), delta({}, 'stop')]);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const envFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-')), '.env');
  const saved = { ...process.env };
  process.env.CODEARCH_ENV_FILE = envFile;
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CODEARCH_AI', 'CODEARCH_PROVIDER', 'CODEARCH_MODEL', 'OPENAI_API_KEY']) delete process.env[k];
  const providers = require('../src/providers');
  const { saveEnv, loadEnv } = require('../src/env');
  const ai = require('../src/ai');
  const { friendlyError } = providers;

  check('provider: no key means AI off', () => assert(!providers.available()));
  const bad = await providers.verify('openai', 'wrong');
  check('provider: bad key gets a clear error', () => assert(!bad.ok && /^OpenAI rejected/.test(bad.error)));
  const good = await providers.verify('openai', 'good-key');
  check('provider: chat models only, newest first', () => assert.deepStrictEqual(good.models, ['gpt-new-mini', 'gpt-new-2030-01-01', 'gpt-new', 'gpt-old']));
  check('provider: default skips dated and small models', () => assert.strictEqual(good.model, 'gpt-new'));

  fs.writeFileSync(envFile, '# keep me\nOPENAI_API_KEY=\nOTHER=1\n');
  saveEnv({ OPENAI_API_KEY: 'good-key', CODEARCH_PROVIDER: 'openai' });
  const written = fs.readFileSync(envFile, 'utf8');
  check('env: save keeps comments and other values', () => assert(/# keep me/.test(written) && /OTHER=1/.test(written) && /OPENAI_API_KEY=good-key/.test(written) && /CODEARCH_PROVIDER=openai/.test(written)));
  check('env: rejects values that could inject lines', () => assert.throws(() => saveEnv({ OPENAI_API_KEY: 'a\nEVIL=1' })));
  delete process.env.OTHER; loadEnv();
  check('env: load reads what was saved', () => assert.strictEqual(process.env.OTHER, '1'));
  providers.reset();
  check('provider: saved choice is active', () => assert(providers.current() === 'openai' && providers.available()));
  process.env.CODEARCH_MODEL = 'claude-opus-5-5';
  check('provider: model of the other provider is ignored', () => assert.strictEqual(providers.savedModel('openai'), null));
  process.env.CODEARCH_MODEL = 'gpt-old';

  const root = path.join(__dirname, 'fixture');
  const graph = { files: {}, modules: [], tree: [] };
  let text = ''; const tools = []; const budget = { limit: 1000, used: 0 };
  const messages = [{ role: 'user', content: 'Earlier' }, { role: 'assistant', content: 'Reply' }, { role: 'user', content: 'What?' }];
  await ai.runAgent({ root, graph, system: [{ type: 'text', text: 'SYS' }], messages, budget, onText: (t) => { text += t; }, onTool: (n, i) => tools.push(i.path) });
  check('openai: streams text across turns', () => assert.strictEqual(text, 'Checking. Final answer.'));
  check('openai: fragmented tool arguments reassembled', () => assert.deepStrictEqual(tools, ['src/greet.ts', '../../outside.txt']));
  check('openai: uses the saved model, system and history', () => assert(seen[0].model === 'gpt-old' && seen[0].messages[0].content === 'SYS' && seen[0].messages[2].role === 'assistant' && seen[0].tools[0].function.parameters));
  const results = seen[1].messages.filter((m) => m.role === 'tool');
  check('openai: tool results returned with their ids', () => assert(results[0].tool_call_id === 'call_1' && /greet/.test(results[0].content)));
  check('openai: file tool cannot leave the repo', () => assert(results[1].tool_call_id === 'call_2' && /outside repo/.test(results[1].content)));
  check('openai: budget counts usage, cached input discounted', () => assert.strictEqual(budget.used, 100 - 45 + 10));
  check('openai: final text readable by callers', () => assert.strictEqual(messages.at(-1).content[0].text, 'Final answer.'));
  check('errors: friendly messages', () => assert(/out of credit/.test(friendlyError({ status: 429, message: 'insufficient_quota' }))));

  server.close();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  providers.reset();
};
