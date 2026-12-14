// What this computer can run: RAM, GPU, and the local model that fits it.
const os = require('os');

// { ramGB, freeMB, gpu: { name, vramMB, shared } | null }
async function survey() {
  const mem = require('./memory');
  const out = { ramGB: Math.round(os.totalmem() / 2 ** 30), freeMB: mem.availableMB(), gpu: null };
  try {
    const g = await require('./gpu').status({ needMB: 0 });
    if (g) out.gpu = { name: g.name, vramMB: g.total, util: g.util, usedMB: g.used };
  } catch {}
  // Apple silicon shares its memory with the GPU: about 60 percent of it is usable as model memory.
  if (!out.gpu && process.platform === 'darwin' && process.arch === 'arm64') out.gpu = { name: 'Apple silicon', vramMB: Math.round(os.totalmem() / 2 ** 20 * 0.6), shared: true };
  return out;
}
const shortGpu = (n) => String(n || '').replace(/NVIDIA|GeForce|Laptop GPU|Max-Q|\bGPU\b/gi, '').replace(/\s+/g, ' ').trim() || 'GPU';
const gb = (mb) => { const v = mb / 1024; return Number.isInteger(Math.round(v * 10) / 10) ? String(Math.round(v)) : v.toFixed(1); };

// 0.6b below 8 GB RAM without a GPU, 4b with 8 GB or more of GPU memory, else 1.7b.
function recommend(s) {
  const vram = s.gpu?.vramMB || 0;
  let model = 'qwen3:1.7b';
  if (vram >= 8000) model = 'qwen3:4b';
  else if (!vram && s.ramGB < 8) model = 'qwen3:0.6b';
  const need = { 'qwen3:0.6b': 1000, 'qwen3:1.7b': 2200, 'qwen3:4b': 4200 }[model];
  const device = vram >= need ? 'GPU' : 'CPU';
  const gpuText = s.gpu ? `, ${shortGpu(s.gpu.name)}${s.gpu.shared ? '' : ' ' + gb(vram) + ' GB'}` : ', no GPU';
  return { model, device, text: `${s.ramGB} GB RAM${gpuText}: recommended ${model} on ${device}` };
}
module.exports = { survey, recommend, shortGpu };
