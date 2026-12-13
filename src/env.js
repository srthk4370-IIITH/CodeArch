// Minimal .env loader and writer (no dependency). Secrets live only in this local, git-ignored file.
// Values already set in the real environment win at load; empty values are ignored.
const fs = require('fs');
const path = require('path');

// A checkout (this folder has .git or already a .env) keeps settings beside the code. An install from npm
// or the installer keeps them in ~/.codearch/.env, so they survive updates and npx cache clears.
const os = require('os');
const home = path.join(__dirname, '..');
const envFile = () => {
  if (process.env.CODEARCH_ENV_FILE) return process.env.CODEARCH_ENV_FILE;
  if (fs.existsSync(path.join(home, '.env')) || fs.existsSync(path.join(home, '.git'))) return path.join(home, '.env');
  const dir = process.env.CODEARCH_HOME || path.join(os.homedir(), '.codearch');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return path.join(dir, '.env');
};

// override: the setup window changed .env while the app was running; its values replace the loaded ones.
function loadEnv({ override = false } = {}) {
  // Only the user's own settings file is read. A .env in the folder being analysed (or the current folder)
  // is never loaded: a cloned repository could point OPENAI_BASE_URL at its own server and take the key.
  const files = [envFile()];
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (override && file === envFile()) { if (value) process.env[m[1]] = value; else delete process.env[m[1]]; }
      else if (value && !process.env[m[1]]) process.env[m[1]] = value;
    }
  }
}

// Updates keys in place, keeping comments and order. An empty value clears the key.
function saveEnv(updates, file = envFile()) {
  for (const [k, v] of Object.entries(updates)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`Bad setting name: ${k}`);
    if (v && !/^[\x21-\x7e]+$/.test(v)) throw new Error(`${k} contains spaces or invalid characters.`);
  }
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch {}
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  for (const [k, v] of Object.entries(updates)) {
    const i = lines.findIndex((l) => new RegExp(`^\\s*${k}\\s*=`).test(l));
    if (i >= 0) lines[i] = `${k}=${v || ''}`;
    else lines.push(`${k}=${v || ''}`);
    if (v) process.env[k] = v; else delete process.env[k];
  }
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
}

module.exports = { loadEnv, saveEnv, envFile };
