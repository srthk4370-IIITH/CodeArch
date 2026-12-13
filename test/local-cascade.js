// Cascade savings: self-consistent difficulty votes, content keyed caches, escalation on failure,
// no second local read for what the cloud covers. Fake local server and fake cloud provider only.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function cascadeTests(check) {
  const local = require('../src/local');
  const { settleVotes } = require('../src/triage');
  const mid = (o = {}) => ({ tier: 'easy', tierFloor: false, line: 1, end: 30, complexity: 5, behavior: { effects: ['writes files'] }, ...o });
  check('triage: hard needs a second hard vote', () => { const f = mid(); assert.strictEqual(settleVotes(f, 'hard', 'hard'), 'confirmed'); assert.strictEqual(f.tier, 'hard'); });
  check('triage: disagreeing votes stay easy and say so', () => { const f = mid(); assert.strictEqual(settleVotes(f, 'hard', 'easy'), 'overruled'); assert(f.tier === 'easy' && f.tierWhy.includes('the local model was unsure')); });
  check('triage: an easy first vote asks nothing more', () => { const f = mid(); assert.strictEqual(settleVotes(f, 'easy', undefined), null); assert.strictEqual(f.tier, 'easy'); });

  // A repository of its own: one middle band function, one with a rule floor, one that never gets a usable answer.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cas-root-'));
  const src = `function mixer(a) {\n  let t = 0;\n  for (const x of a) { if (x > 1) t += x; else t -= 1; }\n  return t;\n}\nfunction floor(a) {\n  return a;\n}\nfunction broken(a) {\n  const q = a * 2;\n  return q + 1;\n}\n`;
  fs.writeFileSync(path.join(root, 'm.js'), src);
  const fnOf = (name, line, end, o = {}) => ({ name, line, end, out: [], complexity: 5, usesMutable: [], behavior: { effects: ['writes files'], changesArgs: [], throws: [] }, tier: 'easy', tierFloor: false, ...o });
  const mkGraph = () => ({ files: { 'm.js': { path: 'm.js', header: '', state: {}, role: 'lib', layer: 0, deps: [], dependents: [], module: 0, functions: [fnOf('mixer', 1, 5), fnOf('floor', 6, 8, { tier: 'hard', tierFloor: true }), fnOf('broken', 9, 12)] } }, fnEdges: [], modules: [], edges: [], stats: {} });

  const asked = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'qwen3:1.7b' }] }));
      if (req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); }
      const body = JSON.parse(b), msg = body.messages[1].content;
      if (msg === 'OK') return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
      const strict = /several times/.test(body.messages[0].content);
      const fnName = (msg.match(/^Function: (\w+)/m) || [])[1];
      asked.push({ fnName, strict, think: body.chat_template_kwargs?.enable_thinking, lines: msg.split('\n').length });
      let purpose = `Adds up the positive numbers and subtracts one for others in ${fnName}.`, difficulty = 'hard';
      if (fnName === 'broken') purpose = body.chat_template_kwargs?.enable_thinking && false ? purpose : 'Calls `ghostHelper` to double the number.';
      if (!body.response_format) return res.end(JSON.stringify({ choices: [{ message: { content: 'A plain note about this part of the program.' } }] }));
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ purpose, difficulty: strict ? 'easy' : difficulty }) } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CODEARCH_LOCAL_URL = `http://127.0.0.1:${srv.address().port}`;
  process.env.CODEARCH_LOCAL_THINK = 'on';
  const target = await local.detect();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cas-'));
  const g = mkGraph();
  const F = (n) => g.files['m.js'].functions.find((x) => x.name === n);
  const job = local.startJob({ root, graph: g, cacheDir, target, background: true, cloudIds: () => ['m.js#floor'] });
  await job.done;
  const calls = (n, strict) => asked.filter((a) => a.fnName === n && a.strict === strict);
  check('cascade: a hard vote in the middle band is checked once more, differently phrased', () => assert(calls('mixer', false).length === 1 && calls('mixer', true).length === 1));
  check('cascade: disagreement keeps it easy with the reason', () => assert(F('mixer').tier === 'easy' && F('mixer').tierWhy.includes('the local model was unsure') && job.stats.overruled === 1));
  check('cascade: rule floored functions are never asked twice', () => assert(calls('floor', true).length === 0 && F('floor').tier === 'hard'));
  check('cascade: unusable answer retried once with reasoning, then left for the cloud', () => {
    const b = asked.filter((a) => a.fnName === 'broken');
    assert(b.length === 2 && b[1].think === true && b[1].lines >= b[0].lines);
    assert(F('broken').needsCloud === true && job.stats.retried === 1 && job.stats.needsCloud === 1 && !F('broken').llm);
  });
  check('cascade: no second local read for functions the cloud covers', () => assert(!F('floor').howLocal && job.stats.deepenSkipped >= 1));

  // Content keys: a changed callee summary does not ask again; the old prompt key still hits.
  const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(cacheDir, 'local-summaries.json'), 'utf8')));
  check('cascade: summaries cached under content keys', () => assert(keys.length >= 3));
  const n0 = asked.length;
  const g2 = mkGraph();
  const job2 = local.startJob({ root, graph: g2, cacheDir, target, background: true, cloudIds: () => ['m.js#floor'] });
  await job2.done;
  check('cascade: second run asks nothing new', () => assert.strictEqual(asked.length, n0));
  srv.close();
  delete process.env.CODEARCH_LOCAL_URL; delete process.env.CODEARCH_LOCAL_THINK;

  // Cloud: the same candidates helper, the content key (no tier), the old key as a fallback.
  const cloud = require('../src/cloud'), providers = require('../src/providers');
  const real = { complete: providers.complete, fastModel: providers.fastModel };
  let sent = 0;
  providers.fastModel = async () => 'fast-model';
  providers.complete = async ({ user }) => { sent++; const ids = [...user.matchAll(/^### id: (\S+)/gm)].map((m) => m[1]); return { text: JSON.stringify(ids.map((id) => ({ id, purpose: `Purpose of ${id.split('#')[1]} in the program.`, how: 'Steps.' }))), usage: { input: 10, output: 5, cached: 0 } }; };
  try {
    const gc = mkGraph(); const C = (n) => gc.files['m.js'].functions.find((x) => x.name === n);
    C('broken').needsCloud = true;
    check('cloud: candidates are hard or needsCloud functions', () => assert.deepStrictEqual([...cloud.cloudCandidates(gc)].sort(), ['m.js#broken', 'm.js#floor']));
    check('cloud: candidate limit keeps the most important', () => assert.strictEqual(cloud.cloudCandidates(gc, { limit: 1 }).size, 1));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cas-cloud-'));
    await cloud.summarizeHard({ root, graph: gc, cacheDir: dir });
    check('cloud: needsCloud function is sent and adopted', () => assert(C('broken').llmBy === 'cloud' && C('broken').needsCloud === false));
    const before = sent;
    const gd = mkGraph(); gd.files['m.js'].functions.find((x) => x.name === 'floor').tier = 'hard'; // tier changed, same code
    gd.files['m.js'].functions.find((x) => x.name === 'broken').tier = 'hard';
    await cloud.summarizeHard({ root, graph: gd, cacheDir: dir });
    check('cloud: key ignores the tier, same code is served from cache', () => assert.strictEqual(sent, before));
    // An old format key (model, code, callee lines, tier) is still honoured and moved to the new one.
    const crypto = require('crypto'); const oldKey = (...p) => crypto.createHash('sha1').update(p.join(String.fromCharCode(0))).digest('hex').slice(0, 16);
    const ge = mkGraph(); const Ge = ge.files['m.js'].functions.find((x) => x.name === 'floor');
    const code = src.split(String.fromCharCode(10)).slice(5, 8).map((l) => l.replace(/\s+$/, '')).filter(Boolean).join(String.fromCharCode(10));
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-cas-cloud-'));
    fs.writeFileSync(path.join(dir2, 'cloud-summaries.json'), JSON.stringify({ [oldKey('fast-model', code, '', 'hard')]: { purpose: 'Saved earlier under the old key.', how: '' } }));
    const b2 = sent;
    await cloud.summarizeHard({ root, graph: ge, cacheDir: dir2, ids: ['m.js#floor'] });
    check('cloud: an old format cache key is still read and moved', () => assert(sent === b2 && Ge.llm === 'Saved earlier under the old key.' && Object.keys(JSON.parse(fs.readFileSync(path.join(dir2, 'cloud-summaries.json'), 'utf8'))).length === 2));
  } finally { Object.assign(providers, real); }
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(cacheDir, { recursive: true, force: true });
};
