// Resolves import specifiers to repo files (relative paths, index files, tsconfig paths, workspace packages).
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

function readJson(p) {
  try { return ts.parseConfigFileTextToJson(p, fs.readFileSync(p, 'utf8')).config || null; } catch { return null; }
}

function makeResolver(root, fileSet) {
  const tsconfig = readJson(path.join(root, 'tsconfig.json')) || readJson(path.join(root, 'jsconfig.json')) || {};
  const co = tsconfig.compilerOptions || {};
  const baseUrl = co.baseUrl ? path.posix.normalize(co.baseUrl.replace(/^\.\//, '')) : '';
  const paths = Object.entries(co.paths || {});

  // Workspace packages: package name -> dir, so monorepo imports resolve to source.
  const pkgDirs = {};
  for (const f of fileSet) {
    const dir = path.posix.dirname(f);
    if (pkgDirs[dir] !== undefined) continue;
    pkgDirs[dir] = null;
  }
  const workspaces = {};
  const seen = new Set();
  for (const dir of Object.keys(pkgDirs)) {
    let d = dir;
    while (d && d !== '.' && !seen.has(d)) {
      seen.add(d);
      const pj = readJson(path.join(root, d, 'package.json'));
      if (pj?.name) { workspaces[pj.name] = { dir: d, main: pj.source || pj.module || pj.main }; break; }
      d = path.posix.dirname(d);
    }
  }

  const tryFile = (p) => {
    p = path.posix.normalize(p).replace(/^\.\//, '');
    if (fileSet.has(p)) return p;
    const noExt = p.replace(/\.(m|c)?js$/, '').replace(/\.jsx$/, '');
    for (const e of EXTS) if (fileSet.has(noExt + e)) return noExt + e;
    // Type declarations last: `import ... from '../types/x'` can point at x.d.ts (not logic, but not broken).
    for (const e of ['.d.ts', '.d.mts', '.d.cts']) if (fileSet.has(noExt + e)) return noExt + e;
    for (const e of EXTS) if (fileSet.has(`${p}/index${e}`)) return `${p}/index${e}`;
    return null;
  };

  const importsCache = new Map();
  const importsOf = (dir) => {
    if (!importsCache.has(dir)) importsCache.set(dir, readJson(path.join(root, dir, 'package.json'))?.imports || null);
    return importsCache.get(dir);
  };
  // Conditional targets: prefer source-ish conditions, then default.
  const pickTarget = (t) => {
    if (typeof t === 'string') return t;
    if (!t || typeof t !== 'object') return null;
    for (const k of ['source', 'import', 'node', 'require', 'default']) if (t[k]) return pickTarget(t[k]);
    return pickTarget(Object.values(t)[0]);
  };

  return function resolve(fromFile, spec) {
    if (spec.startsWith('.')) {
      return { file: tryFile(path.posix.join(path.posix.dirname(fromFile), spec)), local: true };
    }
    for (const [pattern, targets] of paths) {
      const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '(.*)') + '$');
      const m = spec.match(re);
      if (!m) continue;
      for (const t of targets) {
        const hit = tryFile(path.posix.join(baseUrl, t.replace('*', m[1] || '')));
        if (hit) return { file: hit, local: true };
      }
    }
    if (baseUrl) { const hit = tryFile(path.posix.join(baseUrl, spec)); if (hit) return { file: hit, local: true }; }
    if (spec.startsWith('/')) { const hit = tryFile(spec.slice(1)); if (hit) return { file: hit, local: true }; }
    // Workspace package (monorepo)
    const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    const ws = workspaces[pkgName];
    if (ws) {
      const sub = spec.slice(pkgName.length).replace(/^\//, '');
      const hit = sub ? (tryFile(`${ws.dir}/${sub}`) || tryFile(`${ws.dir}/src/${sub}`))
        : ((ws.main && tryFile(`${ws.dir}/${ws.main}`)) || tryFile(`${ws.dir}/src/index`) || tryFile(`${ws.dir}/index`));
      if (hit) return { file: hit, local: true };
    }
    // package.json "imports" subpath aliases (#types/foo): internal, never an external package.
    if (spec.startsWith('#')) {
      for (let d = path.posix.dirname(fromFile); ; d = path.posix.dirname(d)) {
        const map = importsOf(d);
        if (map) {
          for (const [pattern, target] of Object.entries(map)) {
            const re = new RegExp('^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace('*', '(.*)') + '$');
            const m = spec.match(re);
            if (!m) continue;
            const t = pickTarget(target);
            const hit = t && tryFile(path.posix.join(d === '.' ? '' : d, t.replace('*', m[1] || '')));
            return { file: hit, internal: true };
          }
          return { file: null, internal: true };
        }
        if (d === '.' || d === '' || d === '/') break;
      }
      return { file: null, internal: true };
    }
    if (spec.startsWith('node:')) return { file: null, pkg: spec, builtin: true };
    return { file: null, pkg: pkgName };
  };
}

module.exports = { makeResolver };
