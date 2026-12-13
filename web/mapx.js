/* Map extras: a guided tour of the ring, and "Ask the map".
   Both drive the ring through rg.ask (a held highlight) and rgGlideTo (a smooth zoom). Names start with mx. */

const mx = { tour: null, timer: 0, t0: 0, dur: 8000, paused: false };

// Ideas in story order: start where the program starts, then follow the calls between ideas.
function mxIdeaOrder() {
  const ideas = (S.G.ideas || []).filter((i) => i.files?.length);
  if (!ideas.length) return [];
  const of = new Map();
  for (const i of ideas) for (const f of i.functions || []) if (!of.has(f)) of.set(f, i.id);
  const w = new Map();
  for (const e of S.G.fnEdges || []) {
    const a = of.get(e.from), b = of.get(e.to);
    if (a && b && a !== b) w.set(a + '>' + b, (w.get(a + '>' + b) || 0) + 1);
  }
  const isEntry = (i) => { const [f, fn] = String(i.start || '').split('#'); return !!S.G.files[f]?.entry && /^main$/i.test(fn || ''); };
  const byScore = [...ideas].sort((a, b) => (b.score || 0) - (a.score || 0));
  const out = [], seen = new Set();
  const visit = (i) => {
    if (seen.has(i.id)) return; seen.add(i.id); out.push(i);
    const next = ideas.filter((j) => !seen.has(j.id) && w.get(i.id + '>' + j.id)).sort((a, b) => w.get(i.id + '>' + b.id) - w.get(i.id + '>' + a.id));
    for (const j of next) visit(j);
  };
  for (const i of byScore.filter(isEntry)) visit(i);
  for (const i of byScore) visit(i);
  return out;
}
const mxIdeaName = (i) => S.G.ideaNotes?.[i.id]?.name || i.name;
const mxIdeaWhat = (i) => S.G.ideaNotes?.[i.id]?.what || '';

function mxEnsureRing() {
  if (S.view !== 'map') go('map');
  if (!rgWants()) { S.mapArea = null; S.mapModule = null; setMode('files'); }
}

/* ---------- guided tour ---------- */
function mxTourSteps() {
  const files = Object.keys(S.G.files).length, secs = rg.secs.length;
  const steps = [{ title: S.G.root, text: `${plural(files, 'file')} in ${plural(secs, 'section')}. Each coloured arc is a section; lines are files using each other. Here is how it fits together.`, match: null }];
  const entry = Object.values(S.G.files).filter((f) => f.entry && !/test/i.test(f.path)).map((f) => f.path);
  if (entry.length) steps.push({ title: 'Where it starts', text: `The program starts in ${entry.slice(0, 3).map(base).join(', ')}${entry.length > 3 ? ` and ${entry.length - 3} more` : ''}. Green rings mark them on the map.`, match: (L) => entry.includes(L.path), files: entry });
  for (const i of mxIdeaOrder().slice(0, 7)) steps.push({ title: mxIdeaName(i), text: mxIdeaWhat(i) || `Works across ${plural(i.files.length, 'file')}.`, match: (L) => i.files.includes(L.path), files: i.files });
  const top = Object.values(S.G.files).sort((a, b) => (b.dependents?.length || 0) - (a.dependents?.length || 0)).slice(0, 4).map((f) => f.path);
  steps.push({ title: 'What everything stands on', text: `${top.map(base).join(', ')} are used the most. Change them with care.`, match: (L) => top.includes(L.path), files: top });
  return steps;
}
function mxTourStart() {
  if (!S.G) return;
  mxAskClear();
  mxEnsureRing();
  requestAnimationFrame(() => {
    mx.tour = { steps: mxTourSteps(), at: 0 };
    mxTourCard();
    mxTourShow(0);
  });
}
function mxTourShow(n) {
  const T = mx.tour; if (!T) return;
  T.at = Math.max(0, Math.min(T.steps.length - 1, n));
  const st = T.steps[T.at];
  rg.ask = st.match ? { key: 'tour', match: st.match } : null;
  rgHighlight();
  const leaves = st.match ? rg.leaves.filter(st.match) : rg.leaves;
  if (!st.match) rgGlideTo(rg.leaves, { pad: 0.95, bottom: 200 });
  else rgGlideTo(leaves, { maxK: 2.2, pad: 0.9, bottom: 200 });
  const c = $('#mxTour');
  c.querySelector('.mx-n').textContent = `${T.at + 1} of ${T.steps.length}`;
  const body = c.querySelector('.mx-body');
  body.classList.remove('in'); void body.offsetWidth; body.classList.add('in');
  body.innerHTML = `<h3>${esc(st.title)}</h3><p>${esc(st.text)}</p>${st.files?.length ? `<div class="mx-files">${st.files.slice(0, 6).map((f) => `<button data-f="${esc(f)}">${esc(base(f))}</button>`).join('')}${st.files.length > 6 ? `<span>+${st.files.length - 6}</span>` : ''}</div>` : ''}`;
  body.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { mxTourPause(true); select(b.dataset.f); }; });
  c.querySelector('.mx-dots').innerHTML = T.steps.map((_, i) => `<i class="${i === T.at ? 'on' : i < T.at ? 'done' : ''}" data-i="${i}"></i>`).join('');
  c.querySelector('[data-a="prev"]').disabled = T.at === 0;
  c.querySelector('[data-a="next"]').textContent = T.at === T.steps.length - 1 ? 'Finish' : 'Next';
  mxTourTimer();
}
function mxTourTimer() {
  cancelAnimationFrame(mx.timer);
  const bar = $('#mxTour .mx-bar i'); if (!bar) return;
  mx.t0 = performance.now() - (mx.elapsed || 0); mx.elapsed = 0;
  const tick = (now) => {
    if (!mx.tour) return;
    if (mx.paused) { mx.elapsed = now - mx.t0; bar.style.transform = `scaleX(${mx.elapsed / mx.dur})`; mx.timer = requestAnimationFrame(tick); return; }
    const p = (now - mx.t0) / mx.dur;
    bar.style.transform = `scaleX(${Math.min(1, p)})`;
    if (p >= 1) { if (mx.tour.at < mx.tour.steps.length - 1) return mxTourShow(mx.tour.at + 1); return; }
    mx.timer = requestAnimationFrame(tick);
  };
  mx.timer = requestAnimationFrame(tick);
}
function mxTourPause(on) {
  if (!mx.tour) return;
  if (on && !mx.paused) mx.elapsed = performance.now() - mx.t0;
  if (!on && mx.paused) mx.t0 = performance.now() - (mx.elapsed || 0);
  mx.paused = on; $('#mxTour').classList.toggle('paused', on);
  $('#mxTour [data-a="play"]').innerHTML = on ? MX_PLAY : MX_PAUSE;
}
const MX_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/></svg>';
const MX_PAUSE = '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>';
function mxTourCard() {
  let c = $('#mxTour');
  if (!c) {
    c = document.createElement('div'); c.id = 'mxTour'; c.className = 'mx-card';
    c.innerHTML = `<div class="mx-head"><span class="mx-tag">Tour</span><span class="mx-n"></span><div class="mx-dots"></div><button class="mx-x" data-a="close" title="End the tour">×</button></div>
      <div class="mx-body"></div>
      <div class="mx-foot"><button data-a="prev">Back</button><button data-a="play" class="mx-play" title="Pause or play">${MX_PAUSE}</button><button data-a="next" class="mx-next">Next</button></div>
      <div class="mx-bar"><i></i></div>`;
    $('#map').appendChild(c);
    c.addEventListener('click', (ev) => {
      const d = ev.target.closest('[data-i]'); if (d && ev.target.closest('.mx-dots')) return mxTourShow(+d.dataset.i);
      const a = ev.target.closest('[data-a]')?.dataset.a;
      if (a === 'close') mxTourEnd();
      else if (a === 'prev') mxTourShow(mx.tour.at - 1);
      else if (a === 'next') mx.tour.at === mx.tour.steps.length - 1 ? mxTourEnd() : mxTourShow(mx.tour.at + 1);
      else if (a === 'play') mxTourPause(!mx.paused);
    });
    c.addEventListener('pointerenter', () => { mx.hoverPause = !mx.paused; if (mx.hoverPause) mxTourPause(true); });
    c.addEventListener('pointerleave', () => { if (mx.hoverPause) mxTourPause(false); mx.hoverPause = false; });
  }
  mx.paused = false; mx.elapsed = 0; c.classList.remove('paused', 'out');
  $('#map').classList.add('mx-touring');
}
function mxTourEnd() {
  if (!mx.tour) return;
  mx.tour = null; cancelAnimationFrame(mx.timer);
  rg.ask = null; rgHighlight();
  const c = $('#mxTour'); if (c) { c.classList.add('out'); setTimeout(() => c.remove(), 260); }
  $('#map').classList.remove('mx-touring');
  if (rgVisible()) rgUnzoom();
}
addEventListener('keydown', (ev) => {
  if (!mx.tour || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if (ev.key === 'ArrowRight') mxTourShow(mx.tour.at + 1);
  else if (ev.key === 'ArrowLeft') mxTourShow(mx.tour.at - 1);
  else if (ev.key === ' ') { ev.preventDefault(); mxTourPause(!mx.paused); }
  else if (ev.key === 'Escape') mxTourEnd();
});

/* ---------- ask the map ---------- */
function mxAskBar() {
  if ($('#mxAsk')) return;
  const f = document.createElement('form'); f.id = 'mxAsk'; f.autocomplete = 'off';
  f.innerHTML = `<svg viewBox="0 0 24 24" class="mx-spark"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/></svg>
    <input id="mxQ" placeholder="Ask the map: where are jobs cancelled?" spellcheck="false">
    <button type="submit" class="mx-go" title="Ask">${'<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>'}</button>
    <button type="button" class="mx-tourbtn" title="A short guided tour of this map">${MX_PLAY}<span>Tour</span></button>`;
  $('#map').appendChild(f);
  f.addEventListener('submit', (ev) => { ev.preventDefault(); mxAsk($('#mxQ').value.trim()); });
  f.querySelector('.mx-tourbtn').onclick = () => mxTourStart();
  $('#mxQ').addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { $('#mxQ').value = ''; mxAskClear(); $('#mxQ').blur(); } });
}
async function mxAsk(q) {
  if (!q) return mxAskClear();
  mxTourEnd();
  const bar = $('#mxAsk'); bar.classList.add('busy');
  let hits = [];
  try { hits = await (await fetch('/api/search?q=' + encodeURIComponent(q))).json(); } catch {}
  bar.classList.remove('busy');
  if (!Array.isArray(hits)) hits = [];
  const best = hits[0]?.score || 0;
  hits = hits.filter((h) => h.score >= best * 0.45).slice(0, 8);
  mxEnsureRing();
  if (S.sel) clearSelection();
  const files = new Set(hits.map((h) => h.file)), fns = new Set(hits.flatMap((h) => (h.fns || []).map((n) => `${h.file}#${n}`)));
  rg.ask = hits.length ? { key: 'ask', match: (L) => (L.fn ? fns.has(L.id) || (!fns.size && files.has(L.path)) : files.has(L.path)) } : null;
  requestAnimationFrame(() => {
    rgHighlight();
    const leaves = rg.ask ? rg.leaves.filter(rg.ask.match) : [];
    if (leaves.length) rgGlideTo(leaves, { maxK: 1.25, pad: 0.72, left: 360 });
    mxAnswer(q, hits);
  });
}
function mxAnswer(q, hits) {
  let c = $('#mxAns');
  if (!c) { c = document.createElement('div'); c.id = 'mxAns'; c.className = 'mx-card'; $('#map').appendChild(c); }
  c.classList.remove('out');
  const why = (h) => String(h.why || '').replace(/^path;?\s*/, '').replace(/text "([^"]{0,60})[^"]*".*/, 'says "$1"').slice(0, 90);
  c.innerHTML = hits.length
    ? `<div class="mx-head"><span class="mx-tag">Answer</span><span class="mx-n">${plural(hits.length, 'place')} on the map</span><button class="mx-x" title="Clear">×</button></div>
      <div class="mx-hits">${hits.map((h) => `<button data-f="${esc(h.file)}"><b>${esc(base(h.file))}</b>${h.fns?.length ? `<em>${esc(h.fns.slice(0, 2).join(', '))}</em>` : ''}<span>${esc(why(h) || S.G.files[h.file]?.summary || '')}</span></button>`).join('')}</div>
      ${S.status?.ai ? `<div class="mx-foot"><button class="mx-next" data-a="explain">Explain with AI</button></div>` : ''}`
    : `<div class="mx-head"><span class="mx-tag">Answer</span><span class="mx-n">Nothing matched "${esc(q)}"</span><button class="mx-x" title="Clear">×</button></div><p class="mx-none">Try a word the code would use, like a function name or a message it prints.</p>`;
  c.querySelector('.mx-x').onclick = () => { $('#mxQ').value = ''; mxAskClear(); };
  c.querySelectorAll('[data-f]').forEach((b) => {
    b.onclick = () => select(b.dataset.f);
    b.onmouseenter = () => { const s = new Set(rg.leaves.filter((L) => L.path === b.dataset.f).map((L) => L.i)); if (s.size) rgSetHover({ key: 'mxh' + b.dataset.f, set: s }); };
    b.onmouseleave = () => rgSetHover(null);
  });
  const ex = c.querySelector('[data-a="explain"]');
  if (ex) ex.onclick = () => askAbout(`${q}\n\nThe map points at: ${hits.map((h) => h.file + (h.fns?.length ? ` (${h.fns.slice(0, 3).join(', ')})` : '')).join('; ')}.`);
}
function mxAskClear() {
  if (rg.ask?.key === 'ask') { rg.ask = null; rgHighlight(); }
  const c = $('#mxAns'); if (c) { c.classList.add('out'); setTimeout(() => c.remove(), 240); }
}

// The bar lives on the map; it hides when the ring is not showing (other modes still accept a question and switch to the ring).
mxAskBar();
