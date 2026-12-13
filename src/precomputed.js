// Answers to the questions every newcomer asks first, written from the code map when the analysis finishes
// (no model): how to run it, where it starts, where its configuration lives, where the tests are, what the
// main sections are. They go into the answer cache (src/qcache.js), so asking costs nothing and shows at once.
// canon(question) maps the many ways of asking onto one saved question.
const path = require('path');

const KEYS = {
  run: { q: 'How do I run this project?' },
  entry: { q: 'Where does this project start?' },
  config: { q: 'Where does the configuration live?' },
  tests: { q: 'Where are the tests?' },
  sections: { q: 'What are the main sections of this project?' },
};

// Which saved question a free-form one means, or null. Only short, general questions qualify: a question that
// names a function or file is about that place and goes to the usual path.
function canon(question) {
  const q = String(question || '').trim().toLowerCase().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
  if (q.length < 6 || q.length > 90 || /[`/\\]|\w\.\w{1,4}\b|\w\(\)/.test(q)) return null;
  if (/\btests?\b|\btest (suite|files?|folders?|directory)\b|\bspecs?\b/.test(q) && /\b(where|which|how|what|find|run|write|located?|live)\b/.test(q)) return KEYS.tests.q;
  if (/\b(config\w*|settings?|env(ironment)?( vars?| variables?| files?)?|\.env|options)\b/.test(q) && /\b(where|which|what|how|find|live|stored|located?|set|change)\b/.test(q) && !/\bhow does\b/.test(q)) return KEYS.config.q;
  if (/\b(where (does|do|did) (it|this|the \w+)?\s?(start|begin|boot)|entry ?points?|starting point|main (file|function|module)|where (is|are) (the )?(main|entry)|what (runs|starts|executes) first|where to start reading|where do i (start|begin))\b/.test(q)) return KEYS.entry.q;
  if (/\b(how (do|can|could|should|would|to) (i|we|you|one)?\s?(run|start|launch|boot|install|build|set ?up|get (it|this) (running|working|started))|how (is|are) (it|this|the \w+) (run|started|launched|built|installed)|getting started|set ?up|install(ation)?|run (it|this|locally))\b/.test(q)) return KEYS.run.q;
  if (/\b((main|major|key|top|big|biggest|important) (sections?|parts?|areas?|modules?|components?|pieces)|(sections?|parts?|areas?|modules?|components?) of (the|this)|(structure|architecture|layout|organi[sz]ation|overview) of (the|this)|how is (it|this|the \w+) (organi[sz]ed|structured|laid out|split)|what('s| is| are) (in|inside) (this|the) (repo\w*|project|codebase))\b/.test(q)) return KEYS.sections.q;
  return null;
}

const code = (s) => '`' + s + '`';
const one = (t, n = 140) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).replace(/\s\S*$/, '') + '...' : s; };
// Launchers first (bin/, then main/index/cli/server), then the rest by how much leans on them.
const launcher = (p) => (/^bin\//.test(p) ? 3 : /^(src\/)?(main|index|app|cli|server)\.\w+$/.test(p) ? 2 : /(^|\/)(main|cli)\.\w+$/.test(p) ? 1 : 0);
const entries = (g) => Object.values(g.files).filter((f) => f.entry && !/(^|\/)(tests?|scripts?|bench|benchmarks?|examples?|lab)\//.test(f.path))
  .sort((a, b) => launcher(b.path) - launcher(a.path) || (b.dependents?.length || 0) - (a.dependents?.length || 0) || (a.path < b.path ? -1 : 1));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function run(g) {
  const steps = g.setup?.steps || [];
  const ent = entries(g).slice(0, 3);
  if (!steps.length && !ent.length) return null;
  const out = ['**How to run it**', ''];
  for (const s of steps) out.push(`- ${s.label}: ${code(s.cmd)}${s.note ? ` (${one(s.note, 80)})` : ''}`);
  if (ent.length) out.push('', `It starts from ${ent.map((f) => code(f.path)).join(', ')}.`);
  if (g.setup?.contributing) out.push('', `More in ${code(g.setup.contributing)}.`);
  return { text: out.join('\n'), deps: ent.map((f) => ({ file: f.path })) };
}

function entry(g) {
  const ent = entries(g).slice(0, 6);
  if (!ent.length) return null;
  const starts = (f) => (f.functions || []).filter((fn) => /^(main|start|run|init|boot|serve|app|bootstrap|cli)$/i.test(fn.name.split('.').pop()))[0];
  const out = ['**Where it starts**', ''];
  for (const f of ent) {
    const m = starts(f);
    out.push(`- ${code(f.path + (m ? ':' + m.line : ''))}${m ? ` (${code(m.name)})` : ''}${f.header ? `: ${one(f.header, 110)}` : f.llm || f.summary ? `: ${one(f.llm || f.summary, 110)}` : ''}`);
  }
  const first = ent[0];
  if (first.deps?.length) out.push('', `${code(first.path)} pulls in ${first.deps.slice(0, 5).map(code).join(', ')}${first.deps.length > 5 ? ` and ${first.deps.length - 5} more` : ''}, a good place to follow the code from.`);
  return { text: out.join('\n'), deps: ent.map((f) => ({ file: f.path })) };
}

const CONFIG_FILE = /(^|\/)(\.env(\.[\w-]+)?|[\w.-]*config[\w.-]*\.(js|cjs|mjs|ts|json|ya?ml|toml|ini|py|rb)|settings\.(js|ts|json|ya?ml|py|toml)|[\w-]+rc(\.(js|json|ya?ml))?|tsconfig[\w.-]*\.json|docker-compose[\w.-]*\.ya?ml|Dockerfile|Makefile|pyproject\.toml|Cargo\.toml|go\.mod|package\.json|application\.(properties|ya?ml))$/i;
function config(g) {
  const vars = (g.settings || []).slice(0, 12);
  const files = [...new Set([...(g.tree || []), ...(g.projectFiles || []).map((p) => p.file)])].filter((p) => CONFIG_FILE.test(p) && !/node_modules|(^|\/)(tests?|fixtures?)\//.test(p)).slice(0, 10);
  if (!vars.length && !files.length) return null;
  const out = ['**Where the configuration lives**', ''];
  if (files.length) { out.push('Files:'); for (const p of files) out.push(`- ${code(p)}${(g.projectFiles || []).find((x) => x.file === p)?.what ? `: ${one(g.projectFiles.find((x) => x.file === p).what, 90)}` : ''}`); }
  if (vars.length) {
    out.push('', `Settings the code reads from the environment (${g.settings.length}${g.settings.length > vars.length ? ', first ' + vars.length : ''}):`);
    for (const v of vars) { const u = v.uses?.[0]; out.push(`- ${code(v.name)}${u ? ` read in ${code(u.file + ':' + u.line)}` : ''}${v.documented ? ` (documented in ${code(v.documented.file)})` : ''}`); }
  }
  return { text: out.join('\n'), deps: vars.map((v) => v.uses?.[0]).filter((u) => u && g.files[u.file]).slice(0, 6).map((u) => ({ file: u.file })) };
}

function tests(g) {
  const list = (g.skipped || []).filter((s) => s.kind === 'test').map((s) => s.path);
  const cmd = (g.setup?.steps || []).find((s) => /test/i.test(s.label));
  if (!list.length && !cmd) return null;
  const dirs = new Map();
  for (const p of list) { const d = path.posix.dirname(p); dirs.set(d, (dirs.get(d) || 0) + 1); }
  const out = ['**Where the tests are**', ''];
  if (cmd) out.push(`Run them with ${code(cmd.cmd)}${cmd.note ? ` (${one(cmd.note, 80)})` : ''}.`, '');
  if (list.length) {
    out.push(`${list.length} test file${list.length === 1 ? '' : 's'}, in:`);
    for (const [d, n] of [...dirs].sort((a, b) => b[1] - a[1]).slice(0, 6)) out.push(`- ${code(d === '.' ? './' : d + '/')} (${n} file${n === 1 ? '' : 's'}, for example ${code(list.find((p) => path.posix.dirname(p) === d))})`);
    out.push('', 'The map leaves test files out of its picture of the program, so they do not show as parts.');
  }
  return { text: out.join('\n'), deps: [] };
}

function sections(g) {
  const mods = (g.modules || []).slice().sort((a, b) => b.files.length - a.files.length).slice(0, 10);
  if (!mods.length) return null;
  const out = ['**Main sections**', ''];
  const areas = g.areas || [];
  if (areas.length > 1) {
    for (const a of areas.slice(0, 6)) out.push(`- **${a.name}** (${code(a.dir + '/')}, ${plural(a.files, 'file')})${a.llm ? `: ${one(a.llm, 130)}` : ''}`);
    out.push('');
  }
  out.push('Parts of the code, biggest first:');
  for (const m of mods) out.push(`- **${m.name}** (${code((m.dir || '.') + '/')}, ${plural(m.files.length, 'file')}, centred on ${code(m.hub)})${m.llm || m.summary ? `: ${one(m.llm || m.summary, 120)}` : ''}`);
  return { text: out.join('\n'), deps: [] };
}

// Writes (or refreshes) the saved answers for a graph. Returns how many were stored.
function precompute({ graph, root, qcache }) {
  let n = 0;
  for (const [k, make] of [['run', run], ['entry', entry], ['config', config], ['tests', tests], ['sections', sections]]) {
    let r = null;
    try { r = make(graph); } catch {}
    if (!r) continue;
    const q = KEYS[k].q, qn = q.toLowerCase().replace(/[?!.\s]+$/g, '');
    const had = qcache.entries.find((e) => e.qNorm === qn && !e.focus);
    if (had && had.answer === r.text && qcache.valid(had)) continue;
    qcache.put({ question: q, focus: null, answer: r.text, model: 'code map', cites: [], deps: r.deps });
    n++;
  }
  return n;
}

module.exports = { canon, precompute, KEYS };
