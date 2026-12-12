// Extra metrics: approximate cyclomatic complexity per function, git churn per file, hotspots.
const { execFileSync } = require('child_process');

// Decision points (branches, loops, boolean operators, catches). Approximate: language agnostic,
// strings and comments are stripped first so they do not count.
const DECISION = /\b(if|elif|elsif|for|foreach|while|case|catch|except|when|unless|until|guard)\b|&&|\|\||\?\?|\band\b|\bor\b/g;
function complexity(lines) {
  const code = lines.join('\n')
    .replace(/\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|'''[\s\S]*?'''/g, '')
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""')
    .replace(/(\/\/|#|--)[^\n]*/g, '');
  return 1 + (code.match(DECISION) || []).length;
}

function addComplexity(files, sources) {
  for (const f of Object.values(files)) {
    const src = sources.get(f.path);
    if (!src) continue;
    const lines = src.split('\n');
    let total = 0, max = 0;
    for (const fn of f.functions) {
      fn.complexity = complexity(lines.slice(fn.line - 1, fn.end));
      total += fn.complexity;
      max = Math.max(max, fn.complexity);
    }
    f.complexity = total;
    f.maxComplexity = max;
  }
}

// Commits touching each file in the last year. Needs history: skipped for shallow clones.
function churn(root) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try {
    if (git('rev-parse', '--is-shallow-repository').trim() === 'true') return null;
    const prefix = git('rev-parse', '--show-prefix').trim(); // when root is a subfolder of the repo
    const out = git('log', '--since=1.year', '-n', '3000', '--no-renames', '--name-only', '--format=');
    const counts = {};
    for (const line of out.split('\n')) {
      if (!line || (prefix && !line.startsWith(prefix))) continue;
      const p = line.slice(prefix.length);
      counts[p] = (counts[p] || 0) + 1;
    }
    return counts;
  } catch { return null; }
}

// Who has changed each file in the last two years: the people to ask about it, and files only
// one person knows (a risk for a project and a good question for a newcomer).
function owners(root) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try {
    if (git('rev-parse', '--is-shallow-repository').trim() === 'true') return null;
    const prefix = git('rev-parse', '--show-prefix').trim();
    const out = git('log', '--since=2.years', '-n', '4000', '--no-renames', '--no-merges', '--name-only', '--format=%x00%aN');
    const by = {};
    let who = null;
    for (const line of out.split('\n')) {
      if (line.startsWith('\0')) { who = line.slice(1).trim(); continue; }
      if (!line || !who || (prefix && !line.startsWith(prefix))) continue;
      const p = line.slice(prefix.length);
      const m = (by[p] ||= {});
      m[who] = (m[who] || 0) + 1;
    }
    const outMap = {};
    for (const [p, m] of Object.entries(by)) outMap[p] = Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, commits]) => ({ name, commits }));
    return outMap;
  } catch { return null; }
}

// Hotspot = complex code that many files depend on and that keeps changing.
function hotspots(list, counts) {
  return list
    .filter((f) => f.complexity > 5)
    .map((f) => ({ file: f.path, complexity: f.complexity, impact: f.impact, commits: counts ? counts[f.path] || 0 : null,
      score: f.complexity * Math.log2(2 + f.impact) * (counts ? Math.log2(2 + (counts[f.path] || 0)) : 1) }))
    .sort((a, b) => b.score - a.score)
    // A hotspot stands out: the top tenth of files, and close to the worst one. A fixed top 12
    // flagged almost every file in a small repo, which made the warning meaningless.
    .filter((h, i, all) => i < Math.min(12, Math.max(1, Math.ceil(list.length * 0.1))) && h.score >= all[0].score * 0.3)
    .map((h) => ({ ...h, score: Math.round(h.score) }));
}

// Files that change together: for each file, the files most often in the same commits (at least
// twice, and in a third of its commits). Big sweeping commits (formatting, renames) are skipped.
// What a contributor touching one file usually has to touch too, which no import shows.
function coChange(root, known) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  try {
    if (git('rev-parse', '--is-shallow-repository').trim() === 'true') return null;
    const prefix = git('rev-parse', '--show-prefix').trim();
    const out = git('log', '--since=2.years', '-n', '3000', '--no-renames', '--no-merges', '--name-only', '--format=%x00');
    const per = new Map(), pair = new Map();
    for (const block of out.split('\0')) {
      const fs = [...new Set(block.split('\n').filter((l) => l && (!prefix || l.startsWith(prefix))).map((l) => l.slice(prefix.length)).filter((p) => known.has(p)))];
      if (!fs.length || fs.length > 25) continue;
      for (const a of fs) {
        per.set(a, (per.get(a) || 0) + 1);
        for (const b of fs) if (a !== b) { const m = pair.get(a) || pair.set(a, new Map()).get(a); m.set(b, (m.get(b) || 0) + 1); }
      }
    }
    const res = {};
    for (const [a, m] of pair) {
      const n = per.get(a);
      const top = [...m].filter(([, c]) => c >= 2 && c / n >= 0.3).sort((x, y) => y[1] - x[1]).slice(0, 6).map(([file, c]) => ({ file, n: c, of: n }));
      if (top.length) res[a] = top;
    }
    return res;
  } catch { return null; }
}

module.exports = { complexity, addComplexity, churn, owners, hotspots, coChange };
