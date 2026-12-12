// Walks a repo and classifies every JS/TS file as logic or noise (test, config, generated, data...).
const fs = require('fs');
const path = require('path');

const { LANGS } = require('./lang/treesitter');

const CODE_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', ...Object.values(LANGS).flatMap((l) => l.exts)]);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt',
  '.svelte-kit', '.turbo', '.cache', 'vendor', 'bower_components', '.codearch', '.vercel', '.output', 'tmp',
  // other ecosystems: virtualenvs, caches, build output, vendored deps
  'venv', '.venv', 'env', '__pycache__', 'site-packages', '.tox', '.mypy_cache', '.pytest_cache', 'target',
  'obj', '.gradle', 'Pods', 'Carthage', 'DerivedData', '.dart_tool', 'third_party', 'third-party', '.bundle', 'zig-cache', 'zig-out']);
// Per-language test file conventions.
const TEST_FILE = /^test_.*\.py$|_test\.py$|^conftest\.py$|_test\.go$|(Tests?|IT|Spec)\.(java|kt|scala|cs|swift|php)$|_spec\.rb$|_test\.rb$|_test\.dart$|_test\.(c|cc|cpp)$|_spec\.lua$|_test\.exs?$/;
const GENERATED_FILE = /\.pb\.go$|_pb2(_grpc)?\.py$|\.g\.dart$|\.freezed\.dart$|\.Designer\.cs$|\.generated\.\w+$|_generated\.\w+$/;
const TEST_DIR = /(^|\/)(__\w*(tests?|mocks?)\w*__|tests?|test-d|type-tests|spec|e2e|cypress|playwright|fixtures?)(\/|$)/i;
const DOC_DIR = /(^|\/)(docs?|examples?|demos?|samples?|benchmarks?|benches|fuzz|playgrounds?|templates?|template-[^/]+|starters?|sandbox(es)?)(\/|$)/i;
const MAX_BYTES = 1_000_000;

function classify(rel, src) {
  const base = path.basename(rel);
  if (/\.d\.[cm]?ts$/.test(base)) return 'types';
  if (/\.(test|spec)\.[^.]+$/.test(base) || TEST_FILE.test(base) || TEST_DIR.test(rel)) return 'test';
  if (/\.stories\.[^.]+$/.test(base)) return 'story';
  // Tool configs are "x.config.js" style; a plain config.py / config.rs / config.ts is app logic.
  if (/\.config(\.[\w-]+)?\.[^.]+$|^\..*rc\.[^.]+$|^(gulpfile|gruntfile|webpack|rollup|vite|jest|babel|eslint|prettier|tailwind|postcss)\b/i.test(base)) return 'config';
  if (/^(setup|noxfile|fabfile|conanfile)\.py$|\.gradle\.kts$|^(Package|Podfile|Fastfile|Rakefile|Gemfile)(\.swift)?$|^build\.rs$/.test(base)) return 'config';
  if (/\.min\.[^.]+$/.test(base) || GENERATED_FILE.test(base) || /(^|\/)migrations\/\d+.*\.py$/.test(rel)) return 'generated';
  const head = src.slice(0, 600);
  if (/@generated|auto-?generated|do not edit/i.test(head)) return 'generated';
  const lines = src.split('\n');
  if (lines.length > 0 && src.length / lines.length > 300) return 'generated'; // minified / bundled
  // Content based test detection: test framework imports or top-level describe/it blocks.
  if (/from\s+['"](vitest|@jest\/globals|mocha|chai|@testing-library\/[^'"]+)['"]|require\(['"](mocha|chai|tape|ava)['"]\)/.test(src)
    || /^(describe|test|it)\s*\(/m.test(src)) return 'test';
  if (/^\s*(import pytest|from pytest|import unittest|from unittest)\b/m.test(src) || /^\s*@(Test|ParameterizedTest)\b/m.test(src) || /^\s*\[(Fact|Test|TestMethod)\]/m.test(src)) return 'test';
  // docs/, examples/ etc. only count outside source trees (src/flags/doc/ in ripgrep is real code).
  const doc = rel.match(DOC_DIR);
  if (doc && !/(^|\/)(src|source|lib|crates|internal|pkg|app)\//.test(rel.slice(0, doc.index + 1))) return 'example';
  return 'logic';
}

// cache (optional, src/filecache.js): unchanged files keep their class and are not read now;
// their source is read only if something asks for it.
function scan(root, cache = null) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(abs);
        continue;
      }
      if (!e.isFile() || !CODE_EXT.has(path.extname(e.name).toLowerCase())) continue;
      const rel = path.relative(root, abs).split(path.sep).join('/');
      const st = fs.statSync(abs);
      const size = st.size;
      if (size > MAX_BYTES) { files.push({ path: rel, kind: 'generated', size }); continue; }
      const hit = cache?.get(rel, st);
      if (hit?.kind) {
        const f = { path: rel, kind: hit.kind, size, st, cached: hit };
        let src;
        Object.defineProperty(f, 'src', { enumerable: false, get: () => (src ??= fs.readFileSync(abs, 'utf8')) });
        files.push(f);
        continue;
      }
      const src = fs.readFileSync(abs, 'utf8');
      const kind = classify(rel, src);
      cache?.set(rel, st, { kind });
      files.push({ path: rel, kind, size, src, st });
    }
  };
  walk(root);
  return files;
}

// Same result as scan(), with file contents read in parallel: on Windows one read costs a couple of
// milliseconds of latency, so reading 8 at a time is about four times faster on large repos.
async function scanAsync(root, cache = null, concurrency = 8) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(abs); continue; }
      if (!e.isFile() || !CODE_EXT.has(path.extname(e.name).toLowerCase())) continue;
      found.push({ abs, rel: path.relative(root, abs).split(path.sep).join('/') });
    }
  };
  walk(root);
  const files = new Array(found.length);
  let next = 0;
  const work = async () => {
    while (next < found.length) {
      const i = next++, { abs, rel } = found[i];
      let st;
      try { st = await fs.promises.stat(abs); } catch { continue; }
      if (st.size > MAX_BYTES) { files[i] = { path: rel, kind: 'generated', size: st.size }; continue; }
      const hit = cache?.get(rel, st);
      if (hit?.kind) {
        const f = { path: rel, kind: hit.kind, size: st.size, st, cached: hit };
        let src;
        Object.defineProperty(f, 'src', { enumerable: false, get: () => (src ??= fs.readFileSync(abs, 'utf8')) });
        files[i] = f;
        continue;
      }
      let src;
      try { src = await fs.promises.readFile(abs, 'utf8'); } catch { continue; }
      const kind = classify(rel, src);
      cache?.set(rel, st, { kind });
      files[i] = { path: rel, kind, size: st.size, src, st };
    }
  };
  await Promise.all(Array.from({ length: concurrency }, work));
  return files.filter(Boolean);
}

// Full tree of the repo (all files, not only code) for the explorer panel.
function tree(root, limit = 20000) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && e.name !== '.git') walk(path.join(dir, e.name)); continue; }
      if (e.isFile()) out.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out;
}

module.exports = { scan, scanAsync, tree, classify };
