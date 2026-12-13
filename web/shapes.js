/* ---------- Data shapes: main types of the open file, who makes, changes and reads them ---------- */
// Hooks into app.js by wrapping renderDetails, and into palette.js by wrapping paletteActions.
// Every top-level name here starts with sh.
const shOpen = new Set(), shShown = 8;
const shOf = (p) => (S.G?.shapes || []).filter((s) => s.file === p);

function shChips(ids, cls, total) {
  if (!ids.length) return `<span class="sh-none">None found</span>`;
  total = Math.max(total || 0, ids.length); ids = ids.slice(0, 6);
  const more = total > ids.length ? `<span class="sh-none">+${total - ids.length}</span>` : '';
  return `<div class="sh-chips ${cls}">${ids.map((id) => { const k = id.indexOf('#'); return `<button class="sh-chip" data-sh-fn="${esc(id)}" title="${esc(id.slice(0, k))}">${esc(shortFn(id.slice(k + 1)))}</button>`; }).join('')}${more}</div>`;
}
function shCard(s) {
  const key = `${s.file}:${s.name}`, all = shOpen.has(key), fs = all ? s.fields : s.fields.slice(0, shShown);
  const rows = fs.map((f) => `<tr><td>${esc(f.name)}</td><td>${esc(f.type || '')}</td></tr>`).join('');
  const n = s.counts || {};
  return `<div class="sh-card" data-sh-card="${esc(key)}"><div class="sh-head"><span class="sh-name">${esc(s.name)}</span><span class="sh-kind">${esc(s.kind)}</span></div>
    ${s.doc ? `<div class="sh-doc">${esc(s.doc)}</div>` : ''}
    ${rows ? `<table class="sh-tbl">${rows}</table>` : ''}${s.fields.length > shShown ? `<button class="sh-more" data-sh-more="${esc(key)}">${all ? 'Show fewer' : `+${s.fields.length - shShown} more`}</button>` : ''}
    <div class="sh-row sh-made"><span class="sh-lab">Made in</span>${shChips(s.createdBy, 'sh-made', n.created || 0)}</div>
    <div class="sh-row sh-changed"><span class="sh-lab">Changed in</span>${shChips(s.changedBy, 'sh-changed', n.changed || 0)}</div>
    <div class="sh-row sh-read"><span class="sh-lab">Read in</span>${shChips(s.readBy, 'sh-read', n.read || 0)}</div></div>`;
}
function shSection(p) {
  const list = shOf(p);
  return list.length ? `<div class="d-sec" data-sh-sec="1">Data shapes<span>${list.length}</span></div>${list.map(shCard).join('')}` : '';
}
function shGo(id) {
  const k = id.indexOf('#'), p = id.slice(0, k), n = id.slice(k + 1);
  if (typeof gotoFn === 'function') gotoFn(p, n); else select(p);
}

const shRD0 = renderDetails;
renderDetails = function () {
  shRD0();
  const d = $('#details');
  if (!d || !S.G || !S.sel || S.fnSel || S.modSel != null || !S.G.files[S.sel] || d.querySelector('[data-sh-sec]')) return;
  const html = shSection(S.sel);
  if (!html) return;
  const act = d.querySelector('.d-actions');
  if (act) act.insertAdjacentHTML('afterend', html); else d.insertAdjacentHTML('beforeend', html);
};
$('#details').addEventListener('click', (e) => {
  const t = (k) => e.target.closest(`[${k}]`);
  let b;
  if ((b = t('data-sh-fn'))) shGo(b.dataset.shFn);
  else if ((b = t('data-sh-more'))) { const k = b.dataset.shMore; shOpen.has(k) ? shOpen.delete(k) : shOpen.add(k); renderDetails(); }
});

// Command palette: the main data shapes of the project, each jumps to its file and shows its card.
if (typeof paletteActions === 'function') {
  const shPA0 = paletteActions;
  paletteActions = function () {
    const out = shPA0();
    const top = (S.G?.shapes || []).slice(0, 8).map((s) => ({
      head: 'Data shapes', title: s.name, sub: `${s.kind} in ${base(s.file)}`,
      go: () => { select(s.file); setTimeout(() => { const c = [...document.querySelectorAll('#details [data-sh-card]')].find((x) => x.dataset.shCard === `${s.file}:${s.name}`); if (c) { c.scrollIntoView({ block: 'center', behavior: 'smooth' }); c.classList.add('sh-flash'); setTimeout(() => c.classList.remove('sh-flash'), 1600); } }, 60); },
    }));
    const at = out.findIndex((x) => x.head === 'Pages');
    out.splice(at < 0 ? out.length : at, 0, ...top);
    return out;
  };
}
