// Explain a change, export builders and the editor helper, on a throwaway git repository.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

module.exports = async function changeTests(check) {
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const change = require('../src/change');
  const ex = require('../src/export');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-chg-'));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe', encoding: 'utf8' });
  try {
    fs.cpSync(path.join(__dirname, 'fixture'), dir, { recursive: true });
    git('init', '-q'); git('checkout', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    const gp = path.join(dir, 'src', 'greet.ts'), src = fs.readFileSync(gp, 'utf8');
    fs.writeFileSync(gp, src.replace(/greet\(([^)]*)\)([^{]*)\{/, (m) => m + '\n  // changed\n'));
    git('commit', '-qam', 'tweak greet');
    fs.writeFileSync(path.join(dir, 'src', 'extra.ts'), 'export function extra() { return 1; }\n');
    const g = await analyze(dir); summarizeAll(g);

    const parsed = change.parseDiff('diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -3,2 +3,4 @@ function a() {\n+q\n+r\n-z\n');
    check('change: diff text becomes files and hunks', () => assert(parsed[0].path === 'x.js' && parsed[0].hunks[0].ns === 3 && parsed[0].hunks[0].nl === 4 && parsed[0].added === 2 && parsed[0].removed === 1));
    check('change: pull request numbers from numbers and addresses', () => assert(change.prNumber('42') === 42 && change.prNumber('https://github.com/a/b/pull/17') === 17 && change.prNumber('#9') === 9 && change.prNumber('x') === 0));

    const refs = change.refs(dir);
    check('change: refs lists branches, commits and uncommitted work', () => assert(refs.git && refs.current === 'feature' && refs.branches.includes('main') && refs.commits.length === 2 && refs.dirty === 1 && refs.base === 'main'));

    const r = await change.compute(dir, g, { kind: 'branch', branch: 'feature', base: 'main' });
    check('change: a branch maps its hunk onto the function it touched', () => assert(r.ok && r.changed.includes('src/greet.ts#greet'), JSON.stringify(r.changed)));
    check('change: callers are the blast radius', () => assert(r.affected.some((a) => a.id === 'src/index.ts#main' && a.depth === 1), JSON.stringify(r.affected)));
    check('change: sections and a plain summary', () => assert(r.sections.length >= 1 && /function/.test(r.summary) && r.stats.files === 1));
    check('change: no tests nearby is a risk hint', () => assert(r.risks.every((k) => k.text) && r.risks.some((k) => k.kind === 'tests' || k.kind === 'wide' || k.kind === 'entry') || r.risks.length === 0));

    const w = await change.compute(dir, g, { kind: 'working' });
    check('change: uncommitted files are included, new ones as whole files', () => assert(w.files.some((f) => f.path === 'src/extra.ts' && f.status === 'A' && f.fns.some((x) => x.name === 'extra'))));
    const a = await change.compute(dir, g, { kind: 'against', base: 'main' });
    check('change: everything since a base branch joins commits and uncommitted work', () => assert(a.files.length === 2 && a.changed.includes('src/greet.ts#greet') && a.changed.includes('src/extra.ts#extra')));
    const rg = await change.compute(dir, g, { kind: 'range', from: 'HEAD~1', to: 'HEAD' });
    check('change: a commit range', () => assert(rg.changed.includes('src/greet.ts#greet')));
    await assert.rejects(() => change.compute(dir, g, { kind: 'branch', branch: '--evil' }), /Pick a branch/);
    await assert.rejects(() => change.compute(dir, g, { kind: 'pr', pr: 'nope' }), /pull request number/);

    const md = ex.change({ ...r, aiNote: 'It adds a comment in /Users/someone/secret/path/file.ts.' }, { name: 'fixture' });
    check('export: a change as a pull request description, no absolute paths', () => assert(/## Branch feature/.test(md) && /What changed/.test(md) && md.includes('`src/greet.ts`') && !/Users\/someone/.test(md)));
    const sm = ex.summaries(g, { name: 'fixture' }), sj = JSON.parse(ex.summaries(g, { name: 'fixture', format: 'json' }));
    check('export: summaries as Markdown and JSON', () => assert(/^# fixture/.test(sm) && sm.includes('src/greet.ts') && sj.repository === 'fixture' && sj.sections.length === g.modules.length));
    check('export: shapes, flows and answers', () => {
      assert(/data shapes/.test(ex.shapes(g, { name: 'x' })));
      assert(/```mermaid/.test(ex.flows(g, { name: 'x' })) || !(g.ideas || []).length);
      const a2 = ex.answers([{ role: 'user', content: 'What is this?' }, { role: 'assistant', content: 'A thing at C:\\Users\\bob\\proj\\a.js' }], { name: 'x' });
      assert(/## 1\. What is this\?/.test(a2) && !/bob/.test(a2));
    });
    check('export: file names carry repository and date', () => assert(/^my-repo-answers-\d{4}-\d{2}-\d{2}\.md$/.test(ex.filename('My Repo', 'answers', 'md'))));

    const ed = require('../src/editor');
    check('editor: only files inside the repository open, and only listed editors', () => {
      assert.throws(() => ed.open(dir, { editor: 'vscode', file: '../outside.txt' }), /not inside/);
      assert.throws(() => ed.open(dir, { editor: 'rm', file: 'src/greet.ts' }), /Unknown editor/);
      assert(Array.isArray(ed.detect()));
    });
    const fr = require('../src/firstrun');
    const r2 = await fr.pull('http://127.0.0.1:9', ['not-offered'], () => {});
    check('first run: only offered models can be pulled', () => assert(!r2.ok && /Not an offered/.test(r2.failed[0].error)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
