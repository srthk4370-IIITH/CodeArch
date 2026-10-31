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

// Hotspot = complex code that many files depend on and that keeps changing.
function hotspots(list, counts) {
  return list
    .filter((f) => f.complexity > 5)
    .map((f) => ({ file: f.path, complexity: f.complexity, impact: f.impact, commits: counts ? counts[f.path] || 0 : null,
      score: f.complexity * Math.log2(2 + f.impact) * (counts ? Math.log2(2 + (counts[f.path] || 0)) : 1) }))
    .sort((a, b) => b.score - a.score).slice(0, 12)
    .map((h) => ({ ...h, score: Math.round(h.score) }));
}

module.exports = { complexity, addComplexity, churn, hotspots };
