// Compact store files: one file per kind of data, minified JSON, values deduplicated through a string
// table (an identical text is stored once and referenced by index), gzip when the file is big enough
// to benefit (<name>.json.gz, otherwise plain <name>.json). Loaded once (decompressed synchronously) and
// kept in memory; writes are debounced and atomic (temp file, then rename), never one per item.
//
//   { "v": 1, "s": ["text", ...], "d": { "<section>": { "<key>": <entry> } }, "u": { "<section>": { "<day>": ["key", ...] } } }
//   entry: <int> a string          [<int>|-1, ...] a list of strings (-1 is null)          { "j": <int> } any JSON value
//   u: the day (days since 1970) each key was last used, grouped by day, for garbage collection.
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');

const FORMAT = 1;
const GZIP_MIN = 16 * 1024;
const DEBOUNCE_MS = 3000;
const day = () => Math.floor(Date.now() / 864e5);
const short = (s, n = 12) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, n);

const registry = new Map(); // base path -> PackedStore (one per file per process)
const pending = new Set();
let exitHooked = false;
function hookExit() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const s of pending) { try { s.flush(); } catch {} } });
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.renameSync(tmp, file); }
  catch { try { fs.copyFileSync(tmp, file); } finally { try { fs.unlinkSync(tmp); } catch {} } } // a reader holds the file on Windows
}

class PackedStore {
  // base: full path without extension. Use PackedStore.open(base): one instance per file.
  constructor(base, { gzipMin = GZIP_MIN, debounceMs = DEBOUNCE_MS } = {}) {
    this.base = base; this.gzipMin = gzipMin; this.debounceMs = debounceMs;
    this.table = []; this.index = null; this.sec = new Map(); this.used = new Map();
    this.timer = null; this.dirty = false; this.bytes = 0; this.gz = false; this.loadMs = 0; this.ok = true;
    this.load();
  }
  static open(base, opts) {
    let s = registry.get(base);
    if (!s) { s = new PackedStore(base, opts); registry.set(base, s); }
    return s;
  }
  static forget(base) { const s = registry.get(base); if (s) { clearTimeout(s.timer); pending.delete(s); registry.delete(base); } }
  // Empties a store in place (what clearing does): users of the instance keep working and write fresh files.
  static wipe(base) {
    const s = registry.get(base);
    if (s) { clearTimeout(s.timer); s.timer = null; pending.delete(s); s.table = []; s.index = null; s.sec = new Map(); s.used = new Map(); s.dirty = false; s.answers = null; s.bytes = 0; }
    for (const x of ['.json', '.json.gz']) try { fs.unlinkSync(base + x); } catch {}
  }
  static flushAll() { for (const s of [...pending]) s.flush(); }

  load() {
    const t0 = process.hrtime.bigint();
    let d = null;
    try { const b = fs.readFileSync(`${this.base}.json.gz`); this.bytes = b.length; this.gz = true; d = JSON.parse(zlib.gunzipSync(b).toString('utf8')); }
    catch {
      this.gz = false;
      try { const t = fs.readFileSync(`${this.base}.json`, 'utf8'); this.bytes = Buffer.byteLength(t); d = JSON.parse(t); } catch { d = null; }
    }
    if (d && d.v === FORMAT && Array.isArray(d.s) && d.d && typeof d.d === 'object') {
      this.table = d.s;
      for (const [name, m] of Object.entries(d.d)) this.sec.set(name, new Map(Object.entries(m)));
      for (const [name, byDay] of Object.entries(d.u || {})) {
        const u = new Map();
        for (const [dd, keys] of Object.entries(byDay)) for (const k of keys) u.set(k, Number(dd));
        this.used.set(name, u);
      }
    }
    this.loadMs = Number(process.hrtime.bigint() - t0) / 1e6;
  }

  section(name) { let m = this.sec.get(name); if (!m) this.sec.set(name, m = new Map()); return m; }
  usage(name) { let m = this.used.get(name); if (!m) this.used.set(name, m = new Map()); return m; }
  str(s) {
    if (!this.index) { this.index = new Map(); this.table.forEach((x, i) => this.index.set(x, i)); }
    let i = this.index.get(s);
    if (i === undefined) { i = this.table.length; this.table.push(s); this.index.set(s, i); }
    return i;
  }
  encode(v) {
    if (typeof v === 'string') return this.str(v);
    if (Array.isArray(v) && v.every((x) => typeof x === 'string' || x == null)) return v.map((x) => (x == null ? -1 : this.str(x)));
    return { j: this.str(JSON.stringify(v)) };
  }
  decode(e) {
    if (typeof e === 'number') return this.table[e];
    if (Array.isArray(e)) return e.map((i) => (i < 0 ? null : this.table[i]));
    if (e && typeof e.j === 'number') { try { return JSON.parse(this.table[e.j]); } catch { return undefined; } }
    return undefined;
  }

  has(name, key) { return this.sec.get(name)?.has(key) || false; }
  get(name, key, touch = true) {
    const e = this.sec.get(name)?.get(key);
    if (e === undefined) return undefined;
    if (touch) this.touch(name, key);
    return this.decode(e);
  }
  // Marks a key as used today; schedules a write only when that changes something.
  touch(name, key) {
    const u = this.usage(name), d = day();
    if (u.get(key) !== d) { u.set(key, d); this.schedule(); }
  }
  set(name, key, value) {
    const m = this.section(name);
    const e = this.encode(value);
    m.set(key, e);
    this.usage(name).set(key, day());
    this.schedule();
  }
  del(name, key) { if (this.sec.get(name)?.delete(key)) { this.used.get(name)?.delete(key); this.schedule(); return true; } return false; }
  keys(name) { return [...(this.sec.get(name)?.keys() || [])]; }
  size(name) { return this.sec.get(name)?.size || 0; }
  lastUsed(name, key) { return this.used.get(name)?.get(key); }
  clearSection(name) { if (this.sec.delete(name)) { this.used.delete(name); this.schedule(); } }
  // Drops keys of a section not used for `days` days (never the ones in `keep`).
  expire(name, days, keep = null) {
    const m = this.sec.get(name); if (!m) return 0;
    const u = this.usage(name), cutoff = day() - days;
    let n = 0;
    for (const k of [...m.keys()]) { if (keep?.has(k)) continue; const d = u.get(k); if (d !== undefined && d < cutoff) { m.delete(k); u.delete(k); n++; } }
    if (n) this.schedule();
    return n;
  }

  schedule() {
    this.dirty = true;
    pending.add(this); hookExit();
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; try { this.flush(); } catch {} }, this.debounceMs);
    this.timer.unref?.();
  }
  // Rebuilds the string table from live entries (unused strings drop out), writes atomically.
  serialize() {
    const map = new Map(), table = [];
    const re = (i) => { if (i < 0) return -1; let n = map.get(i); if (n === undefined) { n = table.length; table.push(this.table[i]); map.set(i, n); } return n; };
    const d = {};
    for (const [name, m] of this.sec) {
      if (!m.size) continue;
      const o = d[name] = {};
      for (const [k, e] of m) { const ne = typeof e === 'number' ? re(e) : Array.isArray(e) ? e.map(re) : { j: re(e.j) }; o[k] = ne; m.set(k, ne); } // entries follow the new table
    }
    const u = {};
    for (const [name, m] of this.used) {
      const live = this.sec.get(name); if (!live?.size) continue;
      const byDay = {};
      for (const [k, dd] of m) if (live.has(k)) (byDay[dd] ||= []).push(k);
      if (Object.keys(byDay).length) u[name] = byDay;
    }
    this.table = table; this.index = null;
    return { v: FORMAT, s: table, d, u };
  }
  flush() {
    clearTimeout(this.timer); this.timer = null; pending.delete(this);
    if (!this.dirty) return false;
    this.dirty = false;
    const obj = this.serialize();
    if (!Object.keys(obj.d).length) { for (const x of ['.json', '.json.gz']) try { fs.unlinkSync(this.base + x); } catch {} this.bytes = 0; return true; }
    const text = JSON.stringify(obj);
    fs.mkdirSync(require('path').dirname(this.base), { recursive: true });
    if (text.length >= this.gzipMin) {
      const z = zlib.gzipSync(text, { level: 9 });
      writeAtomic(`${this.base}.json.gz`, z); try { fs.unlinkSync(`${this.base}.json`); } catch {}
      this.bytes = z.length; this.gz = true;
    } else {
      writeAtomic(`${this.base}.json`, text); try { fs.unlinkSync(`${this.base}.json.gz`); } catch {}
      this.bytes = Buffer.byteLength(text); this.gz = false;
    }
    return true;
  }
  // Re-reads the file from disk into a fresh instance (migration validation).
  static verify(base) { const s = new PackedStore(base); return s; }
  file() { return `${this.base}${this.gz ? '.json.gz' : '.json'}`; }
}

// int8 quantization with one scale per vector: 4x smaller than float32, ranking stays the same.
function quantize(v) {
  let max = 0;
  for (let i = 0; i < v.length; i++) { const a = Math.abs(v[i]); if (a > max) max = a; }
  const scale = max / 127 || 1, q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] / scale);
  return { q, scale };
}
function dequantize(q, scale) {
  const out = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) out[i] = q[i] * scale;
  return out;
}
// "<scale>:<base64 int8>" as one short string (JSON friendly).
const packVec = (v) => { const { q, scale } = quantize(v); return `${scale.toPrecision(6)}:${Buffer.from(q.buffer, q.byteOffset, q.byteLength).toString('base64')}`; };
function unpackVec(s) {
  const i = s.indexOf(':');
  if (i < 0) { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); } // old float32 format
  const b = Buffer.from(s.slice(i + 1), 'base64');
  return dequantize(new Int8Array(b.buffer, b.byteOffset, b.length), Number(s.slice(0, i)));
}

module.exports = { PackedStore, quantize, dequantize, packVec, unpackVec, short, day, writeAtomic };
