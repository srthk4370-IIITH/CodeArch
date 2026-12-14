'use strict';
// Small records in the CodeArch home that let several CodeArch processes on one machine share one model
// server instead of each starting its own (each would load the same model into memory again).
// A record names the process that owns the server; it counts only while that process is alive.
const fs = require('fs');
const path = require('path');

const dir = () => path.join(require('./home').home(), 'shared');
const file = (name) => path.join(dir(), name + '.json');

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function read(name) {
  try { const r = JSON.parse(fs.readFileSync(file(name), 'utf8')); return r && r.owner !== process.pid && alive(r.owner) ? r : null; } catch { return null; }
}
function write(name, rec) {
  try { fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(file(name), JSON.stringify({ ...rec, owner: process.pid })); } catch {}
}
// Removes the record only if this process wrote it.
function clear(name) {
  try { const r = JSON.parse(fs.readFileSync(file(name), 'utf8')); if (r.owner === process.pid) fs.rmSync(file(name), { force: true }); } catch {}
}
module.exports = { read, write, clear, alive, dir };
