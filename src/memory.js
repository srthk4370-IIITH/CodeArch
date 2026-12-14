// Memory governor for the local model. The background read must never make the machine swap, and must
// never pause for nothing. So:
//   - available memory is measured the way each OS means it (Windows: available, macOS: free + inactive
//     + speculative + purgeable pages, Linux: MemAvailable), in MB, not as a share of total;
//   - the model's own memory is known (Ollama /api/ps, and the runner's resident size): "who is short"
//     is answered, so the status can say whether other apps or the model need the room;
//   - pause only after memory stayed low for a while (CODEARCH_MEM_PAUSE_MB, default 800, for 10 s),
//     resume only after it stayed comfortable (CODEARCH_MEM_RESUME_MB, default 1800, for 30 s) counting
//     the model's reload, so one pause never turns into pause, reload, pause;
//   - a pause frees memory: after 20 s the model is unloaded (only one CodeArch loaded) and loaded
//     again on resume; on a CPU a smaller installed model is tried before pausing at all;
//   - asked-for work (hover, open, Explain) only waits when memory is critically low (400 MB);
//   - "Run anyway" turns the memory pause off for this session;
//   - the runner itself grows: llama-server keeps past prompts in system memory (up to 8 GB unless it was
//     started with a small --cache-ram, which CodeArch does when it starts Ollama). When the runner has
//     grown CODEARCH_MEM_RECYCLE_MB (768) past its size after loading and memory is getting short, it is
//     unloaded between two requests and loads again fresh (a few seconds), instead of pausing.
// CODEARCH_FAKE_FREE_MB (a number, or a file holding one) stands in for available memory: tests and
// pressure drills. CODEARCH_EASE=off turns all waiting off.
const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

const num = (v, d) => (v != null && v !== '' && Number.isFinite(+v) ? +v : d);
function limits(env = process.env) {
  const pause = num(env.CODEARCH_MEM_PAUSE_MB, 800);
  return {
    pause,
    resume: Math.max(num(env.CODEARCH_MEM_RESUME_MB, 1800), pause + 200),
    critical: Math.min(num(env.CODEARCH_MEM_CRITICAL_MB, 400), pause),
    pauseMs: num(env.CODEARCH_MEM_PAUSE_S, 10) * 1000,
    resumeMs: num(env.CODEARCH_MEM_RESUME_S, 30) * 1000,
    unloadMs: num(env.CODEARCH_MEM_UNLOAD_S, 20) * 1000,
    recycle: num(env.CODEARCH_MEM_RECYCLE_MB, 768),
    recycleMax: num(env.CODEARCH_MEM_RECYCLE_MAX_MB, 2048), // grown this much: fresh load even with room to spare
  };
}

// ---- available memory, per OS ----
let fakeAt = 0, fakeVal = null;
function fake() {
  const v = process.env.CODEARCH_FAKE_FREE_MB;
  if (!v) return null;
  if (Number.isFinite(+v)) return +v;
  if (Date.now() - fakeAt > 500) { fakeAt = Date.now(); try { fakeVal = num(fs.readFileSync(v, 'utf8').trim(), null); } catch { fakeVal = null; } }
  return fakeVal;
}
let macAt = 0, macMB = null, macBusy = false;
function macAvailable() {
  // vm_stat is a quick process; its answer is kept for 2 s and refreshed in the background.
  if (!macBusy && Date.now() - macAt > 2000) {
    macBusy = true;
    execFile('vm_stat', { timeout: 3000 }, (e, out) => {
      macBusy = false; macAt = Date.now();
      if (e) return;
      const page = +(String(out).match(/page size of (\d+)/)?.[1] || 4096);
      const pages = (k) => +(String(out).match(new RegExp(`Pages ${k}:\\s+(\\d+)`))?.[1] || 0);
      macMB = Math.round(((pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page) / 2 ** 20);
    });
  }
  return macMB ?? Math.round(os.freemem() / 2 ** 20);
}
function linuxAvailable() {
  try { const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/); if (m) return Math.round(+m[1] / 1024); } catch {}
  return Math.round(os.freemem() / 2 ** 20);
}
// MB another program could get right now without the system swapping.
function availableMB() {
  const f = fake();
  if (f != null) return f;
  if (process.platform === 'darwin') return macAvailable();
  if (process.platform === 'linux') return linuxAvailable();
  return Math.round(os.freemem() / 2 ** 20); // Windows: os.freemem is the available figure (free + standby)
}

// ---- the model's own memory ----
// Resident size of the model runner (llama-server / ollama runner), only meaningful when the loaded
// models are all ours. Kept for 5 s; never blocks.
let rssAt = 0, rssMB = 0, rssCount = 0, rssBusy = false;
function runnerRss() {
  if (!rssBusy && Date.now() - rssAt > 5000) {
    rssBusy = true;
    const done = (mb, n = 0) => { rssBusy = false; rssAt = Date.now(); rssMB = mb; rssCount = n; };
    if (process.platform === 'win32') {
      // Filtered by image name: a full process list takes seconds on Windows, a filtered one a fraction.
      const one = (img, next) => execFile('tasklist', ['/FI', `IMAGENAME eq ${img}`, '/FO', 'CSV', '/NH'], { timeout: 5000, windowsHide: true }, (e, out) => {
        let kb = 0, n = 0;
        if (!e) for (const m of String(out).matchAll(/^"[^"]+","\d+","[^"]*","\d+","([\d,. ]+) K"/gm)) { kb += +m[1].replace(/[^\d]/g, ''); n++; }
        kb || !next ? done(Math.round(kb / 1024), n) : next();
      });
      one('llama-server.exe', () => one('ollama_llama_server.exe'));
    } else {
      execFile('ps', ['-axo', 'rss=,command='], { timeout: 5000, maxBuffer: 4 << 20 }, (e, out) => {
        if (e) return done(0);
        let kb = 0, n = 0;
        for (const l of String(out).split('\n')) if (/llama-server|ollama_llama_server|ollama runner/.test(l)) { kb += +l.trim().split(/\s+/)[0] || 0; n++; }
        done(Math.round(kb / 1024), n);
      });
    }
  }
  return { mb: rssMB, count: rssCount };
}
// What Ollama says about the loaded models: system memory part (size minus size_vram) of each.
async function ollamaModels(url) {
  try {
    const ps = await (await fetch(`${url}/api/ps`, { signal: AbortSignal.timeout(2000) })).json();
    return (ps.models || []).map((m) => ({ name: m.name || m.model, ramMB: Math.round(((m.size || 0) - (m.size_vram || 0)) / 2 ** 20), vramMB: Math.round((m.size_vram || 0) / 2 ** 20), sizeMB: Math.round((m.size || 0) / 2 ** 20), ctx: m.context_length || null }));
  } catch { return null; }
}

// ---- processor: busy with OTHER programs ----
let cpuPrev = null, cpuAt = 0, cpuBusySince = null;
function cpuBusy(held) {
  const now = Date.now();
  if (now - cpuAt > 2000) {
    const t = os.cpus().reduce((a, c) => { const x = c.times; a.idle += x.idle; a.all += x.user + x.nice + x.sys + x.idle + x.irq; return a; }, { idle: 0, all: 0 });
    if (cpuPrev) {
      const all = t.all - cpuPrev.all, idle = t.idle - cpuPrev.idle, busy = all > 0 && 1 - idle / all > (held ? 0.8 : 0.9);
      cpuBusySince = busy ? cpuBusySince || now : null;
    }
    cpuPrev = t; cpuAt = now;
  }
  return cpuBusySince != null && now - cpuBusySince >= 15000; // a pegged processor for 15 s, not a spike
}

// "Run anyway": the memory pause is off for the rest of this session (until CodeArch restarts).
const session = { override: false };

// One governor per local job. check() is called before each background item; it returns why the item
// should wait ('memory' | 'cpu' | null). Side effects: degrade to the smaller model, unload while paused.
class Governor {
  constructor({ target, ollama = null, small = null, onChange = () => {} } = {}) {
    Object.assign(this, { target, ollama, small, onChange });
    this.lowSince = null; this.highSince = null;
    this.paused = false; this.pausedAt = 0; this.unloaded = null; this.reloadMB = 0;
    this.modelMB = 0; this.vramMB = 0; this.free = availableMB(); this.psAt = 0; this.degraded = null; this.reason = null; this.events = [];
  }
  // The model's memory, refreshed at most every 5 s (Ollama /api/ps; runner RSS when all loaded models are ours).
  async measure(force = false) {
    const t = this.target;
    if (!t || (t.kind !== 'ollama' && !t.engine)) { this.modelMB = 0; return; }
    if (!force && Date.now() - this.psAt < 5000) return;
    this.psAt = Date.now();
    const ms = t.engine && this.ollama?.models ? await this.ollama.models() : await ollamaModels(t.url); // built-in engine: each model server's own resident memory
    if (!ms) return;
    const ours = new Set([t.model, t.easyModel, t.vote].filter(Boolean).map((x) => String(x).replace(/:latest$/, '')));
    const mine = ms.filter((m) => ours.has(String(m.name).replace(/:latest$/, '')));
    const ram = mine.reduce((a, m) => a + m.ramMB, 0);
    this.vramMB = mine.reduce((a, m) => a + m.vramMB, 0);
    // On a GPU /api/ps reports no system memory, yet the runner keeps a few hundred MB resident.
    // Counted only when every runner process belongs to a model this server loaded for CodeArch (a runner
    // the person's own Ollama keeps for another app is not ours).
    const rr = !t.engine && mine.length && mine.length === ms.length ? runnerRss() : null;
    const rss = t.engine ? ram : rr && rr.count && rr.count <= ms.length ? rr.mb : 0;
    this.modelMB = mine.length ? Math.max(ram, rss) : 0;
    this.rssMB = rss;
    if (this.modelMB) this.lastModelMB = this.modelMB;
    // The runner's size right after loading: what it grows from.
    if (!mine.length) this.baseMB = 0;
    else if (rss && (!this.baseMB || rss < this.baseMB)) this.baseMB = rss;
  }
  view() {
    const l = limits();
    return { freeMB: this.free, modelMB: this.modelMB, vramMB: this.vramMB, pauseMB: l.pause, resumeMB: l.resume, paused: this.paused, unloaded: !!this.unloaded, reason: this.reason, override: session.override, degraded: this.degraded, recycled: this.recycled || 0, events: this.events.slice(-8) };
  }
  log(e) { this.events.push({ t: Date.now(), ...e }); if (this.events.length > 50) this.events.shift(); this.onChange(e); }
  async check({ urgent = false, device = null, now = Date.now() } = {}) {
    if (process.env.CODEARCH_EASE === 'off') { this.paused = false; return null; }
    const l = limits();
    this.free = availableMB();
    await this.measure();
    if (session.override) { if (this.paused) this.resume(now, 'run anyway'); return null; }
    // What will be left once the model is back (it is unloaded while paused).
    const eff = this.unloaded ? this.free - this.reloadMB : this.free;
    // Asked-for work waits only when memory is critically low.
    if (urgent) return this.free < l.critical ? 'memory' : null;
    if (!this.paused) {
      // The runner grew (prompt cache) and memory is getting short: a fresh load gives it back.
      const grown = this.rssMB && this.baseMB ? this.rssMB - this.baseMB : 0;
      if (((this.free < l.resume && grown > l.recycle) || grown > l.recycleMax) && !(this.target?.now?.size) && now - (this.recycledAt || 0) > 30000) {
        if (await this.recycle()) { this.recycledAt = now; this.recycled = (this.recycled || 0) + 1; this.log({ kind: 'recycle', grownMB: grown, freeMB: this.free }); this.lowSince = null; return null; }
      }
      if (eff < l.pause) {
        this.lowSince ??= now;
        if (now - this.lowSince >= l.pauseMs) {
          this.lowSince = null;
          // Others alone leave too little (true even without the model), or the model is the one in the way.
          this.reason = this.free + this.modelMB < l.pause ? 'other programs are using the memory' : 'the model needs memory other programs want';
          if (await this.degrade(device)) return null;
          this.paused = true; this.pausedAt = now; this.highSince = null;
          this.log({ kind: 'pause', freeMB: this.free, modelMB: this.modelMB });
        }
      } else this.lowSince = null;
    } else {
      // Asked-for work loaded the model again during the pause: count it as loaded, unload again later.
      if (this.unloaded && this.modelMB > 0) { this.unloaded = null; this.pausedAt = now; }
      if (this.unloaded == null && now - this.pausedAt >= l.unloadMs && !(this.target?.now?.size)) await this.unload();
      if (eff > l.resume) { this.highSince ??= now; if (now - this.highSince >= l.resumeMs) this.resume(now); }
      else this.highSince = null;
    }
    if (this.paused) return 'memory';
    return device === 'GPU' && cpuBusy(this.cpuHeld) ? ((this.cpuHeld = true), 'cpu') : ((this.cpuHeld = false), null);
  }
  resume(now = Date.now(), why = 'room again') {
    this.paused = false; this.highSince = null; this.lowSince = null; this.reason = null;
    this.unloaded = null; // the next request loads it again
    this.log({ kind: 'resume', why, freeMB: this.free });
  }
  // Unload while paused, so the pause frees what the model held. Only a model CodeArch loaded itself.
  async unload() {
    const t = this.target;
    if (!t || (t.kind !== 'ollama' && !t.engine) || !this.ollama) return false;
    await this.measure(true);
    const held = this.modelMB || this.lastModelMB || 0;
    const models = [...new Set([t.model, t.easyModel, t.vote].filter(Boolean))];
    let any = false;
    for (const m of models) if (await this.ollama.unload(t.url, m)) any = true;
    this.unloaded = any ? { at: Date.now(), models } : false; // false: not ours to unload, do not try again
    if (any) { this.reloadMB = held; this.modelMB = 0; this.log({ kind: 'unload', freedMB: held }); }
    return any;
  }
  async recycle() {
    const t = this.target;
    if (!t || (t.kind !== 'ollama' && !t.engine) || !this.ollama) return false;
    let any = false;
    for (const m of new Set([t.model, t.easyModel, t.vote].filter(Boolean))) if (await this.ollama.unload(t.url, m)) any = true;
    if (any) { this.baseMB = 0; this.rssMB = 0; this.modelMB = 0; this.psAt = 0; rssAt = 0; rssMB = 0; }
    return any;
  }
  // On a CPU (or split) a smaller installed model before pausing: the read goes on, in less memory.
  async degrade(device) {
    const t = this.target, small = this.small;
    if (!t || !small || this.degraded || process.env.CODEARCH_MEM_DEGRADE === 'off' || device === 'GPU') return false;
    if (!(t.models || []).some((m) => m.replace(/:latest$/, '') === small) || String(t.model).replace(/:latest$/, '') === small) return false;
    await this.useModel(small, 'memory');
    return true;
  }
  async useModel(model, why = 'asked') {
    const t = this.target, prev = t.model;
    if (prev === model) return;
    if (this.ollama) for (const m of new Set([t.model, t.easyModel, t.vote].filter(Boolean))) await this.ollama.unload(t.url, m);
    t.model = t.easyModel = t.vote = model;
    this.degraded = { from: prev, to: model, why };
    this.lowSince = null; this.modelMB = 0; this.psAt = 0;
    this.log({ kind: 'model', from: prev, to: model, why });
  }
}

module.exports = { Governor, availableMB, limits, session, ollamaModels, runnerRss, cpuBusy };
