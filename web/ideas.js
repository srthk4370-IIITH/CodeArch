/* Ideas: the several things this codebase does, with the functions and files behind each. */
const ixNote = (i) => (S.G.ideaNotes || {})[i.id] || null;
const ixName = (i) => ixNote(i)?.name || i.name;
const ixFn = (id) => (typeof fnById === 'function' ? fnById(id) : null);
const ixPath = (id) => id.slice(0, id.indexOf('#'));
const ixFnName = (id) => id.slice(id.indexOf('#') + 1);
const ixLine = (id) => { const f = ixFn(id); return f ? firstSent(f.llm || f.summary || '') : ''; };
function ixWhat(i) {
  const n = ixNote(i); if (n?.what) return n.what;
  const s = ixFnName(i.start), nxt = i.flow.slice(1, 3).map(ixFnName);
  return `Starts at ${s}${nxt.length ? `, then calls ${nxt.join(' and ')}` : ''}.`;
}
const ixChips = (i) => (i.sections || []).slice(0, 3).map((a) => (S.G.areas || []).find((x) => x.id === a)).filter(Boolean)
  .map((a) => `<span class="ix-chip"><i style="background:${areaColor(a)}"></i>${esc(a.name)}</span>`).join('');
const ixCount = (i) => `${plural(i.functions.length, 'function')} in ${plural(i.files.length, 'file')}`;

function renderIdeas(soft) {
  const el = $('#ideas'); if (!el || !S.G) return;
  const list = S.G.ideas || [];
  const keepScroll = soft ? el.scrollTop : 0;
  const sel = list.find((x) => x.id === S.ideaSel);
  // Ideas the local model has not named yet go to the front of its queue.
  if (!soft && typeof focusLocal === 'function') focusLocal(list.filter((x) => !ixNote(x)).map((x) => 'idea:' + x.id));
  if (!list.length) {
    el.innerHTML = `<div class="page"><div class="page-h"><div class="eyebrow"><i></i>Ideas</div><h1>Ideas</h1><p>No clear ideas found. This works best on code where functions call each other.</p></div></div>`;
    return;
  }
  el.innerHTML = sel ? ixDetail(sel) : ixList(list);
  el.scrollTop = soft ? keepScroll : 0;
}

function ixList(list) {
  return `<div class="page"><div class="page-h"><div class="eyebrow"><i></i>Ideas</div><h1>What this code is made of</h1><p>Each idea is a group of functions that work on one thing. Pick one to see where it starts and how it flows.</p></div>
  <div class="ix-grid">${list.map((i) => `<button class="ix-card" data-idea="${esc(i.id)}">
    <div class="ix-name">${esc(ixName(i))}${ixNote(i) ? '' : ''}</div>
    <div class="ix-what">${esc(ixWhat(i))}</div>
    <div class="ix-foot"><span>${esc(ixCount(i))}</span><span class="ix-chips">${ixChips(i)}</span></div>
  </button>`).join('')}</div></div>`;
}

function ixDetail(i) {
  const fnRow = (id, n) => { const f = ixFn(id), line = ixLine(id); return `<button class="ix-fn" data-fn="${esc(id)}">${n != null ? `<b>${n}</b>` : ''}<span class="ix-fn-t"><span class="ix-fn-n">${esc(ixFnName(id))}</span><span class="ix-fn-f">${esc(ixPath(id).split('/').pop())}${f?.tier === 'hard' ? ' · subtle' : ''}</span></span>${line ? `<span class="ix-fn-s">${esc(line)}</span>` : ''}</button>`; };
  const study = i.study || i.functions, shown = S.ideaAll === i.id ? study : study.slice(0, 10);
  const concepts = (i.concepts || []).filter((id) => S.G.concepts?.[id]);
  return `<div class="page ix-detail"><button class="ix-back" data-ix-back>All ideas</button>
  <div class="page-h"><div class="eyebrow"><i></i>Idea</div><h1>${esc(ixName(i))}</h1><p>${esc(ixWhat(i))}</p></div>
  <div class="ix-meta"><span>${esc(ixCount(i))}</span>${ixChips(i)}<button class="btn" data-ix-map="${esc(i.id)}">Show on map</button>${typeof stIdeaFlowSvg === 'function' ? `<button class="btn" data-ix-chart="${esc(i.id)}">${S.ixChart === i.id ? 'Hide flowchart' : 'Flowchart'}</button>` : ''}</div>
  ${S.ixChart === i.id && typeof stIdeaFlowSvg === 'function' ? `<section class="ix-sec"><h3>Flowchart</h3>${stIdeaFlowSvg(i)}</section>` : ''}
  <section class="ix-sec"><h3>Where it starts</h3>${fnRow(i.start)}</section>
  ${i.flow.length > 1 ? `<section class="ix-sec"><h3>How it flows</h3><div class="ix-steps">${i.flow.map((id, n) => fnRow(id, n + 1)).join('')}</div></section>` : ''}
  ${concepts.length ? `<section class="ix-sec"><h3>Concepts needed</h3><div class="concepts">${concepts.map((id) => `<button class="concept" data-concept-open="${esc(id)}">${esc(S.G.concepts[id].name)}</button>`).join('')}</div></section>` : ''}
  <section class="ix-sec"><h3>Study path</h3><div class="ix-steps">${shown.map((id, n) => fnRow(id, n + 1)).join('')}</div>
    ${study.length > 10 ? `<button class="ix-more" data-ix-all="${esc(i.id)}">${S.ideaAll === i.id ? 'Show first 10' : `Show all ${study.length}`}</button>` : ''}</section>
  <section class="ix-sec"><h3>Files</h3><div class="ix-files">${i.files.map((p) => `<button class="ix-file" data-ix-file="${esc(p)}">${esc(p)}</button>`).join('')}</div>
    ${(i.related || []).length ? `<h4>Often changed together with these</h4><div class="ix-files">${i.related.map((p) => `<button class="ix-file" data-ix-file="${esc(p)}">${esc(p)}</button>`).join('')}</div>` : ''}</section></div>`;
}

function ixOnMap(i) {
  S.sel = null; S.fnSel = null; S.modSel = null; S.traceInfo = null; S.mapArea = null; S.mapModule = null;
  S.trace = { files: i.files, closure: i.files }; S.mode = 'files';
  go('map'); renderGraph();
}

$('#ideas').addEventListener('click', (e) => {
  const t = e.target;
  const card = t.closest('[data-idea]'); if (card) { S.ideaSel = card.dataset.idea; renderIdeas(); return; }
  if (t.closest('[data-ix-back]')) { S.ideaSel = null; renderIdeas(); return; }
  const all = t.closest('[data-ix-all]'); if (all) { S.ideaAll = S.ideaAll === all.dataset.ixAll ? null : all.dataset.ixAll; renderIdeas(true); return; }
  const ch = t.closest('[data-ix-chart]'); if (ch) { S.ixChart = S.ixChart === ch.dataset.ixChart ? null : ch.dataset.ixChart; renderIdeas(true); return; }
  const m = t.closest('[data-ix-map]'); if (m) { const i = S.G.ideas.find((x) => x.id === m.dataset.ixMap); if (i) ixOnMap(i); return; }
  const fn = t.closest('[data-fn]'); if (fn) { const id = fn.dataset.fn; gotoFn(ixPath(id), ixFnName(id)); return; }
  const f = t.closest('[data-ix-file]'); if (f) { openFile(f.dataset.ixFile); return; }
  const c = t.closest('[data-concept-open]'); if (c) openLesson(c.dataset.conceptOpen);
});

/* Share menu: lives at the right of the Understand tabs. */
function shareMenu() {
  return `<div class="share"><button class="share-b" data-share>Share</button><div class="share-m ${S.shareOpen ? '' : 'hidden'}"><button data-share-go="present">Present</button></div></div>`;
}
document.addEventListener('click', (e) => {
  const go1 = e.target.closest('[data-share-go]');
  if (go1) { S.shareOpen = false; go(go1.dataset.shareGo); return; }
  const open = !!e.target.closest('[data-share]');
  if (open || S.shareOpen) { S.shareOpen = open && !S.shareOpen; $('#subnav .share-m')?.classList.toggle('hidden', !S.shareOpen); }
});
