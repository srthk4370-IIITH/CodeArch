// Minimal .env loader (no dependency). Looks next to the project and in the current folder.
// Values already set in the real environment win; empty values are ignored.
const fs = require('fs');
const path = require('path');

function loadEnv() {
  for (const file of [path.join(__dirname, '..', '.env'), path.join(process.cwd(), '.env')]) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (value && !process.env[m[1]]) process.env[m[1]] = value;
    }
  }
}

module.exports = { loadEnv };
