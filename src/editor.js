// Open a file at a line in the user's editor from the browser, for editors that have no URL scheme or
// when "system default" is chosen. Also finds which editor command line tools are installed.
// The file must be inside the open repository; only a fixed list of editors can be started, never through
// a shell (paths with spaces and ; , = & characters are passed as they are).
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

// The full path of the first command on PATH with one of these names (Windows: .exe, .cmd, .bat), or null.
function resolveCmd(names, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const n of names) for (const d of dirs) for (const e of exts) {
    try { const p = path.join(d.replace(/^"|"$/g, ''), n + e); if (fs.statSync(p).isFile()) return { name: n, file: p }; } catch {}
  }
  return null;
}
const onPath = (names) => resolveCmd(names)?.name || null;
// [{ id, label, cli }] for editors whose command line tool is installed.
function detect() {
  return Object.entries(EDITORS).map(([id, [label, names]]) => ({ id, label, cli: onPath(names) })).filter((e) => e.cli);
}
// The same, without blocking the server: a long PATH on a slow disk took seconds with the checks above,
// and every other request waited. Looked up once in the background and kept for ten minutes.
async function resolveCmdAsync(names, env = process.env) {
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  const exts = WIN ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const n of names) {
    const hits = await Promise.all(dirs.flatMap((d) => exts.map((e) => { const p = path.join(d.replace(/^"|"$/g, ""), n + e); return fs.promises.stat(p).then((st) => (st.isFile() ? p : null), () => null); })));
    if (hits.some(Boolean)) return n;
  }
  return null;
}
let found = null, foundAt = 0;
function detectAsync() {
  if (!found || Date.now() - foundAt > 600000) {
    foundAt = Date.now();
    found = Promise.all(Object.entries(EDITORS).map(async ([id, [label, names]]) => ({ id, label, cli: await resolveCmdAsync(names) }))).then((l) => l.filter((e) => e.cli)).catch(() => []);
  }
  return found;
}
const schemes = () => ({ ...URL_SCHEMES });

// VS Code, Cursor and Windsurf put a .cmd shim in an install's bin folder. The real program is a few
// folders up: starting it directly needs no shell and no quoting tricks.
const REAL_EXE = { code: ['Code.exe'], cursor: ['Cursor.exe'], windsurf: ['Windsurf.exe'] };
function realExe(shim, name) {
  if (!WIN || !REAL_EXE[name]) return null;
  let dir = path.dirname(shim);
  for (let i = 0; i < 5; i++) { dir = path.dirname(dir); for (const x of REAL_EXE[name]) { const p = path.join(dir, x); try { if (fs.statSync(p).isFile()) return p; } catch {} } }
  return null;
}

// Files "system default" may open: plain text and code. Everything else (programs, shortcuts, unknown
// types) is shown in its folder instead of being started.
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'rst', 'json', 'jsonc', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'lock', 'log', 'csv', 'xml', 'svg', 'html', 'htm', 'css', 'scss', 'sass', 'less',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'php', 'lua', 'r', 'sql', 'graphql', 'gql', 'proto', 'gradle', 'tf', 'sh', 'bash', 'zsh', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'pl', 'vim']);
const TEXT_NAMES = /^(readme|license|licence|changelog|makefile|dockerfile|gemfile|rakefile|procfile|\.gitignore|\.gitattributes|\.editorconfig|\.npmrc|\.env\.example)$/i;
const isText = (f) => { const b = path.basename(f); const e = path.extname(b).slice(1).toLowerCase(); return e ? TEXT_EXT.has(e) : TEXT_NAMES.test(b); };
const refuse = (m, status = 400) => Object.assign(new Error(m), { status });

// What would be started, without starting it: { cmd, args, opts } for child_process.spawn.
function plan(root, { editor, file, line }, platform = process.platform) {
  const win = platform === 'win32';
  const rel = String(file || '').replace(/\\/g, '/');
  const abs = path.resolve(root, rel);
  const inside = path.relative(root, abs);
  if (!rel || inside.startsWith('..') || path.isAbsolute(inside)) throw refuse('That file is not inside this repository.');
  if (!fs.existsSync(abs)) throw refuse('That file no longer exists on disk.', 404);
  if (/[\0\r\n]/.test(abs)) throw refuse('That path has characters that cannot be passed to an editor.');
  const ln = Math.max(1, Math.min(10 ** 7, Math.floor(Number(line)) || 1));
  const opts = { stdio: 'ignore', detached: true, shell: false, windowsHide: true };
  let cmd, args, revealed = false;
  if (!editor || editor === 'system') {
    if (isText(abs)) {
      // Never through the shell's file association: a .js or .py could run under its script host instead of opening.
      if (win) { cmd = 'notepad.exe'; args = [abs]; } else if (platform === 'darwin') { cmd = 'open'; args = ['-t', abs]; } else { cmd = 'xdg-open'; args = [abs]; }
    } else {
      revealed = true;
      if (win) { cmd = 'explorer.exe'; args = [`/select,"${abs}"`]; opts.windowsVerbatimArguments = true; } else if (platform === 'darwin') { cmd = 'open'; args = ['-R', abs]; } else { cmd = 'xdg-open'; args = [path.dirname(abs)]; }
    }
  } else {
    const e = EDITORS[editor]; if (!e) throw refuse('Unknown editor.');
    const found = resolveCmd(e[1]); if (!found) throw refuse(`${e[0]} is not on this computer's PATH. Use its link option instead, or pick another editor.`, 404);
    args = e[2](abs, ln);
    const exe = realExe(found.file, found.name);
    if (exe) cmd = exe;
    else if (win && /\.(cmd|bat)$/i.test(found.file)) {
      // A batch shim needs cmd.exe: one verbatim command string with every part in quotes (inside quotes & ; , = ( ) are literal).
      if (/["%]/.test(abs)) throw refuse('That path has characters that cannot be passed to an editor.');
      cmd = process.env.ComSpec || 'cmd.exe';
      args = ['/d', '/s', '/c', `"${[found.file, ...args].map((a) => `"${a}"`).join(' ')}"`];
      opts.windowsVerbatimArguments = true;
    } else cmd = found.file;
  }
  return { cmd, args, opts, abs, rel, revealed };
}

function open(root, spec) {
  const p = plan(root, spec);
  const child = spawn(p.cmd, p.args, p.opts);
  child.on('error', () => {});
  child.unref();
  return { ok: true, opened: p.abs === root ? '' : p.rel, ...(p.revealed ? { revealed: true } : {}) };
}

module.exports = { detect, detectAsync, open, plan, schemes, EDITORS, isText };
