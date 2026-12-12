// Local model on links, module links and areas against a fake OpenAI compatible server: on demand
// links through focus, background module links and areas, caching, persistence, and the stricter
// reading of function answers.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

module.exports = async function localLinksTests(check) {
  const local = require('../src/local');
  const { Applied } = require('../src/applied');

  // Answer checks: no model needed.
  check('local: truncated JSON keeps its first whole sentence', () => {
    const a = local.parseAnswer('{"purpose": "Finds the commit the repository is on by reading git files. It then walks up the tree and', 'headCommit');
    assert(a && a.purpose === 'Finds the commit the repository is on by reading git files.');
  });
  check('local: answers never end mid sentence or with an ellipsis', () => {
    const t = local.tidy('Uses it to check the login token before any page data is loaded, and then it also keeps going and going without an end');
    assert(/[.!?]$/.test(t) && !t.includes('...'), t);
    const long = local.tidy('Keeps sessions alive. It refreshes tokens before expiry and signs out when refresh fails. Extra words here.', 2);
    assert.strictEqual(long, 'Keeps sessions alive. It refreshes tokens before expiry and signs out when refresh fails.');
    const p = local.parseAnswer(JSON.stringify({ purpose: Array(70).fill('word').join(' ') + '. Second sentence here.', difficulty: 'easy' }), 'x');
    assert(!p || !p.purpose.endsWith('...'));
  });
  check('local: saved answers cut mid sentence are dropped on load', () => {
    const f = path.join(os.tmpdir(), `ca-applied-${process.pid}.json`);
    fs.writeFileSync(f, JSON.stringify({ 'link:a.js>b.js': { llm: 'Uses it to load the settings and', h: 'x' }, 'file:a.js': { llm: 'Loads settings...' } }));
    const ap = new Applied(f, os.tmpdir());
    const g = { files: { 'a.js': { functions: [] } }, edges: [], fnEdges: [], modules: [], areas: [] };
    ap.apply(g);
    assert(!g.files['a.js'].llm);
    fs.rmSync(f, { force: true });
  });
  check('local: syntax tours and name restating are rejected', () => {
    assert.strictEqual(local.parseAnswer('{"purpose":"Takes a string and returns a new string.","difficulty":"easy"}', 'stem'), null);
    assert.strictEqual(local.parseAnswer('{"purpose":"Parses the answer.","difficulty":"easy"}', 'parseAnswer'), null);
    assert(local.parseAnswer('{"purpose":"Strips out comments so the model reads less text.","difficulty":"easy"}', 'stripComments'));
  });
  check('local: long answers cut to the first sentence', () => {
    const a = local.parseAnswer(JSON.stringify({ purpose: 'Turns a word into its stem so searches match plural forms. It removes ing, ed and s endings in order.', difficulty: 'easy' }), 'stem');
    assert.strictEqual(a.purpose, 'Turns a word into its stem so searches match plural forms.');
  });
  check('local: link answers naming the files read as "Uses it to"', () => {
    assert.strictEqual(local.tidy('The first file, src/a.js, uses the second file, src/b.js, to load settings. Then more.'), 'Uses it to load settings.');
    assert.strictEqual(local.tidy('Handles the data.'), '');
  });

  const prompts = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'qwen2.5-coder:1.5b' }] }));
      if (req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); }
      const body = JSON.parse(b);
      const sys = body.messages[0].content, msg = body.messages[1].content;
      if (msg === 'OK') return res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
      const kind = body.response_format ? 'fn' : /one function calls another/.test(sys) ? 'call' : /file A uses file B/.test(sys) ? 'link' : /part of a program depends/.test(sys) ? 'mlink' : /large section/.test(sys) ? 'area' : /one part of a program/.test(sys) ? 'mod' : 'file';
      prompts.push({ kind, sys, msg });
      const content = kind === 'fn' ? JSON.stringify({ purpose: `Keeps the greeting flow working, step ${prompts.length}.`, difficulty: 'easy' })
        : kind === 'link' ? 'index.ts uses greet.ts to build the greeting shown to the visitor.'
          : kind === 'call' ? 'Calls it to put the visitor name into the greeting before adding the sum.'
          : kind === 'mlink' ? 'Relies on it to format labels for the output.'
            : kind === 'area' ? `Everything that greets visitors and does the math behind it, answer ${prompts.length}.`
              : `Builds greetings for visitors from small helpers, answer ${prompts.length}.`;
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CODEARCH_LOCAL_URL = `http://127.0.0.1:${srv.address().port}`;
  const target = await local.detect();

  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const root = path.join(__dirname, 'fixture');
  const load = async (areas = true) => {
    const g = await analyze(root); summarizeAll(g);
    g.modules[0].deps = [{ to: 2, weight: 1 }];
    if (areas) g.areas = [{ id: 0, name: 'index', dir: 'src', modules: [0, 1], files: 8, deps: [{ to: 1, weight: 1 }] }, { id: 1, name: 'split', dir: 'src/split', modules: [2], files: 2, deps: [] }];
    else delete g.areas;
    return g;
  };

  // Background: functions, files, modules, then module links and areas.
  const graph = await load();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-links-'));
  const applied = new Applied(path.join(cacheDir, 'applied.json'), root);
  const updates = [];
  const onUpdate = (kind, id, v) => { const u = { kind, id, ...(typeof v === 'string' ? { text: v } : v) }; updates.push(u); applied.record(graph, u); };
  const job = local.startJob({ root, graph, cacheDir, target, onUpdate, background: true });
  await job.done;
  const at = (k, id) => updates.findIndex((u) => u.kind === k && u.id === id);
  check('links: function prompt names the function and its callers', () => {
    const p = prompts.find((x) => x.kind === 'fn' && /^Function: greet$/m.test(x.msg));
    assert(p && /^Called by: main$/m.test(p.msg) && /^Code:$/m.test(p.msg));
  });
  check('links: module links explained after modules, in background', () => {
    assert(at('mlink', '0>2') > at('mod', '0'));
    assert.strictEqual(graph.moduleLinkNotes['0>2'], 'Relies on it to format labels for the output.');
    const p = prompts.find((x) => x.kind === 'mlink');
    assert(/First part: index/.test(p.msg) && /Second part: split/.test(p.msg));
  });
  check('links: each area explained from its modules\' summaries', () => {
    assert(at('area', '0') >= 0 && at('area', '1') >= 0 && /^Everything that greets/.test(graph.areas[0].llm));
    const p = prompts.find((x) => x.kind === 'area' && /Section: index/.test(x.msg));
    assert(p && /- a: /.test(p.msg) && /Relies on sections: split/.test(p.msg) && p.msg.includes(graph.modules[0].llm.split('.')[0]));
  });
  // Every file link is explained in the background sweep, so each arrow on the map has its reason.
  check('links: file links explained in the background, one prompt each', () => {
    const real = graph.edges.filter((e) => !e.typeOnly && e.from !== e.to).length;
    const asked = prompts.filter((x) => x.kind === 'link').length;
    assert(asked >= 1 && asked <= real, `${asked} link prompts for ${real} links`);
    assert(updates.some((u) => u.kind === 'link' && u.id === 'src/index.ts>src/greet.ts'));
  });
  const linkPrompts = prompts.filter((x) => x.kind === 'link').length;

  // On demand, after the pass ended.
  job.focus(['link:src/index.ts>src/greet.ts', 'link:src/greet.ts>src/nowhere.ts', 'link:src/greet.ts>src/split/core.js']);
  for (let i = 0; i < 50 && at('link', 'src/index.ts>src/greet.ts') < 0; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 50));
  check('links: focus on an explained link reuses its note', () => {
    const u = updates[at('link', 'src/index.ts>src/greet.ts')];
    assert(u && u.text === 'Uses it to build the greeting shown to the visitor.');
    assert.strictEqual(graph.linkNotes['src/index.ts>src/greet.ts'], u.text);
  });
  check('links: prompt carries what A takes from B, where, and both summaries', () => {
    const p = prompts.find((x) => x.kind === 'link' && /^A: index\.ts, /m.test(x.msg) && /^B: greet\.ts, /m.test(x.msg));
    assert(/^A: index\.ts, /m.test(p.msg) && /^B: greet\.ts, /m.test(p.msg) && /^- greet: /m.test(p.msg) && /Used inside A by: main/.test(p.msg) && !/counter\+\+/.test(p.msg));
    assert(p.msg.length < 1600); // small prompt for a small model
  });
  check('links: ids with no such link ask nothing', () => assert.strictEqual(prompts.filter((x) => x.kind === 'link').length, linkPrompts));

  // Call sites: why one function calls another, from both summaries and the lines of the call.
  const callKey = 'src/index.ts#main>src/greet.ts#greet';
  check('calls: prompt carries the caller, the callee and the line of the call', () => {
    const lines = fs.readFileSync(path.join(root, 'src/index.ts'), 'utf8').split(/\r?\n/);
    const p = local.callPrompt(graph, callKey, lines);
    assert(p && /^Caller: main/m.test(p.user) && /^Callee: greet\(/m.test(p.user) && /greet\('x'\)/.test(p.user), p && p.user);
    assert.strictEqual(local.callPrompt(graph, 'src/index.ts#main>src/index.ts#twice', lines), null); // main never calls twice
    assert.strictEqual(local.callPrompt(graph, 'nonsense', lines), null);
  });
  job.focus(['call:' + callKey]);
  for (let i = 0; i < 50 && at('call', callKey) < 0; i++) await new Promise((r) => setTimeout(r, 20));
  check('calls: focus explains a call and keeps it on the graph', () => {
    const u = updates[at('call', callKey)];
    assert(u && u.text && graph.callNotes[callKey] === u.text);
  });
  check('calls: a call note survives a reopen while the code is the same', () => {
    applied.record(graph, { kind: 'call', id: callKey, text: graph.callNotes[callKey] });
    assert(applied.data['call:' + callKey]?.llm === graph.callNotes[callKey]);
  });

  // Persistence: notes go back onto a fresh graph; a changed structure drops them.
  applied.save(); clearTimeout(applied.timer); fs.writeFileSync(applied.file, JSON.stringify(applied.data));
  const g2 = await load();
  new Applied(applied.file, root).apply(g2);
  check('links: link, module link and area notes restored on reopen', () => {
    assert.strictEqual(g2.linkNotes['src/index.ts>src/greet.ts'], 'Uses it to build the greeting shown to the visitor.');
    assert.strictEqual(g2.moduleLinkNotes['0>2'], 'Relies on it to format labels for the output.');
    assert(/^Everything that greets/.test(g2.areas[0].llm));
  });
  const g3 = await load();
  g3.modules[2].files = ['src/split/core.js'];
  new Applied(applied.file, root).apply(g3);
  check('links: changed parts drop their old notes', () => assert(!g3.moduleLinkNotes?.['0>2'] && !g3.areas[1].llm && g3.areas[0].llm));

  // Again from the cache, and with no areas on the graph.
  const asked = prompts.length;
  const g4 = await load(false);
  const up4 = [];
  const job4 = local.startJob({ root, graph: g4, cacheDir, target, onUpdate: (k, id, v) => up4.push([k, id, v]), background: true });
  await job4.done;
  check('links: no areas on the graph is fine', () => assert(!up4.some((u) => u[0] === 'area') && up4.some((u) => u[0] === 'mlink')));
  job4.focus(['link:src/index.ts>src/greet.ts']);
  for (let i = 0; i < 50 && !up4.some((u) => u[0] === 'link'); i++) await new Promise((r) => setTimeout(r, 20));
  check('links: rerun served from the cache', () => assert(up4.some((u) => u[0] === 'link') && prompts.length === asked));

  // Only what is looked at (a CPU): the waiting worker picks up a link.
  fs.rmSync(path.join(cacheDir, 'local-summaries.json'));
  const g5 = await load();
  const up5 = [];
  const ac = new AbortController();
  const job5 = local.startJob({ root, graph: g5, cacheDir, target, signal: ac.signal, onUpdate: (k, id) => up5.push(k + ' ' + id), background: false });
  await new Promise((r) => setTimeout(r, 100));
  job5.focus(['link:src/index.ts>src/greet.ts', 'area:1']);
  for (let i = 0; i < 50 && up5.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  check('links: on-demand mode reads only the asked link and area', () => assert.deepStrictEqual(up5, ['link src/index.ts>src/greet.ts', 'area 1']));
  ac.abort(); await job5.done.catch(() => {});

  srv.close();
  delete process.env.CODEARCH_LOCAL_URL;
  fs.rmSync(cacheDir, { recursive: true, force: true });
};
