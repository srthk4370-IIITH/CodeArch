// GitHub: token lookup, repo metadata, open issues mapped to the code they likely touch.
// The token is read from the environment (or the gh CLI) and never leaves this process.
const { execFileSync } = require('child_process');
const rank = require('./rank');

let cachedToken;
function resetToken() { cachedToken = undefined; cache.clear(); }
function token() {
  if (cachedToken !== undefined) return cachedToken;
  cachedToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  if (!cachedToken) {
    try { cachedToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || null; } catch { cachedToken = null; }
  }
  return cachedToken;
}

// git -c option that authenticates github.com without putting the token in the remote URL.
function gitAuthArgs(url) {
  const t = token();
  if (!t || !/github\.com/.test(url)) return [];
  return ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${t}`).toString('base64')}`];
}

// origin's address read from .git/config (no process started; falls back to git for worktrees and submodules).
function originFromConfig(root) {
  const fs = require('fs'), path = require('path');
  let dir = path.resolve(root);
  for (let i = 0; i < 20; i++) {
    const git = path.join(dir, '.git');
    let st = null; try { st = fs.statSync(git); } catch {}
    if (st?.isDirectory()) {
      let text = ''; try { text = fs.readFileSync(path.join(git, 'config'), 'utf8'); } catch { return undefined; }
      const m = text.match(/\[remote "origin"\][^\[]*?url\s*=\s*(\S+)/);
      return m ? m[1] : '';
    }
    if (st) return undefined;
    const up = path.dirname(dir); if (up === dir) return undefined; dir = up;
  }
  return undefined;
}
function remoteOf(root) {
  const quick = originFromConfig(root);
  if (quick === '') return null;
  if (quick) { const m = quick.match(/github\.com[/:]([^/]+)\/([^/]+?)(\.git)?$/); return m ? { owner: m[1], repo: m[2] } : null; }
  try {
    const url = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const m = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(\.git)?$/);
    return m ? { owner: m[1], repo: m[2] } : null;
  } catch { return null; }
}

async function api(path) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'codearch' };
  if (token()) headers.Authorization = `Bearer ${token()}`;
  const res = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(20000) });
  if (res.status === 403 || res.status === 429) throw Object.assign(new Error('GitHub rate limit reached'), { rate: true });
  if (res.status === 401) throw new Error('GitHub rejected the token. Check GITHUB_TOKEN in .env.');
  if (res.status === 404) throw new Error(token() ? 'Repository not found, or the token cannot access it.' : 'Repository not found. Private repos need GITHUB_TOKEN in .env.');
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return res.json();
}

const GOOD = /good.?first|beginner|easy|starter|first.?timers?|help.?wanted|low.?hanging/i;
const cache = new Map();

async function info(root, graph) {
  const r = remoteOf(root);
  if (!r) return { github: false };
  const key = `${r.owner}/${r.repo}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  try {
    const [meta, raw] = await Promise.all([
      api(`/repos/${key}`),
      api(`/repos/${key}/issues?state=open&per_page=100&sort=updated`),
    ]);
    const issues = raw.filter((i) => !i.pull_request).map((i) => {
      const labels = i.labels.map((l) => ({ name: l.name, color: l.color }));
      // Likely code: rank the issue text against the repo with the feature search.
      const files = rank.search(graph, `${i.title} ${(i.body || '').slice(0, 400)}`).filter((x) => x.role === 'core').slice(0, 3).map((x) => x.file);
      return { number: i.number, title: i.title, body: (i.body || '').slice(0, 2000), url: i.html_url, labels, comments: i.comments, updated: i.updated_at, author: i.user?.login, assigned: !!i.assignee, good: labels.some((l) => GOOD.test(l.name)), files };
    });
    const data = {
      github: true, repo: key, auth: !!token(),
      meta: { description: meta.description, stars: meta.stargazers_count, forks: meta.forks_count, topics: meta.topics || [], homepage: meta.homepage, branch: meta.default_branch, url: meta.html_url },
      issues: issues.sort((a, b) => (b.good - a.good) || (a.assigned - b.assigned) || (b.updated > a.updated ? 1 : -1)),
    };
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    const data = { github: true, repo: key, auth: !!token(), error: e.rate ? (token() ? 'GitHub rate limit reached.' : 'GitHub rate limit reached. Add GITHUB_TOKEN to .env.') : String(e.message), issues: [] };
    cache.set(key, { at: Date.now() - 5 * 60 * 1000, data }); // retry in 5 minutes, not on every reload
    return data;
  }
}

// Checks a token against GitHub and returns the account it belongs to.
async function verifyToken(t) {
  try {
    const res = await fetch('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'codearch', Authorization: `Bearer ${t || token()}` }, signal: AbortSignal.timeout(15000) });
    if (res.status === 401) return { ok: false, error: 'GitHub rejected this token.' };
    if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}.` };
    return { ok: true, login: (await res.json()).login };
  } catch { return { ok: false, error: 'Could not reach GitHub.' }; }
}

module.exports = { token, resetToken, verifyToken, gitAuthArgs, remoteOf, info };
