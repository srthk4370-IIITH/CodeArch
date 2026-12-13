/* Boot screen: reticle, percent, tick bar, live counters. Fed by paintLoading() in app.js. Prefix: bt. */
(() => {
  const btReduced = matchMedia('(prefers-reduced-motion: reduce)');
  const btQ = new URLSearchParams(location.search);
  const btReplay = btQ.get('boot') === 'replay';
  const btFreeze = btQ.has('at') ? Math.max(0, Math.min(1, +btQ.get('at') || 0)) : null;
  const btLen = 16; // seconds, replay only
  // where each real stage starts and ends on the bar
  const BT_STAGES = {
    starting: ['Starting', 0, 3], locating: ['Fetching the repository', 0, 4], cloning: ['Fetching the repository', 0, 6], updating: ['Fetching the repository', 0, 6], fetch: ['Fetching the repository', 0, 6],
    scan: ['Finding source files', 6, 12], parse: ['Reading files', 12, 68], resolve: ['Resolving imports', 68, 77], functions: ['Linking calls', 77, 90], graph: ['Building the graph', 90, 95], findings: ['Finding modules and issues', 95, 99], ready: ['Ready', 100, 100],
  };
  const BT_TINT = ['91,140,255', '45,212,191', '157,124,255', '243,176,74', '69,196,138', '255,107,157', '34,184,224'];
  const $b = (id) => document.getElementById(id);
  const N = 64;
  const st = { t0: 0, phase: 'starting', detail: null, enteredAt: 0, target: 0, shown: 0, files: null, raf: 0, done: false, lastTick: -1, lastPct: -1 };

  function btBuild() {
    return; // the bar is a hairline now, drawn by CSS from --p
    const box = $b('btTicks'); if (!box || box.children.length) return;
    for (let i = 0; i < N; i++) { const t = document.createElement('i'); if (i % 7 === 3 || i % 11 === 6) { t.dataset.tint = 1; t.style.setProperty('--tint', BT_TINT[(i * 3) % BT_TINT.length]); } t.style.setProperty('--d', (i * 9) + 'ms'); box.appendChild(t); }
  }
  const btFmt = (n) => n.toLocaleString('en-US');
  const btTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  function btTarget(now) {
    if (btReplay) { const f = btFreeze ?? Math.min(1, (now - st.t0) / 1000 / btLen); return replayAt(f); }
    const s = BT_STAGES[st.phase] || BT_STAGES.starting;
    const [, a, b] = s;
    if (st.phase === 'parse' && st.detail?.total) return a + (b - a) * (st.detail.done / st.detail.total);
    // stages with no count creep toward their end, never reach it
    const el = (now - st.enteredAt) / 1000;
    return a + (b - a) * (1 - Math.exp(-el / 5)) * 0.92;
  }
  function replayAt(f) {
    const marks = [['scan', 0.04], ['parse', 0.1], ['resolve', 0.62], ['functions', 0.72], ['graph', 0.86], ['findings', 0.93], ['ready', 1]];
    let phase = 'locating'; for (const [p, at] of marks) if (f >= at) phase = p;
    st.phase = phase; st.files = 980;
    if (phase === 'parse') { const q = (f - 0.1) / 0.52; st.detail = { done: Math.round(980 * q), total: 980 }; } else if (phase !== 'locating' && phase !== 'scan') st.detail = null;
    if (phase === 'ready') return 100;
    const [, a, b] = BT_STAGES[phase];
    if (phase === 'parse') return a + (b - a) * ((f - 0.1) / 0.52);
    const nx = marks[marks.findIndex(([p]) => p === phase) + 1]?.[1] ?? 1, st0 = marks.find(([p]) => p === phase)?.[1] ?? 0;
    return a + (b - a) * Math.min(1, (f - st0) / Math.max(0.001, nx - st0)) * 0.95;
  }

  function btRender() {
    const now = performance.now();
    st.raf = 0; if (st.done || !$b('btPct')) return;
    st.target = Math.max(st.target, btTarget(now));
    st.shown += (st.target - st.shown) * (btReduced.matches || (btReplay && btFreeze != null) ? 1 : 0.07);
    if (st.target - st.shown < 0.05) st.shown = st.target;
    const pct = Math.min(100, Math.floor(st.shown + 0.0001));
    if (pct !== st.lastPct) { st.lastPct = pct; $b('btPct').textContent = pct; }
    $b('btTicks').style.setProperty('--p', (st.shown / 100).toFixed(4));
    if (window.fd) fd.progress(st.shown / 100);
    $b('btTime').textContent = btTime(Math.max(0, btReplay && btFreeze != null ? btFreeze * btLen : (now - st.t0) / 1000));
    const s = BT_STAGES[st.phase] || BT_STAGES.starting;
    if ($b('btStage').firstChild.textContent !== s[0]) $b('btStage').firstChild.textContent = s[0];
    const d = st.detail;
    if (d?.total) st.files = d.total;
    $b('btCount').textContent = st.phase === 'parse' && d?.total ? `${btFmt(d.done)} of ${btFmt(d.total)} files` : st.files ? `${btFmt(st.files)} files` : '';
    if (!(btReplay && btFreeze != null)) st.raf = requestAnimationFrame(btRender);
  }

  window.btPaint = (phase, detail) => {
    if (st.done || btReplay) return;
    const now = performance.now();
    if (!st.t0) st.t0 = now;
    if (phase !== st.phase || !st.enteredAt) st.enteredAt = now;
    st.phase = phase; st.detail = detail || null;
    const repo = (typeof S !== 'undefined' && S.status?.repo) || '';
    const name = repo.replace(/[\/]+$/, '').split(/[\/]/).pop();
    if (name && $b('btRepo')) $b('btRepo').textContent = name;
    if (!st.raf) st.raf = requestAnimationFrame(btRender);
  };

  // Called by app.js when the graph is loaded. Resolves once the boot screen has left.
  window.btDone = () => new Promise((res) => {
    const el = $b('loading');
    if (!el) return res();
    const go = () => {
      st.done = true; cancelAnimationFrame(st.raf);
      // fly into the core, then fade to the app
      const fly = btReduced.matches ? 0 : 760;
      if (fly && window.fd) fd.fly(fly);
      el.classList.add('flying');
      setTimeout(() => el.classList.add('leaving'), fly ? 480 : 0);
      setTimeout(() => { document.body.classList.add('boot-in'); el.remove(); res(); setTimeout(() => document.body.classList.remove('boot-in'), 900); }, fly ? fly + 60 : 0);
    };
    if (btReplay) { if (btFreeze != null) return; return void setTimeout(() => { st.target = 100; go(); }, Math.max(0, st.t0 + btLen * 1000 - performance.now())); }
    st.target = 100;
    const wait = (n) => { if (st.shown >= 99.4 || n > 40 || btReduced.matches) { st.shown = 100; btRender(performance.now()); setTimeout(go, btReduced.matches ? 0 : 280); } else setTimeout(() => wait(n + 1), 30); };
    wait(0);
  });

  btBuild();
  st.t0 = performance.now(); st.enteredAt = st.t0;
  if (btReplay) { const n = $b('btRepo'); if (n) n.textContent = 'sample-repo'; st.raf = requestAnimationFrame(btRender); }
  else if ($b('loading')) st.raf = requestAnimationFrame(btRender);
})();
