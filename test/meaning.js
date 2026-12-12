// Search by meaning against a fake embedding server: vectors saved and reused, best match first.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function meaningTests(check) {
  const { MeaningIndex, pickModel } = require('../src/meaning');
  const p1 = await pickModel({ models: ['qwen3:1.7b', 'all-minilm:latest', 'nomic-embed-text:latest'] }), p2 = await pickModel({ models: ['qwen2.5-coder:1.5b'] });
  check('meaning: embedding models picked from the ladder, chat models never', () => assert(p1 === 'nomic-embed-text:latest' && p2 === null));
  // Toy embeddings: one axis per topic word.
  const AX = ['gpu', 'toml', 'route', 'cache'];
  let calls = 0;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const { input } = JSON.parse(b); calls += input.length;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ embeddings: input.map((t) => AX.map((w) => (t.toLowerCase().includes(w) ? 1 : 0.01))) }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const target = { kind: 'ollama', url: `http://127.0.0.1:${srv.address().port}`, models: ['nomic-embed-text'] };
  const graph = { files: {
    'a.js': { path: 'a.js', functions: [{ name: 'checkDevice', llm: 'Looks at the GPU memory before loading the model.' }, { name: 'readConfig', summary: 'Parses a toml file into settings.' }] },
    'b.js': { path: 'b.js', functions: [{ name: 'serve', llm: 'Answers each route of the web server.' }] },
  } };
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-meaning-'));
  const idx = new MeaningIndex({ graph, cacheDir, target });
  const r = await idx.search('is the gpu busy');
  check('meaning: best match by meaning first', () => assert.strictEqual(r.results[0].name, 'checkDevice'));
  const before = calls;
  const idx2 = new MeaningIndex({ graph, cacheDir, target });
  await idx2.build();
  check('meaning: saved vectors reused, nothing embedded again', () => assert.strictEqual(calls, before));
  graph.files['b.js'].functions[0].llm = 'Answers each route and keeps a cache.';
  await idx2.build();
  check('meaning: only a changed line is embedded again', () => assert.strictEqual(calls, before + 1));
  srv.close();
  fs.rmSync(cacheDir, { recursive: true, force: true });
};
