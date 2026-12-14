// Several CodeArch processes on one machine share one model server (src/share.js): records count only
// while their owner process lives, and a process never reads its own record as someone else's.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

module.exports = async function shareTests(check) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-share-'));
  const saved = process.env.CODEARCH_HOME;
  process.env.CODEARCH_HOME = tmp;
  try {
    const share = require('../src/share');
    share.write('engine', { url: 'http://127.0.0.1:1' });
    check('share: a process does not take its own record for another one', () => assert.strictEqual(share.read('engine'), null));
    // a record from a live other process counts; from a dead one it does not
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(share.dir(), 'engine.json'), JSON.stringify({ url: 'http://127.0.0.1:2', owner: child.pid }));
    check('share: a live owner\'s record is used', () => assert.strictEqual(share.read('engine')?.url, 'http://127.0.0.1:2'));
    share.clear('engine');
    check('share: clear leaves another process\'s record alone', () => assert(fs.existsSync(path.join(share.dir(), 'engine.json'))));
    child.kill();
    await new Promise((r) => child.once('exit', r));
    check('share: a dead owner\'s record is ignored', () => assert.strictEqual(share.read('engine'), null));
    check('share: alive() is false for nonsense pids', () => assert(!share.alive(0) && !share.alive(-5) && !share.alive(1.5)));
  } finally {
    if (saved === undefined) delete process.env.CODEARCH_HOME; else process.env.CODEARCH_HOME = saved;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
};
