// The built-in engine (src/engine.js): verified downloads with resume, device choice, the front's routing
// and its refusals, idle stop, the memory view, and local.detect using it. A fake llama-server stands in.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');

module.exports = async function engineTests(check) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-engine-'));
  const saved = { home: process.env.CODEARCH_HOME, bin: process.env.CODEARCH_ENGINE_BIN, idle: process.env.CODEARCH_ENGINE_IDLE_MS, mode: process.env.CODEARCH_ENGINE, url: process.env.CODEARCH_LOCAL_URL, model: process.env.CODEARCH_LOCAL_MODEL, dev: process.env.CODEARCH_LOCAL_DEVICE };
  process.env.CODEARCH_HOME = path.join(tmp, 'home');
  delete process.env.CODEARCH_LOCAL_MODEL; delete process.env.CODEARCH_LOCAL_DEVICE;
  const E = require('../src/engine');
  const fake = path.join(__dirname, 'fixtures', 'fake-llama-server.js');
  const real = { spawn: E.impl.spawn, spawnSync: E.impl.spawnSync, fetch: E.impl.fetch, bin: E.impl.bin };
  // The fake server runs under node: every spawn of "the binary" becomes node + the fake script.
  E.impl.spawn = (bin, args, o) => spawn(process.execPath, [fake, ...args], { ...o, cwd: undefined });
  E.impl.spawnSync = (bin, args, o) => spawnSync(process.execPath, [fake, ...args], { ...o, cwd: undefined });
  let srv;
  try {
    // ---- not installed ----
    E.reset();
    check('engine: nothing installed means not usable', () => { const s = E.status(); assert(!s.server && !s.ready && s.models.length === 0 && !E.usable()); });

    // ---- download: verify, resume, reject ----
    const blob = crypto.randomBytes(300000), sha = crypto.createHash('sha256').update(blob).digest('hex');
    let honorRange = true, lastRange = null;
    srv = http.createServer((req, res) => {
      lastRange = req.headers.range || null;
      const m = /bytes=(\d+)-/.exec(req.headers.range || '');
      if (m && honorRange) { const from = +m[1]; res.writeHead(206, { 'Content-Length': blob.length - from }); return res.end(blob.subarray(from)); }
      res.writeHead(200, { 'Content-Length': blob.length }); res.end(blob);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${srv.address().port}/f.gguf`, dl = path.join(tmp, 'dl');
    const d1 = path.join(dl, 'a.gguf'); await E.download(url, d1, blob.length, sha);
    check('download: whole file, verified, renamed into place', () => assert(fs.readFileSync(d1).equals(blob) && !fs.existsSync(d1 + '.part')));
    const d2 = path.join(dl, 'b.gguf'); fs.mkdirSync(dl, { recursive: true }); fs.writeFileSync(d2 + '.part', blob.subarray(0, 120000));
    await E.download(url, d2, blob.length, sha);
    check('download: a partial file resumes with a Range request', () => assert(lastRange === 'bytes=120000-' && fs.readFileSync(d2).equals(blob)));
    honorRange = false; const d3 = path.join(dl, 'c.gguf'); fs.writeFileSync(d3 + '.part', blob.subarray(0, 50000));
    await E.download(url, d3, blob.length, sha);
    check('download: a server that ignores the range starts over', () => assert(fs.readFileSync(d3).equals(blob)));
    honorRange = true;
    let err = null; const d4 = path.join(dl, 'd.gguf');
    try { await E.download(url, d4, blob.length, 'f'.repeat(64)); } catch (e) { err = e; }
    check('download: a checksum mismatch is refused and the part removed', () => assert(err && /checksum/.test(err.message) && !fs.existsSync(d4) && !fs.existsSync(d4 + '.part')));
    err = null; try { await E.download(url, path.join(dl, 'e.gguf'), blob.length + 10, sha); } catch (e) { err = e; }
    check('download: a short download is reported, kept for resume', () => assert(err && /incomplete/.test(err.message) && fs.existsSync(path.join(dl, 'e.gguf.part'))));

    // ---- installed by hand: fake binary, model files ----
    process.env.CODEARCH_ENGINE_BIN = path.join(tmp, 'llama-server.exe'); fs.writeFileSync(process.env.CODEARCH_ENGINE_BIN, '');
    const md = path.join(process.env.CODEARCH_HOME, 'models'); fs.mkdirSync(md, { recursive: true });
    fs.writeFileSync(path.join(md, E.MODELS['qwen3:1.7b'].file), 'gguf'); fs.writeFileSync(path.join(md, E.MODELS['nomic-embed-text'].file), 'gguf');
    check('engine: usable once the server and a chat model are there', () => assert(E.usable() && E.status().ready && E.installedModels().includes('qwen3:1.7b')));

    // ---- device choice ----
    check('devices: parsed from --list-devices', () => { const d = E.devices(); assert(d.length === 2 && d[1].freeMB === 5152); });
    check('devices: the discrete GPU, never the integrated one with more shared memory', () => assert.strictEqual(E.pickDevice('qwen3:1.7b')?.id, 'Vulkan1'));
    process.env.FAKE_DEVICES = '  Vulkan0: Intel(R) UHD Graphics (8006 MiB, 7350 MiB free)\n';
    check('devices: only an integrated GPU means the CPU', () => assert.strictEqual(E.pickDevice('qwen3:1.7b'), null));
    process.env.FAKE_DEVICES = '  Vulkan0: NVIDIA GeForce GTX 1050 (2048 MiB, 900 MiB free)\n';
    check('devices: a GPU without room for the model means the CPU', () => assert.strictEqual(E.pickDevice('qwen3:1.7b'), null));
    process.env.FAKE_DEVICES = '  MTL0: Apple M2 (10922 MiB, 10922 MiB free)\n';
    check('devices: Apple silicon is used', () => assert.strictEqual(E.pickDevice('qwen3:1.7b')?.id, 'MTL0'));
    delete process.env.FAKE_DEVICES;
    const a = E.argsFor('qwen3:1.7b', 1234, 'k', { id: 'Vulkan1' }).join(' '), ae = E.argsFor('nomic-embed-text', 1, 'k', null).join(' ');
    check('args: lean, local only, keyed, no web page, other origins refused', () => assert(/--host 127\.0\.0\.1/.test(a) && /--api-key k/.test(a) && /--cors-origins localhost/.test(a) && /--no-webui/.test(a) && /-c 4096/.test(a) && /--cache-ram 256/.test(a) && /-ctk q8_0/.test(a) && /-np 1/.test(a) && /-dev Vulkan1/.test(a) && /--alias qwen3:1\.7b/.test(a)));
    check('args: the embedding server, on the CPU when no GPU is picked', () => assert(/--embeddings/.test(ae) && /-ngl 0/.test(ae) && /-dev none/.test(ae)));

    // ---- the front ----
    process.env.CODEARCH_ENGINE_IDLE_MS = '8000';
    const base = await E.start(), port = +new URL(base).port;
    const post = (p, b, h = {}) => E.impl.fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) });
    const models = await (await E.impl.fetch(base + '/v1/models')).json();
    check('front: lists the installed models by their Ollama names', () => assert.deepStrictEqual(models.data.map((m) => m.id).sort(), ['nomic-embed-text', 'qwen3:1.7b']));
    const chat = await (await post('/v1/chat/completions', { model: 'qwen3:1.7b:latest', messages: [{ role: 'user', content: 'hi' }] })).json();
    check('front: a chat request reaches its model server with the key', () => assert(/Adds two numbers/.test(chat.choices[0].message.content)));
    const stream = await (await post('/v1/chat/completions', { model: 'qwen3:1.7b', stream: true, messages: [] })).text();
    check('front: streams pass through', () => assert(/data: \[DONE\]/.test(stream)));
    const emb = await (await post('/v1/embeddings', { model: 'nomic-embed-text', input: ['short', 'y'.repeat(9000)] })).json();
    check('front: a long embedding input is cut to the window by the tokenizer', () => assert(emb.data?.length === 2 && emb.data[1].embedding[0] === 2032));
    const two = E.status().children.map((c) => c.model).sort();
    check('front: one server per model', () => assert.deepStrictEqual(two, ['nomic-embed-text', 'qwen3:1.7b']));
    check('front: each model server on its own port', () => { const ps = E.status().children.map((c) => c.port); assert(ps.length === 2 && ps[0] !== ps[1]); });
    const fromPage = await E.impl.fetch(base + '/v1/models', { headers: { Origin: 'https://example.com' } });
    const rebound = await new Promise((ok) => http.get({ host: '127.0.0.1', port, path: '/v1/models', headers: { Host: 'evil.example:' + port } }, (r) => { r.resume(); ok(r.statusCode); }));
    const unknown = await post('/v1/chat/completions', { model: 'llama9:70b', messages: [] });
    const wrongKind = await post('/v1/embeddings', { model: 'qwen3:1.7b', input: 'x' });
    check('front: refuses browsers, other host names, unknown models and the wrong kind', () => assert.deepStrictEqual([fromPage.status, rebound, unknown.status, wrongKind.status], [403, 403, 404, 400]));
    const kid = E.status().children.find((c) => c.model === 'qwen3:1.7b');
    const direct = await E.impl.fetch(`http://127.0.0.1:${kid.port}/v1/chat/completions`, { method: 'POST', body: '{}' });
    check('model server: refuses a request without its key', () => assert.strictEqual(direct.status, 401));
    const mem = await E.adapter.models();
    check('memory view: each running model with its resident memory', () => assert(mem.length === 2 && mem.every((m) => typeof m.ramMB === 'number' && m.rss)));
    await E.adapter.unload(base, 'nomic-embed-text');
    check('memory: unload stopped the embedding server, the chat one runs', () => assert.deepStrictEqual(E.status().children.map((c) => c.model), ['qwen3:1.7b']));
    await new Promise((r) => setTimeout(r, 10000));
    check('idle: a model server stops after its idle time', () => assert.strictEqual(E.status().children.length, 0));
    const again = await (await post('/v1/chat/completions', { model: 'qwen3:1.7b', messages: [] })).json();
    check('idle: the next request starts it again', () => assert(again.choices?.length === 1));

    // ---- local.detect uses it ----
    process.env.CODEARCH_ENGINE = 'on';
    const local = require('../src/local');
    const t = await local.detect();
    check('detect: the built-in engine as an OpenAI compatible target', () => assert(t.ok && t.engine && t.kind === 'openai' && t.model === 'qwen3:1.7b' && t.url === base && t.models.includes('nomic-embed-text')));
    const placed = await local.placement?.(t);
    check('detect: placement comes from the engine', () => assert(placed === 'GPU' || placed === 'CPU' || placed === null));
    process.env.CODEARCH_ENGINE = 'off';
    check('engine: off means never used', () => assert(!E.usable()));
  } finally {
    E.stop();
    Object.assign(E.impl, real);
    srv?.close();
    for (const [k, v] of Object.entries({ CODEARCH_HOME: saved.home, CODEARCH_ENGINE_BIN: saved.bin, CODEARCH_ENGINE_IDLE_MS: saved.idle, CODEARCH_ENGINE: saved.mode, CODEARCH_LOCAL_URL: saved.url, CODEARCH_LOCAL_MODEL: saved.model, CODEARCH_LOCAL_DEVICE: saved.dev })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
