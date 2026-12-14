// First run helpers: install the two small local models through Ollama's own API, streaming progress.
// Only the models listed here can be pulled; the page asks the user first.
const MODELS = { 'qwen3:0.6b': 'Small and quick on a CPU (about 0.5 GB)', 'qwen3:4b': 'Stronger, for GPUs with 8 GB or more (about 2.5 GB)', 'qwen3:1.7b': 'Reads and explains functions (about 1.4 GB)', 'nomic-embed-text': 'Search by meaning (about 270 MB)' };

// Calls on(event, data) with { model, status, pct, done, total }; resolves to { ok, failed: [...] }.
async function pull(baseUrl, models, on, signal) {
  const failed = [];
  for (const model of models) {
    if (!MODELS[model]) { failed.push({ model, error: 'Not an offered model.' }); continue; }
    try {
      const r = await fetch(baseUrl.replace(/\/$/, '') + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal });
      if (!r.ok || !r.body) throw new Error(`The local server answered ${r.status}.`);
      const dec = new TextDecoder(); let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let j; try { j = JSON.parse(line); } catch { continue; }
          if (j.error) throw new Error(j.error);
          on('progress', { model, status: j.status || '', done: j.completed || 0, total: j.total || 0, pct: j.total ? Math.min(100, Math.round((100 * (j.completed || 0)) / j.total)) : null });
        }
      }
      on('model', { model, ok: true });
    } catch (e) { failed.push({ model, error: String(e.message || e) }); on('model', { model, ok: false, error: String(e.message || e) }); }
  }
  return { ok: !failed.length, failed };
}
module.exports = { pull, MODELS };
