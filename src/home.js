// The user level folder (settings, recent list, usage, caches). One place decides where it is.
// Guard: a test run (CODEARCH_TEST set) must never resolve to the real ~/.codearch.
const os = require('os');
const path = require('path');

const real = () => process.env.CODEARCH_REAL_HOME || path.join(os.homedir(), '.codearch');
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function home() {
  let h = process.env.CODEARCH_HOME;
  if (!h || h === 'undefined' || h === 'null') h = path.join(os.homedir(), '.codearch'); // a stray string from env = undefined is not a folder
  if (process.env.CODEARCH_TEST && same(path.resolve(h), path.resolve(real()))) {
    throw new Error(`CODEARCH_TEST is set but CODEARCH_HOME is the real user folder (${h}). Set CODEARCH_HOME to a temp folder.`);
  }
  return h;
}
module.exports = { home, real };
