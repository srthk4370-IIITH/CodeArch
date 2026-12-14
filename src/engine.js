// Built-in local engine: runs the local models without Ollama. Ollama stays first whenever it is there
// (src/local.js detect); this is the fallback.
//
// It is llama.cpp's own llama-server (Ollama runs on llama.cpp too, and the model files are the same GGUF
// files), downloaded once after the person clicks, from pinned releases checked by sha256:
//   ~/.codearch/engine/<build>/        the server and its libraries (Vulkan on Windows and Linux, Metal on a Mac)
//   ~/.codearch/models/<file>.gguf     the models (Qwen3 Q4_K_M like Ollama's, nomic-embed-text)
// One llama-server per model, started on the first request for it and stopped after a few idle minutes, so
// nothing holds memory while CodeArch is not reading. Each runs lean (4096 context, 8 bit KV cache, a 256 MB
// prompt cache, one slot), listens on 127.0.0.1 only, needs a key made at start, and refuses other origins.
// In front of them CodeArch serves one small OpenAI compatible address (/v1/models, /v1/chat/completions,
// /v1/embeddings) that routes by model name, so the rest of the app talks to it like any local server.
// It refuses requests from browsers (an Origin header) and other host names, so a web page cannot use it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync, execFile } = require('child_process');

const BUILD = 'b13171';
const REL = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/`;
// Per platform: the GPU build first (it carries the CPU backends too and falls back to them), a CPU only
// build if the GPU one will not start (no Vulkan loader on a Linux box, for example).
const SERVER = {
  'win32-x64': [['llama-b13171-bin-win-vulkan-x64.zip', 39010051, '71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd'], ['llama-b13171-bin-win-cpu-x64.zip', 25741203, '5d91f747a77f5418ba825ec7f6b7a51c31fdbada720a51ad6ba3c3982525fbef']],
  'win32-arm64': [['llama-b13171-bin-win-vulkan-arm64.zip', 26506542, '4c2ad3b5f810514ab27c8ff7de22aa9d43df7abda6717867481056d79605c225'], ['llama-b13171-bin-win-cpu-arm64.zip', 13681975, 'ce9979d10ef19cda45ffcec16fe32ccb390ab25b3316ddf2ccf4246cbbd12c98']],
  'darwin-arm64': [['llama-b13171-bin-macos-arm64.tar.gz', 17281988, '2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b']],
  'darwin-x64': [['llama-b13171-bin-macos-x64.tar.gz', 12864698, 'bae9cd399cb4d676a85c736edbc7c0ef4e186a5be615efd0b8d17bdaaff04b86']],
  'linux-x64': [['llama-b13171-bin-ubuntu-vulkan-x64.tar.gz', 36947787, '40233e459624654c2d05cc4e43df51c3072be4ac255e3d83e69380fe1a2708b0'], ['llama-b13171-bin-ubuntu-x64.tar.gz', 23947989, '9dfd06783e12d2d03db426fa77497f380acea847b8b3ce1c24b9d6b11b401e9b']],
  'linux-arm64': [['llama-b13171-bin-ubuntu-vulkan-arm64.tar.gz', 29674076, 'ca976ee4314b0555021d4592864b46f0529731bb13defbcd88d3b035d03c139f'], ['llama-b13171-bin-ubuntu-arm64.tar.gz', 19460825, '3e4742f96a224d3e28f5eddb9e35dbe69927e63f9abde50fd42231038c4e237d']],
};
const HF = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;
// Names match Ollama's, so the model ladder, the embedding ladder and Settings treat them the same.
const MODELS = {
  'qwen3:1.7b': { url: HF('unsloth/Qwen3-1.7B-GGUF', 'Qwen3-1.7B-Q4_K_M.gguf'), file: 'Qwen3-1.7B-Q4_K_M.gguf', size: 1107409472, sha: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897' },
  'qwen3:0.6b': { url: HF('unsloth/Qwen3-0.6B-GGUF', 'Qwen3-0.6B-Q4_K_M.gguf'), file: 'Qwen3-0.6B-Q4_K_M.gguf', size: 396705472, sha: 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a' },
  'qwen3:4b': { url: HF('unsloth/Qwen3-4B-GGUF', 'Qwen3-4B-Q4_K_M.gguf'), file: 'Qwen3-4B-Q4_K_M.gguf', size: 2497281312, sha: 'f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a' },
  'nomic-embed-text': { url: HF('nomic-ai/nomic-embed-text-v1.5-GGUF', 'nomic-embed-text-v1.5.Q8_0.gguf'), file: 'nomic-embed-text-v1.5.Q8_0.gguf', size: 146146432, sha: '3e24342164b3d94991ba9692fdc0dd08e3fd7362e0aacc396a9a5c54a544c3b7', embed: true },
};
const CTX = 4096, EMBED_CTX = 2048, EMBED_CHARS = 20000; // embedding inputs are cut to the window by the model's own tokenizer (Ollama's truncate does the same)

// Replaceable in tests.
const impl = { fetch: (...a) => fetch(...a), spawn, spawnSync, platform: () => `${process.platform}-${process.arch}`, bin: () => process.env.CODEARCH_ENGINE_BIN || null };

const home = () => require('./home').home();
const engineDir = () => path.join(home(), 'engine');
const modelsDir = () => path.join(home(), 'models');
const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
const mode = () => String(process.env.CODEARCH_ENGINE || 'auto').toLowerCase(); // auto | on (before Ollama, for tests) | off

// ---- what is installed ----
function serverBin() {
  if (impl.bin()) return impl.bin();
  try {
    const m = JSON.parse(fs.readFileSync(path.join(engineDir(), BUILD, 'engine.json'), 'utf8'));
    const f = path.join(engineDir(), BUILD, m.bin);
    return fs.existsSync(f) ? f : null;
  } catch { return null; }
}
const modelFile = (id) => (MODELS[id] ? path.join(modelsDir(), MODELS[id].file) : null);
const installedModels = () => Object.keys(MODELS).filter((id) => { try { return fs.statSync(modelFile(id)).size > 0; } catch { return false; } });
const supported = () => !!SERVER[impl.platform()];
function status() {
  const bin = serverBin(), models = installedModels();
  return { supported: supported(), mode: mode(), build: BUILD, server: !!bin, models, ready: !!bin && models.some((m) => !MODELS[m].embed), running: !!front, url: front?.url || null,
    children: [...kids.values()].map((k) => ({ model: k.id, device: k.device, port: k.port, ready: k.ready })), sizes: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, v.size])), serverSize: SERVER[impl.platform()]?.[0]?.[1] || 0 };
}
const usable = () => mode() !== 'off' && !!serverBin() && installedModels().some((m) => !MODELS[m].embed);

// ---- download, verify, unpack ----
async function sha256File(file) {
  return new Promise((ok, fail) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('error', fail).on('end', () => ok(h.digest('hex'))); });
}
// Resumes a partial file (Range), checks size and sha256, then renames into place. on({ done, total }).
async function download(url, dest, size, sha, on = () => {}, signal) {
  const part = dest + '.part', bad = () => { fs.rmSync(part, { force: true }); return new Error(`checksum mismatch for ${path.basename(dest)}: the file was removed, try again`); };
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let have = 0; try { have = fs.statSync(part).size; } catch {}
  if (have > size) { fs.rmSync(part, { force: true }); have = 0; }
  if (have === size) { if ((await sha256File(part)) === sha) { fs.renameSync(part, dest); return dest; } fs.rmSync(part, { force: true }); have = 0; }
  const r = await impl.fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: 'follow', signal });
  if (!r.ok) throw new Error(`download failed: ${r.status} ${url.split('/').pop()}`);
  if (have && r.status !== 206) have = 0; // the server ignored the range: start over
  const h = crypto.createHash('sha256');
  if (have) await new Promise((ok, fail) => fs.createReadStream(part, { end: have - 1 }).on('data', (d) => h.update(d)).on('error', fail).on('end', ok));
  const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
  let done = have, last = 0;
  try {
    for await (const chunk of r.body) {
      if (signal?.aborted) throw new Error('cancelled');
      h.update(chunk); done += chunk.length;
      if (done > size) throw new Error('download larger than expected');
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      if (Date.now() - last > 250) { last = Date.now(); on({ done, total: size }); }
    }
  } finally { await new Promise((ok) => out.end(ok)); }
  on({ done, total: size });
  if (done !== size) throw new Error(`download incomplete: ${done} of ${size} bytes, run it again to continue`);
  if (h.digest('hex') !== sha) throw bad();
  fs.renameSync(part, dest);
  return dest;
}
function findFile(dir, name, depth = 4) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory() && depth > 0) { const f = findFile(p, name, depth - 1); if (f) return f; }
  }
  return null;
}
// Windows 10 and later ship bsdtar, which reads zip; Git's tar earlier on PATH does not.
const tarBin = () => (process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');
const untar = (archive, dir) => new Promise((ok, fail) => execFile(tarBin(), ['-xf', archive, '-C', dir], { windowsHide: true, timeout: 300000 }, (e, _o, err) => (e ? fail(new Error(`unpacking failed: ${String(err || e.message).slice(0, 200)}`)) : ok())));

async function installServer(on = () => {}, signal, which = 0) {
  if (serverBin() && which === 0) return serverBin();
  const list = SERVER[impl.platform()];
  if (!list?.[which]) throw new Error(`no built-in engine for ${impl.platform()}`);
  const [name, size, sha] = list[which];
  const root = engineDir(), tmp = path.join(root, `.part-${BUILD}-${which}`), final = path.join(root, BUILD);
  fs.mkdirSync(root, { recursive: true });
  const arc = await download(REL + name, path.join(root, name), size, sha, (p) => on({ step: 'server', item: 'llama.cpp server', ...p }), signal);
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  on({ step: 'server', item: 'Unpacking', done: size, total: size });
  await untar(arc, tmp);
  const bin = findFile(tmp, exe);
  if (!bin) throw new Error('the download did not contain llama-server');
  if (process.platform !== 'win32') { try { fs.chmodSync(bin, 0o755); } catch {} }
  fs.writeFileSync(path.join(tmp, 'engine.json'), JSON.stringify({ build: BUILD, asset: name, bin: path.relative(tmp, bin), installed: new Date().toISOString() }, null, 2));
  stopAll();
  fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(tmp, final);
  fs.rmSync(arc, { force: true });
  devicesCache = null;
  return serverBin();
}
async function installModel(id, on = () => {}, signal) {
  const m = MODELS[id]; if (!m) throw new Error(`unknown model ${id}`);
  if (installedModels().includes(id)) return modelFile(id);
  return download(m.url, modelFile(id), m.size, m.sha, (p) => on({ step: 'model', item: id, ...p }), signal);
}
// The server, then each model. on({ step, item, done, total, pct }).
async function install(models, on = () => {}, signal) {
  const emit = (p) => on({ ...p, pct: p.total ? Math.min(100, Math.floor((100 * p.done) / p.total)) : null });
  await installServer(emit, signal);
  const failed = [];
  for (const id of models) { try { await installModel(id, emit, signal); } catch (e) { if (signal?.aborted) throw e; failed.push({ model: id, error: e.message }); } }
  return { ok: !failed.length, failed, status: status() };
}
function remove() { stopAll(); fs.rmSync(engineDir(), { recursive: true, force: true }); return status(); }
function removeModel(id) { stopModel(id); const f = modelFile(id); if (f) fs.rmSync(f, { force: true }); return status(); }

// ---- devices ----
// llama-server --list-devices: "  Vulkan1: NVIDIA GeForce RTX 4050 Laptop GPU (5920 MiB, 5152 MiB free)".
let devicesCache = null;
function devices() {
  if (devicesCache) return devicesCache;
  const bin = serverBin(); if (!bin) return [];
  try {
    const r = impl.spawnSync(bin, ['--list-devices'], { cwd: path.dirname(bin), encoding: 'utf8', timeout: 20000, windowsHide: true, env: libEnv(bin) });
    devicesCache = [];
    for (const m of String((r.stdout || '') + (r.stderr || '')).matchAll(/^\s*([A-Za-z]+\d+):\s*(.+?)\s*\((\d+) MiB,\s*(\d+) MiB free\)/gm)) devicesCache.push({ id: m[1], name: m[2], totalMB: +m[3], freeMB: +m[4] });
  } catch { devicesCache = []; }
  return devicesCache;
}
const libEnv = (bin) => { const d = path.dirname(bin), e = { ...process.env }; if (process.platform === 'linux') e.LD_LIBRARY_PATH = [d, e.LD_LIBRARY_PATH].filter(Boolean).join(':'); if (process.platform === 'darwin') e.DYLD_LIBRARY_PATH = [d, e.DYLD_LIBRARY_PATH].filter(Boolean).join(':'); return e; };
// The discrete GPU with the most free memory, when the model and its context fit there; else the CPU.
// Never split across two GPUs. An integrated GPU (Intel UHD/Iris, AMD APU graphics) reports system memory
// as its own and is slower than the processor here (measured: 14 tok/s on Intel UHD, against 80+ on the
// discrete GPU of the same laptop), so it is not used unless CODEARCH_ENGINE_IGPU=on. Apple silicon is the
// exception: its GPU is the fast path.
const INTEGRATED = /intel\(r\)\s*(uhd|hd|iris)|\buhd graphics|iris\(r\) xe|radeon\(tm\)\s*(graphics|vega)|radeon \d+m\b|vega \d+ graphics|microsoft basic|llvmpipe|swiftshader/i;
const isIntegrated = (d) => INTEGRATED.test(d.name) && !/apple/i.test(d.name);
function pickDevice(id) {
  if (process.env.CODEARCH_LOCAL_DEVICE === 'cpu') return null;
  const m = MODELS[id], need = Math.round(m.size / 2 ** 20 + (m.embed ? 200 : CTX * 0.11 * Math.max(0.5, m.size / 2 ** 20 / 1100)) + 300);
  // Fresh numbers each start: another program may hold the GPU now.
  devicesCache = null;
  const igpu = process.env.CODEARCH_ENGINE_IGPU === 'on';
  const best = devices().filter((d) => d.freeMB >= need && (igpu || !isIntegrated(d))).sort((a, b) => isIntegrated(a) - isIntegrated(b) || b.freeMB - a.freeMB)[0];
  return best || null;
}

// ---- the model servers ----
const kids = new Map(); // model id -> { id, child, port, key, ready, device, idle, log, starting }
const pace = () => (process.env.CODEARCH_LOCAL_PACE === 'fast' ? 'fast' : 'quiet');
const idleMs = () => Number(process.env.CODEARCH_ENGINE_IDLE_MS) || (pace() === 'fast' ? 15 : 5) * 60000;
// A port no other program listens on and none of our servers was given. The second check matters: a model
// server takes a few seconds to bind its port, and on Windows a second server could bind the same one.
const given = new Set();
const freePort = (from) => new Promise((ok) => {
  const next = (p) => (p && p + 1 < from + 40 ? p + 1 : 0);
  const tryPort = (p) => {
    if (p && given.has(p)) return tryPort(next(p));
    const s = require('net').createServer(); s.once('error', () => (p ? tryPort(next(p)) : ok(0)));
    s.listen(p, '127.0.0.1', () => { const got = s.address().port; s.close(() => { if (given.has(got)) return tryPort(next(p)); given.add(got); ok(got); }); });
  };
  tryPort(from);
});
function argsFor(id, port, key, dev) {
  const m = MODELS[id], threads = Number(process.env.CODEARCH_LOCAL_THREADS) || (pace() === 'quiet' ? Math.max(2, Math.floor(os.cpus().length / 2)) : 0);
  const a = ['-m', modelFile(id), '--alias', id, '--host', '127.0.0.1', '--port', String(port), '--api-key', key, '--cors-origins', 'localhost', '--no-webui',
    '-np', '1', '--cache-ram', '256', '-ngl', dev ? 'all' : '0', '-dev', dev ? dev.id : 'none'];
  if (threads) a.push('-t', String(threads));
  if (m.embed) a.push('--embeddings', '-c', String(EMBED_CTX), '-b', String(EMBED_CTX), '-ub', String(EMBED_CTX));
  else a.push('-c', String(CTX), '-fa', 'auto', '-ctk', 'q8_0', '-ctv', 'q8_0', '--jinja');
  return a;
}
async function waitHealthy(k, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (k.exited) throw new Error(`the engine stopped while loading ${k.id}: ${k.log.slice(-4).join(' ').slice(-400)}`);
    try { const r = await impl.fetch(`http://127.0.0.1:${k.port}/health`, { signal: AbortSignal.timeout(1500) }); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`the engine did not load ${k.id} in time`);
}
async function startModel(id) {
  const have = kids.get(id);
  if (have && !have.exited) { if (have.starting) await have.starting; return have; }
  const bin = serverBin(); if (!bin) throw new Error('the built-in engine is not installed');
  if (!installedModels().includes(id)) throw new Error(`${id} is not installed in the built-in engine`);
  if (!impl.bin()) sweepStale(); // a test binary is never swept
  const port = await freePort(11480), key = crypto.randomBytes(18).toString('hex');
  const dev = pickDevice(id);
  const child = impl.spawn(bin, argsFor(id, port, key, dev), { cwd: path.dirname(bin), env: libEnv(bin), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const k = { id, child, port, key, ready: false, device: dev ? 'GPU' : 'CPU', gpu: dev?.name || null, log: [], exited: false, last: Date.now() };
  const keep = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { k.log.push(l.slice(0, 300)); if (k.log.length > 40) k.log.shift(); } };
  child.stdout?.on("data", keep); child.stderr?.on("data", keep);
  if (process.env.CODEARCH_ENGINE_DEBUG) child.stderr?.on("data", (d) => process.stderr.write(d));
  child.on('exit', (code) => { k.exited = true; k.code = code; given.delete(port); if (kids.get(id) === k) kids.delete(id); recordPids(); });
  child.on('error', (e) => { k.exited = true; keep(e.message); });
  kids.set(id, k); recordPids();
  k.starting = waitHealthy(k, Number(process.env.CODEARCH_ENGINE_LOAD_MS) || 180000).then(() => { k.ready = true; k.starting = null; touch(k); }, (e) => { k.starting = null; kill(k); throw e; });
  await k.starting;
  return k;
}
function touch(k) {
  k.last = Date.now();
  clearTimeout(k.idle);
  k.idle = setTimeout(() => { if (!k.busy) stopModel(k.id); else touch(k); }, idleMs());
  k.idle.unref?.();
}
function kill(k) {
  clearTimeout(k.idle);
  if (!k.child || k.exited) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(k.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else k.child.kill('SIGTERM');
  } catch {}
  k.exited = true;
}
// Model servers left behind by a CodeArch that did not get to stop them (killed, crashed): their process ids are
// kept in engine/running.json and ended on the next start, only while that id still belongs to a llama-server.
const pidFile = (pid = process.pid) => path.join(engineDir(), `running-${pid}.json`);
function recordPids() { try { fs.mkdirSync(engineDir(), { recursive: true }); fs.writeFileSync(pidFile(), JSON.stringify([...kids.values()].filter((k) => !k.exited && k.child?.pid).map((k) => k.child.pid))); } catch {} }
let swept = false;
// Model servers left by a CodeArch that crashed. Another CodeArch that is still running keeps its own.
function sweepStale() {
  if (swept) return; swept = true;
  let names = []; try { names = fs.readdirSync(engineDir()); } catch { return; }
  const share = require('./share');
  try { fs.rmSync(path.join(engineDir(), 'running.json'), { force: true }); } catch {} // older single file format
  for (const name of names) {
    const m = /^running-(\d+)\.json$/.exec(name);
    if (!m || +m[1] === process.pid || share.alive(+m[1])) continue;
    let pids = []; try { pids = JSON.parse(fs.readFileSync(path.join(engineDir(), name), 'utf8')); } catch {}
    killPids(pids);
    try { fs.rmSync(path.join(engineDir(), name), { force: true }); } catch {}
  }
}
function killPids(pids) {
  for (const pid of [].concat(pids).filter((p) => Number.isInteger(p) && p > 0 && p !== process.pid)) {
    try {
      if (process.platform === 'win32') {
        const out = String(spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).stdout || '');
        if (/^"llama-server.exe"/im.test(out)) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        const cmd = String(spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).stdout || '');
        if (/llama-server/.test(cmd)) process.kill(pid, 'SIGTERM');
      }
    } catch {}
  }
}
function stopModel(id) { const k = kids.get(id); if (k) { kill(k); kids.delete(id); return true; } return false; }
function stopAll() { for (const k of [...kids.values()]) kill(k); kids.clear(); }

// Resident memory of one process, in MB (for the memory governor).
const rssOf = (pid) => new Promise((ok) => {
  if (process.platform === 'win32') execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 5000, windowsHide: true }, (e, out) => { const m = !e && String(out).match(/"([\d,. ]+) K"/); ok(m ? Math.round(+m[1].replace(/[^\d]/g, '') / 1024) : 0); });
  else execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 5000 }, (e, out) => ok(e ? 0 : Math.round((+String(out).trim() || 0) / 1024)));
});

// ---- the front: one OpenAI compatible address for all models ----
let front = null;
const readBody = (req, max = 16 << 20) => new Promise((ok, fail) => {
  const parts = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n > max) { fail(new Error('too large')); req.destroy(); } else parts.push(d); });
  req.on('end', () => ok(Buffer.concat(parts))); req.on('error', fail);
});
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const resolveId = (name) => { const n = String(name || '').replace(/:latest$/, ''); return installedModels().find((id) => id === n) || null; };

async function handle(req, res, port) {
  // Only CodeArch itself: no browser (it sends Origin), no other host name (DNS rebinding).
  const host = String(req.headers.host || '');
  if (req.headers.origin || !(host === `127.0.0.1:${port}` || host === `localhost:${port}`)) return send(res, 403, { error: 'forbidden' });
  const p = req.url.split('?')[0];
  if (req.method === 'GET' && (p === '/health' || p === '/')) return send(res, 200, { ok: true, engine: 'llama.cpp', build: BUILD });
  if (req.method === 'GET' && p === '/v1/models') return send(res, 200, { object: 'list', data: installedModels().map((id) => ({ id, object: 'model', owned_by: 'codearch' })) });
  if (req.method !== 'POST' || !['/v1/chat/completions', '/v1/embeddings', '/v1/completions'].includes(p)) return send(res, 404, { error: 'not found' });
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'bad request' }); }
  const id = resolveId(body.model);
  if (!id) return send(res, 404, { error: `model ${body.model} is not installed in the built-in engine` });
  if (p === '/v1/embeddings') {
    if (!MODELS[id].embed) return send(res, 400, { error: `${id} is not an embedding model` });
    const cut = (t) => (typeof t === 'string' && t.length > EMBED_CHARS ? t.slice(0, EMBED_CHARS) : t);
    body.input = Array.isArray(body.input) ? body.input.map(cut) : cut(body.input);
  }
  let k;
  try { k = await startModel(id); } catch (e) { return send(res, 503, { error: e.message }); }
  if (p === '/v1/embeddings') { try { body.input = Array.isArray(body.input) ? await Promise.all(body.input.map((t) => fitEmbed(k, t))) : await fitEmbed(k, body.input); } catch {} }
  k.busy = (k.busy || 0) + 1; touch(k);
  const data = Buffer.from(JSON.stringify(body));
  const up = http.request({ host: '127.0.0.1', port: k.port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Authorization: `Bearer ${k.key}` } }, (r) => {
    res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/json', ...(r.headers['cache-control'] ? { 'Cache-Control': r.headers['cache-control'] } : {}) });
    r.pipe(res);
    r.on('end', () => { k.busy--; touch(k); });
    r.on('error', () => { k.busy--; res.destroy(); });
  });
  up.on('error', (e) => { k.busy--; if (!res.headersSent) send(res, 502, { error: e.message }); else res.destroy(); });
  res.on('close', () => { if (!res.writableFinished) up.destroy(); }); // the caller gave up: stop the generation
  up.end(data);
}
// A text longer than the embedding window keeps its first EMBED_CTX - 16 tokens, counted by the model itself.
async function fitEmbed(k, t) {
  if (typeof t !== 'string' || t.length < EMBED_CTX) return t; // fewer characters than tokens of room: always fits
  const call = async (p, b) => (await impl.fetch(`http://127.0.0.1:${k.port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k.key}` }, body: JSON.stringify(b), signal: AbortSignal.timeout(10000) })).json();
  const { tokens } = await call('/tokenize', { content: t });
  if (!Array.isArray(tokens) || tokens.length <= EMBED_CTX - 16) return t;
  return (await call('/detokenize', { tokens: tokens.slice(0, EMBED_CTX - 16) })).content ?? t.slice(0, EMBED_CTX);
}
async function start() {
  if (front) return front.url;
  if (!usable()) throw new Error('the built-in engine is not installed');
  // another CodeArch on this machine already runs the engine: use it, so each model loads once
  const other = !impl.bin() && require('./share').read('engine');
  if (other?.url) {
    try { const r = await impl.fetch(other.url + '/health', { signal: AbortSignal.timeout(1500) }); if (r.ok && (await r.json()).engine === 'llama.cpp') return other.url; } catch {}
  }
  const port = await freePort(11460);
  const srv = http.createServer((req, res) => handle(req, res, port).catch((e) => { try { send(res, 500, { error: e.message }); } catch {} }));
  await new Promise((ok, fail) => { srv.once('error', fail); srv.listen(port, '127.0.0.1', ok); });
  srv.unref?.();
  front = { srv, port, url: `http://127.0.0.1:${port}` };
  if (!impl.bin()) require('./share').write('engine', { url: front.url });
  return front.url;
}
function stop() { stopAll(); if (front) { try { front.srv.close(); } catch {} given.delete(front.port); front = null; require('./share').clear('engine'); } }
process.on('exit', () => { stopAll(); if (front) require('./share').clear('engine'); }); // never leave a model server behind

// ---- the memory governor's view (same shape as src/memory.js ollamaModels) ----
const adapter = {
  async models() {
    const out = [];
    for (const k of kids.values()) {
      if (!k.ready || k.exited) continue;
      const rss = await rssOf(k.child.pid), sizeMB = Math.round(MODELS[k.id].size / 2 ** 20);
      out.push({ name: k.id, ramMB: rss, vramMB: k.device === 'GPU' ? sizeMB : 0, sizeMB, ctx: MODELS[k.id].embed ? EMBED_CTX : CTX, rss: true });
    }
    return out;
  },
  async unload(_url, model) { return stopModel(String(model).replace(/:latest$/, '')); },
  async use(_url, model) { const id = resolveId(model); if (id) await startModel(id); return true; },
  device(model) { const k = kids.get(String(model).replace(/:latest$/, '')); return k?.ready ? k.device : null; },
};
const reset = () => { stop(); devicesCache = null; };

module.exports = { BUILD, MODELS, SERVER, CTX, status, usable, supported, mode, installedModels, serverBin, install, installServer, installModel, remove, removeModel, start, stop, stopAll, startModel, stopModel, devices, pickDevice, argsFor, adapter, download, sha256File, impl, reset };
