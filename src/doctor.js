// Health checks shared by the first-run screen, Settings > Diagnostics and `codearch doctor`.
// Each row: { id, label, status: 'ok' | 'warn' | 'bad', detail, fix, action }. action is a button the page can offer.
const fs = require('fs');
const os = require('os');
const path = require('path');
const local = require('./local');
const providers = require('./providers');

const row = (id, label, status, detail, fix = '', action = '') => ({ id, label, status, detail, fix, action });
const norm = (m) => String(m).replace(/:latest$/, '');
const GB = 2 ** 30;

function modelsDir() { return process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models'); }
function freeDiskBytes(dir) {
  let d = path.resolve(dir);
  for (let i = 0; i < 12 && !fs.existsSync(d); i++) d = path.dirname(d);
  try { const s = fs.statfsSync(d); return s.bavail * s.bsize; } catch { return null; }
}
function cacheWritable() {
  try {
    const d = require('./repo').cacheRoot(); fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, `.doctor-${process.pid}`); fs.writeFileSync(f, 'ok'); fs.rmSync(f, { force: true });
    return { ok: true, dir: d };
  } catch (e) { return { ok: false, error: e.code || e.message }; }
}

async function run({ cloud = true, appPort = 0 } = {}) {
  const c = local.config();
  const rows = [];
  const versions = { node: process.versions.node, codearch: require('../package.json').version, ollama: null };
  const hw = require('./hardware');
  const [survey, ol] = await Promise.all([hw.survey(), (async () => {
    if (c.off) return { off: true };
    try {
      const v = await (await fetch(c.url + '/api/version', { signal: AbortSignal.timeout(2500) })).json();
      let ids = []; try { ids = ((await (await fetch(c.url + '/api/tags', { signal: AbortSignal.timeout(2500) })).json()).models || []).map((m) => m.name); } catch {}
      return { up: true, version: v.version, ids };
    } catch { return { up: false }; }
  })()]);
  const rec = hw.recommend(survey);
  versions.ollama = ol.version || null;
  const keyProv = ['anthropic', 'openai'].find((p) => providers.keyPresent(p));
  const hasCloud = !!keyProv && !providers.localOnly();
  const binary = require('./ollama').findBinary();
  const E = require('./engine'), eng = E.status(), useEngine = !ol.off && !ol.up && eng.ready && E.mode() !== 'off';

  // Ollama reachable
  if (ol.off) rows.push(row('ollama', 'Ollama reachable', 'warn', 'Local model is switched off in Settings.', hasCloud ? '' : 'Turn the local model on in Settings, or add a cloud key.'));
  else if (ol.up) rows.push(row('ollama', 'Ollama reachable', 'ok', `Version ${ol.version} at ${c.url}`));
  else if (useEngine) rows.push(row('ollama', 'Local engine', 'ok', `Ollama is not running, so CodeArch uses its built-in engine (llama.cpp ${E.BUILD}).`));
  else if (!binary && /127.0.0.1|localhost/.test(c.url) && eng.supported) rows.push(row('ollama', 'Local engine', hasCloud ? 'warn' : 'bad', 'No local engine: Ollama is not installed.', 'Set up the built-in engine (no install needed), or install Ollama.', 'install-engine'));
  else if (!binary && /127\.0\.0\.1|localhost/.test(c.url)) rows.push(row('ollama', 'Ollama reachable', hasCloud ? 'warn' : 'bad', 'Ollama is not installed.', 'Install Ollama from ollama.com.', 'install-ollama'));
  else rows.push(row('ollama', 'Ollama reachable', hasCloud ? 'warn' : 'bad', `Nothing answers at ${c.url}.`, 'Start Ollama, then check again.', 'recheck'));

  // model installed
  const ids = ol.ids || [], isEmbed = (id) => /embed|bge|minilm|e5-|gte-/i.test(id);
  const chat = ids.filter((id) => !isEmbed(id));
  if (ol.up) {
    const have = chat.find((id) => norm(id) === rec.model);
    const any = local.pickModel(chat);
    if (have) rows.push(row('model', 'Model installed', 'ok', have));
    else if (any) rows.push(row('model', 'Model installed', 'ok', `${any} (recommended for this computer: ${rec.model})`, '', ''));
    else rows.push(row('model', 'Model installed', 'bad', 'No model installed.', `Install ${rec.model}.`, 'pull-model'));
    const emb = ids.find((id) => /^nomic-embed-text(:|$)/.test(id)) || ids.find(isEmbed);
    rows.push(emb ? row('embed', 'Embedding model', 'ok', emb) : row('embed', 'Embedding model', 'warn', 'Not installed. Search by meaning is off.', 'Install nomic-embed-text (270 MB).', 'pull-embed'));
  } else if (useEngine) {
    const inst = eng.models, chatE = inst.filter((m) => !E.MODELS[m].embed), haveE = chatE.find((m) => m === rec.model);
    rows.push(haveE || chatE.length ? row('model', 'Model installed', 'ok', haveE || `${local.pickModel(chatE)} (recommended for this computer: ${rec.model})`) : row('model', 'Model installed', 'bad', 'No model installed.', `Install ${rec.model}.`, 'pull-model'));
    rows.push(inst.includes('nomic-embed-text') ? row('embed', 'Embedding model', 'ok', 'nomic-embed-text') : row('embed', 'Embedding model', 'warn', 'Not installed. Search by meaning is off.', 'Install nomic-embed-text (146 MB).', 'pull-embed'));
  } else {
    rows.push(row('model', 'Model installed', 'warn', 'Unknown until Ollama is reachable.'));
    rows.push(row('embed', 'Embedding model', 'warn', 'Unknown until Ollama is reachable.'));
  }

  // cloud key
  const hasLocal = (ol.up && chat.length) || (useEngine && eng.ready);
  if (!keyProv) rows.push(row('cloud', 'Cloud key', hasLocal ? 'ok' : 'warn', 'No key set (optional).', hasLocal ? '' : 'Add a key in Settings, or install a local model.'));
  else if (providers.localOnly()) rows.push(row('cloud', 'Cloud key', 'ok', `${providers.PROVIDERS[keyProv].name} key saved, cloud is switched off (local only).`));
  else if (!cloud) rows.push(row('cloud', 'Cloud key', 'ok', `${providers.PROVIDERS[keyProv].name} key saved (not tested).`));
  else {
    const r = await providers.verify(keyProv);
    rows.push(r.ok ? row('cloud', 'Cloud key', 'ok', `${providers.PROVIDERS[keyProv].name} key works, ${r.models.length} models.`) : row('cloud', 'Cloud key', 'bad', r.error || 'The provider rejected the key.', 'Paste a new key in Settings.', 'open-settings'));
  }

  // GPU placement
  let placed = null;
  if (ol.up) { try { const ps = await (await fetch(c.url + '/api/ps', { signal: AbortSignal.timeout(2000) })).json(); const m = (ps.models || [])[0]; if (m?.size) { const sh = (m.size_vram || 0) / m.size; placed = { name: m.name, where: sh > 0.95 ? 'GPU' : sh > 0.05 ? 'GPU and CPU' : 'CPU' }; } } catch {} }
  if (placed) rows.push(row('gpu', 'GPU placement', placed.where === 'CPU' && survey.gpu ? 'warn' : 'ok', `${placed.name} runs on ${placed.where}.`, placed.where === 'CPU' && survey.gpu ? 'Close other GPU programs, or choose a smaller model.' : ''));
  else if (survey.gpu) rows.push(row('gpu', 'GPU placement', 'ok', `${hw.shortGpu(survey.gpu.name)}${survey.gpu.shared ? '' : ' ' + Math.round(survey.gpu.vramMB / 1024) + ' GB'} found. ${rec.model} would run on ${rec.device}.`));
  else rows.push(row('gpu', 'GPU placement', 'warn', 'No GPU found. Models run on the CPU, slower.', 'Fine for small models. qwen3:0.6b is quickest on a CPU.'));

  // free memory
  const free = survey.freeMB;
  rows.push(row('memory', 'Free memory', free < 800 ? 'bad' : free < 1800 ? 'warn' : 'ok', `${(free / 1024).toFixed(1)} GB free of ${survey.ramGB} GB.`, free < 1800 ? 'Close some programs. The background read waits until memory is free.' : ''));

  // disk
  const fb = freeDiskBytes(modelsDir());
  rows.push(fb == null ? row('disk', 'Disk space for models', 'warn', 'Could not measure.') : row('disk', 'Disk space for models', fb < 2 * GB ? 'bad' : fb < 6 * GB ? 'warn' : 'ok', `${(fb / GB).toFixed(1)} GB free where models are stored.`, fb < 6 * GB ? 'Free some disk space. The models need about 2 GB.' : ''));

  // cache
  const cw = cacheWritable();
  rows.push(cw.ok ? row('cache', 'Repo cache writable', 'ok', cw.dir) : row('cache', 'Repo cache writable', 'bad', `Cannot write (${cw.error}).`, 'Check the permissions of the CodeArch folder, or set CODEARCH_HOME.'));

  if (appPort) {
    const up = await fetch(`http://127.0.0.1:${appPort}/api/status`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).then((j) => 'phase' in j).catch(() => false);
    rows.push(row('app', 'CodeArch app', 'ok', up ? `Running at http://127.0.0.1:${appPort}` : 'Not running right now. Start it with: codearch'));
  }
  return { versions, hardware: { ...survey, recommended: rec }, rows, ok: !rows.some((r) => r.status === 'bad'), install: require('./ollamainstall').plan(), local: ol.up ? 'ollama' : useEngine ? 'engine' : 'none', engine: { ...eng, recommended: rec.model } };
}
module.exports = { run };
