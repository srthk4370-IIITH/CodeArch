// The storage layout: <repo>/.codearch (compact stores), the user cache, migration from older layouts,
// progress split, garbage collection, sizes and clearing, packed store behavior, telemetry.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const zlib = require('zlib');

module.exports = async function storeTests(check) {
  const store = require('../src/store');
  const repo = require('../src/repo');
  const { PackedStore, packVec, unpackVec } = require('../src/pack');
  const sums = require('../src/sums');
  const { Applied } = require('../src/applied');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-store-'));
  const dir = path.join(tmp, 'fixture');
  fs.cpSync(path.join(__dirname, 'fixture'), dir, { recursive: true, filter: (s) => path.basename(s) !== '.codearch' });
  const cdir = repo.cacheDirFor(dir);

  // A repository saved by the previous version (format 1), with a visit log and progress.
  const dot = path.join(dir, '.codearch'); fs.mkdirSync(dot);
  fs.writeFileSync(path.join(dot, 'manifest.json'), JSON.stringify({ version: 1, createdAt: '2026-01-01T00:00:00.000Z', tool: 'codearch' }));
  fs.writeFileSync(path.join(dot, 'README.md'), 'This folder is made by CodeArch to remember what it learned about this repository.\n');
  const raw = JSON.stringify({ purpose: 'Greets a visitor and counts the greeting.', difficulty: 'easy' });
  fs.writeFileSync(path.join(dot, 'local-summaries.json'), JSON.stringify({ aaaaaaaaaaaaaaaa: raw, bbbbbbbbbbbbbbbb: 'A plain sentence from the model.' }));
  fs.writeFileSync(path.join(dot, 'cloud-summaries.json'), JSON.stringify({ cccccccccccccccc: { purpose: 'Adds two numbers.', how: '' } }));
  fs.writeFileSync(path.join(dot, 'applied.json'), JSON.stringify({ 'src/greet.ts#greet': { h: 'abcdef012345', llm: 'Greets a visitor and counts the greeting.', by: 'local', read: 'local' }, 'file:src/greet.ts': { llm: 'Greetings.', deps: 2 } }));
  fs.writeFileSync(path.join(dot, 'visits.json'), '{"last":{"at":1}}');
  fs.writeFileSync(path.join(dot, 'progress.json'), JSON.stringify({ chapters: ['run'], studied: ['a'], notes: { a: { text: 'mine', at: 'x' } } }));
  store.reset();
  const d = store.dirFor(dir);
  const mig = store.lastMigration();
  check('store: lives in <repo>/.codearch', () => assert.strictEqual(d, path.join(dir, '.codearch')));
  check('store: an older layout is converted and validated, old files removed', () => {
    assert(mig && mig.ok && mig.from === 1, JSON.stringify(mig));
    for (const f of ['applied.json', 'local-summaries.json', 'cloud-summaries.json', 'visits.json', 'progress.json']) assert(!fs.existsSync(path.join(d, f)), f + ' should be gone');
    assert(fs.existsSync(path.join(d, 'summaries.json')) || fs.existsSync(path.join(d, 'summaries.json.gz')));
  });
  check('store: a backup of the old files is kept outside the repository', () => assert(fs.existsSync(path.join(cdir, 'backup-v1', 'applied.json')) && !path.join(cdir).startsWith(dir)));
  check('store: manifest and README written', () => {
    const m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
    assert(m.version === 3 && m.format === 'codearch-store' && m.tool === 'codearch' && m.created === '2026-01-01');
    const readme = fs.readFileSync(path.join(d, 'README.md'), 'utf8');
    assert(/commit/i.test(readme) && /\.gitignore/.test(readme) && readme.split('\n').filter(Boolean).length >= 8);
  });
  check('store: the repo .gitignore is never edited', () => assert(!fs.existsSync(path.join(dir, '.gitignore')) || !/\.codearch/.test(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'))));
  check('store: converted answers read back through the new stores', () => {
    const fresh = new PackedStore(path.join(d, 'summaries'));
    assert.strictEqual(sums.decRaw(fresh.get('local', 'aaaaaaaaaaaa')), raw);
    assert.strictEqual(fresh.get('local', 'bbbbbbbbbbbb'), 'A plain sentence from the model.');
    assert.deepStrictEqual(sums.decCloud(fresh.get('cloud', 'cccccccccccc')), { purpose: 'Adds two numbers.', how: '' });
    assert.strictEqual(fresh.get('fn', 'abcdef012345')[0], 'Greets a visitor and counts the greeting.');
  });
  check('store: visits moved to the cache folder, personal progress too, notes stay with the repo', () => {
    assert(fs.existsSync(path.join(cdir, 'visits.json')));
    const p = store.readProgress(dir);
    assert(p.chapters.join() === 'run' && p.studied.join() === 'a' && p.notes.a.text === 'mine');
    assert(!('notes' in JSON.parse(fs.readFileSync(path.join(cdir, 'progress.json'), 'utf8'))));
  });
  store.reset(); store.dirFor(dir);
  check('store: a second open does not convert again', () => assert(Date.now() - Date.parse(store.lastMigration().at) > 0 && fs.existsSync(path.join(d, 'manifest.json'))));
  store.writeProgress(dir, { chapters: ['run', 'read'], notes: { a: { text: 'hi', at: 'x' } }, bogus: [1] });
  const p = store.readProgress(dir);
  check('store: progress written and read back', () => assert(p.chapters.join() === 'run,read' && p.notes.a.text === 'hi' && !('bogus' in p) && p.studied.length === 1));
  check('store: progress patch keeps other fields', () => { store.writeProgress(dir, { lessons: ['l1'] }); assert(store.readProgress(dir).chapters.length === 2); });
  check('store: scanner ignores .codearch', async () => {
    const g = await require('../src/analyze').analyze(dir);
    assert(!Object.keys(g.files).some((f) => f.startsWith('.codearch')));
  });

  // The packed store: strings once, gzip when big, atomic, debounced, expiry.
  const base = path.join(tmp, 'packed');
  const ps = new PackedStore(base, { debounceMs: 20 });
  const long = 'A sentence that repeats across many entries. '.repeat(3);
  for (let i = 0; i < 2500; i++) ps.set('x', 'k' + i, [long, 'item ' + i, null]);
  ps.set('x', 'obj', { a: [1, 2], b: 'c' });
  await new Promise((r) => setTimeout(r, 80));
  check('pack: big stores are gzipped, the repeated text is stored once', () => {
    assert(fs.existsSync(base + '.json.gz') && !fs.existsSync(base + '.json'));
    const o = JSON.parse(zlib.gunzipSync(fs.readFileSync(base + '.json.gz')).toString());
    assert.strictEqual(o.s.filter((x) => x === long).length, 1);
  });
  const re = new PackedStore(base);
  check('pack: read back exactly, with null and JSON values', () => { assert.deepStrictEqual(re.get('x', 'k7'), [long, 'item 7', null]); assert.deepStrictEqual(re.get('x', 'obj'), { a: [1, 2], b: 'c' }); });
  const small = new PackedStore(path.join(tmp, 'small'), { debounceMs: 10 }); small.set('s', 'a', 'one'); small.flush();
  check('pack: small stores stay plain JSON', () => assert(fs.existsSync(path.join(tmp, 'small.json')) && JSON.parse(fs.readFileSync(path.join(tmp, 'small.json'), 'utf8')).v === 1));
  check('pack: writes are debounced, not per item', () => {
    const w = new PackedStore(path.join(tmp, 'deb'), { debounceMs: 5000 });
    for (let i = 0; i < 50; i++) w.set('s', 'k' + i, 'v' + i);
    assert(!fs.existsSync(path.join(tmp, 'deb.json')));
    w.flush(); assert(fs.existsSync(path.join(tmp, 'deb.json')));
  });
  check('pack: keys unused for days expire, used ones stay', () => {
    const e = new PackedStore(path.join(tmp, 'exp'), { debounceMs: 5000 });
    e.set('s', 'old', 'x'); e.set('s', 'new', 'y'); e.usage('s').set('old', Math.floor(Date.now() / 864e5) - 90);
    assert.strictEqual(e.expire('s', 60), 1);
    assert(!e.has('s', 'old') && e.has('s', 'new'));
  });
  check('pack: int8 vectors are 4x smaller and keep the ranking', () => {
    const v = Float32Array.from({ length: 64 }, (_, i) => Math.sin(i) / 4), w = Float32Array.from({ length: 64 }, (_, i) => Math.cos(i) / 4);
    const u = unpackVec(packVec(v));
    const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
    assert(Math.abs(dot(u, w) - dot(v, w)) < 0.02);
    assert(unpackVec(Buffer.from(v.buffer).toString('base64')).length === 64); // the old float32 text still reads
  });

  // Applied summaries: content keyed, no separate log file, grace period for removed code.
  check('applied: stored in the summaries store (no applied.json), keyed by a 12 char code hash', () => {
    const f = path.join(tmp, 'ap'); fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'a.js'), 'function f() {\n  return 1;\n}\n');
    const g = { files: { 'a.js': { path: 'a.js', functions: [{ name: 'f', line: 1, end: 3 }] } } };
    const a = new Applied(path.join(tmp, 'apd'), f);
    a.record(g, { kind: 'fn', id: 'a.js#f', text: 'Returns one.', by: 'local' });
    const key = a.ps.keys('fn')[0];
    assert(/^[0-9a-f]{12}$/.test(key) && !fs.existsSync(path.join(tmp, 'apd', 'applied.json')));
    a.ps.set('fn', 'deadbeef0001', ['Old.', 'local', null, null, null, null, null, null, null, null]);
    a.ps.usage('fn').set('deadbeef0001', Math.floor(Date.now() / 864e5) - 30);
    const g2 = { files: { 'a.js': { path: 'a.js', functions: [{ name: 'f', line: 1, end: 3 }] } } };
    assert.strictEqual(a.apply(g2), 1);
    assert(g2.files['a.js'].functions[0].llm === 'Returns one.' && !a.ps.has('fn', 'deadbeef0001'), 'a function that no longer exists is dropped after the grace period');
  });

  // Sizes and clearing.
  const sz = store.sizes(dir);
  check('sizes: saved with the repo and rebuildable cache are reported apart', () => assert(sz.saved > 0 && sz.cache >= 0 && sz.dir === d));
  check('clear: answers, then cache, leave the rest', () => {
    sums.summariesOf(d).set('local', 'zzzzzzzzzzzz', 'x');
    PackedStore.open(path.join(d, 'answers')).set('a', 'k', ['q', 'a']); PackedStore.flushAll();
    assert(fs.existsSync(path.join(d, 'answers.json')) || fs.existsSync(path.join(d, 'answers.json.gz')));
    store.clear(dir, 'answers');
    assert(!fs.existsSync(path.join(d, 'answers.json')) && !fs.existsSync(path.join(d, 'answers.json.gz')));
    fs.writeFileSync(path.join(cdir, 'graph.json'), '{}');
    const r = store.clear(dir, 'cache');
    assert(r.files >= 1 && !fs.existsSync(path.join(cdir, 'graph.json')) && fs.existsSync(path.join(d, 'manifest.json')));
  });

  // Not writable (a file where the folder should be): quietly use <cache>/durable.
  const blocked = path.join(tmp, 'blocked'); fs.mkdirSync(blocked); fs.writeFileSync(path.join(blocked, '.codearch'), 'not a folder');
  store.reset();
  check('store: unwritable repo falls back to the cache folder', () => assert.strictEqual(store.dirFor(blocked), path.join(repo.cacheDirFor(blocked), 'durable')));

  // Unused projects are removed (30 days), the open one never.
  const oldp = path.join(repo.cacheRoot(), 'old-project-00000000'); fs.mkdirSync(oldp, { recursive: true });
  fs.writeFileSync(path.join(oldp, 'project.json'), JSON.stringify({ root: path.join(tmp, 'gone'), used: new Date(Date.now() - 40 * 864e5).toISOString() }));
  const freshp = path.join(repo.cacheRoot(), 'fresh-project-11111111'); fs.mkdirSync(freshp, { recursive: true });
  fs.writeFileSync(path.join(freshp, 'project.json'), JSON.stringify({ root: path.join(tmp, 'x'), used: new Date().toISOString() }));
  const removed = await store.gc({ current: dir });
  check('gc: a project unused for 30 days is removed, a recent one is kept', () => assert(removed.includes('old-project-00000000') && !fs.existsSync(oldp) && fs.existsSync(freshp)));
  fs.rmSync(freshp, { recursive: true, force: true });

  // ---- storage safety ----
  const day0 = Math.floor(Date.now() / 864e5);
  check('pack: a corrupt file is moved aside, never overwritten, and the store still works', () => {
    const b = path.join(tmp, 'corrupt'); fs.writeFileSync(b + '.json', '{"v":1,"s":["paid answer"');
    const c = new PackedStore(b, { debounceMs: 5000 });
    const bads = fs.readdirSync(tmp).filter((f) => f.startsWith('corrupt.json.bad-'));
    assert.strictEqual(bads.length, 1); assert(/paid answer/.test(fs.readFileSync(path.join(tmp, bads[0]), 'utf8')));
    assert(PackedStore.notices().some((n) => n.kind === 'corrupt' && n.bad));
    c.set('s', 'k', 'v'); c.flush();
    assert.strictEqual(new PackedStore(b).get('s', 'k'), 'v');
    assert(fs.existsSync(path.join(tmp, bads[0])), 'the unreadable file is still there');
  });
  check('pack: a corrupt gzip is moved aside too', () => {
    const b = path.join(tmp, 'corruptgz'); fs.writeFileSync(b + '.json.gz', Buffer.from('not gzip at all'));
    const c = new PackedStore(b); assert.strictEqual(c.size('s'), 0);
    assert(fs.readdirSync(tmp).some((f) => f.startsWith('corruptgz.json.gz.bad-')) && !fs.existsSync(b + '.json.gz'));
  });
  check('pack: a file from a newer version is kept read only and never rewritten', () => {
    const b = path.join(tmp, 'newer'); const text = JSON.stringify({ v: 99, s: ['x'], d: { a: { k: 0 } } });
    fs.writeFileSync(b + '.json', text);
    const c = new PackedStore(b, { debounceMs: 5 });
    assert(c.readOnly && c.notice.kind === 'newer');
    c.set('s', 'k', 'v'); assert.strictEqual(c.flush(), false);
    assert.strictEqual(fs.readFileSync(b + '.json', 'utf8'), text);
    assert(PackedStore.notices().some((n) => n.kind === 'newer'));
  });
  check('pack: a failed write keeps the data dirty and retries; nothing is lost', () => {
    const b = path.join(tmp, 'failing');
    const c = new PackedStore(b, { debounceMs: 5000 });
    c.set('s', 'k', 'precious');
    const ren = fs.renameSync, cp = fs.copyFileSync; // an antivirus scan holding the file: every rename and copy is refused
    fs.renameSync = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); }; fs.copyFileSync = fs.renameSync;
    try { assert.throws(() => c.flush()); } finally { fs.renameSync = ren; fs.copyFileSync = cp; }
    assert(c.dirty && c.lastError && c.timer, 'still dirty, retry scheduled');
    clearTimeout(c.timer); c.timer = null;
    assert.strictEqual(c.flush(), true);
    assert.strictEqual(new PackedStore(b).get('s', 'k'), 'precious');
  });
  check('pack: two writers on one file merge, newer use wins, deletes stay deleted', () => {
    const b = path.join(tmp, 'two');
    const seed = new PackedStore(b, { debounceMs: 5000 }); seed.set('s', 'shared', 'old'); seed.set('s', 'gone', 'x'); seed.flush();
    const A = new PackedStore(b, { debounceMs: 5000 }), B = new PackedStore(b, { debounceMs: 5000 });
    A.set('s', 'fromA', 'a'); A.set('s', 'shared', 'A wrote'); A.flush();
    B.set('s', 'fromB', 'b'); B.del('s', 'gone'); B.usage('s').set('shared', day0 - 5); B.flush();
    const r = new PackedStore(b);
    assert.strictEqual(r.get('s', 'fromA'), 'a'); assert.strictEqual(r.get('s', 'fromB'), 'b');
    assert.strictEqual(r.get('s', 'shared'), 'A wrote'); assert(!r.has('s', 'gone'));
  });
  check('pack: a lock left by a dead process is ignored, a live one is waited for', () => {
    const b = path.join(tmp, 'locked');
    fs.writeFileSync(b + '.lock', JSON.stringify({ pid: 2147483000, at: Date.now() }));
    const c = new PackedStore(b); c.set('s', 'k', 'v'); assert.strictEqual(c.flush(), true);
    assert(!fs.existsSync(b + '.lock'), 'lock released');
    fs.writeFileSync(b + '.lock', JSON.stringify({ pid: process.pid, at: Date.now() }));
    const d = new PackedStore(b); d.set('s', 'k2', 'v'); assert.throws(() => d.flush(true), /another CodeArch/);
    clearTimeout(d.timer); fs.unlinkSync(b + '.lock'); assert.strictEqual(d.flush(), true);
  });
  check('repo: spellings of one folder share a cache folder and compare equal (case-insensitive disks)', () => {
    const odd = dir.replace(/[a-z]/g, (ch, i) => (i % 2 ? ch.toUpperCase() : ch));
    if (process.platform === 'win32' || process.platform === 'darwin') {
      assert.strictEqual(repo.cacheName(odd), repo.cacheName(dir)); assert(repo.sameRoot(odd, dir)); assert.strictEqual(repo.repoId(odd), repo.repoId(dir));
    }
    assert(repo.sameRoot(dir, path.join(dir, 'src', '..')) && !repo.sameRoot(dir, tmp) && /^[0-9a-f]{16}$/.test(repo.repoId(dir)));
    assert.notStrictEqual(repo.repoId(path.join(tmp, 'a', 'app')), repo.repoId(path.join(tmp, 'b', 'app')), 'same name, different folders, different ids');
  });
  check('repo: a cache folder named by the old (case-sensitive) hash is adopted', () => {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return;
    const p = path.join(tmp, 'LegacyCase'); fs.mkdirSync(p);
    const old = path.join(repo.cacheRoot(), path.basename(p) + '-' + require('crypto').createHash('sha1').update(path.resolve(p)).digest('hex').slice(0, 8));
    fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'mark'), '1');
    assert(fs.existsSync(path.join(repo.cacheDirFor(p), 'mark')) && !fs.existsSync(old));
  });
  const lazy = path.join(tmp, 'lazy'); fs.mkdirSync(lazy); fs.writeFileSync(path.join(lazy, 'a.js'), 'function a() {}\n');
  store.reset();
  const lazyDir = store.dirFor(lazy); store.readProgress(lazy); store.sizes(lazy); sums.summariesOf(lazyDir).get('local', 'nothing'); PackedStore.flushAll();
  check('store: opening a folder writes nothing into it', () => assert(!fs.existsSync(path.join(lazy, '.codearch')) && lazyDir === path.join(lazy, '.codearch')));
  check('store: personal notes never create the repo folder', () => { store.writeProgress(lazy, { notes: { x: { text: 'mine', at: '1' } } }); assert(!fs.existsSync(path.join(lazy, '.codearch')) && fs.existsSync(path.join(store.personalDir(lazy), 'notes.json'))); });
  check('store: the first saved explanation creates the folder with manifest and README', () => {
    sums.summariesOf(lazyDir).set('local', 'aaaaaaaaaaaa', 'An explanation worth keeping.'); PackedStore.flushAll();
    assert(fs.existsSync(path.join(lazyDir, 'summaries.json')) && fs.existsSync(path.join(lazyDir, 'manifest.json')) && fs.existsSync(path.join(lazyDir, 'README.md')));
    assert(!fs.existsSync(path.join(lazyDir, 'notes.json')), 'notes are not in the repository');
  });
  check('store: notes an older version put in the repo move to the personal folder (nothing lost, none left behind)', () => {
    const m = path.join(tmp, 'mig'); fs.mkdirSync(path.join(m, '.codearch'), { recursive: true });
    fs.writeFileSync(path.join(m, '.codearch', 'manifest.json'), JSON.stringify({ version: 3, format: 'codearch-store', tool: 'codearch', created: '2026-01-01' }));
    const ns = new PackedStore(path.join(m, '.codearch', 'notes')); ns.set('notes', 'src/a.js', { text: 'old note', at: 'x' }); ns.set('scan', 'v', { key: 'k' }); ns.flush(); PackedStore.forget(path.join(m, '.codearch', 'notes'));
    store.reset();
    const p = store.readProgress(m);
    assert.strictEqual(p.notes['src/a.js'].text, 'old note');
    PackedStore.flushAll();
    const left = new PackedStore(path.join(m, '.codearch', 'notes'));
    assert(!left.has('notes', 'src/a.js') && left.has('scan', 'v'), 'the shareable scan stays');
  });
  check('store: progress from a page of another repository is refused', () => assert.throws(() => store.writeProgress(lazy, { chapters: ['x'], id: 'ffffffffffffffff' }), /another repository/));
  check('store: progress carries the repository id', () => assert.strictEqual(store.readProgress(lazy).id, repo.repoId(lazy)));
  {
    const dp = path.join(repo.cacheRoot(), 'ro-project-22222222'); fs.mkdirSync(path.join(dp, 'durable'), { recursive: true });
    fs.writeFileSync(path.join(dp, 'durable', 'summaries.json'), '{}'); fs.writeFileSync(path.join(dp, 'graph.json'), '{}');
    fs.writeFileSync(path.join(dp, 'project.json'), JSON.stringify({ root: path.join(tmp, 'ro'), used: new Date(Date.now() - 90 * 864e5).toISOString() }));
    const rm = await store.gc({ current: dir });
    check('store: gc spares durable/ (paid explanations of a read only repo), removes the rest', () => {
    assert(rm.includes('ro-project-22222222') && fs.existsSync(path.join(dp, 'durable', 'summaries.json')) && !fs.existsSync(path.join(dp, 'graph.json')));
    const r = store.clear(null, 'all-cache'); assert(r.files >= 0 && fs.existsSync(path.join(dp, 'durable', 'summaries.json')), 'clearing every cache keeps durable/');
    });
    fs.rmSync(dp, { recursive: true, force: true });
  }
  PackedStore.clearNotices();

  // Telemetry.
  const tel = require('../src/telemetry');
  tel.clear();
  const t = tel.start({ kind: 'fn', tier: 'local', model: 'm' }); t.first(); t.end({ inTok: 10, outTok: 5 });
  tel.record({ kind: 'ask', tier: 'cache', cacheHit: true, ms: 3 }); tel.record({ kind: 'ask', tier: 'cloud', ms: 900, inTok: 1000, outTok: 200, escalated: true });
  const sm = tel.summary();
  check('telemetry: events counted, hit rate and cloud estimate', () => {
    assert(sm.events === 3 && sm.asks.total === 2 && sm.asks.cacheHitRate === 0.5 && sm.byTier.cloud.p50 === 900 && sm.cloud.inTok === 1000 && sm.cloud.estimatedUsd > 0 && sm.asks.escalated === 1);
    assert(tel.ring.length === 3 && fs.existsSync(tel.fileOf()));
  });
  tel.clear();

  store.reset();
  try { PackedStore.flushAll(); fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(repo.cacheDirFor(dir), { recursive: true, force: true }); fs.rmSync(repo.cacheDirFor(blocked), { recursive: true, force: true }); } catch {}
};
