// Open a file at a line in the user's editor from the browser, for editors that have no URL scheme or
// when "system default" is chosen. Also finds which editor command line tools are installed.
// The file must be inside the open repository; only a fixed list of editors can be started.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const WIN = process.platform === 'win32';
// id -> [label, command names to look for, args builder]
const EDITORS = {
  vscode: ['VS Code', ['code'], (f, l) => ['--goto', `${f}:${l}`]],
  cursor: ['Cursor', ['cursor'], (f, l) => ['--goto', `${f}:${l}`]],
  windsurf: ['Windsurf', ['windsurf'], (f, l) => ['--goto', `${f}:${l}`]],
  zed: ['Zed', ['zed'], (f, l) => [`${f}:${l}`]],
  sublime: ['Sublime Text', ['subl', 'sublime_text'], (f, l) => [`${f}:${l}`]],
  jetbrains: ['JetBrains', ['idea', 'webstorm', 'pycharm', 'goland', 'clion', 'rider', 'phpstorm'], (f, l) => ['--line', String(l), f]],
};
const URL_SCHEMES = { vscode: 'vscode', cursor: 'cursor', windsurf: 'windsurf', sublime: 'subl', jetbrains: 'idea' };

function onPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = WIN ? ['', ...String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const n of names) for (const d of dirs) for (const e of exts) {
    try { const p = path.join(d, n + e.toLowerCase()); if (fs.statSync(p).isFile()) return n; } catch {}
  }
  return null;
}
// [{ id, label, cli }] for editors whose command line tool is installed.
function detect() {
  return Object.entries(EDITORS).map(([id, [label, names]]) => ({ id, label, cli: onPath(names) })).filter((e) => e.cli);
}
const schemes = () => ({ ...URL_SCHEMES });

function open(root, { editor, file, line }) {
  const rel = String(file || '').replace(/[\\]/g, '/');
  const abs = path.resolve(root, rel);
  const inside = path.relative(root, abs);
  if (!rel || inside.startsWith('..') || path.isAbsolute(inside)) throw Object.assign(new Error('That file is not inside this repository.'), { status: 400 });
  if (!fs.existsSync(abs)) throw Object.assign(new Error('That file no longer exists on disk.'), { status: 404 });
  if (/["&|<>^%`\r\n]/.test(abs)) throw Object.assign(new Error('That path has characters that cannot be passed to an editor.'), { status: 400 });
  const ln = Math.max(1, Math.min(10 ** 7, Math.floor(Number(line)) || 1));
  let cmd, args;
  if (!editor || editor === 'system') {
    if (WIN) { cmd = 'cmd'; args = ['/c', 'start', '', abs]; } else if (process.platform === 'darwin') { cmd = 'open'; args = [abs]; } else { cmd = 'xdg-open'; args = [abs]; }
  } else {
    const e = EDITORS[editor]; if (!e) throw Object.assign(new Error('Unknown editor.'), { status: 400 });
    const cli = onPath(e[1]); if (!cli) throw Object.assign(new Error(`${e[0]} is not on this computer's PATH. Use its link option instead, or pick another editor.`), { status: 404 });
    cmd = cli; args = e[2](abs, ln);
  }
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true, shell: WIN && cmd !== 'cmd', windowsHide: true });
  child.on('error', () => {});
  child.unref();
  return { ok: true, opened: abs === root ? '' : rel };
}

module.exports = { detect, open, schemes, EDITORS };
