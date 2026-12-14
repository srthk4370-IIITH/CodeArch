// Install Ollama, only when the person clicked. Windows: download the official installer, check its signature,
// run it. macOS and Linux: the official command or link is shown by the page, nothing runs here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const URL_WIN = 'https://ollama.com/download/OllamaSetup.exe';
const impl = { fetch: (...a) => fetch(...a), execFile, spawn };

// What the page offers on this OS.
function plan(platform = process.platform) {
  if (platform === 'win32') return { auto: true, url: URL_WIN, label: 'Install Ollama', note: 'CodeArch will download the official Ollama installer from ollama.com and run it.' };
  if (platform === 'darwin') return { auto: false, link: 'https://ollama.com/download/mac', command: 'brew install ollama', note: 'Download Ollama for macOS from ollama.com, open it, then come back. With Homebrew, run the command.' };
  return { auto: false, link: 'https://ollama.com/download/linux', command: 'curl -fsSL https://ollama.com/install.sh | sh', note: 'Run the official install command in a terminal, then come back.' };
}

// Valid signature whose signer names Ollama (PowerShell Get-AuthenticodeSignature). The path goes in an environment variable, never into the script text.
function verifySignature(file) {
  const ps = "$s = Get-AuthenticodeSignature -LiteralPath $env:CA_FILE; [Console]::Out.Write($s.Status.ToString() + '|' + $s.SignerCertificate.Subject)";
  return new Promise((resolve) => impl.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, CA_FILE: file }, windowsHide: true, timeout: 60000, encoding: 'utf8' }, (err, out) => {
    const [status, subject = ''] = String(out || '').split('|');
    resolve({ ok: !err && status.trim() === 'Valid' && /ollama/i.test(subject), status: status.trim(), subject: subject.trim() });
  }));
}
const runInstaller = (file, args) => new Promise((resolve) => {
  const c = impl.spawn(file, args, { stdio: 'ignore', windowsHide: false });
  c.on('error', (e) => resolve({ code: -1, error: e.message }));
  c.on('close', (code) => resolve({ code }));
});

let busy = false;
// on(event, data): 'progress' { phase, pct }. Resolves { ok, error }.
async function installWindows(on = () => {}, signal) {
  if (process.platform !== 'win32' && !impl.force) return { ok: false, error: 'This installer is for Windows.' };
  if (busy) return { ok: false, error: 'An install is already running.' };
  busy = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearch-ollama-'));
  const file = path.join(dir, 'OllamaSetup.exe');
  try {
    on('progress', { phase: 'download', pct: 0 });
    const r = await impl.fetch(URL_WIN, { signal, redirect: 'follow' });
    if (!r.ok || !r.body) return { ok: false, error: `ollama.com answered ${r.status}.` };
    const total = Number(r.headers.get('content-length')) || 0;
    let got = 0, last = -1;
    const out = fs.createWriteStream(file);
    for await (const chunk of r.body) {
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      got += chunk.length;
      const pct = total ? Math.min(99, Math.round(100 * got / total)) : null;
      if (pct !== last) { last = pct; on('progress', { phase: 'download', pct }); }
    }
    await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));
    if (got < 1024 * 1024) return { ok: false, error: 'The download was incomplete.' };
    on('progress', { phase: 'verify', pct: null });
    const sig = await verifySignature(file);
    if (!sig.ok) return { ok: false, error: `The installer is not signed by Ollama (${sig.status || 'unknown'}), so it was not run.` };
    on('progress', { phase: 'install', pct: null });
    let run = await runInstaller(file, ['/SILENT']);
    if (run.code !== 0) { on('progress', { phase: 'install-window', pct: null }); run = await runInstaller(file, []); } // no silent mode here: the normal installer window
    if (run.code !== 0) return { ok: false, error: run.error || `The installer stopped (code ${run.code}).` };
    on('progress', { phase: 'detect', pct: null });
    const ol = require('./ollama');
    for (let i = 0; i < 30; i++) { if (ol.findBinary() || await ol.up(require('./local').config().url)) return { ok: true }; await new Promise((ok) => setTimeout(ok, 2000)); }
    return { ok: false, error: 'Installed, but Ollama was not found yet. Open it from the Start menu, then check again.' };
  } catch (e) { return { ok: false, error: signal?.aborted ? 'Cancelled.' : String(e.message || e) }; }
  finally { busy = false; try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}
module.exports = { plan, installWindows, verifySignature, impl, URL_WIN };
