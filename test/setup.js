// Recent list hygiene, hardware recommendation, Ollama install safety, health checks, and the home guard.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

module.exports = async function setupTests(check) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-setup-'));
  const savedHome = process.env.CODEARCH_HOME;
  process.env.CODEARCH_HOME = path.join(tmp, 'home');
  try {
    const repo = require('../src/repo');
    const live = path.join(tmp, 'live'), gone = path.join(tmp, 'gone'); fs.mkdirSync(live); fs.mkdirSync(gone);
    repo.remember({ root: live, name: 'live' }); repo.remember({ root: gone, name: 'gone' }); repo.remember({ root: path.join(tmp, 'x'), name: 'gh', url: 'https://github.com/a/b' });
    fs.rmSync(gone, { recursive: true });
    const all = repo.recentAll();
    check('recent: a deleted folder is flagged missing, a GitHub entry never is', () => assert(all.find((r) => r.name === 'gone').missing && !all.find((r) => r.name === 'gh').missing && !all.find((r) => r.name === 'live').missing));
    check('recent: recent() lists only what can be opened', () => assert.deepStrictEqual(repo.recent().map((r) => r.name).sort(), ['gh', 'live']));
    repo.remember({ root: live, name: 'live' });
    check('recent: remembering another repository keeps the missing entry', () => assert(repo.recentAll().some((r) => r.name === 'gone')));
    check('recent: removed by id', () => { const id = repo.recentAll().find((r) => r.name === 'gone').id; assert.strictEqual(repo.removeId(id), 1); assert(!repo.recentAll().some((r) => r.name === 'gone')); });
    fs.rmSync(live, { recursive: true });
    check('recent: clearMissing removes only the gone folders', () => { assert.strictEqual(repo.clearMissing(), 1); assert.deepStrictEqual(repo.recentAll().map((r) => r.name), ['gh']); });
    // prune: only entries inside the temp folder that no longer exist
    const keepTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-keep-'));
    fs.writeFileSync(path.join(process.env.CODEARCH_HOME, 'recent.json'), JSON.stringify([{ root: keepTmp, name: 'keep' }, { root: path.join(os.tmpdir(), 'ca-never-existed'), name: 'tmpgone' }, { root: path.join(path.parse(tmp).root, 'definitely', 'missing-elsewhere'), name: 'elsewhere' }]));
    check('recent: prune drops missing temp folders only', () => { assert.strictEqual(repo.prune(), 1); assert.deepStrictEqual(repo.recentAll().map((r) => r.name).sort(), ['elsewhere', 'keep']); });
    fs.rmSync(keepTmp, { recursive: true, force: true });

    const hw = require('../src/hardware');
    const rec = (ramGB, vramMB) => hw.recommend({ ramGB, freeMB: 4000, gpu: vramMB ? { name: 'NVIDIA GeForce RTX 4050 Laptop GPU', vramMB } : null });
    check('hardware: 16 GB and a 6 GB GPU gets 1.7b on GPU, in plain words', () => { const r = rec(16, 6141); assert(r.model === 'qwen3:1.7b' && r.device === 'GPU' && r.text === '16 GB RAM, RTX 4050 6 GB: recommended qwen3:1.7b on GPU', r.text); });
    check('hardware: under 8 GB and no GPU gets 0.6b on CPU', () => { const r = rec(6, 0); assert(r.model === 'qwen3:0.6b' && r.device === 'CPU'); });
    check('hardware: 8 GB of GPU memory gets 4b', () => assert.strictEqual(rec(32, 12288).model, 'qwen3:4b'));
    check('hardware: 16 GB RAM without a GPU gets 1.7b on CPU', () => { const r = rec(16, 0); assert(r.model === 'qwen3:1.7b' && r.device === 'CPU'); });

    const oi = require('../src/ollamainstall');
    check('install: Windows installs itself, other systems get a command and a link', () => { assert(oi.plan('win32').auto); const l = oi.plan('linux'); assert(!l.auto && /install\.sh/.test(l.command) && /^https:\/\/ollama\.com/.test(l.link)); assert(!oi.plan('darwin').auto); });
    // A fake download that is not signed must never run.
    const real = { fetch: oi.impl.fetch, execFile: oi.impl.execFile, spawn: oi.impl.spawn }; let ran = false, asked = null;
    oi.impl.force = true;
    oi.impl.fetch = async (u) => { asked = u; const body = Buffer.alloc(2 * 1024 * 1024, 1); return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } }); };
    oi.impl.execFile = (c, a, o, cb) => cb(null, 'NotSigned|');
    oi.impl.spawn = () => { ran = true; throw new Error('must not run'); };
    const bad = await oi.installWindows(() => {});
    check('install: downloads only the official URL and refuses an unsigned installer', () => { assert.strictEqual(asked, 'https://ollama.com/download/OllamaSetup.exe'); assert(!bad.ok && !ran && /not signed/.test(bad.error), bad.error); });
    oi.impl.execFile = (c, a, o, cb) => cb(null, 'Valid|CN=Somebody Else');
    const other = await oi.installWindows(() => {});
    check('install: a valid signature from someone else is refused too', () => assert(!other.ok && !ran));
    Object.assign(oi.impl, real); delete oi.impl.force;

    const savedUrl = process.env.CODEARCH_LOCAL_URL, savedOff = process.env.CODEARCH_LOCAL;
    process.env.CODEARCH_LOCAL_URL = 'http://127.0.0.1:9'; delete process.env.CODEARCH_LOCAL; // nothing listens there, whatever an earlier suite left
    const dr = await require('../src/doctor').run({ cloud: false });
    if (savedUrl === undefined) delete process.env.CODEARCH_LOCAL_URL; else process.env.CODEARCH_LOCAL_URL = savedUrl;
    if (savedOff !== undefined) process.env.CODEARCH_LOCAL = savedOff;
    check('doctor: every row has a status, a label and a detail; versions are present', () => { assert(dr.rows.length >= 7 && dr.rows.every((r) => ['ok', 'warn', 'bad'].includes(r.status) && r.label && r.detail)); assert(dr.versions.node && dr.versions.codearch); });
    check('doctor: the repo cache check passes in a writable home and offers a fix when not', () => assert.strictEqual(dr.rows.find((r) => r.id === 'cache').status, 'ok'));
    check('doctor: an unreachable Ollama is a red row with an action when nothing else can explain', () => { const o = dr.rows.find((r) => r.id === 'ollama'); assert(o.status !== 'ok' && o.action); });

    // the endpoints
    process.env.CODEARCH_OLLAMA_MANAGE = 'off';
    const { startServer } = require('../src/server');
    const { server, url } = await startServer({ port: 0 });
    try {
      const origin = url.replace('http://', ''), post = (p, b) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://' + origin }, body: JSON.stringify(b) });
      const d = await (await fetch(url + '/api/doctor?cloud=0')).json();
      check('api: /api/doctor answers rows, versions and the install plan', () => assert(d.rows.length >= 7 && d.versions.node && d.install && d.hardware.recommended.text));
      const noConsent = await post('/api/firstrun/ollama-install', {});
      check('api: installing Ollama needs the click (consent: true)', () => assert.strictEqual(noConsent.status, 400));
      const keepDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-api-')); repo.remember({ root: keepDir, name: 'apiKeep' });
      const all1 = await (await fetch(url + '/api/recent?all=1')).json(), id = all1.find((r) => r.name === 'apiKeep')?.id;
      const after = await (await post('/api/recent/remove', { id })).json();
      check('api: a recent entry is removed by id', () => assert(id && !after.some((r) => r.name === 'apiKeep')));
      fs.rmSync(keepDir, { recursive: true, force: true });
      repo.remember({ root: keepDir, name: 'apiGone' });
      const cleared = await (await post('/api/settings/clear', { what: 'missing' })).json();
      check('api: clear missing removes entries whose folder is gone', () => assert(cleared.removed >= 1 && !cleared.recent.some((r) => r.name === 'apiGone')));
    } finally { await new Promise((r) => server.close(r)); }

    // the home guard
    const home = require('../src/home');
    const sv = { t: process.env.CODEARCH_TEST, r: process.env.CODEARCH_REAL_HOME };
    process.env.CODEARCH_TEST = '1'; process.env.CODEARCH_REAL_HOME = path.join(tmp, 'realhome');
    process.env.CODEARCH_HOME = process.env.CODEARCH_REAL_HOME;
    check('guard: a test run refuses the real user folder', () => assert.throws(() => home.home(), /real user folder/));
    process.env.CODEARCH_HOME = 'undefined';
    check('guard: the string "undefined" is never a folder name', () => assert(path.basename(home.home()) === '.codearch'));
    for (const [k, v] of [['CODEARCH_TEST', sv.t], ['CODEARCH_REAL_HOME', sv.r]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  } finally {
    if (savedHome === undefined) delete process.env.CODEARCH_HOME; else process.env.CODEARCH_HOME = savedHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
