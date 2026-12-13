// Measurement: every model call and every question, in memory (the last 500) and appended to a small file in
// the user cache (<home>/cache/telemetry.jsonl, rotated at 256 KB, one older file kept). Nothing leaves the
// computer. Recording is a push onto an array plus a queued line: no I/O on the hot path (a timer writes the
// queue every few seconds, unref'd, and once at exit).
//
// An event: { t, kind, tier, model, ms, firstTokenMs, inTok, outTok, cacheHit, ok, escalated }
//   kind: fn | how | file | note | ask | embed | load | other      tier: rules | lookup | cache | local | cloud
const fs = require('fs');
const os = require('os');
const path = require('path');

const RING = 500, ROTATE = 256 * 1024, FLUSH_MS = 4000;
const ring = [];
let queue = [], timer = null, hooked = false, writes = 0;

const home = () => process.env.CODEARCH_HOME || path.join(os.homedir(), '.codearch');
const fileOf = () => path.join(home(), 'cache', 'telemetry.jsonl');
const now = () => Date.now();

function flush() {
  clearTimeout(timer); timer = null;
  if (!queue.length) return;
  const text = queue.join('\n') + '\n'; queue = [];
  try {
    const f = fileOf();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { if (fs.statSync(f).size > ROTATE) fs.renameSync(f, f.replace(/\.jsonl$/, '.1.jsonl')); } catch {}
    fs.appendFileSync(f, text);
    writes++;
  } catch {}
}

function record(ev) {
  const e = { t: now(), kind: 'other', tier: 'local', ok: true, ...ev };
  for (const k of Object.keys(e)) if (e[k] === undefined || e[k] === null) delete e[k];
  ring.push(e); if (ring.length > RING) ring.shift();
  if (process.env.CODEARCH_TELEMETRY === 'off') return e;
  queue.push(JSON.stringify(e));
  if (!timer) { timer = setTimeout(flush, FLUSH_MS); timer.unref?.(); }
  if (!hooked) { hooked = true; process.on('exit', flush); }
  return e;
}

// const t = start({ kind, tier, model }); ... t.first(); ... t.end({ inTok, outTok, ok, cacheHit, escalated })
function start(meta = {}) {
  const t0 = now();
  let first = null, done = false;
  return {
    first() { if (first === null) first = now() - t0; },
    end(more = {}) {
      if (done) return null;
      done = true;
      return record({ ...meta, ms: now() - t0, ...(first !== null ? { firstTokenMs: first } : {}), ...more });
    },
  };
}
// Runs fn() and records how long it took (and whether it failed). meta may be a function of the result.
async function wrap(meta, fn) {
  const t = start(typeof meta === 'function' ? {} : meta);
  try {
    const r = await fn();
    t.end(typeof meta === 'function' ? meta(r) : {});
    return r;
  } catch (e) { t.end({ ok: false }); throw e; }
}

// ---- reading it back ---------------------------------------------------------------------------

function readFile(f, max = 4000) {
  try {
    const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-max).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
const pct = (xs, p) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };
const PRICE = () => ({ in: Number(process.env.CODEARCH_PRICE_IN) || 3, out: Number(process.env.CODEARCH_PRICE_OUT) || 15 }); // dollars per million tokens, a rough default

// Aggregates over the saved events and the ones in memory: latency per tier, counts, cache hit rate,
// local reading speed, model loads, and a rough cloud spend.
function summary({ since = 0 } = {}) {
  flush();
  const f = fileOf();
  const all = [...readFile(f.replace(/\.jsonl$/, '.1.jsonl')), ...readFile(f)];
  const seen = new Set(all.map((e) => e.t + e.kind + (e.ms || 0)));
  for (const e of ring) if (!seen.has(e.t + e.kind + (e.ms || 0))) all.push(e);
  const ev = all.filter((e) => e.t >= since).sort((a, b) => a.t - b.t);
  const tiers = {};
  for (const e of ev) {
    if (e.kind === 'load' || e.kind === 'embed') continue;
    const x = (tiers[e.tier] ||= { count: 0, failed: 0, ms: [], first: [], inTok: 0, outTok: 0 });
    x.count++; if (e.ok === false) x.failed++;
    if (e.ms != null && e.ok !== false) x.ms.push(e.ms);
    if (e.firstTokenMs != null) x.first.push(e.firstTokenMs);
    x.inTok += e.inTok || 0; x.outTok += e.outTok || 0;
  }
  const byTier = Object.fromEntries(Object.entries(tiers).map(([k, x]) => [k, { count: x.count, failed: x.failed, p50: pct(x.ms, 0.5), p95: pct(x.ms, 0.95), firstTokenP50: pct(x.first, 0.5), inTok: x.inTok, outTok: x.outTok }]));
  const kinds = {};
  for (const e of ev) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
  const asks = ev.filter((e) => e.kind === 'ask');
  const answered = asks.filter((e) => e.ok !== false);
  const hits = asks.filter((e) => e.cacheHit || e.tier === 'cache').length;
  const free = asks.filter((e) => ['rules', 'lookup', 'cache'].includes(e.tier)).length;
  const fnLocal = ev.filter((e) => e.kind === 'fn' && e.tier === 'local' && e.ok !== false && !e.cacheHit);
  let perMin = null;
  const nRead = fnLocal.reduce((a, e) => a + (e.items || 1), 0); // a batched call reads several functions
  if (fnLocal.length >= 2) { const span = (fnLocal[fnLocal.length - 1].t - fnLocal[0].t) / 60000; if (span > 0.05) perMin = +((nRead - (fnLocal[0].items || 1)) / span).toFixed(1); }
  const loads = ev.filter((e) => e.kind === 'load');
  const cloud = ev.filter((e) => e.tier === 'cloud');
  const inTok = cloud.reduce((a, e) => a + (e.inTok || 0), 0), outTok = cloud.reduce((a, e) => a + (e.outTok || 0), 0), cachedTok = cloud.reduce((a, e) => a + (e.cachedTok || 0), 0), pr = PRICE();
  return {
    events: ev.length, since: ev[0]?.t || null, byTier, kinds,
    asks: { total: asks.length, answered: answered.length, cacheHits: hits, cacheHitRate: asks.length ? +(hits / asks.length).toFixed(3) : null, answeredWithoutAModel: free, escalated: asks.filter((e) => e.escalated).length },
    local: { fnPerMin: perMin, fnRead: nRead, modelLoads: loads.length, loadMs: loads.map((e) => e.ms).slice(-10), models: [...new Set(ev.filter((e) => e.tier === 'local' && e.model).map((e) => e.model))] },
    cloud: { calls: cloud.length, inTok, outTok, cachedTok, cachedShare: inTok ? +(cachedTok / inTok).toFixed(3) : null, estimatedUsd: +(((inTok - cachedTok * 0.9) * pr.in + outTok * pr.out) / 1e6).toFixed(4), pricePerMTok: pr, note: 'Estimate from a flat price; your provider bill is the truth.' },
    recent: ev.slice(-30).reverse(),
  };
}

const clear = () => { ring.length = 0; queue = []; for (const f of [fileOf(), fileOf().replace(/\.jsonl$/, '.1.jsonl')]) try { fs.unlinkSync(f); } catch {} };
const bytes = () => { let n = 0; for (const f of [fileOf(), fileOf().replace(/\.jsonl$/, '.1.jsonl')]) try { n += fs.statSync(f).size; } catch {} return n; };

module.exports = { record, start, wrap, summary, flush, clear, bytes, ring, fileOf, pct };
