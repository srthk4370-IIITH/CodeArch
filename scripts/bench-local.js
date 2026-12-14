#!/usr/bin/env node
// Compare local models on the work they actually do: the middle band of functions (rules settle
// the trivial and the hard ones), with the production prompt. Per model: load time, where it ran,
// seconds per function, invented names caught by the guard, how often it says hard, and how often
// it agrees with the first model on easy or hard. Then every answer side by side.
//   node scripts/bench-local.js [repo path] [model ...]     (default: installed ladder models)
const fs = require('fs');
if (!process.env.CODEARCH_HOME) process.env.CODEARCH_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ca-bench-')); // never the real ~/.codearch
const path = require('path');
const { analyze } = require('../src/analyze');
const { summarizeAll } = require('../src/summarize');
const local = require('../src/local');
const { describe } = require('../src/behavior');

(async () => {
  const [repoArg, ...models] = process.argv.slice(2);
  const root = path.resolve(repoArg || '.');
  const base = await local.detect();
  if (!base.ok) { console.error(`No local model: ${base.reason}. Start Ollama and pull a model, e.g. ollama pull qwen2.5-coder:0.5b`); process.exit(1); }
  const ladder = local.LADDER.map((l) => l.id);
  const pick = models.length ? models : base.models.filter((m) => ladder.includes(m.replace(/:latest$/, '')));
  if (!pick.length) { console.error(`No ladder model installed. Installed: ${base.models.join(', ')}`); process.exit(1); }

  console.log(`Analyzing ${root}...`);
  const g = await analyze(root); summarizeAll(g);
  const all = Object.values(g.files).flatMap((f) => f.functions.map((fn) => ({ f, fn })));
  const fns = new Map(all.map((x) => [`${x.f.path}#${x.fn.name}`, x]));
  const middle = all.filter(({ fn }) => fn.tier !== 'trivial' && !fn.tierFloor);
  const tally = { trivial: all.filter((x) => x.fn.tier === 'trivial').length, middle: middle.length, floor: all.filter((x) => x.fn.tierFloor).length };
  console.log(`${all.length} functions: ${tally.trivial} trivial (no model), ${tally.middle} middle band (local model), ${tally.floor} hard by rule`);
  // Spread across the band: by size.
  const bySize = middle.slice().sort((a, b) => (a.fn.end - a.fn.line) - (b.fn.end - b.fn.line));
  const step = Math.max(1, Math.floor(bySize.length / 10));
  const sample = bySize.filter((_, i) => i % step === 0).slice(0, 10);

  const results = {};
  for (const model of pick) {
    const t = { ...base, model };
    process.stdout.write(`\n${model}: loading... `);
    const t0 = Date.now();
    try { await local.chat(t, 'Reply with OK.', 'OK', { maxTokens: 2 }); } catch (e) { console.log(`failed: ${e.message}`); continue; }
    t.device = await local.placement(t);
    process.stdout.write(`${((Date.now() - t0) / 1000).toFixed(1)}s, on ${t.device || 'unknown'}\n`);
    const maxLines = t.device === 'GPU' ? 90 : 30;
    const rows = [];
    for (const { f, fn } of sample) {
      const lines = fs.readFileSync(path.join(root, f.path), 'utf8').split('\n');
      const id = `${f.path}#${fn.name}`;
      const { user, code, callees } = local.fnPrompt({ id, f, fn, fns, callers: (g.fnEdges || []).filter((e) => e.to === id).map((e) => e.from), lines, maxLines, lang: path.extname(f.path).slice(1) });
      const s = Date.now();
      let ans = null, err = null;
      try { ans = local.parseAnswer(await local.chat(t, local.FN_SYSTEM, user, { maxTokens: 80, json: local.FN_SCHEMA }), fn.name); } catch (e) { err = e.message; }
      const bad = ans ? local.invented(ans.purpose, code, callees) : [];
      rows.push({ secs: (Date.now() - s) / 1000, ans, bad, err });
      process.stdout.write('.');
    }
    const n = rows.length;
    results[model] = { rows, device: t.device, speed: t.speed,
      avg: rows.reduce((a, r) => a + r.secs, 0) / n,
      invented: rows.filter((r) => r.bad.length).length, failed: rows.filter((r) => !r.ans).length, hard: rows.filter((r) => r.ans?.difficulty === 'hard').length };
    const r = results[model];
    console.log(`\n  ${r.avg.toFixed(1)}s per function, ${r.speed || '?'} tok/s writing; middle band of ${tally.middle} about ${Math.ceil((r.avg * tally.middle) / 60)} min`);
    console.log(`  unusable answers ${r.failed}/${n}, invented names ${r.invented}/${n}, said hard ${r.hard}/${n}`);
  }
  const names = Object.keys(results);
  if (names.length > 1) {
    const [a, ...rest] = names;
    for (const b of rest) {
      const both = results[a].rows.map((r, i) => [r.ans?.difficulty, results[b].rows[i].ans?.difficulty]).filter(([x, y]) => x && y);
      console.log(`\nEasy/hard agreement ${a} vs ${b}: ${both.filter(([x, y]) => x === y).length}/${both.length}`);
    }
  }
  console.log('\nAnswers\n');
  sample.forEach(({ f, fn }, i) => {
    console.log(`## ${f.path}#${fn.name}  (${(fn.end || fn.line) - fn.line + 1} lines, complexity ${fn.complexity}, rule score says ${fn.tier})`);
    console.log(`   facts: ${describe(fn.behavior || {}, fn)}`);
    for (const m of names) { const r = results[m].rows[i]; console.log(`   ${m}: ${r.ans ? `[${r.ans.difficulty}] ${r.ans.purpose}` : `(no answer${r.err ? `: ${r.err}` : ''})`}${r.bad.length ? `  INVENTED: ${r.bad.join(', ')}` : ''}  ${r.secs.toFixed(1)}s`); }
    console.log('');
  });
})().catch((e) => { console.error(e); process.exit(1); });
