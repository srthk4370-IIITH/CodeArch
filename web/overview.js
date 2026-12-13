/* Guide page, cinematic version: hero with the repo's own code galaxy, numbers band, chapter tiles.
   Wraps renderOverview from app.js; the original markup (chapters, handlers, ids) stays and is only restyled. */
(() => {
  if (typeof renderOverview !== 'function') return;
  const orig = renderOverview;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf = 0, io = null, scrollFn = null, seen = false;
  const TEASE = {
    what: 'The idea in plain words, and what it is made of.',
    parts: 'The sections of the code and how they relate.',
    how: 'Follow the work from start to finish.',
    run: 'The commands to get it running.',
    read: 'Which functions to read first, and why.',
    ideas: 'Patterns and algorithms you will meet here.',
    help: 'A safe, small place to make your first change.',
  };
  const SPARK = '<svg class="ov-spark" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="ovSg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4fb3ff"/><stop offset="1" stop-color="#ff7a6b"/></linearGradient></defs><path fill="url(#ovSg)" d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z"/><path fill="url(#ovSg)" d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" opacity=".8"/></svg>';
  const isLight = () => { const m = /\d+/g, c = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); if (c[0] === '#') { const h = c.length === 4 ? c.replace(/./g, (x, i) => (i ? x + x : x)) : c; return parseInt(h.slice(1, 3), 16) > 150; } return (c.match(m) || [0])[0] > 150; };

  /* Fallback galaxy in canvas 2D: one spiral arm per section, dots weighted by file count. */
  function fallbackGalaxy(cv, o) {
    const ctx = cv.getContext('2d'), arms = o.arms, n = Math.max(1, arms.length);
    const total = arms.reduce((a, b) => a + (b.weight || 1), 0) || 1, pts = [];
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    arms.forEach((a, i) => {
      const cnt = Math.max(40, Math.round(o.points * (a.weight || 1) / total));
      for (let k = 0; k < cnt; k++) {
        const t = Math.pow(rnd(), 0.8), th = (i / n) * Math.PI * 2 + t * 3.4 + (rnd() - 0.5) * 0.55 * (0.4 + t);
        pts.push({ arm: i, r: 0.06 + t * 0.94, th, z: (rnd() - 0.5) * 0.12, s: 0.6 + rnd() * 1.5, c: a.color });
      }
    });
    let hl = -1, ang = 0, px = 0, py = 0, tx = 0, ty = 0, W = 0, H = 0, dpr = 1, live = true;
    const size = () => { const r = cv.getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height; cv.width = Math.max(1, W * dpr); cv.height = Math.max(1, H * dpr); };
    size(); const ro = new ResizeObserver(() => { size(); draw(); }); ro.observe(cv);
    const light = isLight();
    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      const cx = W * 0.5 + px * 14, cy = H * 0.5 + py * 10, R = Math.min(W, H * 1.5) * 0.46;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.9);
      g.addColorStop(0, light ? 'rgba(79,179,255,.22)' : 'rgba(120,190,255,.28)'); g.addColorStop(0.5, light ? 'rgba(79,179,255,.07)' : 'rgba(79,179,255,.08)'); g.addColorStop(1, 'rgba(79,179,255,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
      for (const p of pts) {
        const a = p.th + ang * (1.2 - p.r * 0.7), x = Math.cos(a) * p.r, y = Math.sin(a) * p.r * 0.42;
        const sx = cx + x * R + px * p.z * 40, sy = cy + y * R - p.z * R * 0.3 + py * p.z * 30;
        const dim = hl >= 0 && p.arm !== hl;
        ctx.globalAlpha = (dim ? 0.12 : 0.35 + (1 - p.r) * 0.55) * (light ? 0.8 : 1);
        ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(sx, sy, p.s * (hl === p.arm ? 1.5 : 1), 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    const step = () => { if (!live) return; if (cv.isConnected) { if (cv.offsetParent && !reduce()) { ang += 0.0016; px += (tx - px) * 0.05; py += (ty - py) * 0.05; draw(); } raf = requestAnimationFrame(step); } else ro.disconnect(); };
    if (o.interactive) cv.parentElement.addEventListener('pointermove', (e) => { const r = cv.getBoundingClientRect(); tx = (e.clientX - r.left) / r.width - 0.5; ty = (e.clientY - r.top) / r.height - 0.5; }, { passive: true });
    draw(); if (!reduce()) raf = requestAnimationFrame(step);
    return { highlight(i) { hl = i == null ? -1 : i; draw(); }, destroy() { live = false; ro.disconnect(); } };
  }

  function build() {
    const root = $('#overview'), guide = root.querySelector('.guide'); if (!guide || !S.G) return;
    cancelAnimationFrame(raf); io?.disconnect(); if (scrollFn) root.removeEventListener('scroll', scrollFn);
    const G = S.G, st = G.stats, mods = G.modules || [];
    const ch = chapterState(), list = ch.list, dn = chaptersDone(), cur = ch.next;
    const desc = (guide.querySelector('.g-hero > p')?.textContent || '').split(/\n\s*\n/)[0].trim();
    const lang = (typeof languages === 'function' ? languages()[0]?.name : '') || '';
    const ai = !!S.knowledge;
    const stats = [[st.logic, 'Files'], [st.functions, 'Functions'], [mods.length, 'Sections'], [(G.areas?.length || 0) > 1 ? G.areas.length : st.loc, (G.areas?.length || 0) > 1 ? 'Areas' : 'Lines']];
    const leg = mods.slice(0, 8);

    const wrap = document.createElement('div'); wrap.className = 'ovx';
    wrap.innerHTML = `<div class="ov-bar"><i></i></div>
      <section class="ov-hero"><div class="ov-sky"><canvas id="ovGalaxy" aria-hidden="true"></canvas></div><div class="ov-shade"></div>
        <div class="ov-hero-in">
          <div class="ov-eyebrow ov-r">${lang ? esc(lang) + ' · ' : ''}Repository</div>
          <h1 class="ov-title ov-r">${esc(G.root)}</h1>
          <p class="ov-lede ov-r">${esc(desc)}</p>
          <div class="ov-ai ov-r" id="ovAiSlot"></div>
          <div class="ov-cta ov-r"><button class="ov-pill pri" data-gstep="${esc((cur || list[0]).id)}">${ch.done ? 'Continue the guide' : 'Start the guide'}</button><button class="ov-pill alt" data-go-view="map">Open the map</button></div>
          ${leg.length ? `<div class="ov-leg ov-r">${leg.map((m, i) => `<button data-module="${m.id}" data-ovarm="${i}" style="--c:${modColor(m.id)}"><i></i>${esc(m.name)}</button>`).join('')}</div>` : ''}
        </div></section>
      <section class="ov-nums">${stats.map(([v, l], i) => `<div class="ov-num ov-r" style="--d:${i * 70}ms"><b data-ovn="${v}">${seen ? Number(v).toLocaleString() : 0}</b><span>${l}</span></div>`).join('')}</section>
      <section class="ov-chaps"><div class="ov-chaps-h ov-r"><h2>The guide</h2><span id="ovNextSlot"></span></div>
        <div class="ov-tiles">${list.map((s, i) => `<button class="ov-tile ov-r ${dn.has(s.id) ? 'done' : ''} ${cur?.id === s.id ? 'cur' : ''}" style="--d:${i * 55}ms" data-gstep="${s.id}"><span class="ov-tn">${String(i + 1).padStart(2, '0')}</span><span class="ov-tt">${esc(s.title)}</span><span class="ov-td">${esc(TEASE[s.id] || '')}</span><span class="ov-tk" aria-label="${dn.has(s.id) ? 'done' : 'not done'}"></span></button>`).join('')}</div></section>`;

    // Keep the original hero's live parts (ids, handlers) by moving them, then hide the old chrome.
    const cta = guide.querySelector('#gCta'), nxt = guide.querySelector('.g-next');
    if (cta) { cta.classList.add('ov-r'); wrap.querySelector('#ovAiSlot').appendChild(cta); }
    if (nxt) wrap.querySelector('#ovNextSlot').appendChild(nxt);
    root.prepend(wrap);
    guide.classList.add('ov-guide');

    // Galaxy
    const cv = wrap.querySelector('#ovGalaxy');
    const arms = mods.map((m) => ({ color: modColor(m.id), weight: m.files.length || 1, name: m.name }));
    let api = null;
    try { if (typeof window.fdGalaxy === 'function') api = window.fdGalaxy(cv, { arms, points: 1400, interactive: true }); } catch { api = null; }
    if (!api || !api.highlight) api = fallbackGalaxy(cv, { arms, points: 1400, interactive: true });
    wrap.querySelectorAll('[data-ovarm]').forEach((b) => { b.addEventListener('mouseenter', () => api.highlight(+b.dataset.ovarm)); b.addEventListener('mouseleave', () => api.highlight(null)); b.addEventListener('focus', () => api.highlight(+b.dataset.ovarm)); b.addEventListener('blur', () => api.highlight(null)); });

    // Reveals and count-up
    const rv = [...root.querySelectorAll('.ov-r')];
    const count = (el) => { const to = +el.dataset.ovn; if (reduce() || !to) { el.textContent = to.toLocaleString(); return; } const t0 = performance.now(); const f = (t) => { const k = Math.min(1, (t - t0) / 1100), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(to * e).toLocaleString(); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); };
    if (seen || reduce()) { rv.forEach((e) => e.classList.add('in')); wrap.querySelectorAll('[data-ovn]').forEach((e) => { e.textContent = Number(e.dataset.ovn).toLocaleString(); }); }
    else {
      io = new IntersectionObserver((es) => es.forEach((e) => { if (!e.isIntersecting) return; e.target.classList.add('in'); e.target.querySelectorAll?.('[data-ovn]').forEach(count); io.unobserve(e.target); }), { root, threshold: 0.15 });
      rv.forEach((e) => io.observe(e));
    }
    seen = true;

    // Thin reading progress bar: finished chapters plus how far through the chapter in view.
    const bar = wrap.querySelector('.ov-bar i');
    scrollFn = () => {
      const ids = list.map((c) => c.id), top = root.getBoundingClientRect().top + 120; let idx = -1;
      ids.forEach((id, i) => { const el = $('#g-' + id); if (el && el.getBoundingClientRect().top <= top) idx = i; });
      let frac = 0;
      if (idx >= 0) { const el = $('#g-' + ids[idx]), r = el.getBoundingClientRect(); frac = Math.max(0, Math.min(1, (top - r.top) / Math.max(1, r.height))); }
      bar.style.width = (100 * (Math.max(0, idx) + frac) / ids.length).toFixed(1) + '%';
      wrap.querySelector('.ov-bar').classList.toggle('on', idx >= 0);
    };
    root.addEventListener('scroll', scrollFn, { passive: true }); scrollFn();
  }

  renderOverview = function () { orig.apply(this, arguments); try { build(); } catch (e) { console.warn('overview', e); } };
  if (typeof S !== 'undefined' && S.G && $('#overview .guide')) renderOverview();
})();
