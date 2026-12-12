/* Code horizon: a ring of dots (sections as coloured arcs) rising from the bottom, bundled curves through it.
   Canvas 2D, dpr aware, paused when hidden, static frame under reduced motion. Prefix: hz. */
(() => {
  const TAU = Math.PI * 2;
  const hzReduced = matchMedia('(prefers-reduced-motion: reduce)');
  const hzPalette = [[91, 140, 255], [45, 212, 191], [157, 124, 255], [243, 176, 74], [69, 196, 138], [255, 107, 157], [34, 184, 224], [255, 138, 76], [140, 170, 255]];

  function hzRng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const hzHash = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const hzHash2 = (a, b) => { let h = Math.imul(a + 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; return (h >>> 0) / 4294967296; };
  const hzLight = () => { const t = document.documentElement.dataset.theme; return t === 'light' || (!t && matchMedia('(prefers-color-scheme: light)').matches); };

  // A deterministic stand-in for a repository: a handful of sections of uneven size, and links between them.
  function hzRepo(seed) {
    const r = hzRng(hzHash(seed));
    const n = 11 + Math.floor(r() * 4);
    const w = Array.from({ length: n }, () => 0.6 + r() * 1.6);
    const sum = w.reduce((a, b) => a + b, 0);
    const secs = []; let acc = 0;
    w.forEach((x, i) => { const span = x / sum; secs.push({ a0: acc, a1: acc + span, col: hzPalette[(i + Math.floor(r() * 3)) % hzPalette.length] }); acc += span; });
    // keep neighbouring colours distinct
    for (let i = 1; i < secs.length; i++) if (secs[i].col === secs[i - 1].col) secs[i].col = hzPalette[(hzPalette.indexOf(secs[i].col) + 3) % hzPalette.length];
    const curves = [];
    for (let i = 0; i < 170; i++) {
      const a = r(); const sep = 0.012 + Math.pow(r(), 1.7) * 0.2; const b = (a + (r() < 0.5 ? -sep : sep) + 1) % 1;
      curves.push({ a, b, delay: r() * 6, spd: 0.16 + r() * 0.3, ph: r(), hot: r() < 0.09, col: hzSec(secs, a).col });
    }
    return { secs, curves };
  }
  function hzSec(secs, f) { for (let i = 0; i < secs.length; i++) if (f < secs[i].a1) return { i, col: secs[i].col, s: secs[i] }; return { i: secs.length - 1, col: secs[secs.length - 1].col, s: secs[secs.length - 1] }; }

  function hzMake(canvas, opts) {
    const dim = !!opts.dim, ctx = canvas.getContext('2d', { alpha: true });
    const repo = hzRepo(opts.seed || 'codearch');
    const K = 20, SP = 10; // rows and dot pitch
    const st = { W: 0, H: 0, dpr: 1, R: 0, light: hzLight(), mx: 0, my: 0, tx: 0.5, ty: 0.5, cur: false, t0: performance.now(), prog: dim ? 0 : 1, progShown: dim ? 0 : 1, active: false, raf: 0, last: 0, frames: 0, ms: 0 };
    const buckets = [];
    const lvls = 8;
    for (let i = 0; i < repo.secs.length * lvls * 2; i++) buckets.push([]);
    const rows = [];
    for (let k = 0; k < K; k++) { const r = 1; rows.push({ k, dens: Math.pow(1 - k / (K + 1), 0.85), alpha: Math.pow(1 - k / (K + 1), 1.05) * r }); }

    // Static per-dot facts (twinkle seed, section, present or not), computed once per size.
    let tab = [];
    function build() {
      tab = [];
      for (let k = 0; k < K; k++) {
        const rad = st.R - k * SP, n = Math.floor((TAU * rad) / SP);
        const h = new Float32Array(n), sc = new Int8Array(n);
        for (let i = 0; i < n; i++) {
          const f = i / n, hv = hzHash2(k * 977 + 13, i), sec = hzSec(repo.secs, f), s = sec.s;
          h[i] = hv; sc[i] = hv > rows[k].dens || Math.min(f - s.a0, s.a1 - f) < 0.0028 ? -1 : sec.i;
        }
        tab.push({ n, h, sc });
      }
    }
    function size() {
      const W = innerWidth, H = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
      st.W = W; st.H = H; st.dpr = dpr; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      st.R = Math.max(W * 0.68, 560); st.light = hzLight();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); build();
    }
    const top = () => st.H * (dim ? 0.6 : 0.4) + (dim ? 0 : 34);

    function frame(now, still) {
      const t = (now - st.t0) / 1000, W = st.W, H = st.H, light = st.light, R = st.R;
      const age = still ? 99 : t;
      const e = 1 - Math.pow(1 - Math.min(1, age / 1.9), 4);
      const rot = still ? 0.9 : 0.4 + (t * TAU) / 240;
      st.progShown += (st.prog - st.progShown) * 0.06;
      const gain = (dim ? 0.52 + 0.45 * st.progShown : 1) * e * (light ? 0.9 : 1);
      // cursor, eased
      st.mx += (st.tx - st.mx) * 0.06; st.my += (st.ty - st.my) * 0.06;
      const px = still ? 0 : (st.mx - 0.5) * 22, py = still ? 0 : (st.my - 0.5) * 9;
      const cx = W / 2 + px, cy = top() + R + (1 - e) * 40 + py;
      ctx.clearRect(0, 0, W, H);

      // atmosphere halo along the rim
      const r0 = R - 150, r1 = R + 190, rimAt = 150 / (r1 - r0);
      const g = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1);
      const hc = light ? '40,70,200' : '130,160,255';
      g.addColorStop(0, `rgba(${hc},0)`);
      g.addColorStop(rimAt * 0.72, `rgba(${hc},${(light ? 0.04 : 0.06) * gain})`);
      g.addColorStop(rimAt, `rgba(${light ? '60,90,210' : '178,196,255'},${(light ? 0.16 : 0.34) * gain})`);
      g.addColorStop(rimAt + 0.1, `rgba(${hc},${(light ? 0.07 : 0.13) * gain})`);
      g.addColorStop(rimAt + 0.34, `rgba(${hc},${(light ? 0.02 : 0.04) * gain})`);
      g.addColorStop(1, `rgba(${hc},0)`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

      // bundled curves (behind the dots)
      ctx.lineWidth = 1; ctx.lineCap = 'round';
      const phiMax = Math.acos(Math.max(-1, Math.min(1, (cy - H - 30) / R))) + 0.05;
      const rotF = rot / TAU;
      const pt = (rad, phi) => [cx + rad * Math.sin(phi), cy - rad * Math.cos(phi)];
      const wrap = (v) => { v = (v + Math.PI) % TAU; if (v < 0) v += TAU; return v - Math.PI; };
      for (const c of repo.curves) {
        const pa = wrap(c.a * TAU + rot), pb = wrap(c.b * TAU + rot);
        if (Math.abs(pa) > phiMax && Math.abs(pb) > phiMax) continue;
        const prog = still ? 1 : Math.min(1, Math.max(0, (t - 0.5 - c.delay) / 3.2));
        if (prog <= 0) continue;
        let d = pb - pa; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU;
        const depth = Math.min(0.88, Math.abs(d) * 1.9 + 0.1); // farther apart dips deeper
        const rEnd = R - 6, rMid = R * (1 - depth * 0.55);
        const p0 = pt(rEnd, pa), p3 = pt(rEnd, pa + d);
        const p1 = pt(rMid, pa + d * 0.22), p2 = pt(rMid, pa + d * 0.78);
        const n = 26, upto = Math.max(2, Math.round(n * (1 - Math.pow(1 - prog, 3))));
        const col = c.col, a = (c.hot ? 0.34 : 0.15) * gain * (light ? 1.15 : 1);
        ctx.strokeStyle = `rgba(${light ? col.map((v) => v * 0.7 | 0).join(',') : col.join(',')},${a.toFixed(3)})`;
        ctx.beginPath();
        let lx = 0, ly = 0, lt = 0;
        for (let i = 0; i <= upto; i++) {
          const s = i / n, u = 1 - s;
          const x = u * u * u * p0[0] + 3 * u * u * s * p1[0] + 3 * u * s * s * p2[0] + s * s * s * p3[0];
          const y = u * u * u * p0[1] + 3 * u * u * s * p1[1] + 3 * u * s * s * p2[1] + s * s * s * p3[1];
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          if (i === upto) { lx = x; ly = y; lt = s; }
        }
        ctx.stroke();
        if (c.hot && prog >= 1 && !still) { // a light travelling along the link
          const s = ((t * c.spd + c.ph) % 1), u = 1 - s;
          const x = u * u * u * p0[0] + 3 * u * u * s * p1[0] + 3 * u * s * s * p2[0] + s * s * s * p3[0];
          const y = u * u * u * p0[1] + 3 * u * u * s * p1[1] + 3 * u * s * s * p2[1] + s * s * s * p3[1];
          const grd = ctx.createRadialGradient(x, y, 0, x, y, 9);
          grd.addColorStop(0, `rgba(${light ? '30,50,150' : '230,238,255'},${0.9 * gain})`); grd.addColorStop(1, `rgba(${col.join(',')},0)`);
          ctx.fillStyle = grd; ctx.fillRect(x - 9, y - 9, 18, 18);
        }
      }

      // dots
      for (const b of buckets) b.length = 0;
      const mouseX = st.cur ? st.mx * W : -9999, mouseY = st.cur ? st.my * H : -9999;
      const secs = repo.secs, nS = secs.length;
      for (let k = 0; k < K; k++) {
        const row = rows[k], rad = R - k * SP, n = Math.floor((TAU * rad) / SP), step = TAU / n;
        const pm = Math.acos(Math.max(-1, Math.min(1, (cy - H - SP) / rad)));
        const i0 = Math.ceil((-pm - rot) / step), i1 = Math.floor((pm - rot) / step);
        const big = k < 4 ? 1 : 0;
        for (let i = i0; i <= i1; i++) {
          const idx = ((i % n) + n) % n, si = tab[k].sc[idx];
          if (si < 0) continue;
          const h = tab[k].h[idx];
          const phi = idx * step + rot, ph = wrap(phi);
          const x = cx + rad * Math.sin(ph), y = cy - rad * Math.cos(ph);
          if (y > H + 4 || x < -6 || x > W + 6) continue;
          let b = row.alpha * (still ? 0.5 : 0.5 + 0.5 * Math.sin(t * (0.5 + h * 0.9) + h * 40));
          const dx = x - mouseX, dy = y - mouseY, d2 = dx * dx + dy * dy;
          if (d2 < 22500) { const q = 1 - Math.sqrt(d2) / 150; b += q * q * 0.9; }
          b = Math.min(1, b * gain * (dim ? 1 : 1.12) * (light ? 1.5 : 1));
          const lv = Math.min(lvls - 1, Math.floor(b * lvls));
          const bg = d2 < 6400 ? 1 : big;
          buckets[(si * lvls + lv) * 2 + bg].push(x, y);
        }
      }
      for (let si = 0; si < nS; si++) {
        const col = secs[si].col, c = light ? col.map((v) => v * 0.62 | 0) : col;
        for (let lv = 0; lv < lvls; lv++) for (let bg = 0; bg < 2; bg++) {
          const arr = buckets[(si * lvls + lv) * 2 + bg]; if (!arr.length) continue;
          const a = 0.1 + ((lv + 1) / lvls) * (light ? 0.9 : 0.95);
          // brighter levels drift to white on the dark theme: a lit, dot-matrix feel
          const m = !light && lv >= lvls - 2 ? 0.45 : 0;
          ctx.fillStyle = `rgba(${c.map((v) => v + (255 - v) * m | 0).join(',')},${a.toFixed(2)})`;
          const rr = bg ? 1.7 : 1.1;
          ctx.beginPath();
          for (let j = 0; j < arr.length; j += 2) { ctx.moveTo(arr[j] + rr, arr[j + 1]); ctx.arc(arr[j], arr[j + 1], rr, 0, TAU); }
          ctx.fill();
        }
      }

      // crisp rim line, brightest at the top of the arc
      const rg = ctx.createLinearGradient(0, 0, W, 0);
      const rc = light ? '40,60,140' : '210,222,255';
      rg.addColorStop(0, `rgba(${rc},0)`); rg.addColorStop(0.5, `rgba(${rc},${(light ? 0.28 : 0.42) * gain})`); rg.addColorStop(1, `rgba(${rc},0)`);
      ctx.strokeStyle = rg; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, R + 5, -Math.PI / 2 - phiMax, -Math.PI / 2 + phiMax); ctx.stroke();
    }

    function loop(now) {
      st.raf = 0; if (!st.active) return;
      const a = performance.now(); frame(now, false); st.ms += performance.now() - a; st.frames++;
      st.raf = requestAnimationFrame(loop);
    }
    function run(on) {
      on = on && !document.hidden && !hzReduced.matches;
      if (on === st.active && (on ? st.raf : true)) return;
      st.active = on;
      if (on) { st.raf = requestAnimationFrame(loop); } else { cancelAnimationFrame(st.raf); st.raf = 0; if (canvas.isConnected) { size(); frame(performance.now(), true); } }
    }
    // Is the canvas on screen? (its screen is shown or hidden by a .hidden ancestor, or removed)
    const visible = () => canvas.isConnected && !canvas.closest('.hidden') && !canvas.closest('.leaving');
    function poll() { const v = visible(); if (!v && !canvas.isConnected) { clearInterval(st.timer); run(false); removeEventListener('resize', onResize); return; } run(v); }
    let rz = 0; const onResize = () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { size(); if (!st.active && visible()) frame(performance.now(), true); }); };
    addEventListener('resize', onResize);
    addEventListener('pointermove', (e) => { if (!st.active) return; st.tx = e.clientX / st.W; st.ty = e.clientY / st.H; st.cur = true; }, { passive: true });
    document.documentElement.addEventListener('mouseleave', () => { st.cur = false; });
    document.addEventListener('visibilitychange', poll);
    hzReduced.addEventListener?.('change', poll);
    new MutationObserver(() => { st.light = hzLight(); if (!st.active && visible()) frame(performance.now(), true); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    size(); st.timer = setInterval(poll, 250); poll();
    return { dim, setProgress: (v) => { st.prog = Math.max(0, Math.min(1, v)); }, stats: () => ({ frames: st.frames, avgMs: st.frames ? st.ms / st.frames : 0 }), freeze: (on) => { if (on) { st.active = false; cancelAnimationFrame(st.raf); } } };
  }

  const hzInst = [];
  async function hzInit() {
    let seed = 'codearch';
    try { const rec = await (await fetch('/api/recent')).json(); const r = rec.find((x) => !/[\\/](temp|tmp)[\\/]/i.test(x.root)); if (r) seed = r.name; } catch {}
    document.querySelectorAll('canvas.hz-canvas').forEach((c) => hzInst.push(hzMake(c, { dim: c.hasAttribute('data-dim'), seed })));
    window.hz = { instances: hzInst, progress: (v) => hzInst.forEach((i) => { if (i.dim) i.setProgress(v); }) };
  }
  // "/" jumps to the address field on the home screen
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const home = document.getElementById('home'); if (!home || home.classList.contains('hidden')) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault(); document.getElementById('homeInput')?.focus();
  });
  hzInit();
})();
