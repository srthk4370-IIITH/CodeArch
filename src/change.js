// Explain a change: a branch, a commit range, uncommitted work or a GitHub pull request, mapped onto the
// analysed graph. Result: changed files and functions, what calls them (two steps out), the sections touched
// and a few plain risk hints. Uses the git CLI; pull requests use `git fetch origin pull/N/head` first and the
// GitHub API (with the saved token when there is one) as the fallback. Nothing here writes to the repository
// except the fetched ref in FETCH_HEAD.
const fs = require('fs');
const path = require('path');
const G = require('./git');

const MAX_FILES = 400, MAX_DIFF = 40000, DEPTH = 2;
const BASES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];

// Every git call goes through src/git.js: hooks, file system monitors and external diff tools from the repository's own config stay off.
const gitSync = (root, args, max = 64 * 1024 * 1024) => G.git(root, args, { max });
const gitTry = (root, args) => G.gitTry(root, args);
const NOISE = ':(exclude).codearch'; // the app's own folder inside a repository is not part of the change
const MAX_UNTRACKED = 256 * 1024;
const safeRef = (r) => /^[\w][\w./@^~{}:+-]*$/.test(String(r || '')) && !String(r).includes('..') ? String(r) : null;

// A branch name as git knows it here: itself, or the copy on origin.
function resolveRef(root, name) {
  const n = safeRef(name); if (!n) return null;
  for (const c of [n, 'origin/' + n]) if (gitTry(root, ['rev-parse', '--verify', '--quiet', c + '^{commit}'])) return c;
  return null;
}
function defaultBase(root) {
  for (const ref of BASES) { if (gitTry(root, ['rev-parse', '--verify', '--quiet', ref])) return ref; }
  return null;
}
function remoteInfo(root) {
  const url = (gitTry(root, ['remote', 'get-url', 'origin']) || '').trim();
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? { owner: m[1], repo: m[2] } : null;
}

// What the picker offers: branches, recent commits, whether there is uncommitted work, the GitHub remote.
function refs(root) {
  if (gitTry(root, ['rev-parse', '--is-inside-work-tree']) === null) return { git: false };
  const cur = (gitTry(root, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim();
  const branches = (gitTry(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']) || '')
    .split('\n').map((s) => s.trim()).filter((s) => s && !/\/HEAD$/.test(s)).slice(0, 40);
  const commits = (gitTry(root, ['log', '-25', '--format=%h%x09%s%x09%cr']) || '').split('\n').filter(Boolean).map((l) => { const [sha, subject, when] = l.split('\t'); return { sha, subject, when }; });
  let dirty = 0; try { dirty = G.statusPaths(root).filter((f) => !f.startsWith('.codearch/')).length; } catch {}
  return { git: true, current: cur, branches, commits, dirty, base: defaultBase(root), github: remoteInfo(root), hasToken: !!process.env.GITHUB_TOKEN };
}

// ---- diff text -> files and hunks ----
// git quotes a name with a tab, newline, quote or backslash in it: "a\tb". Undo that.
function unq(s) {
  s = String(s).trim();
  if (!(s.length > 1 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes = []; const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { bytes.push(...Buffer.from(c)); continue; }
    const n = body[++i];
    if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(body[i + 1] || '')) o += body[++i]; bytes.push(parseInt(o, 8)); }
    else bytes.push(({ t: 9, n: 10, r: 13, a: 7, b: 8, f: 12, v: 11 })[n] ?? n.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}
// "a/X b/Y" from a diff header. For a file that was not renamed X and Y are the same, which settles names with spaces.
function splitHeader(rest) {
  if (!rest.startsWith('"') && rest.startsWith('a/')) {
    const len = (rest.length - 5) / 2;
    if (Number.isInteger(len) && rest.slice(2, 2 + len) === rest.slice(len + 5) && rest.slice(2 + len, len + 5) === ' b/') return [rest.slice(2, 2 + len), rest.slice(len + 5)];
  }
  const m = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|.+)$/.exec(rest) || [null, rest, rest];
  const strip = (p) => unq(p).replace(/^[ab]\//, '');
  return [strip(m[1]), strip(m[2])];
}
function parseDiff(text) {
  const files = []; let f = null;
  for (const line of String(text).split('\n')) {
    let m;
    if (line.startsWith('diff --git ')) { const [a, b] = splitHeader(line.slice(11)); f = { path: b, oldPath: a, status: 'M', added: 0, removed: 0, hunks: [], binary: false }; files.push(f); continue; }
    if (!f) continue;
    if (/^new file mode/.test(line)) f.status = 'A';
    else if (/^deleted file mode/.test(line)) f.status = 'D';
    else if (line.startsWith('rename from ')) { f.status = 'R'; f.oldPath = unq(line.slice(12)); }
    else if (line.startsWith('rename to ')) f.path = unq(line.slice(10));
    else if (/^Binary files /.test(line)) f.binary = true;
    else if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line))) {
      const os = +m[1], ol = m[2] === undefined ? 1 : +m[2], ns = +m[3], nl = m[4] === undefined ? 1 : +m[4];
      f.hunks.push({ os, ol, ns, nl, ctx: m[5] || '' });
    } else if (line.startsWith('+') && !line.startsWith('+++')) f.added++;
    else if (line.startsWith('-') && !line.startsWith('---')) f.removed++;
  }
  return files;
}

// ---- choosing what to compare ----
// Returns { diff, label, kind, head, base } where head is 'WORKING' or a ref the code on disk may not match.
function gather(root, spec = {}) {
  const kind = spec.kind || 'working';
  const dirtyUntracked = () => (gitTry(root, ['ls-files', '--others', '--exclude-standard', '-z']) || '').split('\0').filter((f) => f && !f.startsWith('.codearch/')).slice(0, 100);
  // New files read as all-added lines: at most 256 KB each, no binary files, no links to somewhere else.
  const withUntracked = (diff) => {
    let extra = '';
    for (const f of dirtyUntracked()) {
      try {
        const abs = path.join(root, f), st = fs.lstatSync(abs); if (!st.isFile()) continue;
        const head = `diff --git a/${f} b/${f}\nnew file mode 100644\n`;
        if (st.size > MAX_UNTRACKED) { extra += head; continue; } // too big to read: still listed as a new file
        const buf = fs.readFileSync(abs); if (buf.includes(0)) continue;
        const lines = buf.toString('utf8').split('\n'); if (lines[lines.length - 1] === '') lines.pop();
        extra += `${head}@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => '+' + l).join('\n')}\n`;
      } catch {}
    }
    return diff + extra;
  };
  const D = (...a) => gitSync(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--relative', ...a, '--', '.', NOISE]);
  if (kind === 'working') {
    if (gitTry(root, ['rev-parse', '--verify', '--quiet', 'HEAD']) === null) return { diff: withUntracked(''), label: 'Uncommitted changes', kind, head: 'WORKING', base: null };
    return { diff: withUntracked(D('-U0', 'HEAD')), label: 'Uncommitted changes', kind, head: 'WORKING', base: 'HEAD' };
  }
  if (kind === 'against') { // the code on disk (commits and uncommitted) against where it split from a base branch
    const b = spec.base && spec.base !== 'auto' ? resolveRef(root, spec.base) : defaultBase(root); if (!b) throw new Error(spec.base && spec.base !== 'auto' ? `There is no branch called ${String(spec.base).slice(0, 60)} here.` : 'No base branch found to compare with.');
    const mb = (gitTry(root, ['merge-base', 'HEAD', b]) || '').trim() || b;
    return { diff: withUntracked(D('-U0', mb)), label: `Everything since ${b}`, kind, head: 'WORKING', base: b };
  }
  if (kind === 'branch') {
    const br = safeRef(spec.branch) && resolveRef(root, spec.branch); if (!br) throw new Error('Pick a branch.');
    const b = spec.base ? resolveRef(root, spec.base) : defaultBase(root);
    const mb = b ? (gitTry(root, ['merge-base', b, br]) || '').trim() || b : null;
    if (!mb) throw new Error('No base branch found to compare with.');
    const cur = (gitTry(root, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim();
    return { diff: D('-U0', mb, br), label: `Branch ${br}`, kind, head: br === cur ? 'HEAD' : br, base: b };
  }
  if (kind === 'range') {
    const a = resolveRef(root, spec.from), b = resolveRef(root, spec.to || 'HEAD'); if (!a || !b) throw new Error('Pick where the range starts and ends.');
    const cur = (gitTry(root, ['rev-parse', 'HEAD']) || '').trim(), tip = (gitTry(root, ['rev-parse', b]) || '').trim();
    return { diff: D('-U0', a, b), label: `${a}..${b}`, kind, head: tip && tip === cur ? 'HEAD' : b, base: a };
  }
  throw new Error('Unknown kind of change.');
}

function prNumber(v) {
  const m = /(?:pull\/)?#?(\d+)\/?(?:[?#].*)?$/.exec(String(v || '').trim());
  return m ? +m[1] : 0;
}
async function ghFetch(url, accept) {
  const h = { 'User-Agent': 'codearch', Accept: accept || 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(r.status === 404 ? 'GitHub did not find that pull request (private repositories need a token in Settings).' : r.status === 403 || r.status === 429 ? 'GitHub is limiting requests. Add a token in Settings.' : `GitHub answered ${r.status}.`);
  return r;
}
async function gatherPr(root, spec) {
  const n = prNumber(spec.pr); if (!n) throw new Error('Type a pull request number or its GitHub address.');
  let gh = remoteInfo(root); const um = /github\.com\/([^/]+)\/([^/]+?)\/pull\/\d+/i.exec(String(spec.pr)); if (um) gh = { owner: um[1], repo: um[2] };
  let pr = null;
  if (gh) try { const j = await (await ghFetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/pulls/${n}`)).json(); pr = { number: n, title: j.title, body: String(j.body || '').slice(0, 4000), url: j.html_url, base: j.base?.ref, author: j.user?.login }; } catch (e) { pr = { number: n, error: e.message }; }
  const label = `Pull request #${n}${pr?.title ? `: ${pr.title}` : ''}`;
  // 1. Fetch the pull request head and diff it against where it split from the base.
  if (remoteInfo(root) && (!um || (remoteInfo(root).owner.toLowerCase() === gh.owner.toLowerCase() && remoteInfo(root).repo.toLowerCase() === gh.repo.toLowerCase()))) {
    try {
      G.gitRun(root, ['fetch', '--quiet', 'origin', `pull/${n}/head`]);
      const tip = gitSync(root, ['rev-parse', 'FETCH_HEAD']).trim();
      const b = pr?.base && gitTry(root, ['rev-parse', '--verify', '--quiet', 'origin/' + pr.base]) ? 'origin/' + pr.base : defaultBase(root);
      const mb = b ? (gitTry(root, ['merge-base', b, tip]) || '').trim() || b : null;
      if (mb) {
        const cur = (gitTry(root, ['rev-parse', 'HEAD']) || '').trim();
        return { diff: gitSync(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--relative', '-U0', mb, tip, '--', '.', NOISE]), label, kind: 'pr', head: tip === cur ? 'HEAD' : tip, base: b, pr };
      }
    } catch {}
  }
  // 2. The GitHub API's own diff.
  if (gh) {
    try {
      const diff = await (await ghFetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/pulls/${n}`, 'application/vnd.github.v3.diff')).text();
      return { diff, label, kind: 'pr', head: null, base: pr?.base || null, pr };
    } catch (e) { throw e; }
  }
  throw new Error('This repository has no GitHub remote, so the pull request could not be fetched.');
}

// ---- diff -> graph ----
const sumOf = (x) => (x && (x.llm || x.summary)) || '';
function callersMap(graph) {
  const m = new Map();
  for (const [p, f] of Object.entries(graph.files)) for (const fn of f.functions || []) {
    const id = `${p}#${fn.name}`;
    for (const t of new Set(fn.out || [])) { if (t === id) continue; if (!m.has(t)) m.set(t, new Set()); m.get(t).add(id); }
  }
  return m;
}
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function analyseChange(graph, root, g) {
  let files = parseDiff(g.diff).filter((f) => !f.binary || true);
  const truncated = files.length > MAX_FILES; files = files.slice(0, MAX_FILES);
  const callers = callersMap(graph);
  const cycleFiles = new Set((graph.findings?.cycles || []).flat());
  const approxAny = { v: false };
  const out = [], changedFns = new Set();
  for (const f of files) {
    const gf = graph.files[f.path];
    const row = { path: f.path, status: f.status, added: f.added, removed: f.removed, inGraph: !!gf, fns: [], removedFns: [] };
    if (gf) {
      // Exact only when the file on disk is the version that was compared.
      let exact = g.head === 'WORKING' || g.head === 'HEAD';
      if (!exact && g.head) { const shown = gitTry(root, ['show', `${g.head}:${f.path}`]); try { exact = shown !== null && shown === fs.readFileSync(path.join(root, f.path), 'utf8'); } catch {} }
      if (!exact) { approxAny.v = true; row.approx = true; }
      const hit = new Set();
      for (const h of f.hunks) {
        const a = h.ns, b = h.nl ? h.ns + h.nl - 1 : h.ns;
        for (const fn of gf.functions || []) {
          if (f.status === 'A') { hit.add(fn.name); continue; }
          if (exact && a <= (fn.end || fn.line) && b >= fn.line && (h.nl || (h.ns >= fn.line && h.ns <= (fn.end || fn.line)))) hit.add(fn.name);
          else if (!exact && h.ctx && new RegExp(`(^|[^\\w$])${esc(fn.name.split('.').pop())}([^\\w$]|$)`).test(h.ctx)) hit.add(fn.name);
        }
      }
      if (f.status === 'A' && !(gf.functions || []).length) { /* nothing to map */ }
      for (const name of hit) {
        const fn = gf.functions.find((x) => x.name === name), id = `${f.path}#${name}`; changedFns.add(id);
        row.fns.push({ id, name, line: fn.line, tier: fn.tier || null, callers: callers.get(id)?.size || 0, summary: sumOf(fn) });
      }
      row.fns.sort((x, y) => x.line - y.line);
      const m = graph.modules?.[gf.module];
      Object.assign(row, { section: m?.name || 'Other', moduleId: gf.module ?? null, entry: !!gf.entry, tests: (gf.tests || []).length, cycle: cycleFiles.has(f.path), summary: sumOf(gf), isTest: false });
    } else row.section = f.path.includes('/') ? 'Not analysed' : 'Not analysed';
    out.push(row);
  }
  // Blast radius: callers of the changed functions, two steps out.
  const affected = new Map(); // id -> depth
  let frontier = [...changedFns];
  for (let d = 1; d <= DEPTH; d++) {
    const next = [];
    for (const id of frontier) for (const c of callers.get(id) || []) if (!changedFns.has(c) && !affected.has(c)) { affected.set(c, d); next.push(c); }
    frontier = next;
  }
  // Files reached by import where no function mapped (config, styles, docs are skipped).
  const changedPaths = new Set(out.filter((r) => r.inGraph).map((r) => r.path));
  const affectedFiles = new Set(); for (const id of affected.keys()) { const p = id.slice(0, id.indexOf('#')); if (!changedPaths.has(p)) affectedFiles.add(p); }
  for (const r of out) if (r.inGraph && !r.fns.length) for (const d of graph.files[r.path].dependents || []) if (!changedPaths.has(d)) affectedFiles.add(d);
  // Sections.
  const secMap = new Map();
  const sec = (name, id) => { if (!secMap.has(name)) secMap.set(name, { name, id, files: [], changed: 0, affected: 0 }); return secMap.get(name); };
  for (const r of out) { const s = sec(r.section, r.moduleId ?? null); s.files.push(r.path); s.changed += r.fns.length; }
  for (const id of affected.keys()) { const p = id.slice(0, id.indexOf('#')), gf = graph.files[p]; if (!gf) continue; const s = sec(graph.modules?.[gf.module]?.name || 'Other', gf.module ?? null); s.affected++; }
  // Risk hints.
  const risks = [];
  const entries = out.filter((r) => r.entry); if (entries.length) risks.push({ level: 'warn', kind: 'entry', text: `Touches ${entries.length === 1 ? 'an entry point' : entries.length + ' entry points'}: ${entries.slice(0, 3).map((r) => path.posix.basename(r.path)).join(', ')}. Anything that runs the program passes through here.`, files: entries.map((r) => r.path) });
  const wide = out.flatMap((r) => r.fns).filter((x) => x.callers >= 5).sort((a, b) => b.callers - a.callers);
  if (wide.length) risks.push({ level: 'warn', kind: 'wide', text: `${wide.slice(0, 3).map((x) => x.name).join(', ')} ${wide.length === 1 ? 'is' : 'are'} used from many places (${wide[0].callers} callers for ${wide[0].name}). A slip here shows up widely.`, ids: wide.map((x) => x.id) });
  const cyc = out.filter((r) => r.cycle); if (cyc.length) risks.push({ level: 'bad', kind: 'cycle', text: `${cyc.length === 1 ? path.posix.basename(cyc[0].path) + ' is' : cyc.length + ' changed files are'} part of a dependency cycle, so changes can loop back on themselves.`, files: cyc.map((r) => r.path) });
  const untested = out.filter((r) => r.inGraph && r.fns.length && !r.tests && !/(^|\/)(tests?|__tests__|spec)\//i.test(r.path) && !/\.(test|spec)\./.test(r.path));
  if (untested.length) risks.push({ level: 'info', kind: 'tests', text: `${untested.length === 1 ? path.posix.basename(untested[0].path) + ' has' : untested.length + ' changed files have'} no tests nearby: check ${untested.length === 1 ? 'it' : 'them'} by hand.`, files: untested.map((r) => r.path) });
  const totalLines = out.reduce((a, r) => a + r.added + r.removed, 0);
  if (totalLines > 800) risks.push({ level: 'info', kind: 'size', text: `A large change (${totalLines} lines). Review it in pieces, one section at a time.` });
  if (truncated) risks.push({ level: 'info', kind: 'size', text: `Only the first ${MAX_FILES} files are shown.` });
  if (approxAny.v) risks.push({ level: 'info', kind: 'approx', text: 'Part of this change is not what is checked out, so function matches are approximate.' });
  const nFns = changedFns.size, nFiles = out.length, nSec = [...secMap.values()].filter((s) => s.files.length).length;
  const summary = !nFiles ? 'No changes found.' : [
    `${nFns ? `Changes ${nFns} ${nFns === 1 ? 'function' : 'functions'} in ${nFiles} ${nFiles === 1 ? 'file' : 'files'}` : `Changes ${nFiles} ${nFiles === 1 ? 'file' : 'files'}`}${nSec > 1 ? ` across ${nSec} sections` : nSec === 1 ? `, all in ${[...secMap.values()].find((s) => s.files.length).name}` : ''}.`,
    affected.size ? `${affected.size} other ${affected.size === 1 ? 'function calls' : 'functions call'} into ${affected.size === 1 ? 'it' : 'them'}, directly or one step removed.` : nFns ? 'Nothing else calls the changed functions.' : '',
    risks.some((r) => r.kind === 'entry') ? 'It touches an entry point.' : '',
  ].filter(Boolean).join(' ');
  return {
    ok: true, label: g.label, kind: g.kind, base: g.base, pr: g.pr || null, approx: approxAny.v,
    stats: { files: nFiles, functions: nFns, affected: affected.size, added: out.reduce((a, r) => a + r.added, 0), removed: out.reduce((a, r) => a + r.removed, 0) },
    files: out, changed: [...changedFns], affected: [...affected].map(([id, d]) => ({ id, depth: d })), affectedFiles: [...affectedFiles],
    sections: [...secMap.values()].sort((a, b) => b.changed + b.affected - a.changed - a.affected), risks, summary,
    diffText: g.diff.length > MAX_DIFF ? g.diff.slice(0, MAX_DIFF) + `\n... diff cut at ${MAX_DIFF} characters` : g.diff,
  };
}

async function compute(root, graph, spec = {}) {
  if (!graph) throw new Error('The analysis is not ready yet.');
  if (gitTry(root, ['rev-parse', '--is-inside-work-tree']) === null && spec.kind !== 'pr') throw new Error('This folder is not a git repository, so there is nothing to compare.');
  let g;
  try { g = spec.kind === 'pr' ? await gatherPr(root, spec) : gather(root, spec); }
  catch (e) { throw new Error(/^Command failed|ENOENT|spawn/.test(e.message) ? 'git could not compare those. Check the names and try again.' : e.message); }
  return analyseChange(graph, root, g);
}

module.exports = { compute, refs, parseDiff, analyseChange, prNumber, remoteInfo, defaultBase };
