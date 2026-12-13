/* Living code field: thousands of tiny code glyphs drifting on a flow field, bending around the pointer,
   rippling on click, converging into a ring while the loading screen runs. Canvas 2D, sprite atlas, dpr aware.
   Paused when hidden or when the tab is hidden; one still frame under reduced motion. Prefix: fd. */
(() => {
  const TAU = Math.PI * 2;
  const fdReduced = matchMedia('(prefers-reduced-motion: reduce)');
  // sky, mint-teal, amber, coral, lime, neutral
  const FD_COLS = [[79, 179, 255], [62, 230, 193], [255, 181, 71], [255, 107, 94], [155, 225, 93], [204, 208, 218]];
  const FD_GLYPHS = ['{', '}', '(', ')', ';', '=', '>', '/', '.', ':', '<', '#', '*', '[', ']', '=>', '</>', 'fn', '&&', '[]', '0x', 'if', '$', '|', '+', '!', '::', '()', '{}', '->'];
  const FD_MONO = 'ui-monospace, "Geist Mono", Menlo, Consolas, monospace';
  const fdLight = () => { const t = document.documentElement.dataset.theme; return t === 'light' || (!t && matchMedia('(prefers-color-scheme: light)').matches); };

  // One small bitmap per glyph and colour, drawn once, stamped thousands of times.
  // One sheet holds every glyph in every colour; a single image source keeps drawing on the GPU fast path.
  function fdAtlas(dpr, light) {
    const cw = 32, ch = 18, pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    const cv = document.createElement('canvas'); cv.width = pw * FD_GLYPHS.length; cv.height = ph * FD_COLS.length;
    const x = cv.getContext('2d');
    x.font = `500 ${13 * dpr}px ${FD_MONO}`; x.textAlign = 'center'; x.textBaseline = 'middle';
    FD_COLS.forEach((col, ci) => {
      const c = ci === 5 && light ? [40, 44, 56] : light ? col.map((v) => (v * 0.62) | 0) : col;
      x.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      FD_GLYPHS.forEach((g, gi) => x.fillText(g, gi * pw + pw / 2, ci * ph + ph / 2 + 0.5 * dpr));
    });
    const at = { img: cv, pw, ph, cw, ch };
    if (window.createImageBitmap) createImageBitmap(cv).then((b) => { at.img = b; }).catch(() => {});
    return at;
  }

  function fdMake(canvas) {
    const dim = canvas.hasAttribute('data-dim'), ctx = canvas.getContext('2d', { alpha: true });
    const st = { W: 0, H: 0, dpr: 1, light: fdLight(), cap: 0, N: 0, mx: -9999, my: -9999, tx: -9999, ty: -9999, cur: false, gx: 0, gy: 0, gl: 0, rip: [], prog: 0, shown: 0, active: false, raf: 0, last: 0, t0: performance.now(), fsum: 0, fcnt: 0, atlas: null, atlasKey: '', timer: 0 };
    let X, Y, VX, VY, GL, CL, BA, SZ, RG, AN, RF, TN;
    const nearX = new Float32Array(64), nearY = new Float32Array(64);
    const LIGHT_GAIN = 1.7;

    function seed(i) {
      X[i] = Math.random() * st.W; Y[i] = Math.random() * st.H; VX[i] = 0; VY[i] = 0; TN[i] = 0;
      GL[i] = (Math.random() * FD_GLYPHS.length) | 0;
      const r = Math.random();
      CL[i] = r < 0.7 ? 5 : r < 0.78 ? 0 : r < 0.86 ? 1 : r < 0.9 ? 2 : r < 0.94 ? 3 : 4;
      BA[i] = CL[i] === 5 ? 0.14 + Math.random() * 0.26 : 0.24 + Math.random() * 0.3;
      SZ[i] = 0.6 + Math.pow(Math.random(), 1.8) * 0.8;
      RG[i] = Math.random() < 0.62 ? 1 : 0; AN[i] = Math.random() * TAU; RF[i] = 0.9 + Math.random() * 0.2;
    }
    function size() {
      const W = innerWidth, H = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
      const ow = st.W, oh = st.H;
      st.W = W; st.H = H; st.dpr = dpr; st.light = fdLight();
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cap = Math.max(300, Math.min(dim ? 1100 : 1700, Math.round((W * H) / (dim ? 1100 : 700))));
      if (cap !== st.cap || !X) {
        st.cap = cap; st.N = cap;
        X = new Float32Array(cap); Y = new Float32Array(cap); VX = new Float32Array(cap); VY = new Float32Array(cap); TN = new Float32Array(cap);
        GL = new Uint8Array(cap); CL = new Uint8Array(cap); RG = new Uint8Array(cap); BA = new Float32Array(cap); SZ = new Float32Array(cap); AN = new Float32Array(cap); RF = new Float32Array(cap);
        for (let i = 0; i < cap; i++) seed(i);
      } else if (ow && oh) { for (let i = 0; i < st.cap; i++) { X[i] *= W / ow; Y[i] *= H / oh; } }
      const key = dpr + (st.light ? 'l' : 'd');
      if (key !== st.atlasKey) { st.atlas = fdAtlas(dpr, st.light); st.atlasKey = key; }
    }

    function frame(now, still) {
      const W = st.W, H = st.H, light = st.light, at = st.atlas, t = (now - st.t0) / 1000;
      const raw = now - st.last, dt = still ? 16.7 : Math.min(50, Math.max(1, raw)); st.last = now;
      const k = still ? 0 : dt / 16.667;
      st.shown += (st.prog - st.shown) * Math.min(1, 0.05 * k);
      const c = dim ? Math.min(0.92, Math.max(st.shown * 1.05, Math.min(0.22, t / 45))) : 0;
      const ringR = Math.min(W, H) * 0.27, rcx = W / 2, rcy = H * 0.46;
      const useP = st.cur && !still;
      if (useP) { const e = Math.min(1, 0.2 * k); st.mx += (st.tx - st.mx) * e; st.my += (st.ty - st.my) * e; }
      st.gl += ((useP ? 1 : 0) - st.gl) * Math.min(1, 0.06 * k);
      st.gx += (st.mx - st.gx) * Math.min(1, 0.08 * k); st.gy += (st.my - st.gy) * Math.min(1, 0.08 * k);
      st.rip = st.rip.filter((r) => now - r.t0 < 950);
      ctx.clearRect(0, 0, W, H);

      // soft glow that follows the pointer, a little behind it
      if (st.gl > 0.01) {
        const R = 280, g = ctx.createRadialGradient(st.gx, st.gy, 0, st.gx, st.gy, R), a = st.gl * (light ? 0.5 : 1);
        g.addColorStop(0, `rgba(79,179,255,${(0.15 * a).toFixed(3)})`); g.addColorStop(0.42, `rgba(62,230,193,${(0.07 * a).toFixed(3)})`); g.addColorStop(1, 'rgba(62,230,193,0)');
        ctx.fillStyle = g; ctx.fillRect(st.gx - R, st.gy - R, R * 2, R * 2);
      }

      const PR = 170, PR2 = PR * PR, mx = st.mx, my = st.my;
      const dimF = dim ? 0.62 : 1, lg = light ? LIGHT_GAIN : 1;
      const rip = st.rip, nr = rip.length, img = at.img, pw = at.pw, ph = at.ph, cw = at.cw * 0.85, ch = at.ch * 0.85;
      let nn = 0;
      const tf = t * 0.11, tg = t * 0.09, th = t * 0.07, spin = t * 0.15;
      for (let i = 0; i < st.N; i++) {
        let x = X[i], y = Y[i], vx = VX[i], vy = VY[i], tn = TN[i], q = 0;
        if (k) {
          // flow field: three layered waves give a smooth, slowly changing direction
          const a = (Math.sin(x * 0.0031 + tf + Math.sin(y * 0.0019 + th) * 1.3) + Math.cos(y * 0.0042 - tg) + Math.sin((x + y) * 0.0021 + th)) * 1.5;
          let fx = Math.cos(a) * 0.42, fy = Math.sin(a) * 0.42;
          let wgt = 0.05;
          if (c > 0 && RG[i]) {
            const an = AN[i] + spin, rr = ringR * RF[i];
            fx = fx * (1 - c) + (rcx + Math.cos(an) * rr - x) * 0.04 * c; fy = fy * (1 - c) + (rcy + Math.sin(an) * rr - y) * 0.04 * c; wgt = 0.05 + 0.05 * c;
          }
          vx += (fx - vx) * wgt * k; vy += (fy - vy) * wgt * k;
          if (useP) {
            const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
            if (d2 < PR2 && d2 > 0.5) {
              const d = Math.sqrt(d2); q = 1 - d / PR; const q2 = q * q, ux = dx / d, uy = dy / d;
              vx += (ux * 1.1 - uy * 0.55) * q2 * k; vy += (uy * 1.1 + ux * 0.55) * q2 * k;
              if (nn < 64 && q > 0.12) { nearX[nn] = x; nearY[nn] = y; nn++; }
            }
          }
          for (let j = 0; j < nr; j++) {
            const r = rip[j], age = now - r.t0, rad = age * 0.45, life = 1 - age / 950;
            const dx = x - r.x, dy = y - r.y, d2 = dx * dx + dy * dy, lo = rad - 44;
            if (lo > 0 && d2 < lo * lo) continue;
            const d = Math.sqrt(d2) || 1, off = Math.abs(d - rad);
            if (off < 44) { const w = (1 - off / 44) * life; vx += (dx / d) * w * 2.4 * k; vy += (dy / d) * w * 2.4 * k; if (w > tn) tn = w; }
          }
          x += vx * k; y += vy * k;
          if (x < -24) x += W + 48; else if (x > W + 24) x -= W + 48;
          if (y < -24) y += H + 48; else if (y > H + 24) y -= H + 48;
          tn *= Math.pow(0.965, k);
          X[i] = x; Y[i] = y; VX[i] = vx; VY[i] = vy; TN[i] = tn;
        }
        let al = BA[i] * dimF * lg + q * q * 0.8 + tn * 0.55;
        if (al < 0.02) continue; if (al > 1) al = 1;
        const s = SZ[i] * (1 + q * 0.55 + tn * 0.25), w = cw * s, h = ch * s;
        const ci = tn > 0.08 ? (i & 1) : (q > 0.35 && CL[i] === 5 ? 1 - (i & 1) * 1 : CL[i]);
        ctx.globalAlpha = al;
        ctx.drawImage(img, GL[i] * pw, ci * ph, pw, ph, x - w / 2, y - h / 2, w, h);
      }
      ctx.globalAlpha = 1;

      // occasional hairlines between glyphs close to the pointer
      if (nn > 1 && st.gl > 0.3) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.8); const lf = Math.max(0, (pulse - 0.15) / 0.85) * st.gl;
        if (lf > 0.02) {
          ctx.lineWidth = 0.7; let drawn = 0; const L = 64, L2 = L * L;
          for (let i = 0; i < nn && drawn < 70; i++) for (let j = i + 1; j < nn && drawn < 70; j++) {
            const dx = nearX[i] - nearX[j], dy = nearY[i] - nearY[j], d2 = dx * dx + dy * dy;
            if (d2 > L2) continue;
            ctx.strokeStyle = light ? `rgba(20,110,130,${(lf * 0.4 * (1 - Math.sqrt(d2) / L)).toFixed(3)})` : `rgba(130,235,215,${(lf * 0.34 * (1 - Math.sqrt(d2) / L)).toFixed(3)})`;
            ctx.beginPath(); ctx.moveTo(nearX[i], nearY[i]); ctx.lineTo(nearX[j], nearY[j]); ctx.stroke(); drawn++;
          }
        }
      }
      // adapt: if the machine cannot hold the frame rate, drop glyphs gradually
      if (!still) {
        st.fsum += raw; st.fcnt++;
        if (st.fcnt >= 20) { const avg = st.fsum / st.fcnt; if (avg > 24 && st.N > 300) st.N = Math.max(300, Math.floor(st.N * (avg > 60 ? 0.5 : 0.8))); st.fsum = 0; st.fcnt = 0; }
      }
    }

    function loop(now) { st.raf = 0; if (!st.active) return; frame(now, false); st.raf = requestAnimationFrame(loop); }
    function run(on) {
      on = on && !document.hidden && !fdReduced.matches;
      if (on === st.active && (on ? st.raf : true)) return;
      st.active = on;
      if (on) { st.last = performance.now(); st.raf = requestAnimationFrame(loop); }
      else { cancelAnimationFrame(st.raf); st.raf = 0; st.cur = false; if (fdReduced.matches && visible()) { size(); frame(performance.now(), true); } }
    }
    const visible = () => canvas.isConnected && !canvas.closest('.hidden') && !canvas.closest('.leaving');
    function poll() {
      if (!canvas.isConnected) { clearInterval(st.timer); run(false); removeEventListener('resize', onResize); fdInst.splice(fdInst.indexOf(api), 1); return; }
      run(visible());
    }
    let rz = 0;
    const onResize = () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { size(); if (!st.active && visible() && fdReduced.matches) frame(performance.now(), true); }); };
    addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', poll);
    fdReduced.addEventListener?.('change', poll);
    new MutationObserver(() => { size(); if (!st.active && visible() && fdReduced.matches) frame(performance.now(), true); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    document.fonts?.ready?.then(() => { st.atlasKey = ''; size(); });
    size(); st.timer = setInterval(poll, 250); poll();

    const api = {
      dim, st,
      setProgress: (v) => { st.prog = Math.max(0, Math.min(1, v)); },
      point: (x, y) => { if (!st.active) return; if (!st.cur) { st.mx = x; st.my = y; st.gx = x; st.gy = y; } st.tx = x; st.ty = y; st.cur = true; },
      leave: () => { st.cur = false; },
      ripple: (x, y) => { if (!st.active) return; st.rip.push({ x, y, t0: performance.now() }); if (st.rip.length > 4) st.rip.shift(); },
    };
    return api;
  }

  const fdInst = [];
  document.querySelectorAll('canvas.fd-canvas').forEach((c) => fdInst.push(fdMake(c)));
  window.fd = { instances: fdInst, progress: (v) => fdInst.forEach((i) => { if (i.dim) i.setProgress(v); }) };

  // pointer: glow, bend, ripple. Works for mouse, pen and touch.
  const fdSkip = (e) => e.target?.closest?.('input, textarea, select');
  addEventListener('pointermove', (e) => { fdInst.forEach((i) => i.point(e.clientX, e.clientY)); fdTilt(e); }, { passive: true });
  addEventListener('pointerdown', (e) => { fdInst.forEach((i) => { i.point(e.clientX, e.clientY); if (!fdSkip(e)) i.ripple(e.clientX, e.clientY); }); }, { passive: true });
  addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') fdInst.forEach((i) => i.leave()); }, { passive: true });
  addEventListener('pointercancel', () => fdInst.forEach((i) => i.leave()), { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { fdInst.forEach((i) => i.leave()); fdTiltReset(); });

  // recent repository cards lean toward the pointer, and the grid drifts a few pixels with it
  let fdTiltRaf = 0, fdTiltEv = null, fdTiltCard = null;
  function fdTiltReset() { if (fdTiltCard) { fdTiltCard.style.removeProperty('--rx'); fdTiltCard.style.removeProperty('--ry'); fdTiltCard = null; } }
  function fdTilt(e) {
    if (fdReduced.matches) return;
    fdTiltEv = e; if (fdTiltRaf) return;
    fdTiltRaf = requestAnimationFrame(() => {
      fdTiltRaf = 0; const ev = fdTiltEv, home = document.getElementById('home');
      if (!ev || !home || home.classList.contains('hidden')) return;
      home.style.setProperty('--px', ((ev.clientX / innerWidth - 0.5) * 2).toFixed(3)); home.style.setProperty('--py', ((ev.clientY / innerHeight - 0.5) * 2).toFixed(3));
      const card = ev.pointerType === 'touch' ? null : ev.target?.closest?.('.recent');
      if (card !== fdTiltCard) fdTiltReset();
      if (card) {
        const r = card.getBoundingClientRect(), nx = (ev.clientX - r.left) / r.width - 0.5, ny = (ev.clientY - r.top) / r.height - 0.5;
        card.style.setProperty('--rx', (-ny * 7).toFixed(2) + 'deg'); card.style.setProperty('--ry', (nx * 9).toFixed(2) + 'deg'); fdTiltCard = card;
      }
    });
  }

  // "/" jumps to the address field on the home screen
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const home = document.getElementById('home'); if (!home || home.classList.contains('hidden')) return;
    const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault(); document.getElementById('homeInput')?.focus();
  });
})();
