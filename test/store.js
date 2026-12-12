// The .codearch folder inside a repository: layout, progress read/write, one time migration, fallback.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

module.exports = async function storeTests(check) {
  const store = require('../src/store');
  const repo = require('../src/repo');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-store-'));
  const dir = path.join(tmp, 'fixture');
  fs.cpSync(path.join(__dirname, 'fixture'), dir, { recursive: true, filter: (s) => path.basename(s) !== '.codearch' });
  // An older install kept its notes in the cache folder.
  const old = repo.cacheDirFor(dir);
  fs.writeFileSync(path.join(old, 'applied.json'), '{"x#y":{"llm":"old note."}}');
  store.reset();
  const d = store.dirFor(dir);
  check('store: lives in <repo>/.codearch', () => assert.strictEqual(d, path.join(dir, '.codearch')));
  check('store: manifest and README written', () => {
    const m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
    assert(m.version === 1 && m.tool === 'codearch' && m.createdAt);
    assert(fs.readFileSync(path.join(d, 'README.md'), 'utf8').split('\n').filter(Boolean).length >= 3);
  });
  check('store: old notes copied once, old copy kept', () => {
    assert.strictEqual(fs.readFileSync(path.join(d, 'applied.json'), 'utf8'), '{"x#y":{"llm":"old note."}}');
    assert(fs.existsSync(path.join(old, 'applied.json')));
  });
  fs.writeFileSync(path.join(d, 'applied.json'), '{"new":1}');
  store.reset(); store.dirFor(dir);
  check('store: migration does not overwrite newer data', () => assert.strictEqual(fs.readFileSync(path.join(d, 'applied.json'), 'utf8'), '{"new":1}'));
  store.writeProgress(dir, { chapters: ['run', 'read'], notes: { a: { text: 'hi', at: 'x' } }, bogus: [1] });
  const p = store.readProgress(dir);
  check('store: progress written and read back', () => assert(p.chapters.join() === 'run,read' && p.notes.a.text === 'hi' && !('bogus' in p) && p.studied.length === 0));
  check('store: progress patch keeps other fields', () => { store.writeProgress(dir, { lessons: ['l1'] }); assert(store.readProgress(dir).chapters.length === 2); });
  check('store: scanner ignores .codearch', async () => {
    const g = await require('../src/analyze').analyze(dir);
    assert(!Object.keys(g.files).some((f) => f.startsWith('.codearch')));
  });
  // Not writable (a file where the folder should be): quietly use the old location.
  const blocked = path.join(tmp, 'blocked'); fs.mkdirSync(blocked); fs.writeFileSync(path.join(blocked, '.codearch'), 'not a folder');
  store.reset();
  check('store: unwritable repo falls back to the cache folder', () => assert.strictEqual(store.dirFor(blocked), repo.cacheDirFor(blocked)));
  store.reset();
  try { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(repo.cacheDirFor(dir), { recursive: true, force: true }); fs.rmSync(repo.cacheDirFor(blocked), { recursive: true, force: true }); } catch {}
};
