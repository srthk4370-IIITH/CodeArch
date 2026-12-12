// Checks every link in the stored catalog (src/kb/*.json) and writes the broken ones to
// src/kb/dead-links.json, which the catalog loader skips. Rate limited or blocked answers (403, 429)
// count as alive: the page exists, the site just refuses scripts.
//   node scripts/check-kb.js [--all]     (--all rechecks links already marked dead)
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'src', 'kb');
const deadFile = path.join(DIR, 'dead-links.json');
const urls = new Set();
for (const f of fs.readdirSync(DIR).filter((x) => /^(concepts|libs).*\.json$/.test(x))) {
  for (const e of JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))) {
    for (const l of e.links || []) if (l?.url) urls.add(l.url);
    if (e.docs) urls.add(e.docs);
  }
}
let prior = [];
try { prior = JSON.parse(fs.readFileSync(deadFile, 'utf8')); } catch {}
const list = [...urls].filter((u) => process.argv.includes('--all') || !prior.includes(u));

async function check(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(url, { method: 'GET', redirect: 'follow', signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0 (CodeArch link check)', Accept: 'text/html,*/*' } });
      clearTimeout(t);
      try { await r.body?.cancel(); } catch {}
      if (r.status === 404 || r.status === 410) return false;
      if (r.status >= 500 && attempt === 0) continue;
      return true;
    } catch (e) { clearTimeout(t); if (attempt === 1) return /ENOTFOUND|EAI_AGAIN|certificate/i.test(String(e.cause?.code || e.cause || e)) ? false : true; }
  }
  return true;
}

(async () => {
  const dead = new Set(process.argv.includes('--all') ? [] : prior);
  let i = 0, n = 0;
  const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
  const busy = new Map();
  const worker = async () => {
    while (i < list.length) {
      const u = list[i++];
      // Gentle with each site: at most two requests at a time per host.
      while ((busy.get(host(u)) || 0) >= 2) await new Promise((r) => setTimeout(r, 50));
      busy.set(host(u), (busy.get(host(u)) || 0) + 1);
      const ok = await check(u);
      busy.set(host(u), busy.get(host(u)) - 1);
      if (!ok) dead.add(u);
      if (++n % 100 === 0) console.log(`${n}/${list.length} checked, ${dead.size} dead`);
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  fs.writeFileSync(deadFile, JSON.stringify([...dead].sort(), null, 1));
  console.log(`${urls.size} links, ${list.length} checked, ${dead.size} dead -> src/kb/dead-links.json`);
})();
