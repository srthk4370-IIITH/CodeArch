// Home first and the Settings API: masked keys, live apply, local-only mode, nothing written to .env.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

module.exports = async function settingsTests(check) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-settings-'));
  const saved = { ...process.env };
  process.env.CODEARCH_HOME = home;
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'CODEARCH_LOCAL_ONLY', 'CODEARCH_PROVIDER', 'CODEARCH_MODEL', 'CODEARCH_BUDGET', 'CODEARCH_LOCAL_URL']) delete process.env[k];
  process.env.CODEARCH_OLLAMA_MANAGE = 'off';
  const envFile = path.join(home, 'user.env'); fs.writeFileSync(envFile, 'KEEP=me\n');
  process.env.CODEARCH_ENV_FILE = envFile;
  const providers = require('../src/providers');
  const { startServer } = require('../src/server');
  const { server, url } = await startServer({ port: 0, suggest: path.join(__dirname, 'fixture') });
  const origin = url.replace('http://', '');
  const get = (p) => fetch(url + p);
  const post = (p, b) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://${origin}` }, body: JSON.stringify(b) });
  try {
    const st = await (await get('/api/status')).json();
    check('home: with no repository the server stays at home and offers the suggestion', () => assert(st.phase === 'home' && st.repo === null && st.suggest?.name === 'fixture'));
    const noRepo = await get('/api/graph');
    check('home: repository endpoints answer 409, not a crash', () => assert.strictEqual(noRepo.status, 409));

    const s0 = await (await get('/api/settings')).json();
    check('settings: default view has no keys and a budget', () => assert(!s0.keys.openai.set && !s0.keys.anthropic.set && s0.budget === 600000 && s0.localOnly === false && s0.version));

    const key = 'sk-test-ABCDEFGH1234';
    const r1 = await post('/api/settings/save', { keys: { openai: key }, provider: 'openai', budget: 1500000 });
    const body1 = await r1.text();
    const v1 = JSON.parse(body1);
    check('settings: key saved and returned masked (last four only)', () => assert(v1.keys.openai.set && v1.keys.openai.last4 === '1234' && !body1.includes(key)));
    check('settings: applied live to the provider config', () => assert(process.env.OPENAI_API_KEY === key && providers.current() === 'openai' && providers.hasKey('openai') && process.env.CODEARCH_BUDGET === '1500000'));
    const file = path.join(home, 'settings.json');
    check('settings: stored in the user config folder, owner only', () => { assert(fs.existsSync(file)); if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o077, 0); });
    check('settings: the .env file is never rewritten', () => assert.strictEqual(fs.readFileSync(envFile, 'utf8'), 'KEEP=me\n'));
    const setupText = await (await get('/api/setup')).text();
    check('settings: /api/setup does not leak the key', () => assert(!setupText.includes(key)));

    const r2 = await post('/api/settings/save', { localOnly: true });
    const v2 = await r2.json();
    check('settings: local only switches the cloud off while the key stays saved', () => { const v = v2; assert(v.localOnly && v.keys.openai.set); assert(!providers.hasKey('openai') && !require('../src/ai').available() && providers.keyPresent('openai')); });
    await post('/api/settings/save', { localOnly: false });
    check('settings: turning local only off brings the cloud back', () => assert(providers.hasKey('openai')));

    const bad = await post('/api/settings/save', { local: { url: 'file:///etc/passwd' } });
    check('settings: a bad local address is refused', () => assert.strictEqual(bad.status, 400));
    const badKey = await post('/api/settings/save', { keys: { openai: 'has space' } });
    check('settings: a key with spaces is refused', () => assert.strictEqual(badKey.status, 400));
    const unk = await post('/api/settings/test', { provider: 'nope' });
    check('settings: testing an unknown provider is refused', () => assert.strictEqual(unk.status, 400));
    const form = await fetch(url + '/api/settings/save', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: `http://${origin}` }, body: 'localOnly=1' });
    check('settings: save requires JSON', () => assert.strictEqual(form.status, 415));
    const foreign = await fetch(url + '/api/settings/save', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.test' }, body: '{}' });
    check('settings: foreign origin refused', () => assert.strictEqual(foreign.status, 403));

    const l = await post('/api/settings/save', { local: { off: true, model: 'qwen3:1.7b', background: false } });
    const lv = await l.json();
    check('settings: local model choices apply live', () => assert(lv.local.off === true && lv.local.model === 'qwen3:1.7b' && lv.local.background === false && process.env.CODEARCH_LOCAL === '0'));
    const ol = await (await post('/api/settings/ollama', {})).json();
    check('settings: local server listing works when the local model is off', () => assert(ol.up === false && Array.isArray(ol.models) && ol.embed.installCmd.includes('nomic-embed-text')));

    const rm = await post('/api/settings/save', { keys: { openai: '' } });
    const vrm = await rm.json();
    check('settings: a saved key can be removed', () => { const v = vrm; assert(!v.keys.openai.set); assert(!process.env.OPENAI_API_KEY); });
    const unknownClear = await post('/api/settings/clear', { what: 'repo', root: path.join(home, 'nothing') });
    check('settings: only known repositories can be cleared', () => assert.strictEqual(unknownClear.status, 404));
    const none = await post('/api/settings/clear', { what: 'x' });
    check('settings: clear needs a valid target', () => assert.strictEqual(none.status, 400));

    // A repository that is not open yet starts nothing until the user opens it.
    const again = await (await get('/api/status')).json();
    check('home: still at home after all of that', () => assert.strictEqual(again.phase, 'home'));
  } finally {
    await new Promise((r) => server.close(r));
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    if (saved.CODEARCH_HOME === undefined) delete process.env.CODEARCH_HOME; // restored above, never left unset for later suites
    fs.rmSync(home, { recursive: true, force: true });
  }
};
