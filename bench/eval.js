// Evaluation harness: a fixed set of functions and questions with expected facts, scored per tier for
// correctness and latency. Run: npm run eval [-- --fake] [--repo <path>] [--cloud]
//   --fake   deterministic stand-in for the local model (CI): checks the plumbing and the scoring, not a real model
//   no flag  real local model when one is running (tier skipped otherwise); cloud tier only with --cloud and a key
// Prints a table and writes bench/results-<date>.json.
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const FAKE = args.includes('--fake'), CLOUD = args.includes('--cloud');
const ri = args.indexOf('--repo');
const M26 = ri >= 0 ? args[ri + 1] : process.env.CODEARCH_EVAL_REPO || path.join(os.homedir(), 'Desktop', 'Personal-Projects', 'm26-cp-iot-broke-us');
const FIXTURE = path.join(__dirname, '..', 'test', 'fixture');
if (!process.env.CODEARCH_HOME) process.env.CODEARCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-eval-')); // never touches the real user folder

// fn: id, facts = list of regex sources, at least half must match the answer. q: question, files (any cited/returned), facts, tiers.
const SETS = [
  { name: 'fixture', root: FIXTURE,
    fns: [['src/greet.ts#greet', ['greet|hello', 'count']], ['src/util/math.ts#add', ['add|sum']], ['src/greet.ts#count', ['count']], ['src/greet.ts#neverCalled', ['never|not called|unused|2']], ['src/index.ts#main', ['greet|hello|run|start']]],
    qs: [['where is greet defined?', ['src/greet.ts'], ['greet']], ['who calls greet?', ['src/index.ts'], ['main']], ['what does greet call?', ['src/util/math.ts'], ['add']], ['where is count defined?', ['src/greet.ts'], ['count']]] },
  { name: 'm26', root: M26,
    fns: [['src/milestone3/content_hash.c#sha1_block', ['sha-?1|hash|digest', 'block|round|64|word']], ['src/milestone3/content_hash.c#content_hash_file', ['hash', 'file']], ['src/milestone3/preempt.c#preempt_pick_victims', ['victim|preempt', 'job']],
      ['src/milestone3/quota.c#quota_should_skip', ['quota|fair|share|user', 'job|worker|core']], ['src/milestone3/pure_policy.c#dependency_resolve', ['depend', 'spec|parse|resolve|group|id']], ['src/milestone2/telemetry.c#telemetry_sample', ['telemetry|sample|usage|ram|cpu', 'process|pid']],
      ['src/milestone2/cancel_sched.c#sched_cancel_job', ['cancel', 'job']], ['src/milestone3/cron.c#cron_tick', ['cron|schedul|template|interval|due', 'job|fire|submit']], ['src/milestone4/migrate.c#sched_migrate_job', ['migrat', 'job|worker']],
      ['src/milestone1/discovery.c#discovery_find', ['discover|broadcast|find|udp', 'scheduler|server|ip|port']], ['src/milestone2/failover.c#failover_rescue', ['fail|rescue|lost|worker', 'job|checkpoint|state']], ['src/milestone3/cache_fs.c#cache_fs_evict', ['evict|remove|delete|oldest', 'cache|limit|size']],
      ['src/milestone3/cache_fs.c#cache_fs_touch', ['touch|time|stamp|access|recent', 'cache|entry|file']], ['src/milestone1/client_cmds.c#parse_submit', ['submit|parse|request|argument|option', 'job|binary|core|ram']], ['src/milestone3/deps.c#deps_group_add', ['group', 'job|add|depend']],
      ['src/common/net.c#recv_msg', ['receiv|read|message|header', 'payload|socket|tcp|hdr']], ['src/common/net.c#send_msg', ['send|message', 'payload|header|tcp|socket']], ['src/common/log.c#log_line', ['log|print|line|message', 'time|tag|stdout']],
      ['src/milestone1/scheduler_main.c#on_job_done', ['job', 'done|finish|complet|release|worker']], ['src/milestone1/sched_pass.c#try_schedule', ['schedul|pass|dispatch|pick|queue', 'job|worker|assign']]],
    qs: [['where is send_msg defined?', ['src/common/net.c'], ['send_msg']], ['who calls log_line?', ['src/'], ['log_line']], ['where is the job cancel handled?', ['src/milestone2/cancel_sched.c'], ['cancel']],
      ['how are dependencies between jobs resolved?', ['src/milestone3/pure_policy.c', 'src/milestone3/deps.c'], ['depend']], ['where is the cache eviction done?', ['src/milestone3/cache_fs.c'], ['evict']], ['how does a client find the scheduler on the network?', ['src/milestone1/discovery.c'], ['discover|broadcast|udp']],
      ['what happens when a worker dies?', ['src/milestone2/failover.c'], ['worker|fail|lost']], ['how are messages sent over TCP?', ['src/common/net.c'], ['send|message']], ['where are jobs preempted?', ['src/milestone3/preempt.c'], ['preempt|victim']],
      ['how is the content hash computed?', ['src/milestone3/content_hash.c'], ['hash|sha']], ['how does cron scheduling work?', ['src/milestone3/cron.c'], ['cron|interval|template']], ['where is a job migrated to another worker?', ['src/milestone4/migrate.c'], ['migrat']],
      ['how is the job quota checked?', ['src/milestone3/quota.c'], ['quota']], ['where is telemetry sampled?', ['src/milestone2/telemetry.c'], ['telemetry|sample']], ['how are job submit options parsed?', ['src/milestone1/client_cmds.c'], ['submit|parse|option']]] },
];

const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
const facts = (text, list) => (list.length ? list.filter((f) => new RegExp(f, 'i').test(text)).length / list.length : 1);

async function main() {
  const { analyze } = require('../src/analyze');
  const { summarizeAll } = require('../src/summarize');
  const local = require('../src/local'), rg = require('../src/rag'), lookup = require('../src/lookup');
  let target = null, note = '';
  if (FAKE) target = { ok: true, kind: 'fake', model: 'fake', url: '' };
  else { try { const t = await local.detect(); if (t.ok) target = t; else note = t.reason; } catch (e) { note = String(e.message || e); } }
  const cloudOk = CLOUD && !FAKE && require('../src/ai').available();
  const rows = []; // { set, kind, tier, id, score, ms, ok }
  const add = (r) => rows.push(r);

  for (const set of SETS) {
    if (!fs.existsSync(set.root)) { console.log(`skip ${set.name}: ${set.root} not found`); continue; }
    const g = await analyze(set.root); summarizeAll(g);
    const fns = new Map(); for (const f of Object.values(g.files)) for (const fn of f.functions) fns.set(`${f.path}#${fn.name}`, { f, fn });
    const callersOf = new Map(); for (const e of g.fnEdges) { if (!callersOf.has(e.to)) callersOf.set(e.to, []); callersOf.get(e.to).push(e.from); }
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-eval-rag-'));
    const index = new rg.RagIndex({ graph: g, root: set.root, dataDir, getTarget: () => (target && !FAKE ? target : null) });
    index.refresh();
    if (target && !FAKE) await Promise.race([index.build(), new Promise((r) => setTimeout(r, 60000))]).catch(() => {});

    for (const [id, want] of set.fns) {
      const x = fns.get(id);
      if (!x) { add({ set: set.name, kind: 'fn', tier: 'rules', id, score: 0, ms: 0, ok: false, note: 'function not found' }); continue; }
      let t0 = process.hrtime.bigint();
      const rules = x.fn.summary || '';
      add({ set: set.name, kind: 'fn', tier: 'rules', id, score: facts(`${x.fn.name} ${rules}`, want), ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: true });
      if (target) {
        t0 = process.hrtime.bigint();
        let text = '', ok = true;
        try {
          if (FAKE) text = `${x.fn.name.replace(/_/g, ' ')}: ${rules}`;
          else {
            const lines = fs.readFileSync(path.join(set.root, x.f.path), 'utf8').split('\n');
            const p = local.fnPrompt({ id, f: x.f, fn: x.fn, fns, callers: callersOf.get(id) || [], lines, maxLines: 45, lang: path.extname(x.f.path).slice(1) });
            const a = local.parseAnswer(await local.chat(target, local.FN_SYSTEM, p.user, { maxTokens: 160, json: local.FN_SCHEMA }), x.fn.name);
            text = a ? `${x.fn.name} ${a.purpose}` : ''; ok = !!a;
          }
        } catch { ok = false; }
        add({ set: set.name, kind: 'fn', tier: 'local', id, score: ok ? facts(text, want) : 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, ok });
      }
    }

    for (const [q, files, kw] of set.qs) {
      const fileScore = (hits) => (files.length ? files.filter((f) => hits.some((h) => h.startsWith(f))).length / files.length : 1);
      const grade = (text, cited) => { const fs_ = fileScore([...cited, ...(text.match(/[\w./-]+\.\w+/g) || [])]); return (fs_ + facts(text, kw)) / 2; };
      let t0 = process.hrtime.bigint();
      const ex = lookup.localAnswer(g, q);
      if (ex) add({ set: set.name, kind: 'ask', tier: 'lookup', id: q, score: grade(ex, []), ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: true });
      t0 = process.hrtime.bigint();
      const hits = await index.search(q, { k: 10 }).catch(() => []);
      add({ set: set.name, kind: 'ask', tier: 'search', id: q, score: fileScore(hits.slice(0, 5).map((h) => h.file)), ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: true });
      if (target) {
        t0 = process.hrtime.bigint();
        let r = null;
        try {
          if (FAKE) r = hits.length ? { text: hits.slice(0, 3).map((h) => `${h.fn || ''} \`${h.file}:${h.line}\``).join('\n'), cites: hits.slice(0, 3).map((h) => ({ file: h.file, line: h.line })) } : null;
          else r = await rg.answerLocal({ index, graph: g, question: q, target, hits, chat: local.chat, invented: local.invented });
        } catch {}
        add({ set: set.name, kind: 'ask', tier: 'local', id: q, score: r ? grade(r.text, r.cites.map((c) => c.file)) : 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, ok: !!r, note: r ? '' : 'not sure, no answer' });
      }
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const skipped = [];
  if (!target) skipped.push(`local (${note || 'no model'})`);
  if (!cloudOk) skipped.push('cloud (' + (FAKE ? 'fake mode' : CLOUD ? 'no key' : 'pass --cloud') + ')');
  const table = [];
  for (const kind of ['fn', 'ask']) for (const tier of ['rules', 'lookup', 'search', 'local', 'cloud']) {
    const r = rows.filter((x) => x.kind === kind && x.tier === tier); if (!r.length) continue;
    const ms = r.map((x) => x.ms);
    table.push({ kind, tier, n: r.length, correct: +(r.reduce((a, x) => a + x.score, 0) / r.length).toFixed(2), pass: +(r.filter((x) => x.score >= 0.6).length / r.length).toFixed(2), answered: +(r.filter((x) => x.ok).length / r.length).toFixed(2), p50: Math.round(pct(ms, 0.5)), p95: Math.round(pct(ms, 0.95)) });
  }
  console.log(`\nEval ${FAKE ? '(fake local model)' : ''} ${new Date().toISOString().slice(0, 10)}`);
  console.log('kind  tier     n   correct  pass  answered  p50 ms  p95 ms');
  for (const t of table) console.log(`${t.kind.padEnd(5)} ${t.tier.padEnd(8)} ${String(t.n).padStart(3)}  ${t.correct.toFixed(2).padStart(7)}  ${t.pass.toFixed(2).padStart(4)}  ${t.answered.toFixed(2).padStart(8)}  ${String(t.p50).padStart(6)}  ${String(t.p95).padStart(6)}`);
  if (skipped.length) console.log('skipped: ' + skipped.join('; '));
  const out = path.join(__dirname, `results-${new Date().toISOString().slice(0, 10)}${FAKE ? '-fake' : ''}.json`);
  fs.writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), fake: FAKE, model: target?.model || null, skipped, table, rows }, null, 1));
  console.log('written ' + path.relative(process.cwd(), out));
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
