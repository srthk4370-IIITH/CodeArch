// HTTP checks against a real server on test/fixture: access rules, errors, content types.
const path = require('path');
const assert = require('assert');

module.exports = async function serverTests(check) {
  // A private copy of the fixture: runs at the same time never share its .codearch folder.
  const fs = require('fs');
  const fixture = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'ca-server-')), 'fixture');
  fs.cpSync(path.join(__dirname, 'fixture'), fixture, { recursive: true, filter: (p) => path.basename(p) !== '.codearch' });
  process.env.CODEARCH_LOCAL_URL = 'http://127.0.0.1:9'; // no real local model: the local job ends at once
  const { startServer } = require('../src/server');
  const { server, url } = await startServer({ root: fixture, port: 0 });
  const origin = url.replace('http://', '');

  const get = (p, headers = {}) => fetch(url + p, { headers });
  const post = (p, body, headers = {}) => fetch(url + p, { method: 'POST', headers: { Origin: `http://${origin}`, ...headers }, body });

  // Wait for the worker to finish the analysis.
  for (let i = 0; i < 200; i++) {
    const s = await (await get('/api/status')).json();
    if (s.phase === 'ready' || s.phase === 'error') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const status = await (await get('/api/status')).json();
  check('server: analysis reaches ready', () => assert.strictEqual(status.phase, 'ready'));

  const graph = await (await get('/api/graph')).json();
  check('server: graph served', () => assert(graph.files['src/index.ts']));

  const inside = await get('/api/file?path=' + encodeURIComponent('src/greet.ts'));
  check('server: file inside the repo is served', () => assert.strictEqual(inside.status, 200));
  const outside = await get('/api/file?path=' + encodeURIComponent('../fixture-x/secret.txt'));
  check('server: file outside the repo is refused', () => assert.strictEqual(outside.status, 403));
  const sibling = await get('/api/file?path=' + encodeURIComponent('../fixture-sibling'));
  check('server: sibling folder with a shared prefix is refused', () => assert.strictEqual(sibling.status, 403));
  const missing = await get('/api/file?path=' + encodeURIComponent('src/nope.ts'));
  check('server: missing file is 404, not 500', () => assert.strictEqual(missing.status, 404));
  const dir = await get('/api/file?path=' + encodeURIComponent('src'));
  check('server: a directory is not readable as a file', () => assert.strictEqual(dir.status, 404));

  const foreign = await post('/api/open', JSON.stringify({ target: '.' }), { Origin: 'http://evil.test', 'Content-Type': 'application/json' });
  check('server: foreign origin refused on POST', () => assert.strictEqual(foreign.status, 403));
  // fetch() will not let us forge Host, so this one goes through the raw client.
  const rawStatus = (host) => new Promise((ok) => {
    const req = require('http').request({ host: '127.0.0.1', port: Number(origin.split(':')[1]), path: '/api/status', headers: { Host: host } }, (r) => { r.resume(); ok(r.statusCode); });
    req.end();
  });
  const badHost = await rawStatus('evil.test');
  const goodHost = await rawStatus('localhost:1');
  check('server: non-local Host refused', () => assert.strictEqual(badHost, 403));
  check('server: local Host accepted', () => assert.strictEqual(goodHost, 200));

  // Form-encoded POSTs are what a cross-site <form> can send: every POST must reject them.
  for (const p of ['/api/open', '/api/ask', '/api/knowledge', '/api/setup/save']) {
    const r = await post(p, 'target=.', { 'Content-Type': 'application/x-www-form-urlencoded' });
    check(`server: ${p} requires JSON`, () => assert.strictEqual(r.status, 415));
  }

  const noAi = await post('/api/ask', JSON.stringify({ question: 'hi' }), { 'Content-Type': 'application/json' });
  const noAiBody = await noAi.json();
  check('server: ask without a key explains how to set it up', () => assert(noAi.status === 400 && /Settings/.test(noAiBody.error)));

  const search = await (await get('/api/search?q=greet')).json();
  check('server: search returns ranked files', () => assert(search.some((x) => x.file === 'src/greet.ts')));
  const page = await get('/');
  check('server: UI served as html', () => assert(page.ok && /text\/html/.test(page.headers.get('content-type'))));
  const escape = await get('/../package.json');
  check('server: web root cannot be escaped', () => assert(escape.status === 404 || escape.status === 403));

  // Latency: compressed graph without the fields the browser never reads, and an instant reopen.
  const raw = await new Promise((ok) => require('http').get(url + '/api/graph', { headers: { 'Accept-Encoding': 'gzip' } }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => ok({ headers: r.headers, body: Buffer.concat(c) })); }));
  check('server: graph is sent gzip compressed', () => assert.strictEqual(raw.headers['content-encoding'], 'gzip'));
  const g = JSON.parse(require('zlib').gunzipSync(raw.body).toString());
  check('server: graph sent to the browser leaves out unused fields', () => { const f = g.files['src/greet.ts']; assert(f && !('strings' in f) && f.functions.every((fn) => !fn.behavior || Object.keys(fn.behavior).join() === 'apis')); });
  const cyJs = await (await get('/vendor/cytoscape.js')).text();
  check('server: cytoscape frames go through the hidden-map gate', () => assert(cyJs.includes('c.cyRaf||c.requestAnimationFrame')));
  await new Promise((r) => server.close(r));
  const again = await startServer({ root: fixture, port: 0 });
  let st2 = {};
  for (let i = 0; i < 40 && st2.phase !== 'ready'; i++) { st2 = await (await fetch(again.url + '/api/status')).json(); if (st2.phase !== 'ready') await new Promise((r) => setTimeout(r, 50)); }
  check('server: reopening an unchanged repo uses the saved analysis', () => assert(st2.phase === 'ready' && st2.cached === true));
  await new Promise((r) => again.server.close(r));
  try { fs.rmSync(path.dirname(fixture), { recursive: true, force: true }); } catch {}
};
