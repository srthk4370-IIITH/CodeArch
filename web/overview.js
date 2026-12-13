/* Guide page, editorial version: the information is the art.
   Wraps renderOverview from app.js; the original chapters, ids and handlers stay and are only restyled. */
(() => {
  if (typeof renderOverview !== 'function') return;
  const orig = renderOverview;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let io = null, scrollFn = null, seen = false;
  const TEASE = {
    what: 'The idea in plain words, and what it is made of.',
    parts: 'The sections of the code and how they relate.',
    how: 'Follow the work from start to finish.',
    run: 'The commands to get it running.',
    read: 'Which functions to read first, and why.',
    ideas: 'Patterns and algorithms you will meet here.',
    help: 'A safe, small place to make your first change.',
  };
  // What each chapter holds, shown at the right of its row: a rough reading time and what it covers.
  const CHMETA = {
    what: { min: 2, tags: ['Purpose', 'Stack'] },
    parts: { min: 3, tags: ['Sections', 'Layers'] },
    how: { min: 4, tags: ['Flow', 'Entry points'] },
    run: { min: 1, tags: ['Install', 'Commands'] },
    read: { min: 5, tags: ['Key functions', 'Order'] },
    ideas: { min: 3, tags: ['Patterns', 'Algorithms'] },
    help: { min: 2, tags: ['Issues', 'First change'] },
  };
  const SPARK = '<svg class="ov-spark" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="ovSg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4fb3ff"/><stop offset="1" stop-color="#ff7a6b"/></linearGradient></defs><path fill="url(#ovSg)" d="M12 2l1.9 6.1L20 10l-6.1 1.9L12 18l-1.9-6.1L4 10l6.1-1.9z"/></svg>';
  const fmt = (n) => Number(n).toLocaleString();

  // One hairline per file, grouped by section. Height = lines, brightness = how many files rely on it.
  function dna(G) {
    const groups = (G.modules || []).map((m) => ({ m, files: m.files.map((p) => G.files[p]).filter(Boolean) })).filter((g) => g.files.length);
    let all = groups.flatMap((g) => g.files);
    const cap = 360, keep = all.length > cap ? new Set(all.slice().sort((a, b) => b.loc - a.loc).slice(0, cap).map((f) => f.path)) : null;
    const maxL = Math.max(1, ...all.map((f) => f.loc || 0)), maxD = Math.max(1, ...all.map((f) => (f.dependents || []).length));
    return groups.map((g) => {
      const fs = keep ? g.files.filter((f) => keep.has(f.path)) : g.files;
      const lines = fs.map((f) => { const h = 12 + 88 * Math.sqrt((f.loc || 1) / maxL), b = 0.22 + 0.78 * Math.sqrt((f.dependents || []).length / maxD);
        return `<i data-ovf="${esc(f.path)}" class="${f.entry && !/test|spec/i.test(f.path) ? 'en' : ''}" style="height:${h.toFixed(0)}%;opacity:${b.toFixed(2)}"></i>`; }).join('');
      return `<div class="ov-dg" style="flex:${Math.max(1, fs.length)}"><div class="ov-dl">${lines}</div><span class="ov-dn" title="${esc(g.m.name)}">${esc(g.m.name)}</span></div>`;
    }).join('');
  }

  // The hero's right side: what stands out in this repository, at a glance.
  function facts(G) {
    const isTest = (p) => /(^|\/)(tests?|__tests__)\//i.test(p) || /\.(test|spec)\./i.test(p);
    const files = Object.values(G.files).filter((f) => !isTest(f.path));
    const top = files.slice().sort((a, b) => (b.dependents || []).length - (a.dependents || []).length)[0];
    const big = files.slice().sort((a, b) => (b.loc || 0) - (a.loc || 0))[0];
    const entries = files.filter((f) => f.entry && !/test|spec/i.test(f.path)).length;
    const langs = typeof languages === 'function' ? languages().slice(0, 4) : [];
    const row = (k, v, sub) => `<div class="ov-fr"><dt>${k}</dt><dd>${v}${sub ? `<span>${sub}</span>` : ''}</dd></div>`;
    return `<aside class="ov-facts ov-r" aria-label="At a glance"><div class="ov-fh">At a glance</div><dl>
      ${top && (top.dependents || []).length ? row('Most relied on', `<span class="mono">${esc(base(top.path))}</span>`, `${(top.dependents || []).length} files use it`) : ''}
      ${big ? row('Largest file', `<span class="mono">${esc(base(big.path))}</span>`, `${fmt(big.loc || 0)} lines`) : ''}
      ${row('Entry points', String(entries), entries === 1 ? 'one place to start' : 'places the program starts')}
    </dl>${langs.length ? `<div class="ov-fh">Languages</div><div class="ov-langs">${langs.map((l) => `<div class="ov-lg"><span>${esc(l.name)}</span><i><b style="width:${Math.max(3, Math.round(l.share * 100))}%"></b></i><em>${Math.round(l.share * 100)}%</em></div>`).join('')}</div>` : ''}</aside>`;
  }
  function chMeta(id, done, cur) {
    const m = CHMETA[id]; if (!m) return '<span class="ov-cx"></span>';
    return `<span class="ov-cx"><span class="ov-tags">${m.tags.map((t) => `<em>${t}</em>`).join('')}</span><span class="ov-min">${m.min} min</span><span class="ov-state ${done ? 'done' : cur ? 'next' : ''}">${done ? 'Done' : cur ? 'Up next' : 'To read'}</span></span>`;
  }

  function build() {
    const root = $('#overview'), guide = root.querySelector('.guide'); if (!guide || !S.G) return;
    io?.disconnect(); if (scrollFn) root.removeEventListener('scroll', scrollFn);
    const G = S.G, st = G.stats, mods = G.modules || [];
    const ch = chapterState(), list = ch.list, dn = chaptersDone(), cur = ch.next;
    const desc = (guide.querySelector('.g-hero > p')?.textContent || '').trim();
    const lede = (typeof firstSent === 'function' ? firstSent(desc) : desc.split('. ')[0]) || desc;
    const lang = (typeof languages === 'function' ? languages()[0]?.name : '') || '';
    const ai = !!S.knowledge;
    const maxF = Math.max(1, ...mods.map((m) => m.files.length));
    const secRows = mods.slice().sort((a, b) => b.files.length - a.files.length).slice(0, 12);

    const wrap = document.createElement('div'); wrap.className = 'ovx';
    wrap.innerHTML = `<div class="ov-bar"><i></i></div>
      <section class="ov-hero">
       <div class="ov-hl">
        <div class="ov-eyebrow ov-r">${lang ? esc(lang) + ' / ' : ''}Repository${ai ? SPARK : ''}</div>
        <h1 class="ov-title ov-r">${esc(G.root)}</h1>
        <p class="ov-lede ov-r">${esc(lede)}</p>
        <div class="ov-meta ov-r" id="ovAiSlot"></div>
        <div class="ov-cta ov-r"><button class="ov-pill pri" data-gstep="${esc((cur || list[0]).id)}">${ch.done ? 'Continue the guide' : 'Start the guide'}</button><button class="ov-pill alt" data-go-view="map">Open the map</button></div>
       </div>
       ${facts(G)}
        <div class="ov-dna ov-r" aria-label="Every file as one line">
          <div class="ov-read" id="ovRead">Every line is a file. Height is its size, brightness is how many others rely on it.</div>
          <div class="ov-dstrip">${dna(G)}</div>
        </div>
      </section>
      <section class="ov-sent ov-r"><p><b data-ovn="${st.logic}">${seen ? fmt(st.logic) : 0}</b> files, <b data-ovn="${st.functions}">${seen ? fmt(st.functions) : 0}</b> functions, in <b data-ovn="${mods.length}">${seen ? mods.length : 0}</b> sections and <b data-ovn="${st.loc}">${seen ? fmt(st.loc) : 0}</b> lines.</p></section>
      <section class="ov-secs"><div class="ov-h ov-r"><h2>How it is organized</h2><span>Open any section on the map</span></div>
        <div class="ov-stack ov-r">${mods.map((m) => `<i style="flex:${Math.max(1, m.files.length)}" title="${esc(m.name)}"></i>`).join('')}</div>
        <div class="ov-rows">${secRows.map((m) => `<button class="ov-row ov-r" data-ovmod="${m.id}"><span class="ov-rn">${esc(m.name)}</span><span class="ov-rb">${esc(firstSent(moduleBlurb(m)) || '')}</span><span class="ov-rm"><i style="width:${(100 * m.files.length / maxF).toFixed(0)}%"></i></span><span class="ov-rc">${m.files.length}</span></button>`).join('')}${mods.length > secRows.length ? `<div class="ov-more">and ${mods.length - secRows.length} smaller sections</div>` : ''}</div></section>
      <section class="ov-chaps"><div class="ov-h ov-r"><h2>The guide</h2><span id="ovNextSlot"></span></div>
        <ol class="ov-list">${list.map((s, i) => `<li><button class="ov-ch ov-r ${dn.has(s.id) ? 'done' : ''} ${cur?.id === s.id ? 'cur' : ''}" data-gstep="${s.id}"><span class="ov-cn">${String(i + 1).padStart(2, '0')}</span><span class="ov-cm"><span class="ov-ct">${esc(s.title)}</span><span class="ov-cd">${esc(TEASE[s.id] || '')}</span></span>${chMeta(s.id, dn.has(s.id), cur?.id === s.id)}<span class="ov-dot" aria-label="${dn.has(s.id) ? 'done' : 'not done'}"></span></button></li>`).join('')}</ol></section>`;

    const cta = guide.querySelector('#gCta'), nxt = guide.querySelector('.g-next');
    if (cta) wrap.querySelector('#ovAiSlot').appendChild(cta);
    if (nxt) wrap.querySelector('#ovNextSlot').appendChild(nxt);
    root.prepend(wrap);
    guide.classList.add('ov-guide');
    guide.querySelectorAll('.g-step').forEach((e) => e.classList.add('ov-r'));

    // Interactions: file line hover readout and click, section click.
    const read = wrap.querySelector('#ovRead'), idle = read.textContent;
    wrap.querySelector('.ov-dstrip').addEventListener('mouseover', (e) => {
      const i = e.target.closest('[data-ovf]'); if (!i) return; const f = G.files[i.dataset.ovf]; if (!f) return;
      read.innerHTML = `<b>${esc(base(f.path))}</b> ${fmt(f.loc)} lines, relied on by ${plural((f.dependents || []).length, 'file')}${f.entry ? ', where the program starts' : ''}`;
    });
    wrap.querySelector('.ov-dstrip').addEventListener('mouseleave', () => { read.textContent = idle; });
    wrap.addEventListener('click', (e) => {
      const f = e.target.closest('[data-ovf]'); if (f) { e.stopPropagation(); openFile(f.dataset.ovf); return; }
      const m = e.target.closest('[data-ovmod]'); if (m) { e.stopPropagation(); openModule(+m.dataset.ovmod); }
    });

    // Scroll-linked reveals and number count-up
    const rv = [...root.querySelectorAll('.ov-r')];
    const count = (el) => { const to = +el.dataset.ovn; if (reduce() || !to) { el.textContent = fmt(to); return; } const t0 = performance.now(); const f = (t) => { const k = Math.min(1, (t - t0) / 1300), e = 1 - Math.pow(1 - k, 4); el.textContent = fmt(Math.round(to * e)); if (k < 1) requestAnimationFrame(f); }; requestAnimationFrame(f); };
    const show = (el) => { el.classList.add('in'); el.querySelectorAll?.('[data-ovn]').forEach(count); };
    if (seen || reduce()) { rv.forEach((e) => e.classList.add('in')); wrap.querySelectorAll('[data-ovn]').forEach((e) => { e.textContent = fmt(e.dataset.ovn); }); }
    else {
      io = new IntersectionObserver((es) => es.forEach((e) => { if (!e.isIntersecting) return; show(e.target); io.unobserve(e.target); }), { root, threshold: 0.12 });
      rv.forEach((e, i) => { if (!e.style.getPropertyValue('--d')) e.style.setProperty('--d', (e.closest('.ov-hero') ? (i % 7) * 70 : 0) + 'ms'); io.observe(e); });
    }
    seen = true;

    // Thin reading bar: finished chapters plus how far through the chapter in view.
    const bar = wrap.querySelector('.ov-bar i');
    scrollFn = () => {
      const ids = list.map((c) => c.id), top = root.getBoundingClientRect().top + 120; let idx = -1;
      ids.forEach((id, i) => { const el = $('#g-' + id); if (el && el.getBoundingClientRect().top <= top) idx = i; });
      let frac = 0;
      if (idx >= 0) { const r = $('#g-' + ids[idx]).getBoundingClientRect(); frac = Math.max(0, Math.min(1, (top - r.top) / Math.max(1, r.height))); }
      bar.style.width = (100 * (Math.max(0, idx) + frac) / ids.length).toFixed(1) + '%';
      wrap.querySelector('.ov-bar').classList.toggle('on', idx >= 0);
    };
    root.addEventListener('scroll', scrollFn, { passive: true }); scrollFn();
  }

  renderOverview = function () { orig.apply(this, arguments); try { build(); } catch (e) { console.warn('overview', e); } };
  if (typeof S !== 'undefined' && S.G && $('#overview .guide')) renderOverview();
})();
