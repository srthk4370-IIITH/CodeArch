// Every library a repository uses, found without AI: the manifests it declares (package.json,
// requirements, pyproject, Pipfile, setup.py/cfg, go.mod, Cargo.toml, Gemfile, composer.json,
// pom.xml, Gradle, .csproj, pubspec.yaml) joined with the imports in its code. Each library says
// where it is declared, its version, which files import it and which of its names they use,
// whether it is part of the language itself, and what it is (stored catalog, or the package's own
// installed metadata when it sits in node_modules or a virtual environment).
// Also flags imports no manifest declares (a fresh install breaks) and declared packages no code imports.
const fs = require('fs');
const path = require('path');
const kb = require('./kb');

const NODE_STD = new Set(require('module').builtinModules.map((m) => m.replace(/^node:/, '').split('/')[0]));
const PY_STD = new Set(('__future__ _thread abc aifc argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect builtins bz2 '
  + 'calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg '
  + 'cProfile crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest email encodings ensurepip enum errno faulthandler '
  + 'fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib '
  + 'imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes '
  + 'mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib numbers operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes '
  + 'pkgutil platform plistlib poplib posix posixpath ntpath pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib '
  + 'resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 '
  + 'sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile '
  + 'telnetlib tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types '
  + 'typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile '
  + 'zipimport zlib zoneinfo').split(' '));
const RUBY_STD = new Set('json set date time fileutils securerandom digest open3 optparse ostruct pathname yaml psych uri net logger csv erb tempfile benchmark english socket timeout zlib base64 bigdecimal etc io find forwardable singleton observer delegate open-uri pp prettyprint stringio strscan monitor thread English'.split(' '));
const C_STD = new Set(('assert complex ctype errno fenv float inttypes iso646 limits locale math setjmp signal stdalign stdarg stdatomic stdbool stddef stdint stdio stdlib '
  + 'stdnoreturn string tgmath threads time uchar wchar wctype unistd fcntl pthread sys/types sys/stat sys/socket sys/time sys/wait netinet/in arpa/inet dirent '
  + 'algorithm any array atomic bitset cassert cctype cerrno cfloat chrono climits cmath compare concepts condition_variable cstdarg cstddef cstdint cstdio '
  + 'cstdlib cstring ctime deque exception execution filesystem format fstream functional future initializer_list iomanip ios iosfwd iostream istream '
  + 'iterator limits list locale map memory mutex new numeric optional ostream queue random ranges ratio regex scoped_allocator set shared_mutex span '
  + 'sstream stack stdexcept streambuf string string_view system_error thread tuple type_traits typeindex typeinfo unordered_map unordered_set utility '
  + 'valarray variant vector windows.h').split(' '));

// Import names that differ from the package to install.
const PY_DIST = { sklearn: 'scikit-learn', cv2: 'opencv-python', PIL: 'pillow', yaml: 'pyyaml', bs4: 'beautifulsoup4', dateutil: 'python-dateutil',
  dotenv: 'python-dotenv', jwt: 'pyjwt', magic: 'python-magic', serial: 'pyserial', usb: 'pyusb', Crypto: 'pycryptodome', OpenSSL: 'pyopenssl',
  attr: 'attrs', skimage: 'scikit-image', docx: 'python-docx', pptx: 'python-pptx', fitz: 'pymupdf', gi: 'pygobject', win32api: 'pywin32',
  win32con: 'pywin32', MySQLdb: 'mysqlclient', zmq: 'pyzmq', telegram: 'python-telegram-bot', discord: 'discord.py', jose: 'python-jose',
  multipart: 'python-multipart', faiss: 'faiss-cpu', Levenshtein: 'python-levenshtein', slugify: 'python-slugify', git: 'gitpython', github: 'pygithub',
  websocket: 'websocket-client', kafka: 'kafka-python', ldap: 'python-ldap', nacl: 'pynacl', dns: 'dnspython', socks: 'pysocks', google: 'protobuf',
  sentence_transformers: 'sentence-transformers', pkg_resources: 'setuptools', _pytest: 'pytest', psycopg2: 'psycopg2-binary', grpc: 'grpcio',
  Bio: 'biopython', OpenGL: 'pyopengl', wx: 'wxpython', pygame: 'pygame', speech_recognition: 'speechrecognition', igraph: 'python-igraph' };

const ECO = { javascript: 'npm', typescript: 'npm', tsx: 'npm', jsx: 'npm', python: 'pypi', go: 'go', rust: 'cargo', java: 'maven', kotlin: 'maven',
  scala: 'maven', csharp: 'nuget', ruby: 'gem', php: 'composer', c: 'c', cpp: 'c', dart: 'pub', swift: 'swift' };
const ECO_NAME = { npm: 'npm', pypi: 'PyPI', go: 'Go modules', cargo: 'crates.io', maven: 'Maven', nuget: 'NuGet', gem: 'RubyGems', composer: 'Packagist', c: 'C and C++', pub: 'pub.dev', swift: 'Swift' };
const pyNorm = (s) => String(s).toLowerCase().replace(/[-_.]+/g, '-');

function registry(eco, name) {
  const e = encodeURIComponent;
  return { npm: `https://www.npmjs.com/package/${name}`, pypi: `https://pypi.org/project/${e(name)}/`, go: `https://pkg.go.dev/${name}`, cargo: `https://crates.io/crates/${e(name)}`,
    maven: name.includes(':') ? `https://mvnrepository.com/artifact/${name.split(':').map(e).join('/')}` : `https://central.sonatype.com/search?q=${e(name)}`,
    nuget: `https://www.nuget.org/packages/${e(name)}`, gem: `https://rubygems.org/gems/${e(name)}`, composer: `https://packagist.org/packages/${name}`, pub: `https://pub.dev/packages/${e(name)}`,
    c: `https://en.cppreference.com/mwiki/index.php?search=${e(name)}` }[eco] || null;
}
function stdDocs(eco, name) {
  return { npm: `https://nodejs.org/api/${name}.html`, pypi: `https://docs.python.org/3/library/${name}.html`, go: `https://pkg.go.dev/${name}`, cargo: `https://doc.rust-lang.org/${name}/`,
    maven: `https://www.google.com/search?q=${encodeURIComponent(name + ' javadoc')}`, nuget: `https://learn.microsoft.com/dotnet/api/${name.toLowerCase()}`, gem: `https://ruby-doc.org/stdlib/libdoc/${name}/rdoc/index.html`,
    c: `https://en.cppreference.com/mwiki/index.php?search=${encodeURIComponent(name)}` }[eco] || null;
}

/* ---------------- manifests ---------------- */

const read = (root, p) => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { return null; } };
const json = (t) => { try { return JSON.parse(t); } catch { return null; } };

// A small TOML reader: [section] headers, key = value, and arrays of strings across lines.
function toml(text) {
  const out = {};
  let sec = '', arrKey = null, arr = null;
  for (let raw of String(text).split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (arr) {
      for (const m of line.matchAll(/"([^"]*)"|'([^']*)'/g)) arr.push(m[1] ?? m[2]);
      if (line.includes(']')) { (out[sec] ||= {})[arrKey] = arr; arr = null; }
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const h = line.match(/^\[\[?([^\]]+)\]\]?$/);
    if (h) { sec = h[1].trim(); continue; }
    const kv = line.match(/^("?[\w.\-@/]+"?)\s*=\s*(.*)$/);
    if (!kv) continue;
    const k = kv[1].replace(/"/g, ''), v = kv[2];
    if (v.startsWith('[') && !v.includes(']')) { arrKey = k; arr = [...v.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]); continue; }
    if (v.startsWith('[')) { (out[sec] ||= {})[k] = [...v.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]); continue; }
    const s = v.match(/^"([^"]*)"|^'([^']*)'/);
    const ver = v.match(/version\s*=\s*"([^"]*)"/);
    (out[sec] ||= {})[k] = s ? (s[1] ?? s[2]) : ver ? ver[1] : v.startsWith('{') ? (v.match(/(git|path)\s*=\s*"([^"]*)"/)?.[0] || '*') : v;
  }
  return out;
}
// "requests>=2.0; python_version<'3.9'" -> { name: 'requests', version: '>=2.0' }
function pep508(s) {
  const m = String(s).trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(\(?\s*[<>=!~^][^;]*)?/);
  return m ? { name: m[1], version: (m[3] || '').replace(/[()]/g, '').trim() } : null;
}

// One parser per manifest file name: returns [{ name, version, dev }] and its ecosystem.
const MANIFESTS = [
  [/(^|\/)package\.json$/, 'npm', (t) => {
    const j = json(t); if (!j) return null;
    const out = [];
    for (const [sec, dev] of [['dependencies', false], ['devDependencies', true], ['peerDependencies', false], ['optionalDependencies', false]])
      for (const [n, v] of Object.entries(j[sec] || {})) out.push({ name: n, version: String(v), dev, peer: sec === 'peerDependencies' });
    return { deps: out, self: j.name || null, bin: j.bin ? (typeof j.bin === 'string' ? [j.name] : Object.keys(j.bin)) : [] };
  }],
  [/(^|\/)requirements[\w.-]*\.(txt|in)$|(^|\/)requirements\/[\w.-]+\.(txt|in)$/, 'pypi', (t, p) => {
    const dev = /dev|test|lint|doc/i.test(p);
    return { deps: t.split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter((l) => l && !/^-|^(git|https?):/.test(l)).map(pep508).filter(Boolean).map((d) => ({ ...d, dev })) };
  }],
  [/(^|\/)pyproject\.toml$/, 'pypi', (t) => {
    const o = toml(t), out = [];
    for (const s of o.project?.dependencies || []) { const d = pep508(s); if (d) out.push({ ...d, dev: false }); }
    for (const [k, v] of Object.entries(o['project.optional-dependencies'] || {})) for (const s of v || []) { const d = pep508(s); if (d) out.push({ ...d, dev: /dev|test|lint|doc/i.test(k) }); }
    for (const [k, v] of Object.entries(o['dependency-groups'] || {})) for (const s of v || []) { const d = pep508(s); if (d) out.push({ ...d, dev: true }); }
    for (const [sec, v] of Object.entries(o)) {
      const m = sec.match(/^tool\.poetry\.(dependencies|dev-dependencies|group\.([\w-]+)\.dependencies)$/);
      if (m) for (const [n, ver] of Object.entries(v)) if (n !== 'python') out.push({ name: n, version: String(ver), dev: m[1] !== 'dependencies' });
    }
    return { deps: out, self: o.project?.name || o['tool.poetry']?.name || null };
  }],
  [/(^|\/)Pipfile$/, 'pypi', (t) => { const o = toml(t); return { deps: [...Object.entries(o.packages || {}).map(([n, v]) => ({ name: n, version: String(v), dev: false })), ...Object.entries(o['dev-packages'] || {}).map(([n, v]) => ({ name: n, version: String(v), dev: true }))] }; }],
  [/(^|\/)setup\.py$/, 'pypi', (t) => {
    const m = t.match(/install_requires\s*=\s*\[([\s\S]*?)\]/);
    return { deps: m ? [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => pep508(x[1])).filter(Boolean).map((d) => ({ ...d, dev: false })) : [] };
  }],
  [/(^|\/)setup\.cfg$/, 'pypi', (t) => {
    const m = t.match(/install_requires\s*=\s*\n((?:[ \t]+.+\n?)+)/);
    return { deps: m ? m[1].split('\n').map((l) => pep508(l)).filter(Boolean).map((d) => ({ ...d, dev: false })) : [] };
  }],
  [/(^|\/)environment\.ya?ml$/, 'pypi', (t) => ({ deps: [...t.matchAll(/^\s*-\s*([A-Za-z][\w.-]*)\s*([=<>!~][^\s#]*)?\s*$/gm)].filter((m) => !/^(python|pip)$/.test(m[1])).map((m) => ({ name: m[1], version: m[2] || '', dev: false })) })],
  [/(^|\/)go\.mod$/, 'go', (t) => {
    const out = [];
    const block = t.match(/require\s*\(([\s\S]*?)\)/g) || [];
    for (const b of block) for (const m of b.matchAll(/^\s*([\w.\-~/]+)\s+(v[\w.\-+]+)(\s*\/\/\s*indirect)?/gm)) if (m[1] !== 'require') out.push({ name: m[1], version: m[2], dev: false, indirect: !!m[3] });
    for (const m of t.matchAll(/^require\s+([\w.\-~/]+)\s+(v[\w.\-+]+)/gm)) out.push({ name: m[1], version: m[2], dev: false });
    return { deps: out, self: t.match(/^module\s+(\S+)/m)?.[1] || null };
  }],
  [/(^|\/)Cargo\.toml$/, 'cargo', (t) => {
    const o = toml(t), out = [];
    for (const [sec, v] of Object.entries(o)) {
      const m = sec.match(/^(?:target\..+\.)?(dependencies|dev-dependencies|build-dependencies)$/);
      if (m) for (const [n, ver] of Object.entries(v)) out.push({ name: n, version: String(ver), dev: m[1] !== 'dependencies' });
      const one = sec.match(/^(dependencies|dev-dependencies)\.([\w-]+)$/);
      if (one) out.push({ name: one[2], version: String(v.version || '*'), dev: one[1] !== 'dependencies' });
    }
    return { deps: out, self: o.package?.name || null };
  }],
  [/(^|\/)Gemfile$/, 'gem', (t) => ({ deps: [...t.matchAll(/^\s*gem\s+['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/gm)].map((m) => ({ name: m[1], version: m[2] || '', dev: false })) })],
  [/(^|\/)composer\.json$/, 'composer', (t) => {
    const j = json(t); if (!j) return null;
    return { deps: [...Object.entries(j.require || {}).map(([n, v]) => ({ name: n, version: v, dev: false })), ...Object.entries(j['require-dev'] || {}).map(([n, v]) => ({ name: n, version: v, dev: true }))].filter((d) => d.name.includes('/')), self: j.name || null, ns: Object.keys(j.autoload?.['psr-4'] || {}) };
  }],
  [/(^|\/)pom\.xml$/, 'maven', (t) => ({ deps: [...t.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)].map((m) => {
    const g = m[1].match(/<groupId>([^<]+)/)?.[1], a = m[1].match(/<artifactId>([^<]+)/)?.[1], v = m[1].match(/<version>([^<]+)/)?.[1] || '', s = m[1].match(/<scope>([^<]+)/)?.[1];
    return g && a ? { name: `${g}:${a}`, version: v, dev: s === 'test' } : null;
  }).filter(Boolean) })],
  [/(^|\/)build\.gradle(\.kts)?$/, 'maven', (t) => ({ deps: [...t.matchAll(/^\s*(\w+)\s*\(?\s*['"]([\w.\-]+):([\w.\-]+)(?::([^'"]+))?['"]/gm)].filter((m) => /implementation|api|compile|runtimeOnly|testImplementation|kapt|ksp/i.test(m[1])).map((m) => ({ name: `${m[2]}:${m[3]}`, version: m[4] || '', dev: /^test/i.test(m[1]) })) })],
  [/\.(cs|fs|vb)proj$/, 'nuget', (t) => ({ deps: [...t.matchAll(/<PackageReference\s+Include="([^"]+)"(?:\s+Version="([^"]+)")?/g)].map((m) => ({ name: m[1], version: m[2] || '', dev: false })) })],
  [/(^|\/)pubspec\.yaml$/, 'pub', (t) => {
    const out = []; let sec = null;
    for (const l of t.split('\n')) {
      const h = l.match(/^(dependencies|dev_dependencies):/); if (h) { sec = h[1]; continue; }
      if (/^\S/.test(l)) sec = null;
      const m = sec && l.match(/^ {2}([a-z_][\w]*):\s*(.*)$/); if (m && m[1] !== 'flutter') out.push({ name: m[1], version: m[2].trim(), dev: sec === 'dev_dependencies' });
    }
    return { deps: out };
  }],
];

function readManifests(root, tree) {
  const out = [];
  for (const p of tree) {
    if (/(^|\/)(node_modules|vendor|\.venv|venv|site-packages|dist|build|target)\//.test(p)) continue;
    const m = MANIFESTS.find(([re]) => re.test(p));
    if (!m) continue;
    const t = read(root, p); if (t == null) continue;
    let r = null; try { r = m[2](t, p); } catch {}
    if (r) out.push({ path: p, eco: m[1], ...r });
  }
  return out;
}

/* ---------------- what an import names ---------------- */

// Package an import belongs to: { eco, name, std, local }.
function packageOf(imp, lang, ctx) {
  const eco = ECO[lang] || 'npm';
  let s = String(imp.spec || '').trim();
  if (!s || imp.relative || imp.target) return null;
  if (eco === 'npm') {
    if (/^[./#~]|^\w+:\/\//.test(s) || /^(virtual|data|bun):/.test(s)) return null;
    const node = s.startsWith('node:');
    s = s.replace(/^node:/, '');
    const name = s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0];
    if (node || NODE_STD.has(name)) return { eco, name, std: true };
    if (ctx.aliases.some((a) => s === a || s.startsWith(a + '/'))) return { eco, name, local: true };
    return { eco, name };
  }
  if (eco === 'pypi') {
    if (s.startsWith('.')) return null;
    const top = s.split('.')[0];
    if (PY_STD.has(top)) return { eco, name: top, std: true };
    if (ctx.localNames.has(top)) return { eco, name: top, local: true };
    return { eco, name: top, mod: s };
  }
  if (eco === 'go') {
    if (!s.split('/')[0].includes('.')) return { eco, name: s, std: true };
    if (ctx.goSelf.some((m) => s === m || s.startsWith(m + '/'))) return { eco, name: s, local: true };
    const mod = ctx.goMods.find((m) => s === m || s.startsWith(m + '/'));
    return { eco, name: mod || s.split('/').slice(0, s.startsWith('github.com/') || s.startsWith('gitlab.com/') ? 3 : 2).join('/') };
  }
  if (eco === 'cargo') {
    if (s.startsWith('mod:')) return null;
    const top = s.split('::')[0].replace(/^::/, '');
    if (/^(std|core|alloc|proc_macro|test)$/.test(top)) return { eco, name: top, std: true };
    if (/^(crate|self|super|Self)$/.test(top) || ctx.localNames.has(top)) return null;
    return { eco, name: top };
  }
  if (eco === 'maven') {
    s = s.replace(/\.\*$/, '');
    if (/^(java|javax|jdk|sun|kotlin|android)\./.test(s) || /^(java|javax|kotlin)$/.test(s)) return { eco, name: s.split('.').slice(0, 2).join('.'), std: true };
    if (ctx.javaSelf.some((p) => s.startsWith(p))) return { eco, name: s, local: true };
    return { eco, name: s.split('.').slice(0, 3).join('.'), pkg: s };
  }
  if (eco === 'nuget') {
    if (/^System(\.|$)/.test(s)) return { eco, name: s.split('.').slice(0, 2).join('.'), std: true };
    if (ctx.javaSelf.some((p) => s.startsWith(p))) return { eco, name: s, local: true };
    return { eco, name: s.split('.').slice(0, 2).join('.'), pkg: s };
  }
  if (eco === 'gem') {
    const top = s.split('/')[0];
    if (RUBY_STD.has(top)) return { eco, name: top, std: true };
    return { eco, name: top };
  }
  if (eco === 'composer') {
    const parts = s.replace(/^\\/, '').split('\\');
    if (parts.length < 2 || ctx.phpSelf.some((p) => s.replace(/^\\/, '').startsWith(p))) return null;
    return { eco, name: parts.slice(0, 2).join('\\'), pkg: s };
  }
  if (eco === 'c') {
    if (!imp.system) return null;
    const h = s.replace(/\.h(pp)?$/, '');
    return { eco, name: s, std: C_STD.has(h) || C_STD.has(s) };
  }
  if (eco === 'pub') {
    if (s.startsWith('dart:')) return { eco, name: s, std: true };
    const m = s.match(/^package:([\w]+)\//);
    if (!m) return null;
    return ctx.selfNames.has(m[1]) ? null : { eco, name: m[1] };
  }
  return { eco, name: s.split(/[/.:]/)[0] };
}

// The manifest entry an import belongs to, if any.
function declaredFor(pk, ctx) {
  const list = ctx.declared.get(pk.eco) || [];
  if (pk.eco === 'pypi') {
    const want = new Set([pyNorm(pk.name), pyNorm(PY_DIST[pk.name] || pk.name), pyNorm('python-' + pk.name), pyNorm('py' + pk.name), pyNorm(pk.name + '-python')]);
    const lib = kb.libFor(pk.mod || pk.name);
    if (lib) { want.add(pyNorm(lib.name)); for (const i of lib.imports) want.add(pyNorm(i)); }
    if (pk.mod) want.add(pyNorm(pk.mod.split('.').slice(0, 3).join('-')));
    return list.find((d) => want.has(pyNorm(d.name)) || (pk.mod && pyNorm(pk.mod).startsWith(pyNorm(d.name) + '-'))) || null;
  }
  if (pk.eco === 'cargo') return list.find((d) => d.name.replace(/-/g, '_') === pk.name) || null;
  if (pk.eco === 'maven') {
    const p = pk.pkg || pk.name;
    return list.find((d) => { const [g, a] = d.name.split(':'); return p.startsWith(g) || p.split('.').includes(a.split('-')[0]); }) || null;
  }
  if (pk.eco === 'nuget') return list.find((d) => (pk.pkg || pk.name).startsWith(d.name)) || list.find((d) => pk.name.startsWith(d.name.split('.').slice(0, 2).join('.'))) || null;
  if (pk.eco === 'composer') { const ns = pk.name.toLowerCase().replace('\\', '/'); return list.find((d) => d.name.toLowerCase() === ns) || null; }
  if (pk.eco === 'gem') return list.find((d) => d.name === pk.name || d.name.replace(/-/g, '/') === pk.name) || null;
  return list.find((d) => d.name === pk.name) || null;
}

/* ---------------- what a package says about itself ---------------- */

// node_modules/<name>/package.json and <venv>/site-packages/<dist>.dist-info/METADATA, when installed.
function installedInfo(root, manifests) {
  const npmDirs = [...new Set(['', ...manifests.filter((m) => m.eco === 'npm').map((m) => path.posix.dirname(m.path)).filter((d) => d !== '.')])].map((d) => path.join(root, d, 'node_modules')).filter((d) => fs.existsSync(d));
  const sites = [];
  for (const v of ['.venv', 'venv', 'env', '.env']) {
    const base = path.join(root, v);
    try { if (!fs.statSync(base).isDirectory()) continue; } catch { continue; }
    const win = path.join(base, 'Lib', 'site-packages');
    if (fs.existsSync(win)) sites.push(win);
    try { for (const py of fs.readdirSync(path.join(base, 'lib'))) { const s = path.join(base, 'lib', py, 'site-packages'); if (fs.existsSync(s)) sites.push(s); } } catch {}
  }
  let dist = null;
  const distIndex = () => {
    if (dist) return dist;
    dist = new Map();
    for (const s of sites) try { for (const d of fs.readdirSync(s)) { const m = d.match(/^(.+?)-[^-]+\.(dist|egg)-info$/); if (m) dist.set(pyNorm(m[1]), path.join(s, d)); } } catch {}
    return dist;
  };
  return (eco, name) => {
    if (eco === 'npm') {
      for (const d of npmDirs) {
        const j = json(read(d, path.join(name, 'package.json')) || '');
        if (j) return { what: j.description || '', keywords: (j.keywords || []).slice(0, 12), home: typeof j.homepage === 'string' ? j.homepage : null, installed: j.version || null };
      }
    }
    if (eco === 'pypi' && sites.length) {
      const d = distIndex().get(pyNorm(name)) || distIndex().get(pyNorm(PY_DIST[name] || ''));
      if (d) {
        const t = read(d, 'METADATA') || read(d, 'PKG-INFO') || '';
        const head = t.split(/\n\n/)[0];
        const g = (k) => head.match(new RegExp(`^${k}:\\s*(.+)$`, 'mi'))?.[1]?.trim() || '';
        return { what: g('Summary'), keywords: g('Keywords').split(/[,\s]+/).filter(Boolean).slice(0, 12), home: g('Home-page') || null, installed: g('Version') || null };
      }
    }
    return null;
  };
}

// Catalog ideas a package's own keywords name exactly ("cli", "websocket", "orm"...).
let STRICT = null;
function strictConcepts(words) {
  if (!STRICT) { STRICT = new Map(); for (const c of kb.CONCEPTS.values()) for (const n of [c.name, c.id.replace(/-/g, ' '), ...c.aliases]) { const k = kb.norm(n); if (k.length >= 3 && !STRICT.has(k)) STRICT.set(k, c.id); } }
  return [...new Set(words.map((w) => STRICT.get(kb.norm(w))).filter(Boolean))];
}

/* ---------------- the inventory ---------------- */

function inventory(root, files, tree) {
  const manifests = readManifests(root, tree);
  const declared = new Map();
  for (const m of manifests) for (const d of m.deps) (declared.get(m.eco) || declared.set(m.eco, []).get(m.eco)).push({ ...d, manifest: m.path });
  // What counts as this repository's own code.
  const selfNames = new Set(manifests.map((m) => m.self).filter(Boolean));
  const tsPaths = [];
  for (const p of tree.filter((x) => /(^|\/)[jt]sconfig(\.\w+)?\.json$/.test(x))) {
    const j = json((read(root, p) || '').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
    for (const k of Object.keys(j?.compilerOptions?.paths || {})) tsPaths.push(k.replace(/\/?\*$/, ''));
  }
  const localNames = new Set();
  for (const p of tree) { const parts = p.split('/'); for (let i = 0; i < Math.min(parts.length, 4); i++) localNames.add(parts[i].replace(/\.(py|rs)$/, '')); }
  const ctx = {
    declared, selfNames,
    aliases: [...selfNames, ...tsPaths].filter(Boolean),
    localNames,
    goSelf: manifests.filter((m) => m.eco === 'go' && m.self).map((m) => m.self),
    goMods: (declared.get('go') || []).map((d) => d.name).sort((a, b) => b.length - a.length),
    javaSelf: [...new Set(Object.values(files).filter((f) => /^(java|kotlin|csharp|scala)$/.test(f.lang)).map((f) => (read(root, f.path) || '').match(/^\s*(?:package|namespace)\s+([\w.]+)/m)?.[1]).filter(Boolean).map((p) => p.split('.').slice(0, 2).join('.')))],
    phpSelf: manifests.flatMap((m) => m.ns || []),
  };
  const info = installedInfo(root, manifests);
  const libs = new Map();
  const keyOf = (eco, name) => eco + ':' + name;
  const entry = (eco, name) => libs.get(keyOf(eco, name)) || libs.set(keyOf(eco, name), { name, eco, files: new Set(), uses: [], names: new Map() }).get(keyOf(eco, name));
  for (const f of Object.values(files)) {
    for (const imp of f.imports || []) {
      const pk = packageOf(imp, f.lang || 'javascript', ctx);
      if (!pk || pk.local) continue;
      const d = pk.std ? null : declaredFor(pk, ctx);
      const e = entry(pk.eco, d ? d.name : pk.name);
      if (pk.std) e.std = true;
      if (pk.mod || pk.pkg) e.spec ||= pk.mod || pk.pkg;
      e.files.add(f.path);
      if (e.uses.length < 12) e.uses.push({ file: f.path, line: imp.line });
      for (const n of imp.names || []) { const k = typeof n === 'string' ? n : n.imported; if (k && k !== '*' && k !== 'default') e.names.set(k, (e.names.get(k) || 0) + 1); }
    }
  }
  // Declared packages: version, dev or runtime, and the ones nothing imports.
  for (const [eco, list] of declared) for (const d of list) {
    const e = libs.get(keyOf(eco, d.name)) || (d.indirect ? null : entry(eco, d.name));
    if (!e) continue;
    e.version ||= d.version; e.dev = e.dev === undefined ? d.dev : e.dev && d.dev; e.manifests = [...new Set([...(e.manifests || []), d.manifest])];
    if (d.peer) e.peer = true;
  }
  // Declared but never imported: often still used, from a script tag, a served path, a config file
  // or a package.json script ("tsc", "eslint ."). Look for the name in the repository's own text.
  const unusedNow = [...libs.values()].filter((e) => !e.std && !e.files.size && e.manifests);
  if (unusedNow.length) {
    const texts = [];
    let budget = 8 * 1024 * 1024;
    for (const p of tree) {
      if (budget <= 0 || texts.length > 4000) break;
      if (/(^|\/)(node_modules|vendor|\.venv|venv|dist|build|target)\/|(lock|\.lock)$|-lock\.(json|yaml)$|\.(png|jpe?g|gif|ico|svg|woff2?|ttf|wasm|zip|gz|pdf|mp4|lockb)$/i.test(p)) continue;
      let st; try { st = fs.statSync(path.join(root, p)); } catch { continue; }
      if (st.size > 400000) continue;
      const t = read(root, p); if (t == null) continue;
      budget -= t.length; texts.push([p, t]);
    }
    const scripts = manifests.filter((m) => m.eco === 'npm').map((m) => JSON.stringify(json(read(root, m.path))?.scripts || {})).join(' ');
    for (const e of unusedNow) {
      const esc = e.name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      const re = new RegExp(`(^|[^\\w@-])${esc}([^\\w-]|$)`);
      const bin = e.eco === 'npm' ? { typescript: 'tsc', 'tree-sitter-cli': 'tree-sitter' }[e.name] : null;
      if (re.test(scripts) || (bin && new RegExp(`\\b${bin}\\b`).test(scripts))) { e.elsewhere = { file: 'package.json', how: 'a package.json script' }; continue; }
      for (const [p, t] of texts) {
        if (e.manifests.includes(p)) continue;
        const m = re.exec(t);
        if (m) { e.elsewhere = { file: p, line: t.slice(0, m.index).split('\n').length, how: /\.html?$/.test(p) ? 'a page' : /\.(json|ya?ml|toml|cfg|ini|rc)$|rc(\.\w+)?$|config/i.test(p) ? 'a config file' : 'a path or name in the code' }; break; }
      }
    }
  }
  const out = [];
  for (const e of libs.values()) {
    const lib = e.std ? null : kb.libFor(e.spec || e.name) || kb.libFor(e.name) || (e.eco === 'pypi' ? [...kb.LIBS.values()].find((l) => l.eco === 'python' && pyNorm(l.name) === pyNorm(e.name)) : null);
    const own = e.std || lib?.what ? null : info(e.eco, e.name);
    const imported = e.files.size > 0;
    const status = e.std ? 'std' : !imported ? (e.elsewhere ? 'elsewhere' : 'unused') : e.manifests ? 'used' : (manifests.some((m) => m.eco === e.eco) && /^(npm|pypi|go|cargo|gem|pub)$/.test(e.eco)) ? 'undeclared' : 'used';
    const concepts = [...new Set([...(lib && !/standard library/i.test(lib.category) ? lib.concepts : []), ...strictConcepts(own?.keywords || [])])];
    out.push({
      id: keyOf(e.eco, e.name), name: e.name, eco: e.eco, std: !!e.std, status, version: e.version || null, dev: !!e.dev, peer: !!e.peer,
      manifests: e.manifests || [], elsewhere: e.elsewhere || null, files: [...e.files].slice(0, 60), fileCount: e.files.size, uses: e.uses,
      names: [...e.names].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([n]) => n),
      what: lib?.what || own?.what || '', whatFrom: lib?.what ? 'catalog' : own?.what ? 'package' : null, category: lib?.category || (e.std ? 'Built into the language' : null),
      docs: e.std ? stdDocs(e.eco, e.name) : lib?.docs || own?.home || registry(e.eco, e.name), registry: e.std ? null : registry(e.eco, e.name),
      lib: lib?.id || null, concepts, installed: own?.installed || null,
    });
  }
  out.sort((a, b) => (a.std - b.std) || (b.fileCount - a.fileCount) || a.name.localeCompare(b.name));
  return {
    manifests: manifests.map((m) => ({ path: m.path, eco: m.eco, count: m.deps.length })),
    libs: out,
    ecosystems: Object.fromEntries([...new Set(out.map((l) => l.eco))].map((e) => [e, ECO_NAME[e] || e])),
  };
}

module.exports = { inventory, readManifests, packageOf, toml, pep508, registry, PY_STD, NODE_STD };
