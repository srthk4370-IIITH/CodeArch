// Compact store files: one file per kind of data, minified JSON, values deduplicated through a string
// table (an identical text is stored once and referenced by index), gzip when the file is big enough
// to benefit (<name>.json.gz, otherwise plain <name>.json). Loaded once (decompressed synchronously) and
// kept in memory; writes are debounced and atomic (temp file, then rename), never one per item.
//
//   { "v": 1, "s": ["text", ...], "d": { "<section>": { "<key>": <entry> } }, "u": { "<section>": { "<day>": ["key", ...] } } }
//   entry: <int> a string          [<int>|-1, ...] a list of strings (-1 is null)          { "j": <int> } any JSON value
//   u: the day (days since 1970) each key was last used, grouped by day, for garbage collection.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const FORMAT = 1;
const GZIP_MIN = 16 * 1024;
const DEBOUNCE_MS = 3000;
const LOCK_STALE_MS = 15000;
const MIGRATE = {}; // { <older version>: (data) => data of the next version }
const day = () => Math.floor(Date.now() / 864e5);
const short = (s, n = 12) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, n);
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} };

const registry = new Map(); // base path -> PackedStore (one per file per process)
const pending = new Set();
const noticeList = []; // things the user should hear about: { kind, file, bad?, at }
let exitHooked = false;
let beforeWrite = null; // (dir) => void, called before a store file is first written into a folder (lazy folder creation)
function hookExit() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const s of pending) { try { s.flush(true); } catch {} } });
}

// Temp file, then rename. On Windows an antivirus scan or a reader can hold the file for a moment: the rename is retried
// with a short backoff before falling back to a copy. Throws when nothing worked (the caller keeps the data and retries).
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, data);
  let err = null;
  for (let i = 0; i < 5; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      err = e;
      if (!['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(e.code)) break;
      sleepSync(10 * 2 ** i);
    }
  }
  try { fs.copyFileSync(tmp, file); err = null; } catch (e) { err = e; }
  try { fs.unlinkSync(tmp); } catch {}
  if (err) throw err;
}

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// <base>.lock holds { pid, at }. Held only while one file is written. A lock whose process is gone, or older than 15 s, is stale.
function acquire(lock, waitMs = 1500) {
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') return e.code === 'ENOENT' ? false : true; // no folder or unwritable: the write itself will say so
      let held = null; try { held = JSON.parse(fs.readFileSync(lock, 'utf8')); } catch {}
      if (!held || !pidAlive(held.pid) || Date.now() - held.at > LOCK_STALE_MS) { try { fs.unlinkSync(lock); } catch {} continue; }
      if (Date.now() - t0 > waitMs) return false;
      sleepSync(25);
    }
  }
}
const release = (lock) => { try { fs.unlinkSync(lock); } catch {} };

const statStamp = (f) => { try { const st = fs.statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return null; } };

class PackedStore {
  // base: full path without extension. Use PackedStore.open(base): one instance per file.
  constructor(base, { gzipMin = GZIP_MIN, debounceMs = DEBOUNCE_MS } = {}) {
    this.base = base; this.gzipMin = gzipMin; this.debounceMs = debounceMs;
    this.table = []; this.index = null; this.sec = new Map(); this.used = new Map();
    this.timer = null; this.dirty = false; this.bytes = 0; this.gz = false; this.loadMs = 0; this.ok = true;
    this.readOnly = false; this.notice = null; this.removed = new Set(); this.stamp = null; this.failures = 0; this.lastError = null;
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
    if (s) { clearTimeout(s.timer); s.timer = null; pending.delete(s); s.table = []; s.index = null; s.sec = new Map(); s.used = new Map(); s.dirty = false; s.answers = null; s.bytes = 0; s.removed = new Set(); s.stamp = null; s.failures = 0; if (s.readOnly && s.notice?.kind !== 'newer') { s.readOnly = false; s.notice = null; } }
    for (const x of ['.json', '.json.gz']) try { fs.unlinkSync(base + x); } catch {}
  }
  static flushAll() { for (const s of [...pending]) { try { s.flush(); } catch {} } }
  static notices() { return noticeList.slice(); }
  static clearNotices() { noticeList.length = 0; }
  // fn(dir): runs before a file is first written into dir (the repo store creates its folder, manifest and README there).
  static onBeforeWrite(fn) { beforeWrite = fn; }

  // Reads one candidate file. -> { data, stamp } | null (missing) | { bad: true } (unreadable text) | { locked: true }
  readFile(file, gz) {
    let raw;
    try { raw = fs.readFileSync(file); } catch (e) { return e.code === 'ENOENT' ? null : { locked: true, error: e }; }
    try {
      const text = gz ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
      return { data: JSON.parse(text), stamp: statStamp(file), size: raw.length };
    } catch { return { bad: true }; }
  }
  moveAside(file, why) {
    const bad = `${file}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try { fs.renameSync(file, bad); } catch { try { fs.copyFileSync(file, bad); fs.unlinkSync(file); } catch { return null; } }
    noticeList.push({ kind: 'corrupt', file, bad, why, at: new Date().toISOString() });
    return bad;
  }
  load() {
    const t0 = process.hrtime.bigint();
    let best = null;
    for (const [file, gz] of [[`${this.base}.json.gz`, true], [`${this.base}.json`, false]]) {
      const r = this.readFile(file, gz);
      if (!r) continue;
      if (r.locked) { this.readOnly = true; this.notice = { kind: 'unreadable', file, error: String(r.error?.message || r.error) }; noticeList.push({ ...this.notice, at: new Date().toISOString() }); continue; }
      let d = r.bad ? null : r.data;
      // an older version is migrated step by step; a newer one is left alone (read only)
      while (d && Number.isInteger(d.v) && d.v < FORMAT && MIGRATE[d.v]) { try { d = MIGRATE[d.v](d); } catch { d = null; } }
      const ok = d && d.v === FORMAT && Array.isArray(d.s) && d.d && typeof d.d === 'object';
      if (ok) { if (!best || Number(r.stamp?.split(':')[0]) > Number(best.stamp?.split(':')[0])) best = { ...r, data: d, gz }; continue; }
      if (d && Number.isInteger(d.v) && d.v > FORMAT) { this.readOnly = true; this.notice = { kind: 'newer', file, version: d.v }; noticeList.push({ ...this.notice, at: new Date().toISOString() }); continue; }
      const bad = this.moveAside(file, r.bad ? 'unreadable' : 'unknown format');
      if (!bad) { this.readOnly = true; this.notice = { kind: 'corrupt', file }; } else this.notice = { kind: 'corrupt', file, bad };
    }
    if (best) {
      const d = best.data;
      this.gz = best.gz; this.bytes = best.size; this.stamp = best.stamp;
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
    this.removed.delete(`${name}\0${key}`);
    this.schedule();
  }
  del(name, key) { if (this.sec.get(name)?.delete(key)) { this.used.get(name)?.delete(key); this.removed.add(`${name}\0${key}`); this.schedule(); return true; } return false; }
  keys(name) { return [...(this.sec.get(name)?.keys() || [])]; }
  size(name) { return this.sec.get(name)?.size || 0; }
  lastUsed(name, key) { return this.used.get(name)?.get(key); }
  clearSection(name) { if (this.sec.delete(name)) { this.used.delete(name); this.removed.add(`${name}\0*`); this.schedule(); } }
  // Drops keys of a section not used for `days` days (never the ones in `keep`).
  expire(name, days, keep = null) {
    const m = this.sec.get(name); if (!m) return 0;
    const u = this.usage(name), cutoff = day() - days;
    let n = 0;
    for (const k of [...m.keys()]) { if (keep?.has(k)) continue; const d = u.get(k); if (d !== undefined && d < cutoff) { m.delete(k); u.delete(k); this.removed.add(`${name}\0${k}`); n++; } }
    if (n) this.schedule();
    return n;
  }

  schedule(delay = this.debounceMs) {
    if (this.readOnly) return; // never overwrite what could not be read or what a newer version wrote
    this.dirty = true;
    pending.add(this); hookExit();
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try { this.flush(); } catch { /* flush schedules its own retry */ }
    }, delay);
    this.timer.unref?.();
  }
  // Rebuilds the string table from live entries (unused strings drop out).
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
  // Another process (or an earlier run) wrote the file since we read or wrote it: its entries that we do not have are
  // added, and for a key both have the newer "last used" day wins (ours on a tie). Keys we deleted stay deleted.
  mergeDisk() {
    const files = [[`${this.base}.json.gz`, true], [`${this.base}.json`, false]];
    let cur = null;
    for (const [f, gz] of files) { const st = statStamp(f); if (st && (!cur || Number(st.split(':')[0]) > Number(cur.stamp.split(':')[0]))) cur = { f, gz, stamp: st }; }
    if (!cur || cur.stamp === this.stamp) return 0;
    const r = this.readFile(cur.f, cur.gz);
    if (!r || r.bad || r.locked || r.data?.v !== FORMAT || !Array.isArray(r.data.s)) return 0;
    const disk = r.data;
    let n = 0;
    for (const [name, m] of Object.entries(disk.d || {})) {
      if (this.removed.has(`${name}\0*`)) continue;
      const mine = this.section(name), mu = this.usage(name);
      const du = new Map();
      for (const [dd, keys] of Object.entries(disk.u?.[name] || {})) for (const k of keys) du.set(k, Number(dd));
      for (const [k, e] of Object.entries(m)) {
        if (this.removed.has(`${name}\0${k}`)) continue;
        const theirs = du.get(k) ?? 0, ours = mu.get(k);
        if (mine.has(k) && !(theirs > (ours ?? 0))) continue;
        let v;
        if (typeof e === 'number') v = disk.s[e];
        else if (Array.isArray(e)) v = e.map((i) => (i < 0 ? null : disk.s[i]));
        else if (e && typeof e.j === 'number') { try { v = JSON.parse(disk.s[e.j]); } catch { continue; } }
        if (v === undefined) continue;
        mine.set(k, this.encode(v)); mu.set(k, theirs || day()); n++;
      }
    }
    this.stamp = cur.stamp;
    return n;
  }
  // Writes the file. The dirty flag clears only once the write worked; a failure (antivirus, read only disk, a lock held by
  // another instance) keeps the data in memory and tries again with a growing delay. Never throws unless `final` is false and it failed.
  flush(final = false) {
    clearTimeout(this.timer); this.timer = null; pending.delete(this);
    if (!this.dirty || this.readOnly) return false;
    const dir = path.dirname(this.base), lock = `${this.base}.lock`;
    if (![...this.sec.values()].some((m) => m.size) && !fs.existsSync(`${this.base}.json`) && !fs.existsSync(`${this.base}.json.gz`)) { this.dirty = false; this.removed = new Set(); return false; } // nothing to keep: no folder, no file
    let locked = false;
    try {
      try { fs.mkdirSync(dir, { recursive: true }); } catch {}
      try { beforeWrite?.(dir); } catch {}
      locked = acquire(lock, final ? 300 : 1500);
      if (!locked) throw Object.assign(new Error('another CodeArch is writing this file'), { code: 'ELOCKED' });
      this.mergeDisk();
      const obj = this.serialize();
      if (!Object.keys(obj.d).length) {
        for (const x of ['.json', '.json.gz']) try { fs.unlinkSync(this.base + x); } catch {}
        this.bytes = 0; this.stamp = null;
      } else {
        const text = JSON.stringify(obj);
        if (text.length >= this.gzipMin) {
          const z = zlib.gzipSync(text, { level: 9 });
          writeAtomic(`${this.base}.json.gz`, z); try { fs.unlinkSync(`${this.base}.json`); } catch {}
          this.bytes = z.length; this.gz = true;
        } else {
          writeAtomic(`${this.base}.json`, text); try { fs.unlinkSync(`${this.base}.json.gz`); } catch {}
          this.bytes = Buffer.byteLength(text); this.gz = false;
        }
        this.stamp = statStamp(this.file());
      }
      this.dirty = false; this.removed = new Set(); this.failures = 0; this.lastError = null;
      return true;
    } catch (e) {
      this.failures++; this.lastError = String(e.message || e);
      if (!final) {
        this.dirty = true; pending.add(this); hookExit();
        const wait = Math.min(60000, 1000 * 2 ** Math.min(this.failures, 6));
        this.timer = setTimeout(() => { this.timer = null; try { this.flush(); } catch {} }, wait);
        this.timer.unref?.();
      }
      throw e;
    } finally { if (locked) release(lock); }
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
