// Ollama lifecycle against a fake Ollama and a fake spawn: probe, start, unload, never kill one we did not start.
const http = require('http');
const { EventEmitter } = require('events');
const assert = require('assert');

module.exports = async function ollamaLifecycle(check) {
  const ol = require('../src/ollama');
  const unloads = [], preloaded = [];
  const fakeServer = (port) => new Promise((ok) => {
    const s = http.createServer((req, res) => {
      let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        if (req.url === '/api/generate') unloads.push(JSON.parse(b));
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/ps') return res.end(JSON.stringify({ models: preloaded.map((name) => ({ name })) }));
        res.end('{"version":"0"}');
      });
    }).listen(port, '127.0.0.1', () => ok(s));
  });
  const freePort = () => new Promise((ok) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const real = { ...ol.impl };
  const killed = [];
  ol.impl.killSync = (c) => killed.push(c.pid);
  const env0 = process.env.CODEARCH_OLLAMA_MANAGE; delete process.env.CODEARCH_OLLAMA_MANAGE;
  const priv0 = process.env.CODEARCH_OLLAMA_PRIVATE; process.env.CODEARCH_OLLAMA_PRIVATE = 'off'; // cases 1 to 4 use the running one

  // 1. Already running: reported as already, model unloaded on shutdown, process left alone.
  let port = await freePort(); let srv = await fakeServer(port); let url = `http://127.0.0.1:${port}`;
  ol.reset();
  const a = await ol.ensure(url);
  ol.use(url, 'qwen3:1.7b');
  await ol.shutdown();
  check('ollama: running one is reported as already', () => assert.strictEqual(a, 'already'));
  check('ollama: model unloaded on shutdown', () => assert(unloads.some((u) => u.model === 'qwen3:1.7b' && u.keep_alive === 0)));
  check('ollama: a running Ollama we did not start is never killed', () => assert.strictEqual(killed.length, 0));
  // A model the user's Ollama already had loaded (another app uses it) is left loaded.
  ol.reset(); unloads.length = 0; preloaded.push('qwen3:1.7b');
  await ol.ensure(url);
  await ol.use(url, 'qwen3:1.7b'); await ol.use(url, 'qwen3:0.6b');
  const pausedUnload = await ol.unload(url, 'qwen3:1.7b');
  await ol.shutdown();
  check('ollama: a model someone else had loaded is never unloaded', () => assert(!pausedUnload && !unloads.some((u) => u.model === 'qwen3:1.7b')));
  check('ollama: a model CodeArch loaded is unloaded on shutdown', () => assert(unloads.some((u) => u.model === 'qwen3:0.6b' && u.keep_alive === 0)));
  preloaded.length = 0;
  srv.close();

  // 2. Down and not installed.
  port = await freePort(); url = `http://127.0.0.1:${port}`;
  ol.reset(); ol.impl.find = () => null;
  check('ollama: down and not installed is missing', async () => {});
  assert.strictEqual(await ol.ensure(url), 'missing');
  check('ollama: remote address is left alone', () => assert.strictEqual(ol.isLocal('http://example.com:11434'), false));

  // 3. Down, installed: we start it, then stop it.
  ol.reset(); let spawned = null, server2 = null;
  ol.impl.find = () => 'fake-ollama';
  ol.impl.spawn = (bin, args, opts) => {
    spawned = { bin, args, opts };
    const c = new EventEmitter(); c.pid = 4242;
    setTimeout(async () => { server2 = await fakeServer(port); }, 100);
    return c;
  };
  const b = await ol.ensure(url, { wait: 5000 });
  check('ollama: started when down and installed', () => assert.strictEqual(b, 'ours'));
  check('ollama: spawned with serve, hidden, same port', () => assert(spawned.args[0] === 'serve' && spawned.opts.windowsHide && spawned.opts.detached === false && spawned.opts.env.OLLAMA_HOST === `127.0.0.1:${port}`));
  check('ollama: an Ollama CodeArch starts runs lean (flash attention, 8 bit KV cache)', () => assert(spawned.opts.env.OLLAMA_FLASH_ATTENTION === '1' && spawned.opts.env.OLLAMA_KV_CACHE_TYPE === 'q8_0' && spawned.opts.env.LLAMA_ARG_CACHE_RAM === '256' && ol.state().lean));
  check('ollama: settings the person made for Ollama win', () => assert.strictEqual(ol.leanEnv(url, { OLLAMA_KV_CACHE_TYPE: 'f16' }).OLLAMA_KV_CACHE_TYPE, 'f16'));
  ol.use(url, 'm1');
  await ol.shutdown();
  check('ollama: our own process is stopped on shutdown', () => assert.deepStrictEqual(killed, [4242]));
  server2?.close();

  // 4. Installed but never comes up: no stray process, status down.
  ol.reset(); killed.length = 0; port = await freePort(); url = `http://127.0.0.1:${port}`;
  ol.impl.spawn = () => { const c = new EventEmitter(); c.pid = 77; return c; };
  const c = await ol.ensure(url, { wait: 800 });
  check('ollama: start failure is reported as down and cleaned up', () => assert(c === 'down' && killed.includes(77)));

  // 5. Someone else's Ollama is running: CodeArch starts its own lean one on a side port and routes to it.
  delete process.env.CODEARCH_OLLAMA_PRIVATE;
  ol.reset(); killed.length = 0;
  port = await freePort(); srv = await fakeServer(port); url = `http://127.0.0.1:${port}`;
  const side = await freePort(); let sideSrv = null, sideSpawn = null;
  ol.impl.find = () => 'fake-ollama'; ol.impl.freePort = async () => side;
  ol.impl.spawn = (bin, args, opts) => { sideSpawn = opts; const c = new EventEmitter(); c.pid = 5151; setTimeout(async () => { sideSrv = await fakeServer(side); }, 50); return c; };
  const pv = await ol.ensure(url, { wait: 5000 });
  check('ollama: beside a running Ollama, CodeArch runs its own lean one', () => assert(pv === 'private' && sideSpawn.env.OLLAMA_HOST === `127.0.0.1:${side}` && sideSpawn.env.LLAMA_ARG_CACHE_RAM === '256'));
  check('ollama: requests are routed to it, other addresses are not', () => assert(ol.route(url) === `http://127.0.0.1:${side}` && ol.route('http://127.0.0.1:1') === 'http://127.0.0.1:1'));
  check('ollama: asking again reuses it', async () => {});
  assert.strictEqual(await ol.ensure(url), 'private');
  await ol.shutdown();
  check('ollama: quitting stops only the private one', () => assert(killed.includes(5151) && killed.length === 1 && ol.route(url) === url));
  sideSrv?.close(); srv.close();

  Object.assign(ol.impl, real); ol.reset();
  if (env0 !== undefined) process.env.CODEARCH_OLLAMA_MANAGE = env0;
  if (priv0 !== undefined) process.env.CODEARCH_OLLAMA_PRIVATE = priv0; else delete process.env.CODEARCH_OLLAMA_PRIVATE;
};
