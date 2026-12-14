#!/usr/bin/env node
// Builds a ready to run CodeArch for this machine's platform: the official Node binary (signed by its
// publisher, so Windows does not flag it), the app and its dependencies, and a `codearch` launcher.
//   node scripts/pack.js            -> dist/codearch-<platform>-<arch>.zip (Windows) or .tar.gz
// The standalone installers (scripts/install.ps1, scripts/install.sh) download and unpack these archives;
// the npm-based installers for most users live in install/.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const win = process.platform === 'win32';
const name = `codearch-${win ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'}-${process.arch}`;
const dist = path.join(root, 'dist');
const out = path.join(dist, name);
// Windows ships bsdtar (zip support, drive letters); a GNU tar earlier on PATH would read C: as a host.
const TAR = win ? path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe') : 'tar';

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'app'), { recursive: true });

// The app: exactly the files npm would publish (package.json "files"), plus production dependencies.
const tgz = execFileSync(win ? 'npm.cmd' : 'npm', ['pack', '--silent', '--pack-destination', dist], { cwd: root, encoding: 'utf8', shell: win }).trim().split(/\r?\n/).pop();
execFileSync(TAR, ['-xzf', path.join(dist, tgz), '-C', path.join(out, 'app'), '--strip-components=1']);
fs.rmSync(path.join(dist, tgz));
for (const dep of Object.keys(pkg.dependencies || {})) {
  // Copy each dependency with what it needs (a flat node_modules, as npm installed it here).
  const seen = new Set();
  const copy = (d) => {
    if (seen.has(d)) return; seen.add(d);
    const from = path.join(root, 'node_modules', d);
    if (!fs.existsSync(from)) return;
    fs.cpSync(from, path.join(out, 'app', 'node_modules', d), { recursive: true });
    const p = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
    for (const x of Object.keys(p.dependencies || {})) copy(x);
  };
  copy(dep);
}

// Node itself, and the launcher.
fs.copyFileSync(process.execPath, path.join(out, win ? 'node.exe' : 'node'));
if (win) {
  fs.writeFileSync(path.join(out, 'codearch.cmd'), '@echo off\r\n"%~dp0node.exe" "%~dp0app\\bin\\codearch.js" %*\r\n');
} else {
  fs.writeFileSync(path.join(out, 'codearch'), '#!/bin/sh\nd="$(cd "$(dirname "$0")" && pwd)"\nexec "$d/node" "$d/app/bin/codearch.js" "$@"\n', { mode: 0o755 });
  fs.chmodSync(path.join(out, 'node'), 0o755);
}
fs.writeFileSync(path.join(out, 'VERSION'), `${pkg.version}\n`);

// Archive.
const archive = path.join(dist, win ? `${name}.zip` : `${name}.tar.gz`);
fs.rmSync(archive, { force: true });
if (win) execFileSync(TAR, ['-a', '-cf', archive, '-C', dist, name]);
else execFileSync(TAR, ['-czf', archive, '-C', dist, name]);
const mb = (fs.statSync(archive).size / 1048576).toFixed(1);
console.log(`${path.relative(root, archive)}  ${mb} MB`);
