// Facts about a repository that help a newcomer find their way, all found without AI:
//   settings  - environment variables the code reads, where, and whether an example file documents them
//   ways      - how the program is entered: web routes, commands and options, package binaries
//   files     - the project's own config and tooling files, each with what it controls
//   glossary  - the repository's own words (domain vocabulary), where they show and what defines them
const fs = require('fs');
const path = require('path');

const read = (root, p) => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { return null; } };

// Never the real .env (it holds secrets): only example and template files and the docs.
const EXAMPLE_ENV = /(^|\/)(\.env\.(example|sample|template|dist|defaults)|example\.env|env\.example|\.env-example|sample\.env)$/i;
function settings(graph, root) {
  const by = new Map();
  for (const f of Object.values(graph.files)) for (const e of f.env || []) {
    const s = by.get(e.name) || by.set(e.name, { name: e.name, uses: [] }).get(e.name);
    if (s.uses.length < 12) s.uses.push({ file: f.path, line: e.line });
  }
  if (!by.size) return [];
  const docs = (graph.tree || []).filter((p) => EXAMPLE_ENV.test(p) || /(^|\/)(README|CONTRIBUTING|INSTALL|SETUP|CONFIG\w*)(\.\w+)?$/i.test(p) || /(^|\/)docs?\/.*\.(md|rst|txt)$/i.test(p)).slice(0, 60);
  const texts = docs.map((p) => [p, read(root, p) || '']);
  for (const s of by.values()) {
    const re = new RegExp(`\\b${s.name}\\b`);
    for (const [p, t] of texts) {
      const m = re.exec(t); if (!m) continue;
      const line = t.slice(0, m.index).split('\n').length;
      s.documented = { file: p, line };
      // An example value (only from example files, never from a real .env).
      if (EXAMPLE_ENV.test(p)) { const v = t.split('\n')[line - 1].match(new RegExp(`^\\s*(?:export\\s+)?${s.name}\\s*=\\s*(.*)$`)); if (v) s.example = v[1].replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').slice(0, 80); }
      break;
    }
    // What it is for, from its name.
    s.kind = /^(CI|GITHUB_(ACTIONS|WORKSPACE|SHA|REF|REF_NAME|REPOSITORY|EVENT_NAME|EVENT_PATH|RUN_ID|RUN_NUMBER|OUTPUT|ENV|STEP_SUMMARY|ACTOR)|PATH|HOME|USER|USERNAME|SHELL|TERM|LANG|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAMFILES|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|XDG_\w+)$/i.test(s.name) ? 'system' : /KEY|TOKEN|SECRET|PASSWORD|PASS\b|PWD|CREDENTIAL|AUTH/i.test(s.name) ? 'secret' : /URL|URI|HOST|ENDPOINT|DOMAIN|ORIGIN|ADDR/i.test(s.name) ? 'address'
      : /PORT$/i.test(s.name) ? 'port' : /DEBUG|VERBOSE|LOG|TRACE/i.test(s.name) ? 'logging' : /^(NODE_ENV|ENV|APP_ENV|ENVIRONMENT|FLASK_ENV|RAILS_ENV)$/i.test(s.name) ? 'mode'
      : /PATH|DIR|FILE|HOME|ROOT/i.test(s.name) ? 'path' : /TIMEOUT|LIMIT|MAX|MIN|SIZE|COUNT|TTL|RETRIES|CONCURRENCY/i.test(s.name) ? 'limit' : 'option';
  }
  for (const s of by.values()) if (s.kind === 'secret') delete s.example;
  return [...by.values()].sort((a, b) => (a.kind === 'system') - (b.kind === 'system') || b.uses.length - a.uses.length || a.name.localeCompare(b.name));
}

function ways(graph, root) {
  const out = [];
  const fnAt = (f, line) => f.functions.filter((fn) => line >= fn.line && line <= (fn.end || fn.line)).sort((a, b) => (a.end - a.line) - (b.end - b.line))[0];
  for (const f of Object.values(graph.files)) for (const w of f.ways || []) {
    if (w.kind !== 'route' ? !w.name : w.path == null) continue;
    const fn = fnAt(f, w.line);
    // A handler on the same line ("app.get('/x', listUsers)") or the function right below a decorator.
    let handler = w.handler || null;
    if (!handler && w.kind === 'route') {
      const below = f.functions.find((g) => g.line > w.line && g.line <= w.line + 3);
      handler = below ? below.name : null;
    }
    const method = w.method === 'ANY' && /^do_(GET|POST|PUT|PATCH|DELETE)$/.test((fn?.name || '').split('.').pop()) ? fn.name.split('.').pop().slice(3) : w.method;
    out.push({ kind: w.kind, method: method || null, path: w.path ?? null, name: w.name || null, file: f.path, line: w.line, fn: handler || fn?.name || null });
  }
  // Commands a package installs (package.json "bin").
  for (const p of (graph.tree || []).filter((x) => /(^|\/)package\.json$/.test(x) && !/node_modules|fixture/.test(x))) {
    let j; try { j = JSON.parse(read(root, p) || ''); } catch { continue; }
    const bin = typeof j.bin === 'string' ? { [j.name]: j.bin } : j.bin || {};
    for (const [name, target] of Object.entries(bin)) out.push({ kind: 'bin', name, file: path.posix.join(path.posix.dirname(p), target).replace(/^\.\//, ''), line: 1, fn: null });
  }
  // Same route listed twice (two patterns on one line) once.
  const seen = new Set();
  return out.filter((w) => { const k = [w.kind, w.method, w.path, w.name, w.file].join('|'); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 300);
}

// Project files a newcomer meets and what each one controls.
const KNOWN = [
  [/(^|\/)package\.json$/, 'Node package: name, scripts you can run, and the libraries it needs'],
  [/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/, 'Exact library versions, written by the package manager. Do not edit by hand'],
  [/(^|\/)tsconfig(\.\w+)?\.json$/, 'TypeScript settings: how strict the type checks are and what gets compiled'],
  [/(^|\/)jsconfig\.json$/, 'Editor settings for JavaScript: path aliases and checks'],
  [/(^|\/)(\.eslintrc(\.\w+)?|eslint\.config\.\w+)$/, 'ESLint rules: which code patterns are flagged'],
  [/(^|\/)(\.prettierrc(\.\w+)?|prettier\.config\.\w+)$/, 'Prettier settings: how code is formatted'],
  [/(^|\/)biome\.jsonc?$/, 'Biome settings: lint and format rules'],
  [/(^|\/)\.editorconfig$/, 'Indent and line ending rules every editor follows'],
  [/(^|\/)(vite|webpack|rollup|esbuild|next|nuxt|svelte|astro|remix|tailwind|postcss|babel)\.config\.\w+$|(^|\/)\.babelrc$/, 'Build tool settings: how the app is bundled and served'],
  [/(^|\/)(jest|vitest|playwright|cypress|karma|mocha)\.config\.\w+$|(^|\/)\.mocharc(\.\w+)?$/, 'Test runner settings: where tests live and how they run'],
  [/(^|\/)\.nvmrc$|(^|\/)\.node-version$|(^|\/)\.tool-versions$|(^|\/)\.python-version$|(^|\/)\.ruby-version$/, 'The language version to install'],
  [/(^|\/)pyproject\.toml$/, 'Python project: name, dependencies and tool settings (pytest, ruff, black)'],
  [/(^|\/)requirements[\w.-]*\.txt$/, 'Python libraries to install with pip'],
  [/(^|\/)(setup\.py|setup\.cfg)$/, 'How the Python package is built and installed'],
  [/(^|\/)(Pipfile|poetry\.lock|uv\.lock)$/, 'Python dependencies and their locked versions'],
  [/(^|\/)(tox\.ini|noxfile\.py|pytest\.ini|conftest\.py)$/, 'Python test settings and shared test fixtures'],
  [/(^|\/)(\.flake8|ruff\.toml|\.ruff\.toml|\.pylintrc|mypy\.ini)$/, 'Python lint and type check rules'],
  [/(^|\/)go\.mod$/, 'Go module: its import path and the modules it needs'],
  [/(^|\/)go\.sum$/, 'Checksums of Go modules. Written by Go, not by hand'],
  [/(^|\/)Cargo\.toml$/, 'Rust crate: name, dependencies and build features'],
  [/(^|\/)Cargo\.lock$/, 'Exact Rust crate versions. Written by Cargo'],
  [/(^|\/)(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties)$/, 'Java or Kotlin build: dependencies and build steps'],
  [/\.(sln|csproj|fsproj)$/, '.NET project: what is compiled and its packages'],
  [/(^|\/)(Gemfile|Gemfile\.lock)$/, 'Ruby libraries (gems) the project needs'],
  [/(^|\/)composer\.(json|lock)$/, 'PHP libraries the project needs'],
  [/(^|\/)(Makefile|justfile|Taskfile\.ya?ml)$/, 'Shortcuts for common tasks: run make or just with a target name'],
  [/(^|\/)(CMakeLists\.txt|meson\.build|configure\.ac)$/, 'How the C or C++ code is built'],
  [/(^|\/)Dockerfile[\w.-]*$/, 'How to build a container image that runs the app'],
  [/(^|\/)(docker-)?compose\.ya?ml$|(^|\/)docker-compose[\w.-]*\.ya?ml$/, 'Runs the app with its services (database, cache) in containers'],
  [/(^|\/)\.dockerignore$/, 'Files left out of the container image'],
  [/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/, 'GitHub Actions: checks that run on every push or pull request'],
  [/(^|\/)(\.gitlab-ci\.yml|\.circleci\/config\.yml|azure-pipelines\.yml|Jenkinsfile|\.travis\.yml)$/, 'Continuous integration: checks that run on every change'],
  [/(^|\/)\.github\/(PULL_REQUEST_TEMPLATE|pull_request_template)(\.md|\/)/i, 'What a pull request description should contain'],
  [/(^|\/)\.github\/ISSUE_TEMPLATE\//, 'Forms for reporting bugs and asking for features'],
  [/(^|\/)(CODEOWNERS|\.github\/CODEOWNERS)$/, 'Who reviews changes to each part'],
  [/(^|\/)\.github\/dependabot\.ya?ml$|(^|\/)renovate\.json$/, 'Automatic library update pull requests'],
  [/(^|\/)\.pre-commit-config\.yaml$|(^|\/)\.husky\//, 'Checks that run before each commit'],
  [/(^|\/)\.gitignore$/, 'Files git does not track (build output, secrets, caches)'],
  [/(^|\/)\.gitattributes$/, 'How git treats some files (line endings, large files)'],
  [/(^|\/)\.env\.(example|sample|template)$/, 'The settings to copy into your own .env file'],
  [/(^|\/)(CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|CHANGELOG|LICENSE|AUTHORS)(\.\w+)?$/i, 'Project rules and history: how to contribute, behave, report issues, what changed'],
  [/(^|\/)(vercel\.json|netlify\.toml|fly\.toml|render\.yaml|app\.yaml|Procfile|serverless\.ya?ml)$/, 'How and where the app is deployed'],
  [/(^|\/)(\.vscode|\.idea)\//, 'Editor settings shared by the team'],
  [/(^|\/)(mkdocs\.yml|docusaurus\.config\.\w+|conf\.py|\.readthedocs\.ya?ml)$/, 'How the documentation site is built'],
];
function projectFiles(graph) {
  const out = [];
  for (const p of graph.tree || []) {
    if (/node_modules|(^|\/)(vendor|dist|build)\//.test(p)) continue;
    const k = KNOWN.find(([re]) => re.test(p));
    if (k) out.push({ file: p, what: k[1] });
    if (out.length >= 120) break;
  }
  return out;
}

// The repository's own vocabulary: words from its identifiers that many files share and that are
// not ordinary programming words. "Defined by" is a function, class or file named after the word.
const COMMON = new Set(('get set add has new old use make run read write load save init start stop end open close call send emit find list item items data value values '
  + 'key keys name names type types kind id ids index count size len length num number str string text line lines word words char chars file files path paths dir '
  + 'node nodes edge edges root parent child children left right first last next prev current temp tmp result results res req request response out input output '
  + 'args arg param params opts options option config conf settings env error err errors msg message info warn debug log logs test tests spec mock fn func function '
  + 'method class obj object array arr map maps list dict hash set sets tree queue stack buf buffer bytes byte bool true false null none undefined self this that '
  + 'main app src lib util utils helper helpers handler handle handlers callback cb done next promise async await sync event events listener on off update updates '
  + 'create delete remove insert append push pop shift slice split join parse format render build check is to of in by at for from with and or not if else return '
  + 'max min sum avg total all any each some one two three new old base default local global public private static const let var ok yes no do go top bottom '
  + 'html css json xml url uri http https api api_ js ts py go rb rs java cs php cpp row rows col cols column columns cell cells table tables field fields entry entries '
  + 'source target from dest src dst pos position offset start stop begin step state status mode flag flags label labels title body head tail view views page pages '
  + 'user users time date now ms sec seconds timeout delay wait loop iter iterator range len idx pos key val acc tmp cur out ret new prev el elem element elements '
  + 'module modules package packages version path import export exports require props prop ref refs ctx context store cache info meta extra tag tags group groups '
  + 'box size width height color style styles text image img icon btn button link links click show hide toggle select selected active open closed filter sort '
  + 'match matches pattern re regex replace trim lower upper case cases char code codes line col abc foo bar baz test assert expect should equal equals there here '
  + 'only also more less full empty clear reset sub super inner outer before after above below inside outside up down top over under into onto per via').split(' '));
function glossary(graph, parsed = {}) {
  const df = new Map(), tf = new Map(), where = new Map(), forms = new Map();
  const files = Object.values(graph.files);
  for (const f of files) {
    const seen = new Set();
    // Identifier counts from the parse; files without them (some languages) use their function and call names.
    const own = new Set([...f.functions.flatMap((fn) => [fn.name.split('.').pop(), ...String(fn.params || '').split(/[^\w$]+/)]), ...Object.keys(f.state || {}), ...Object.keys(f.exports || {})]);
    const idc0 = parsed[f.path]?.idCount || f.idCount || Object.fromEntries([...f.functions.map((fn) => fn.name.split('.').pop()), ...f.functions.flatMap((fn) => fn.calls || [])].map((n) => [String(n).split('.').pop(), 1]));
    const idc = Object.fromEntries(Object.entries(idc0).filter(([k]) => own.has(k)));
    for (const [ident, n] of Object.entries(idc)) {
      for (const w0 of ident.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_$\d]+/)) {
        const w = w0.toLowerCase();
        if (w.length < 4 || COMMON.has(w) || COMMON.has(w.replace(/s$/, '')) || /^(.)\1+$/.test(w)) continue;
        tf.set(w, (tf.get(w) || 0) + n);
        if (!seen.has(w)) { seen.add(w); df.set(w, (df.get(w) || 0) + 1); }
        const wm = where.get(w) || where.set(w, new Map()).get(w); wm.set(f.path, (wm.get(f.path) || 0) + n);
        const fm = forms.get(w) || forms.set(w, new Map()).get(w); if (ident.length <= 40) fm.set(ident, (fm.get(ident) || 0) + n);
      }
    }
  }
  // Merge plurals into the singular.
  for (const w of [...df.keys()]) if (w.endsWith('s') && df.has(w.slice(0, -1))) {
    const s = w.slice(0, -1);
    df.set(s, Math.max(df.get(s), df.get(w))); tf.set(s, tf.get(s) + tf.get(w));
    for (const [p, n] of where.get(w)) where.get(s).set(p, (where.get(s).get(p) || 0) + n);
    for (const [p, n] of forms.get(w)) forms.get(s).set(p, (forms.get(s).get(p) || 0) + n);
    df.delete(w);
  }
  const minDf = files.length >= 12 ? 2 : 1;
  const words = [...df].filter(([w, d]) => d >= minDf && tf.get(w) >= 4).map(([w, d]) => [w, d * Math.log2(1 + tf.get(w))]).sort((a, b) => b[1] - a[1]).slice(0, 40);
  const defs = new Map();
  for (const f of files) {
    const b = path.posix.basename(f.path).replace(/\.\w+$/, '').toLowerCase().replace(/[-_]/g, '');
    if (!defs.has(b)) defs.set(b, { file: f.path });
    for (const fn of f.functions) { const k = fn.name.split('.').pop().toLowerCase(); if (!defs.has(k) || (fn.kind === 'class' && !defs.get(k).fn)) defs.set(k, { file: f.path, fn: fn.name, line: fn.line }); }
  }
  return words.map(([w]) => ({
    word: w,
    files: [...where.get(w)].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([p]) => p), fileCount: where.get(w).size,
    forms: [...forms.get(w)].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([i]) => i),
    defined: defs.get(w) || null,
  }));
}

function addAll(graph, root, parsed) {
  graph.settings = settings(graph, root);
  graph.ways = ways(graph, root);
  graph.projectFiles = projectFiles(graph);
  graph.glossary = glossary(graph, parsed);
}

module.exports = { addAll, settings, ways, projectFiles, glossary, EXAMPLE_ENV };
