/* ---------- since your last visit: what changed in the code, read first by Qwen ---------- */
function changesCard() {
  const c = S.G?.changes; if (!c) return '';
  const fnOf = (id) => { const [p, n] = [id.slice(0, id.indexOf('#')), id.slice(id.indexOf('#') + 1)]; return { p, n, fn: S.G.files[p]?.functions.find((x) => x.name === n) }; };
  const files = [...c.files.added.map((p) => [p, 'A']), ...c.files.changed.map((p) => [p, 'M'])];
  const fns = [...c.fns.added.map((id) => [id, 'New']), ...c.fns.changed.map((id) => [id, 'Changed'])].map(([id, k]) => ({ ...fnOf(id), k, id })).filter((x) => x.fn && x.fn.tier !== 'trivial');
  const all = S.changesAll;
  const libs = (id) => S.G.deps?.libs.find((l) => l.id === id)?.name || id.split(':').pop();
  const stat = [files.length && plural(files.length, 'file'), fns.length && plural(fns.length, 'function'), c.commits.length && plural(c.commits.length, 'commit'), c.files.removed.length && `${c.files.removed.length} removed`].filter(Boolean).join(', ');
  return `<section class="chg-card">
    <div class="chg-h"><div><b>Since your last visit</b><span>${esc(ago(c.since))} · ${esc(stat)}</span></div><button class="btn" data-chg-seen>Mark as seen</button></div>
    ${c.commits.length ? `<div class="chg-commits">${c.commits.slice(0, all ? 30 : 4).map((x) => `<div><code>${esc(x.hash)}</code><span>${esc(x.subject)}</span><em>${esc(x.author)}, ${esc(x.when)}</em></div>`).join('')}</div>` : ''}
    ${fns.length ? `<div class="d-sec">Functions to look at</div><div class="d-list">${fns.slice(0, all ? 60 : 6).map((x) => `<div class="d-link" data-goto="${esc(x.id)}"><span class="chg chg-${x.k === 'New' ? 'A' : 'M'}">${x.k === 'New' ? 'A' : 'M'}</span><span class="t"><span class="mono">${esc(x.n)}</span> <span class="muted">${esc(base(x.p))}</span></span><span class="m">${esc(firstSent(sumOf(x.fn)) || '')}</span></div>`).join('')}</div>` : ''}
    ${!fns.length && files.length ? `<div class="d-list">${files.slice(0, all ? 60 : 6).map(([p, k]) => `<div class="d-link" data-sel="${esc(p)}"><span class="chg chg-${k}">${k}</span><span class="t">${esc(p)}</span></div>`).join('')}</div>` : ''}
    ${c.libs.added.length || c.libs.removed.length ? `<div class="chg-libs">${c.libs.added.map((l) => `<span class="pill good">+ ${esc(libs(l))}</span>`).join('')}${c.libs.removed.map((l) => `<span class="pill">- ${esc(l.split(':').pop())}</span>`).join('')}</div>` : ''}
    ${!all && (fns.length > 6 || c.commits.length > 4 || (!fns.length && files.length > 6)) ? '<button class="link-btn" data-chg-all>Show all</button>' : ''}
    ${S.status?.ai ? `<button class="link-btn" data-chg-ask>Ask AI what changed and why</button>` : ''}
  </section>`;
}
$('#overview').addEventListener('click', async (e) => {
  if (e.target.closest('[data-chg-all]')) { S.changesAll = true; renderOverview(); return; }
  if (e.target.closest('[data-chg-seen]')) { await postJson('/api/changes/seen', {}).catch(() => {}); S.G.changes = null; renderOverview(); renderTree(); return; }
  if (e.target.closest('[data-chg-ask]')) {
    const c = S.G.changes;
    askAbout(`Since my last visit these changed. Commits: ${c.commits.slice(0, 15).map((x) => x.subject).join('; ') || 'none'}. Changed functions: ${[...c.fns.changed, ...c.fns.added].slice(0, 25).join(', ') || 'none'}. Files: ${[...c.files.changed, ...c.files.added].slice(0, 25).join(', ')}. Explain what changed, why it likely changed, and what I should re-read.`);
  }
});
