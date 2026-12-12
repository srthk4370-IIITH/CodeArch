// Is the GPU busy with another program? NVIDIA only (nvidia-smi); elsewhere the answer is "unknown"
// and nothing changes. Memory and load held by Ollama itself are not counted against the GPU.
const { execFile } = require('child_process');

let cache = null;
function read() {
  if (cache && Date.now() - cache.at < 10000) return Promise.resolve(cache.v);
  return new Promise((resolve) => execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
    { timeout: 8000, windowsHide: true }, (err, out) => {
      let v = null;
      if (!err) {
        const [name, util, used, total] = String(out).trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
        if (+total) v = { name, util: +util || 0, used: +used || 0, total: +total };
      }
      cache = { at: Date.now(), v };
      resolve(v);
    }));
}

// ownMB: GPU memory Ollama itself holds (from /api/ps). needMB: what the model needs to fit.
// Busy when other programs leave too little memory, or keep the GPU loaded while holding a lot of it.
async function status({ ownMB = 0, needMB = 1600 } = {}) {
  const g = await read();
  if (!g) return null;
  const others = Math.max(0, g.used - ownMB);
  const free = g.total - others;
  const busy = free < needMB || (g.util >= 80 && others > 1536);
  return { ...g, others, free, busy, text: `${g.name}: ${g.util}% in use, ${(others / 1024).toFixed(1)} of ${(g.total / 1024).toFixed(1)} GB held by other programs` };
}

// GPU memory the local server holds right now, in MB.
async function ollamaMB(url) {
  try {
    const ps = await (await fetch(`${url}/api/ps`, { signal: AbortSignal.timeout(2000) })).json();
    return (ps.models || []).reduce((n, m) => n + (m.size_vram || 0), 0) / 2 ** 20;
  } catch { return 0; }
}

// What to do when the GPU is busy: ask (default), cpu, skip, or gpu (use it anyway).
const policy = () => (['ask', 'skip', 'gpu'].includes(process.env.CODEARCH_GPU_BUSY) ? process.env.CODEARCH_GPU_BUSY : 'cpu');

module.exports = { status, ollamaMB, policy, reset: () => { cache = null; } };
