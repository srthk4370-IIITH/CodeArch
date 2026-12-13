// Memory governor (src/memory.js) on a fake clock and fake free memory, plus the local job's handling
// of failed calls, prompt fitting, the job context and per-call telemetry.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function memoryTests(check) {
  const mem = require('../src/memory');
  const ease0 = process.env.CODEARCH_EASE; delete process.env.CODEARCH_EASE;
  const set = (mb) => { process.env.CODEARCH_FAKE_FREE_MB = String(mb); };
  try {
    set(5000);
    check('memory: fake available memory is read', () => assert.strictEqual(mem.availableMB(), 5000));
    check('memory: thresholds default to 800 / 1800 MB and resume stays above pause', () => {
      const l = mem.limits({}); assert(l.pause === 800 && l.resume === 1800 && l.critical === 400);
      assert(mem.limits({ CODEARCH_MEM_PAUSE_MB: '2000', CODEARCH_MEM_RESUME_MB: '1000' }).resume >= 2200);
    });
    const unloads = [];
    const fakeOllama = { unload: async (url, m) => { unloads.push(m); return true; } };
    const target = { kind: 'openai', model: 'qwen3:1.7b', now: new Set() }; // openai kind: no /api/ps calls
    const g = new mem.Governor({ target, ollama: fakeOllama, small: 'qwen3:0.6b' });
    g.ollama = fakeOllama; g.lastModelMB = 900;
    // unload() needs an Ollama target; pretend for that step.
    let t = 1_000_000;
    set(600);
    check('memory: a short dip does not pause', async () => {});
    assert.strictEqual(await g.check({ now: t }), null);
    assert.strictEqual(await g.check({ now: t + 5000 }), null);
    check('memory: low for 10 s pauses', async () => {});
    assert.strictEqual(await g.check({ now: t + 10000 }), 'memory');
    check('memory: asked-for work still runs above the critical line', async () => {});
    assert.strictEqual(await g.check({ urgent: true, now: t + 11000 }), null);
    set(300);
    assert.strictEqual(await g.check({ urgent: true, now: t + 11500 }), 'memory');
    set(600);
    // Unload after 20 s paused (only possible for an Ollama target).
    target.kind = 'ollama'; target.url = 'http://127.0.0.1:9';
    await g.check({ now: t + 31000 });
    check('memory: a long pause unloads the model it loaded', () => assert(unloads.includes('qwen3:1.7b') && g.unloaded && g.reloadMB === 900));
    // Room again, but not enough once the model is back: stays paused.
    set(2200);
    await g.check({ now: t + 40000 }); await g.check({ now: t + 75000 });
    check('memory: resume counts the model reload (2200 free - 900 model < 1800)', () => assert(g.paused));
    set(3000);
    await g.check({ now: t + 80000 });
    const early = await g.check({ now: t + 100000 });
    const later = await g.check({ now: t + 111000 });
    check('memory: resumes only after 30 s with room for the model', () => assert(early === 'memory' && later === null && !g.paused));
    check('memory: pause, unload, resume logged', () => assert.deepStrictEqual(g.events.map((e) => e.kind), ['pause', 'unload', 'resume']));
    // On a CPU a smaller installed model comes before any pause.
    const t2 = { kind: 'openai', model: 'qwen3:1.7b', models: ['qwen3:1.7b', 'qwen3:0.6b'], now: new Set() };
    const g2 = new mem.Governor({ target: t2, ollama: fakeOllama, small: 'qwen3:0.6b' });
    set(500); t = 2_000_000;
    await g2.check({ device: 'CPU', now: t }); const r2 = await g2.check({ device: 'CPU', now: t + 10000 });
    check('memory: on a CPU it switches to the smaller model instead of pausing', () => assert(r2 === null && t2.model === 'qwen3:0.6b' && t2.easyModel === 'qwen3:0.6b' && g2.degraded?.why === 'memory'));
    await g2.check({ device: 'CPU', now: t + 15000 }); const r3 = await g2.check({ device: 'CPU', now: t + 25000 });
    check('memory: still low on the smaller model: then it pauses', () => assert.strictEqual(r3, 'memory'));
    mem.session.override = true;
    const r4 = await g2.check({ device: 'CPU', now: t + 26000 });
    mem.session.override = false;
    check('memory: "Run anyway" lifts the pause for the session', () => assert(r4 === null && !g2.paused));
    // The runner grew (llama-server prompt cache): reloaded fresh between requests instead of pausing.
    const t5 = { kind: 'ollama', url: 'http://127.0.0.1:9', model: 'qwen3:1.7b', now: new Set() };
    const g5 = new mem.Governor({ target: t5, ollama: fakeOllama });
    unloads.length = 0; set(1500); t = 3_000_000;
    g5.baseMB = 600; g5.rssMB = 1500;
    const r5 = await g5.check({ device: 'GPU', now: t });
    check('memory: a runner grown by its prompt cache is reloaded fresh, not paused', () => assert(r5 === null && unloads.includes('qwen3:1.7b') && g5.events.some((e) => e.kind === 'recycle' && e.grownMB === 900) && !g5.paused));
    g5.baseMB = 600; g5.rssMB = 1500; unloads.length = 0;
    await g5.check({ device: 'GPU', now: t + 5000 });
    check('memory: not reloaded again within 30 s', () => assert.strictEqual(unloads.length, 0));
    set(6000); g5.baseMB = 600; g5.rssMB = 3000;
    await g5.check({ device: 'GPU', now: t + 40000 });
    check('memory: grown past 2 GB it is reloaded even with room to spare', () => assert(unloads.includes('qwen3:1.7b')));
    process.env.CODEARCH_EASE = 'off';
    check('memory: CODEARCH_EASE=off never waits', async () => {});
    assert.strictEqual(await new mem.Governor({ target: t2 }).check({ now: t }), null);
    delete process.env.CODEARCH_EASE;
  } finally {
    delete process.env.CODEARCH_FAKE_FREE_MB;
    if (ease0 !== undefined) process.env.CODEARCH_EASE = ease0;
  }

  const local = require('../src/local');
  check('ctx: a long prompt is trimmed in the middle to fit the context', () => {
    const user = 'Function: f\nCode:\n' + Array.from({ length: 2000 }, (_, i) => `  line ${i} = compute(${i});`).join('\n');
    const out = local.fitPrompt('sys', user, 2048, 200);
    assert(out.length < user.length && out.length <= (2048 - 200 - 64) * 3 && /cut to fit/.test(out) && out.startsWith('Function: f') && out.endsWith('compute(1999);'));
    assert.strictEqual(local.fitPrompt('sys', 'short', 2048, 200), 'short');
  });
  check('ctx: the job context follows its largest function', () => {
    assert.strictEqual(local.jobCtx([{ line: 1, end: 20, tier: 'easy' }], false), 2048);
    assert.strictEqual(local.jobCtx([{ line: 1, end: 20, tier: 'easy' }], true), 4096);
    assert.strictEqual(local.jobCtx([{ line: 1, end: 200, tier: 'hard' }], false), 4096);
  });

  // A server that fails some calls: no mark, no save, asked again later; per-call telemetry numbers.
  const fails = new Map();
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'qwen3:1.7b' }] }));
      if (req.url === '/api/chat') { const q = JSON.parse(b), n = q.messages[1].content.length; return setTimeout(() => res.end(JSON.stringify({ message: { content: 'Fine answer for this one.' }, prompt_eval_count: n, eval_count: 3 })), n > 15 ? 5 : 60); }
      if (req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); }
      const body = JSON.parse(b), msg = body.messages[1].content;
      if (msg === 'OK') return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
      const name = (msg.match(/Function: (\w+)/) || [])[1];
      if (name === 'never' || (name === 'flaky' && (fails.get('flaky') || 0) < 2)) { fails.set(name, (fails.get(name) || 0) + 1); res.statusCode = 500; return res.end('{}'); }
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ purpose: `Keeps the ${name} work going for the main program loop.`, difficulty: 'easy' }) } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  process.env.CODEARCH_LOCAL_URL = url; process.env.CODEARCH_LOCAL_RETRY_MS = '30';
  try {
    const target = await local.detect();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mem-root-'));
    const names = ['flaky', 'never', 'steady'];
    fs.writeFileSync(path.join(root, 'm.js'), names.map((n) => `function ${n}(a) {\n  if (a > 1) return a + 1;\n  for (const x of a) console.log(x);\n  return a * 2;\n}\n`).join('\n'));
    const mk = (i, name) => ({ name, line: 1 + i * 6, end: 5 + i * 6, out: [], complexity: 3, usesMutable: [], behavior: { effects: ['logs'], changesArgs: [], throws: [] }, tier: 'easy', tierFloor: true });
    const graph = { files: { 'm.js': { path: 'm.js', header: '', state: {}, role: 'lib', layer: 0, deps: [], dependents: [], module: 0, functions: names.map((n, i) => mk(i, n)) } }, fnEdges: [], modules: [], edges: [], stats: {} };
    const ups = [];
    process.env.CODEARCH_LOCAL_BATCH = 'off';
    await local.summarizeRepo({ root, graph, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mem-')), target, onUpdate: (k, id, v) => ups.push([k, id, v]) });
    delete process.env.CODEARCH_LOCAL_BATCH;
    const F = (n) => graph.files['m.js'].functions.find((x) => x.name === n);
    check('job: a call that failed is asked again later and then read', () => assert(/flaky work/.test(F('flaky').llm || '') && F('flaky').read === 'local' && target.stats.deferred >= 1));
    check('job: a function the model never answered is not marked read or sent to the cloud', () => assert(!F('never').read && !F('never').needsCloud && !ups.some((u) => u[0] === 'fn' && u[1] === 'm.js#never')));
    check('job: the rest of the pass goes on (file summary still written)', () => assert(F('steady').read === 'local' && ups.some((u) => u[0] === 'file')));
    // Two chats at once: each telemetry record carries its own token counts.
    const tel = require('../src/telemetry');
    const ot = { kind: 'ollama', url, model: 'qwen3:1.7b' };
    await Promise.all([local.chat(ot, 'sys', 'x'.repeat(10)), local.chat(ot, 'sys', 'y'.repeat(20))]);
    const last = tel.ring.slice(-2).map((e) => e.inTok).sort((a, b) => a - b);
    check('telemetry: concurrent calls keep their own token counts', () => assert.deepStrictEqual(last, [10, 20]));
    check('ctx: requests carry the target context (4096 by default)', () => assert.strictEqual(local.runnerOptions(ot).num_ctx, 4096));
  } finally { srv.close(); delete process.env.CODEARCH_LOCAL_URL; delete process.env.CODEARCH_LOCAL_RETRY_MS; }

  // The server: a function asked for during the grace delay (no job yet) is read once the job starts;
  // /api/local reports memory and accepts "Run anyway".
  const chats = [];
  const fake = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/version') return res.end('{"version":"0.20.0"}');
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'qwen3:1.7b', size: 1.36e9 }] }));
      if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [{ name: 'qwen3:1.7b', size: 1.7e9, size_vram: 1.7e9 }] }));
      if (req.url === '/api/chat') { const q = JSON.parse(b); chats.push(q); return res.end(JSON.stringify({ message: { content: q.format ? JSON.stringify({ purpose: 'Builds the greeting text shown to each visitor of the program.', difficulty: 'easy' }) : 'OK' }, eval_count: 3, eval_duration: 1e8 })); }
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const env0 = { ...process.env };
  Object.assign(process.env, { CODEARCH_LOCAL_URL: `http://127.0.0.1:${fake.address().port}`, CODEARCH_LOCAL_DELAY_MS: '600', CODEARCH_LOCAL_BACKGROUND: 'off', CODEARCH_LOCAL_DEVICE: 'cpu' });
  const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ca-mem-srv-')), 'fixture');
  fs.cpSync(path.join(__dirname, 'fixture'), fixture, { recursive: true, filter: (p) => path.basename(p) !== '.codearch' });
  const { startServer } = require('../src/server');
  const { server, url: base } = await startServer({ root: fixture, port: 0 });
  try {
    const get = async (p) => (await fetch(base + p)).json();
    const post = async (p, body) => fetch(base + p, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    for (let i = 0; i < 200 && (await get('/api/status')).phase !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
    const early = await (await post('/api/local/focus', { ids: ['src/index.ts#main'] })).json().catch(() => ({}));
    let L = {};
    for (let i = 0; i < 100; i++) { L = await get('/api/local?since=0'); if ((L.updates || []).some((u) => u.id === 'src/index.ts#main')) break; await new Promise((r) => setTimeout(r, 100)); }
    check('server: a function asked for before the model is ready is queued, then read', () => assert(early.queued === true && L.updates.some((u) => u.kind === 'fn' && u.id === 'src/index.ts#main'), JSON.stringify({ early, status: L.status })));
    check('server: requests use the job context, not 8192', () => assert(chats.length && chats.every((c) => c.options.num_ctx <= 4096)));
    check('server: /api/local reports memory: free, model, thresholds', () => assert(L.mem && typeof L.mem.freeMB === 'number' && L.mem.pauseMB === 800 && L.mem.small === 'qwen3:0.6b' && L.mem.smallInstalled === false));
    const since = L.seq, later = await get('/api/local?since=' + since);
    check('server: updates since a sequence number come from the ring', () => assert(Array.isArray(later.updates) && later.updates.every((u) => u.seq > since)));
    const ov = await (await post('/api/local/action', { action: 'override' })).json();
    const sm = await (await post('/api/local/action', { action: 'small' })).json();
    check('server: "Run anyway" accepted; smaller model not installed asks to install it', () => assert(ov.ok && sm.ok === false && sm.install === 'qwen3:0.6b'));
    require('../src/memory').session.override = false;
  } finally {
    await new Promise((r) => server.close(r));
    fake.close();
    for (const k of ['CODEARCH_LOCAL_URL', 'CODEARCH_LOCAL_DELAY_MS', 'CODEARCH_LOCAL_BACKGROUND', 'CODEARCH_LOCAL_DEVICE']) { if (env0[k] === undefined) delete process.env[k]; else process.env[k] = env0[k]; }
  }
};
