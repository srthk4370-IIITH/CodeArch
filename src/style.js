// Facts a contributor needs before touching a file, read once at parse time (cached with the parse):
//   todos: TODO / FIXME / HACK / XXX comments with their line (small, known pieces of work);
//   style: how the file is written (indent, quotes, semicolons), so a change can match it.
const TODO = /(?:\/\/|#|\/\*|\*|--|<!--)\s*\b(TODO|FIXME|HACK|XXX|BUG)\b[\s:(\-]*(?:[^)]*\)\s*:?\s*)?(.*)$/;

// process.env.X, import.meta.env.X, os.environ["X"], os.getenv("X"), System.getenv("X"), env::var("X"), ENV["X"], getenv("X")...
const ENV = [
  /\bprocess\.env\.([A-Za-z_]\w*)/g, /\bprocess\.env\[\s*['"`](\w+)['"`]\s*\]/g, /\bimport\.meta\.env\.([A-Za-z_]\w*)/g, /\bDeno\.env\.get\(\s*['"](\w+)['"]/g, /\bBun\.env\.([A-Za-z_]\w*)/g,
  /\bos\.environ(?:\.get)?\s*[[(]\s*['"](\w+)['"]/g, /\bos\.getenv\(\s*['"](\w+)['"]/g, /\benviron\.get\(\s*['"](\w+)['"]/g, /\bconfig\(\s*['"]([A-Z_][A-Z0-9_]+)['"]/g,
  /\bSystem\.getenv\(\s*"(\w+)"/g, /\bEnvironment\.GetEnvironmentVariable\(\s*"(\w+)"/g, /\b(?:std::)?env::var(?:_os)?\(\s*"(\w+)"/g, /\bos\.(?:Getenv|LookupEnv)\(\s*"(\w+)"/g,
  /\bENV(?:\.fetch)?\s*[[(]\s*['"](\w+)['"]/g, /\bgetenv\(\s*['"](\w+)['"]/g, /\$_ENV\[\s*['"](\w+)['"]/g, /\benv\(\s*['"]([A-Z_][A-Z0-9_]+)['"]/g,
];
// Web routes (Express, Fastify, Koa, Hono, Flask, FastAPI, Django, Spring, Gin, net/http, Rails, Laravel) and commands (commander, yargs, argparse, click, typer, cobra).
const HTTP = 'get|post|put|patch|delete|head|options|all';
const WAYS = [
  ['route', /^\s*@\w+\.(route|get|post|put|patch|delete|websocket)\(\s*['"]([^'"]*)['"](?:.*methods\s*=\s*\[([^\]]*)\])?/, (m) => ({ method: m[1] === 'route' ? (m[3] ? m[3].replace(/['"\s]/g, '').toUpperCase() : 'GET') : m[1] === 'websocket' ? 'WS' : m[1].toUpperCase(), path: m[2] })],
  ['route', new RegExp(`\\b(?:app|router|server|api|routes|r|e|g|fastify|hono|blueprint|bp)\\.(${HTTP}|route|use|handle|handlefunc|GET|POST|PUT|PATCH|DELETE)\\(\\s*['"\`](\\/[^'"\`]*)['"\`]`, 'i'), (m) => ({ method: /^(use|route|handle|handlefunc|all)$/i.test(m[1]) ? 'ANY' : m[1].toUpperCase(), path: m[2] })],
  ['route', /^\s*(?:re_)?path\(\s*r?['"]([^'"]*)['"]\s*,\s*([\w.]+)/, (m) => ({ method: 'ANY', path: '/' + m[1].replace(/^\^|\$$/g, ''), handler: m[2] })],
  ['route', /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?"([^"]*)"/, (m) => ({ method: m[1] === 'Request' ? 'ANY' : m[1].toUpperCase(), path: m[2] })],
  ['route', /\bhttp\.HandleFunc\(\s*"([^"]+)"/, (m) => ({ method: 'ANY', path: m[1] })],
  ['route', /^\s*(get|post|put|patch|delete)\s+['"](\/[^'"]*)['"]\s*(?:,|=>|to:)/, (m) => ({ method: m[1].toUpperCase(), path: m[2] })],
  ['route', /\bRoute::(get|post|put|patch|delete|any)\(\s*['"]([^'"]+)['"]/, (m) => ({ method: m[1].toUpperCase(), path: m[2] })],
  ['command', /\.command\(\s*['"`]([\w:-]+)(?:\s[^'"`]*)?['"`]/, (m) => ({ name: m[1] })],
  ['command', /\.add_parser\(\s*['"]([\w:-]+)['"]/, (m) => ({ name: m[1] })],
  ['command', /^\s*@(?:\w+\.)?command\((?:\s*(?:name\s*=\s*)?['"]([\w:-]+)['"])?/, (m, lines, i) => ({ name: m[1] || (lines.slice(i + 1, i + 4).join('\n').match(/def\s+(\w+)/)?.[1] || '').replace(/_/g, '-') || null })],
  ['command', /\bUse:\s*"([\w:-]+)/, (m) => ({ name: m[1] })],
  ['route', /\b(?:pathname|path|url|p|route|req\.url|request\.path)\s*===?\s*['"`](\/[\w/:.{}-]*)['"`]/, (m, lines, i) => ({ method: (lines[i].match(/method\s*===?\s*['"](\w+)['"]/) || [])[1] || 'ANY', path: m[1] })],
  ['option', /\.(?:add_argument|option|requiredOption)\(\s*['"`](-{1,2}[\w-]+)/, (m) => ({ name: m[1] })],
  ['option', /^\s*@click\.option\(\s*['"](-{1,2}[\w-]+)/, (m) => ({ name: m[1] })],
];

function annotate(file, src, ext) {
  if (!file || !src) return;
  const lines = String(src).split('\n');
  const todos = [];
  for (let i = 0; i < lines.length && todos.length < 30; i++) {
    const m = lines[i].match(TODO);
    if (m && !/['"`].*\b(TODO|FIXME)\b.*['"`]/.test(lines[i].slice(0, lines[i].indexOf(m[1])))) todos.push({ line: i + 1, tag: m[1], text: (m[2] || '').replace(/\*\/\s*$|-->\s*$/, '').trim().slice(0, 200) });
  }
  if (todos.length) file.todos = todos; else delete file.todos;
  // Indent: the most common step between indented lines; quotes and semicolons for C-like code.
  const steps = {}; let tabs = 0, single = 0, double = 0, semi = 0, code = 0, long = 0;
  let prev = 0;
  for (const l of lines) {
    if (!l.trim()) continue;
    code++;
    if (l.length > 100) long++;
    if (/^\t/.test(l)) { tabs++; continue; }
    const n = l.match(/^ */)[0].length;
    if (n > prev && n - prev <= 8) steps[n - prev] = (steps[n - prev] || 0) + 1;
    prev = n;
    single += (l.match(/'[^'\n]*'/g) || []).length;
    double += (l.match(/"[^"\n]*"/g) || []).length;
    if (/;\s*(\/\/.*)?$/.test(l)) semi++;
  }
  // Settings the code reads from the environment, and the ways into the program (web routes, commands).
  const env = [], ways = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 400) continue;
    for (const re of ENV) for (const m of l.matchAll(re)) if (env.length < 60 && /^[A-Z_][A-Z0-9_]{1,60}$/.test(m[1]) && !env.some((e) => e.name === m[1] && e.line === i + 1)) env.push({ name: m[1], line: i + 1 });
    if (ways.length >= 80 || /^\s*(\/\/|#(?!\[)|\*|\/\*|--|<!--)/.test(l)) continue;
    for (const [kind, re, pick] of WAYS) {
      const m = l.match(re);
      if (!m) continue;
      // Inside a string (an example in a message), not code.
      if (((l.slice(0, m.index).replace(/\\./g, '').match(/['"`]/g) || []).length) % 2) break;
      const w = pick(m, lines, i); if (w) ways.push({ kind, ...w, line: i + 1 }); break;
    }
  }
  if (env.length) file.env = env; else delete file.env;
  if (ways.length) file.ways = ways; else delete file.ways;
  const step = Object.entries(steps).sort((a, b) => b[1] - a[1])[0]?.[0];
  file.style = {
    indent: tabs > code / 3 ? 'tabs' : step ? `${step} spaces` : null,
    quotes: single + double < 5 ? null : single > double * 1.5 ? 'single' : double > single * 1.5 ? 'double' : 'mixed',
    semicolons: /^(m?[jt]sx?|cjs|mts|cts)$/.test(ext) ? (semi > code * 0.3 ? 'yes' : 'no') : null,
    long: code ? Math.round((100 * long) / code) : 0,
  };
}

module.exports = { annotate };
