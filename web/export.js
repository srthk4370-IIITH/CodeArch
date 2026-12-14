/* Export: one small menu at the top right. Summaries (Markdown, JSON), the Guide (one self-contained HTML
   page, or PDF through print), the Map (SVG, PNG), idea flows with mermaid diagrams, answers, the change
   explanation, data shapes. File names carry the repository and the date. No folder path is written unless
   it is ticked in the menu. Prefix: ex. */
const EX = { open: false, full: false };
const exDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }; // the user's own date, not UTC
const exSlug = (s) => String(s || 'repo').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'repo';
const exFile = (what, ext) => `${exSlug(S.G?.root)}-${what}-${exDate()}.${ext}`;
function exDownload(name, text, mime = 'text/plain') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const exAbs = () => String(S.status?.repo || '');
// Anything that would show this computer's folder is taken out, unless "include folder path" is ticked.
function exScrub(t) {
  const abs = exAbs(); if (!abs || EX.full) return t;
  const forms = [abs, abs.replace(/\\/g, '/'), abs.replace(/\//g, '\\')];
  for (const f of new Set(forms)) t = t.split(f).join('.');
  return t;
}
const exHead = (t) => (EX.full && exAbs() ? `> Folder: ${exAbs()}\n\n${t}` : t);
// What the local and cloud models wrote this session, so exports carry the best text.
function exLlm() {
  const o = {}, G = S.G;
  for (const [p, f] of Object.entries(G.files)) { if (f.llm) o[p] = f.llm; for (const fn of f.functions || []) if (fn.llm) o[`${p}#${fn.name}`] = fn.llm; }
  for (const m of G.modules) if (m.llm) o['mod:' + m.id] = m.llm;
  for (const a of G.areas || []) if (a.llm) o['area:' + a.id] = a.llm;
  return o;
}
async function exServer(kind, extra = {}) {
  const r = await postJson('/api/export', { kind, llm: exLlm(), ...extra }).catch(() => ({ error: 'Could not reach CodeArch.' }));
  if (r.error) return exToast(r.error, true);
  exDownload(r.name, exHead(r.text), r.mime); exToast(`Saved ${r.name}`);
}
const exToast = (t, bad) => (typeof edToast === 'function' ? edToast(t, bad) : undefined);

/* ---- the Guide as one self-contained page ---- */
function exCss() {
  let css_ = '';
  for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) css_ += r.cssText + '\n'; } catch {} }
  return css_;
}
function exGuideHtml() {
  const src = $('#overview'); if (!src) return '';
  const c = src.cloneNode(true);
  c.querySelectorAll('script, canvas, .g-present, .share, .icon-btn, [data-act="ask"], .sub-tabs, .ov-actions').forEach((x) => x.remove());
  c.querySelectorAll('button').forEach((b) => { const s = document.createElement('span'); s.className = b.className; s.innerHTML = b.innerHTML; b.replaceWith(s); });
  c.querySelectorAll('*').forEach((el) => { for (const a of [...el.attributes]) if (/^(data-|on|tabindex|id$|contenteditable)/.test(a.name)) el.removeAttribute(a.name); });
  c.removeAttribute('id'); c.className = 'ex-guide';
  const theme = document.documentElement.dataset.theme ? ` data-theme="${document.documentElement.dataset.theme}"` : '';
  const title = `${S.G.root}: guide`;
  const html = `<!doctype html><html lang="en"${theme}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>${exCss()}
html, body { height: auto !important; overflow: visible !important; }
body { padding: 0 !important; }
body::before, body::after { display: none !important; }
.ex-guide { display: block !important; position: static !important; height: auto !important; overflow: visible !important; max-width: 920px; margin: 0 auto; padding: 40px 28px 80px; animation: none !important; opacity: 1 !important; transform: none !important; }
.ex-guide * { animation: none !important; transition: none !important; }
.ex-guide .st-rv, .ex-guide [class*="rv"] { opacity: 1 !important; transform: none !important; }
.ex-foot { max-width: 920px; margin: 0 auto; padding: 18px 28px 40px; font-size: 12px; color: var(--text3); border-top: 1px solid var(--hair); }
@media print {
  :root, :root[data-theme] { --bg: #fff; --text: #12151b; --text2: #3d4350; --text3: #6b7280; --glass-solid: #fff; --hair: rgba(0,0,0,.14); --fill: rgba(0,0,0,.04); --accent: #1f5fd0; }
  html, body { background: #fff !important; color: #12151b !important; }
  .ex-guide { max-width: none; padding: 0; }
  .ex-guide section, .ex-guide .card { break-inside: avoid; }
  .ex-guide * { backdrop-filter: none !important; box-shadow: none !important; }
  a { color: inherit; text-decoration: none; }
}
</style></head><body>${c.outerHTML}<div class="ex-foot">${esc(S.G.root)}, written by CodeArch on ${exDate()}.${EX.full && exAbs() ? ` Folder: ${esc(exAbs())}` : ''}</div></body></html>`;
  return exScrub(html);
}
function exGuide(pdf) {
  const html = exGuideHtml(); if (!html) return exToast('Open the Guide first, it is built from that page.', true);
  if (!pdf) { exDownload(exFile('guide', 'html'), html, 'text/html'); return exToast(`Saved ${exFile('guide', 'html')}`); }
  const w = window.open('', '_blank'); if (!w) return exToast('Allow pop-ups to save as PDF, or use the HTML file and print it.', true);
  w.document.open(); w.document.write(html.replace('</body>', '<script>addEventListener("load",()=>setTimeout(()=>print(),400))</script></body>')); w.document.close();
}

/* ---- the Map ---- */
const exVis = (sel) => { const e = $(sel); return !!e && !e.classList.contains('hidden') && e.offsetParent !== null; };
const exX = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function exRingSvg() {
  const E = rg.Rb + 150, scale = Math.min(1.5, 1800 / (2 * E));
  // The bundled lines are drawn on a canvas by the ring; they ride along as one picture under the vector parts.
  const cv = document.createElement('canvas'); cv.width = cv.height = Math.round(2 * E * scale);
  const ctx = cv.getContext('2d'); ctx.setTransform(scale, 0, 0, scale, E * scale, E * scale);
  try { rgPaintLines(ctx, 1, 0, false); } catch {}
  const bg = css('--bg'), t1 = css('--text'), t2 = css('--text2'), mono = "Geist Mono, ui-monospace, Menlo, Consolas, monospace";
  let g = '';
  for (const p of rg.svg.querySelectorAll('.rg-band, .rg-farc')) g += `<path d="${exX(p.getAttribute('d'))}" fill="none" stroke="${exX(p.getAttribute('stroke'))}" stroke-width="${p.classList.contains('rg-band') ? 6 : 2}" opacity="${p.classList.contains('rg-band') ? 0.9 : 0.55}"/>`;
  for (const L of rg.leaves) {
    const flip = Math.cos(L.th) < -0.001, rot = ((flip ? L.th + Math.PI : L.th) * 180) / Math.PI, chg = L.g?.classList.contains('cx-c'), aff = L.g?.classList.contains('cx-a');
    g += `<g transform="translate(${L.x.toFixed(1)} ${L.y.toFixed(1)})"><circle r="${L.r0}" fill="${exX(L.col)}" fill-opacity="${chg ? 0.9 : 0.4}" stroke="${chg ? '#4fb3ff' : exX(L.col)}" stroke-width="${chg ? 2 : 1.2}" ${aff ? 'stroke-dasharray="2 2"' : ''}/>${L.entry ? `<circle r="${L.r0 + 2.6}" fill="none" stroke="${css('--good')}" stroke-width="1.6"/>` : ''}<text transform="rotate(${rot.toFixed(2)})" x="${flip ? -rg.LX : rg.LX}" text-anchor="${flip ? 'end' : 'start'}" dominant-baseline="central" font-family="${mono}" font-size="10.5" fill="${t2}">${exX(L.label)}</text></g>`;
  }
  for (const s of rg.secs) { const flip = Math.cos(s.thm) < -0.001; g += `<g transform="rotate(${(((flip ? s.thm + Math.PI : s.thm) * 180) / Math.PI).toFixed(2)}) translate(${flip ? -rg.Rb : rg.Rb} 0)"><text x="${flip ? -10 : 10}" text-anchor="${flip ? 'end' : 'start'}" dominant-baseline="central" font-family="Geist, system-ui, sans-serif" font-weight="600" font-size="12" fill="${t1}">${exX(rgCut(s.name, 28))}</text></g>`; }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-E} ${-E} ${2 * E} ${2 * E}" width="${Math.round(E)}" height="${Math.round(E)}"><rect x="${-E}" y="${-E}" width="${2 * E}" height="${2 * E}" fill="${bg}"/><image x="${-E}" y="${-E}" width="${2 * E}" height="${2 * E}" href="${cv.toDataURL('image/png')}"/>${g}</svg>`;
}
function exCySvg() {
  const cy = S.cy, bb = cy.elements().boundingBox(), pad = 30, W = bb.w + pad * 2, H = bb.h + pad * 2, ox = -bb.x1 + pad, oy = -bb.y1 + pad;
  let e = '', n = '';
  cy.edges().forEach((x) => { const a = x.source().position(), b = x.target().position(); e += `<line x1="${(a.x + ox).toFixed(1)}" y1="${(a.y + oy).toFixed(1)}" x2="${(b.x + ox).toFixed(1)}" y2="${(b.y + oy).toFixed(1)}" stroke="${exX(x.style('line-color'))}" stroke-opacity="0.55" stroke-width="1.2"/>`; });
  cy.nodes().forEach((x) => { const p = x.position(), w = x.width(), h = x.height(), round = x.style('shape') === 'ellipse'; n += round ? `<ellipse cx="${(p.x + ox).toFixed(1)}" cy="${(p.y + oy).toFixed(1)}" rx="${w / 2}" ry="${h / 2}" fill="${exX(x.style('background-color'))}" stroke="${exX(x.style('border-color'))}"/>` : `<rect x="${(p.x + ox - w / 2).toFixed(1)}" y="${(p.y + oy - h / 2).toFixed(1)}" width="${w}" height="${h}" rx="6" fill="${exX(x.style('background-color'))}" stroke="${exX(x.style('border-color'))}"/>`; const l = x.data('label') || x.style('label'); if (l) n += `<text x="${(p.x + ox).toFixed(1)}" y="${(p.y + oy + h / 2 + 12).toFixed(1)}" text-anchor="middle" font-family="Geist, system-ui, sans-serif" font-size="11" fill="${css('--text2')}">${exX(l)}</text>`; });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" width="${W.toFixed(0)}" height="${H.toFixed(0)}"><rect width="100%" height="100%" fill="${css('--bg')}"/>${e}${n}</svg>`;
}
function exMapSvg() {
  if (exVis('#ring') && rg.leaves.length) return exRingSvg();
  for (const id of ['#river', '#callriver']) if (exVis(id)) { const s = $(id + ' svg'); if (s) { const c = s.cloneNode(true); c.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); return exInline(s, c); } }
  if (S.cy && exVis('#cy')) return exCySvg();
  return '';
}
// Copy what the page's CSS gave each element into the clone so the file looks the same on its own.
function exInline(src, clone) {
  const props = ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'fill-opacity', 'opacity', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'stroke-dasharray', 'stroke-linecap'];
  const a = [src, ...src.querySelectorAll('*')], b = [clone, ...clone.querySelectorAll('*')];
  a.forEach((el, i) => { const cs = getComputedStyle(el), t = b[i]; let st = ''; for (const p of props) { const v = cs.getPropertyValue(p); if (v) st += `${p}:${v};`; } t.setAttribute('style', st); });
  const bb = src.getBBox?.(); const w = src.clientWidth || 1200, h = src.clientHeight || 800;
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);
  clone.setAttribute('width', w); clone.setAttribute('height', h);
  return `<svg xmlns="http://www.w3.org/2000/svg" ${[...clone.attributes].filter((x) => x.name !== 'xmlns').map((x) => `${x.name}="${exX(x.value)}"`).join(' ')}><rect width="100%" height="100%" fill="${css('--bg')}"/>${clone.innerHTML}</svg>`;
}
function exMap(kind) {
  if (S.view !== 'map') { go('map'); return setTimeout(() => exMap(kind), 500); }
  if (kind === 'png') {
    if (exVis('#ring') && typeof rgPng === 'function') return rgPng();
    if (S.cy && exVis('#cy')) { const a = document.createElement('a'); a.href = S.cy.png({ full: true, scale: 2, bg: css('--bg') }); a.download = exFile('map', 'png'); a.click(); return; }
  }
  const svg = exMapSvg(); if (!svg) return exToast('There is no map on screen to save.', true);
  if (kind === 'svg') { exDownload(exFile('map', 'svg'), exScrub(svg), 'image/svg+xml'); return exToast(`Saved ${exFile('map', 'svg')}`); }
  // PNG of a picture that has no canvas of its own: draw the SVG.
  const img = new Image(); img.onload = () => { const c = document.createElement('canvas'); c.width = img.width * 2; c.height = img.height * 2; const x = c.getContext('2d'); x.scale(2, 2); x.drawImage(img, 0, 0); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = exFile('map', 'png'); a.click(); };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/* ---- the menu ---- */
function exItems() {
  const G = S.G, v = S.view, has = { chat: (S.chat || []).length, change: !!S.cx?.res, shapes: (G.shapes || []).length, ideas: (G.ideas || []).length };
  const all = [
    { grp: 'Summaries', rows: [['Markdown', 'summaries-md', 'Repository, sections, files and functions in plain words'], ['JSON', 'summaries-json', 'The same, for tools']] },
    { grp: 'Guide', rows: [['One HTML page', 'guide-html', 'Self contained, opens anywhere'], ['PDF', 'guide-pdf', 'Opens the print dialog: Save as PDF']] },
    { grp: 'Map', rows: [['SVG', 'map-svg', 'The view on screen, as vectors'], ['PNG', 'map-png', 'The view on screen, as a picture']] },
    { grp: 'Story', rows: [['Idea flows', 'flows', has.ideas ? 'Markdown with a mermaid diagram per idea' : 'No ideas found yet', !has.ideas]] },
    { grp: 'More', rows: [['Answers', 'answers', has.chat ? 'Your questions and the answers, Markdown' : 'Ask a question first', !has.chat], ['Change explanation', 'change', has.change ? 'Ready to paste as a pull request description' : 'Explain a change first', !has.change], ['Data shapes', 'shapes', has.shapes ? 'Types and where they are made, changed and read' : 'No data shapes found', !has.shapes]] },
  ];
  const first = { map: 'Map', overview: 'Guide', story: 'Story', ideas: 'Story', contribute: 'More' }[v];
  return first ? [...all.filter((g) => g.grp === first), ...all.filter((g) => g.grp !== first)] : all;
}
function exMenu() {
  let m = $('#exMenu'); if (!m) { m = document.createElement('div'); m.id = 'exMenu'; m.className = 'hidden'; m.setAttribute('role', 'menu'); document.body.appendChild(m); m.addEventListener('click', exClick); m.addEventListener('change', (e) => { if (e.target.id === 'exFull') EX.full = e.target.checked; }); }
  return m;
}
function exToggle(show) {
  const m = exMenu(), b = $('#exportBtn'); EX.open = show ?? !EX.open;
  if (!EX.open) { m.classList.add('hidden'); b?.setAttribute('aria-expanded', 'false'); return; }
  m.innerHTML = `<div class="ex-h">Export</div>${exItems().map((g) => `<div class="ex-g"><div class="ex-gh">${g.grp}</div>${g.rows.map(([t, k, d, off]) => `<button role="menuitem" data-ex="${k}" ${off ? 'disabled' : ''}><b>${t}</b><span>${d}</span></button>`).join('')}</div>`).join('')}
    <label class="ex-priv"><input type="checkbox" id="exFull" ${EX.full ? 'checked' : ''}><span>Include this computer's folder path <em>off by default</em></span></label>`;
  const r = b.getBoundingClientRect(); m.style.top = r.bottom + 8 + 'px'; m.style.right = Math.max(8, innerWidth - r.right) + 'px';
  m.classList.remove('hidden'); b.setAttribute('aria-expanded', 'true'); m.querySelector('button:not([disabled])')?.focus();
}
function exClick(e) {
  const b = e.target.closest('[data-ex]'); if (!b || b.disabled) return;
  const k = b.dataset.ex; exToggle(false);
  if (k === 'summaries-md') return exServer('summaries', { format: 'md' });
  if (k === 'summaries-json') return exServer('summaries', { format: 'json' });
  if (k === 'flows') return exServer('flows');
  if (k === 'shapes') return exServer('shapes');
  if (k === 'answers') return exServer('answers', { chat: S.chat });
  if (k === 'change') return typeof cxMarkdown === 'function' ? cxMarkdown('save') : undefined;
  if (k === 'guide-html') return exGuide(false);
  if (k === 'guide-pdf') return exGuide(true);
  if (k === 'map-svg') return exMap('svg');
  if (k === 'map-png') return exMap('png');
}
{
  const tools = $('#top .tools'), panel = $('#panelBtn');
  if (tools && panel) {
    const b = document.createElement('button'); b.className = 'icon-btn'; b.id = 'exportBtn'; b.title = 'Export: summaries, guide, map, flows'; b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', 'Export');
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14"/></svg>';
    tools.insertBefore(b, panel); b.addEventListener('click', (e) => { e.stopPropagation(); exToggle(); });
  }
  document.addEventListener('click', (e) => { if (EX.open && !e.target.closest('#exMenu, #exportBtn')) exToggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && EX.open) { exToggle(false); $('#exportBtn')?.focus(); } });
  const pa = paletteActions;
  paletteActions = function () {
    const out = pa(), at = out.findIndex((x) => x.head === 'Pages');
    out.splice(at < 0 ? out.length : at, 0,
      { head: 'Actions', title: 'Export summaries as Markdown', sub: 'Repository, sections, files and functions', go: () => exServer('summaries', { format: 'md' }) },
      { head: 'Actions', title: 'Export the Guide as one HTML page', sub: 'Or print it as a PDF from the Export menu', go: () => exGuide(false) },
      { head: 'Actions', title: 'Export the map', sub: 'SVG', go: () => exMap('svg') },
      { head: 'Actions', title: 'Open the export menu', sub: 'All the ways to save this', go: () => setTimeout(() => exToggle(true), 50) });
    return out;
  };
}
