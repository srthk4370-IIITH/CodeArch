// Local model pass against a fake OpenAI compatible server: model choice, callee-first order,
// callee summaries in caller prompts, cache reuse, abort.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function localTests(check) {
  const local = require('../src/local');
  check('local: ladder default wins over bigger models', () => assert.strictEqual(local.pickModel(['llama3.1:70b', 'nomic-embed-text', 'qwen3.5:4b', 'qwen3:0.6b', 'qwen3:1.7b', 'qwen2.5-coder:14b']), 'qwen3:1.7b'));
  check('local: lightest ladder model when only it is there', () => assert.strictEqual(local.pickModel(['nomic-embed-text', 'qwen3:0.6b', 'llama3.1:70b']), 'qwen3:0.6b'));
  check('local: unknown models: small code model first', () => assert.strictEqual(local.pickModel(['llama3.1:70b', 'deepseek-coder:1.3b', 'mistral:7b']), 'deepseek-coder:1.3b'));
  check('local: comments and blank lines dropped from excerpts', () => assert.deepStrictEqual(local.stripComments(['// note', 'const a = 1; /* x */', '', '/* start', 'mid', 'end */ b();', '# not a comment in js'], 'js'), ['const a = 1;', ' b();', '# not a comment in js']));

  const prompts = [], bodies = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'nomic-embed-text' }, { id: 'qwen3:1.7b' }] }));
      if (req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); } // not Ollama
      const body = JSON.parse(b);
      const msg = body.messages[1].content;
      if (msg === 'OK') return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] })); // warm up
      bodies.push(body);
      prompts.push(msg);
      const name = (msg.match(/^File: (.*)$/m) || [])[1];
      // Function prompts ask for JSON; one answer invents a name to exercise the guard.
      const content = /"how"/.test(JSON.stringify(body.response_format || {})) ? JSON.stringify({ purpose: `Second read #${prompts.length} of this hard piece of work.`, how: 'It walks through each item in order and keeps the running result, so the order of the steps matters.' })
        : body.response_format ? JSON.stringify({ purpose: /neverCalled/.test(msg) ? 'Calls `makeThingUp` to finish.' : `Does work #${prompts.length} in ${name}.`, difficulty: /counter\+\+/.test(msg) ? 'easy' : 'hard' })
        : `"This file does work #${prompts.length} in ${name}."`;
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CODEARCH_LOCAL_URL = `http://127.0.0.1:${srv.address().port}`;
  const target = await local.detect();
  check('local: detects server and model', () => assert(target.ok && target.model === 'qwen3:1.7b'));

  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const root = path.join(__dirname, 'fixture');
  const graph = await analyze(root); summarizeAll(graph);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-local-'));
  const updates = [];
  await local.summarizeRepo({ root, graph, cacheDir, target, onUpdate: (k, id, t) => updates.push([k, id, t]) });
  const at = (k, id) => updates.findIndex((u) => u[0] === k && u[1] === id);
  check('local: callee summarized before caller, caller sees it', () => {
    assert(at('fn', 'src/greet.ts#greet') >= 0 && at('fn', 'src/greet.ts#greet') < at('fn', 'src/index.ts#main'));
    assert(prompts.some((x) => /File: src\/index\.ts/.test(x) && /- greet \(greet\.ts\): Does work/.test(x)));
  });
  check('local: caller prompt carries callee summary, not callee code', () => {
    const p = prompts.find((x) => /File: src\/greet\.ts/.test(x) && /counter\+\+/.test(x));
    assert(p && /- add \(math\.ts\): Returns a number/.test(p) && !/a \+ b/.test(p));
  });
  check('local: thinking turned off on OpenAI compatible servers', () => assert(bodies.every((b) => b.reasoning_effort === 'none' && b.chat_template_kwargs?.enable_thinking === false)));
  const G = (p, n) => graph.files[p].functions.find((f) => f.name === n);
  check('local: model answer cleaned and stored', () => assert(/^Does work #\d+ in /.test(G('src/greet.ts', 'greet').llm)));
  check('local: one liners are read last and stay trivial', () => assert(G('src/util/math.ts', 'add').tier === 'trivial' && G('src/util/math.ts', 'add').read === 'local' && at('fn', 'src/util/math.ts#add') > at('fn', 'src/index.ts#main')));
  {
    const c = G('src/greet.ts', 'count'); c.tier = 'hard'; c.tierFloor = true;
    await local.summarizeRepo({ root, graph, cacheDir, target, onUpdate: () => {} });
    check('local: hard functions get a second read with how it works', () => assert(/^Second read/.test(c.llm) && /order of the steps/.test(c.howLocal) && prompts.some((x) => /^Its file: .*\nFunction: count\n/.test(x))));
  }
  check('local: every function is marked read', () => assert(Object.values(graph.files).every((f) => f.functions.every((fn) => fn.read))));
  check('local: answers asked as JSON with a schema', () => assert(bodies.filter((b) => b.response_format && !/check whether code really uses|name the well known techniques|one hard function|name and explain one idea/.test(b.messages[0].content)).every((b) => b.response_format.json_schema.schema.required.includes('difficulty'))));
  check('local: invented names escalate to hard and are not shown', () => { const f = G('src/greet.ts', 'neverCalled'); assert(!f.llm || f.tier === 'trivial'); });
  check('local: files then modules summarized', () => assert(updates.some((u) => u[0] === 'file') && updates.some((u) => u[0] === 'mod') && at('mod', '0') > at('file', 'src/greet.ts')));
  const asked = prompts.length;
  const graph2 = await analyze(root); summarizeAll(graph2);
  await local.summarizeRepo({ root, graph: graph2, cacheDir, target });
  check('local: second run served from cache', () => assert.strictEqual(prompts.length, asked));
  const ac = new AbortController(); ac.abort();
  const graph3 = await analyze(root); summarizeAll(graph3);
  fs.rmSync(path.join(cacheDir, 'local-summaries.json'));
  await local.summarizeRepo({ root, graph: graph3, cacheDir, target, signal: ac.signal });
  check('local: abort stops before asking', () => assert.strictEqual(prompts.length, asked));
  srv.close();
  delete process.env.CODEARCH_LOCAL_URL;
  fs.rmSync(cacheDir, { recursive: true, force: true });
};

// Ollama native API: thinking off, small context, GPU placement read back.
module.exports.ollama = async function ollamaTests(check) {
  const local = require('../src/local');
  const seen = [];
  let vram = 1000;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/version') return res.end('{"version":"0.20.0"}');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }, { name: 'qwen3:1.7b' }, { name: 'qwen3:0.6b' }] }));
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: ['qwen3:1.7b', 'qwen3:0.6b'].map((name) => ({ name, size: 1000, size_vram: vram })) }));
      if (req.url === '/api/chat') {
        const q = JSON.parse(b); seen.push(q);
        return res.end(JSON.stringify({ message: { content: q.format ? JSON.stringify({ purpose: 'Keeps a running total for greetings.', difficulty: 'easy' }) : 'Reads it and returns a list.' }, eval_count: 50, eval_duration: 5e8 }));
      }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CODEARCH_LOCAL_URL = `http://127.0.0.1:${srv.address().port}`;
  const t = await local.detect();
  check('ollama: native API detected, ladder model chosen', () => assert(t.ok && t.kind === 'ollama' && t.model === 'qwen3:1.7b'));
  const out = await local.chat(t, 'sys', 'code');
  check('ollama: thinking off and context capped', () => assert(seen[0].think === false && seen[0].options.num_ctx === 8192 && out === 'Reads it and returns a list.'));
  check('ollama: quiet pace by default: half the cores, short keep alive', () => assert(seen[0].options.num_thread === Math.max(2, Math.floor(require('os').cpus().length / 2)) && seen[0].keep_alive === '5m'));
  await local.chat(t, 'sys', 'code', { think: true, maxTokens: 200 });
  check('ollama: reasoning when asked, with its own token room', () => { const b = seen.at(-1); assert(b.think === true && b.options.num_predict === 200 + 1024 && b.options.num_ctx === 8192); });
  check('ollama: every request loads the model the same way (no reload between kinds of request)', () => assert(seen.filter((b) => b.options).every((b) => JSON.stringify([b.options.num_ctx, b.options.num_thread, b.options.num_gpu]) === JSON.stringify([seen[0].options.num_ctx, seen[0].options.num_thread, seen[0].options.num_gpu]))));
  check('ollama: speed measured', () => assert.strictEqual(t.speed, 100));
  t.device = await local.placement(t);
  check('ollama: model fully on GPU', () => assert.strictEqual(t.device, 'GPU'));

  // CPU only: lighter model, nothing read until the learner looks, then the callee first.
  vram = 0;
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const root = path.join(__dirname, 'fixture');
  const g = await analyze(root); summarizeAll(g);
  const t2 = await local.detect();
  const got = [];
  const ac = new AbortController();
  process.env.CODEARCH_LOCAL_BACKGROUND = 'off';
  const job = local.startJob({ root, graph: g, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-job-')), target: t2, signal: ac.signal, onUpdate: (k, id) => got.push(id) });
  await new Promise((r) => setTimeout(r, 300));
  check('job: on a CPU the lighter model is used', () => assert(t2.device === 'CPU' && t2.model === 'qwen3:0.6b'));
  check('job: with the sweep off nothing is read until asked', () => assert(t2.background === false && got.length === 0));
  delete process.env.CODEARCH_LOCAL_BACKGROUND;
  g.files['src/index.ts'].functions.find((x) => x.name === 'main').tier = 'easy'; // make sure it is not trivial
  job.focus(['src/index.ts#main']);
  await new Promise((r) => setTimeout(r, 300));
  check('job: focus reads the function after its callees', () => assert(got.includes('src/index.ts#main') && got.indexOf('src/greet.ts#greet') < got.indexOf('src/index.ts#main') && got.indexOf('src/greet.ts#greet') >= 0, got.join(',')));
  ac.abort(); await job.done.catch(() => {});
  // By default the CPU reads the whole repository too, on its own.
  const g3 = await analyze(root); summarizeAll(g3);
  const t3 = await local.detect(), got3 = [];
  const job3 = local.startJob({ root, graph: g3, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-job-')), target: t3, onUpdate: (k, id) => got3.push(id) });
  await job3.done;
  check('job: on a CPU the whole repository is read without asking', () => assert(t3.device === 'CPU' && t3.background === true && got3.includes('src/greet.ts#greet') && got3.includes('src/index.ts#main')));
  srv.close();
  delete process.env.CODEARCH_LOCAL_URL;
};
