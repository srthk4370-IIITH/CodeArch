// Per-file analysis cache: classification, parse result and test imports, keyed by path, size and
// modification time. After one change, only that file is read and parsed again. The whole cache is
// dropped when the analyzer itself changes.
const fs = require('fs');
const { analyzerVersion } = require('./fingerprint');

class FileCache {
  constructor(file) {
    this.file = file;
    this.version = analyzerVersion();
    this.entries = {};
    this.dirty = false;
    if (!file) return;
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d.version === this.version) this.entries = d.entries || {};
    } catch {}
  }
  static key(st) { return `${st.size}:${Math.floor(st.mtimeMs)}`; }
  get(rel, st) { const e = this.entries[rel]; return e && e.key === FileCache.key(st) ? e : null; }
  set(rel, st, data) {
    const key = FileCache.key(st);
    const e = this.entries[rel];
    this.entries[rel] = e && e.key === key ? { ...e, ...data } : { key, ...data };
    this.dirty = true;
  }
  // Drop files that no longer exist, then write.
  save(keep) {
    if (!this.file || !this.dirty) return;
    if (keep) for (const rel of Object.keys(this.entries)) if (!keep.has(rel)) delete this.entries[rel];
    try { fs.writeFileSync(this.file, JSON.stringify({ version: this.version, entries: this.entries })); } catch {}
  }
}

module.exports = { FileCache };
