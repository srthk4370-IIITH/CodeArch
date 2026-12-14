/* Home: the scroll story. One liquid chrome object (CodeArch's own 101 files) morphs through eight states:
   0 molten drop, 1 ring of drops, 2 threads (calls), 3 river (callers and calls), 4 halo around the views,
   5 city (how it works), 6 lit city (privacy), 7 calm drop (install). */
(function () {
  'use strict';
  var CA = window.CA || {};
  var doc = document, root = doc.documentElement, body = doc.body;
  function $(id) { return doc.getElementById(id); }
  function $$(s, r) { return Array.prototype.slice.call((r || doc).querySelectorAll(s)); }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function sstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function ease(t) { t = clamp(t, 0, 1); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function eout(t) { t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); }
  function hash(i, k) { var s = Math.sin(i * 12.9898 + (k || 0) * 78.233) * 43758.5453; return s - Math.floor(s); }

  var reduced = CA.reduced ? CA.reduced() : false;
  var touch = window.matchMedia && matchMedia('(hover: none)').matches;
  var small = Math.min(window.innerWidth, window.innerHeight) < 700;
  var canvas = $('chrome'), fallbackEl = $('chrome-fallback');
  var eng = null;
  try { eng = CA.createChrome ? CA.createChrome(canvas, { lite: touch || small, bg: [5 / 255, 5 / 255, 6 / 255], onFrame: function (dt, t) { update(dt, t); } }) : null; } catch (e) { eng = null; }
  if (!eng) root.classList.add('no-gl');
  CA.chromeStats = function () { return eng ? eng.frameStats() : null; };
  CA.chromeReset = function () { if (eng) eng.resetStats(); };
  CA.chromeScale = function (v, lock) { if (eng) eng.setScale(v, lock); };
  CA.chromeDebug = function () { return { P: P, Ps: Ps, y: scrollY, hover: g.hover, drop: LA ? toScreen(LA[40 * STRIDE], LA[40 * STRIDE + 1]) : null }; };

  // ---------------------------------------------------------------- data
  var D = null, NF = 0, N = 0, CORE = 0, PTR = 0;
  var F = [];        // per file: sz, seed, ring angle, section, city slot
  var ringEdges = [], riverEdges = [], hub = -1, callers = [], callees = [], riverRest = [];
  var secMid = [];   // ring angle of each section's middle

  function prepare(d) {
    D = d; NF = Math.min(d.files.length, 102); CORE = NF; PTR = NF + 1; N = NF + 2;
    var maxLoc = 1; d.files.forEach(function (f) { if (f.loc > maxLoc) maxLoc = f.loc; });
    var order = d.files.map(function (f, i) { return i; }).slice(0, NF).sort(function (a, b) {
      var fa = d.files[a], fb = d.files[b]; return fa.s - fb.s || (fa.p < fb.p ? -1 : 1);
    });
    var gaps = d.sections.length, total = NF + gaps * 2.2, pos = 0, lastS = -1, secA = {};
    order.forEach(function (fi, k) {
      var f = d.files[fi];
      if (f.s !== lastS) { pos += lastS < 0 ? 1.1 : 2.2; lastS = f.s; }
      var ang = (pos / total) * Math.PI * 2 - Math.PI / 2; pos++;
      (secA[f.s] = secA[f.s] || []).push(ang);
      F[fi] = { sz: Math.sqrt(f.loc / maxLoc), seed: hash(fi, 3), ang: ang, s: f.s, ord: k / NF };
    });
    secMid = d.sections.map(function (s) { var a = secA[s.id] || [0]; return { name: s.name, ang: (a[0] + a[a.length - 1]) / 2 }; });
    // hero sphere directions (fibonacci)
    for (var i = 0; i < NF; i++) {
      var y = 1 - (i + .5) / NF * 2, rr = Math.sqrt(1 - y * y), th = i * 2.39996;
      F[i].dir = [Math.cos(th) * rr, y, Math.sin(th) * rr];
      F[i].rho = .42 + .5 * hash(i, 5);
      F[i].lobe = i % 14 === 3;
    }
    // city slots: a shuffled skyline in two rows
    var shuffled = order.slice().sort(function (a, b) { return hash(a, 9) - hash(b, 9); });
    var front = Math.ceil(NF * .58);
    shuffled.forEach(function (fi, k) {
      var back = k >= front, n = back ? NF - front : front, j = back ? k - front : k;
      F[fi].row = back ? 1 : 0; F[fi].col = (j + (back ? .5 : 0)) / n; F[fi].ncol = n;
    });
    ringEdges = d.edges.filter(function (e) { return e[0] < NF && e[1] < NF; }).map(function (e, i) { return { a: e[0], b: e[1], seed: hash(i, 11) }; });
    // the river centres on the file most relied on
    var best = -1;
    d.files.forEach(function (f, i) { if (i < NF && (best < 0 || f.fi > d.files[best].fi || (f.fi === d.files[best].fi && f.fo > d.files[best].fo))) best = i; });
    hub = best;
    callers = d.edges.filter(function (e) { return e[1] === hub && e[0] < NF; }).map(function (e) { return e[0]; });
    callees = d.edges.filter(function (e) { return e[0] === hub && e[1] < NF; }).map(function (e) { return e[1]; });
    callers.forEach(function (fi, k) { F[fi].rv = { side: -1, k: k, n: callers.length }; });
    callees.forEach(function (fi, k) { if (!F[fi].rv) F[fi].rv = { side: 1, k: k, n: callees.length }; });
    var rest = 0; for (i = 0; i < NF; i++) if (i !== hub && !F[i].rv) F[i].rest = rest++;
    riverRest = rest;
    riverEdges = callers.map(function (c, i) { return { a: c, b: hub, seed: hash(i, 21), side: -1 }; })
      .concat(callees.map(function (c, i) { return { a: hub, b: c, seed: hash(i, 23), side: 1 }; }));
    if (eng) eng.setCode(d.fns.map(function (f) { return f[1]; }).filter(function (n) { return n && n.length > 3 && n.length < 22; }));
    buildLabels();
    fillCounts();
  }

  // ---------------------------------------------------------------- geometry
  var A = 1, portrait = false, cssH = 1, cssW = 1;
  function measureView() { cssW = window.innerWidth; cssH = window.innerHeight; A = cssW / cssH; portrait = A < 1 || cssW < 861; }
  function px(n) { return n * 2 / cssH; } // css pixels to world units
  function toScreen(x, y) { return [(x / A + 1) / 2 * cssW, (1 - y) / 2 * cssH]; }
  function toWorld(cx, cy) { return [(cx / cssW * 2 - 1) * A, 1 - cy / cssH * 2]; }

  var STRIDE = 8; // ax ay bx by r lit seed layer
  var LA = null, LB = null, OUT_A = null, OUT_B = null;
  var g = { ringC: [0, 0], ringR: .6, ptr: [0, 0], hover: -1, intro: 0, step: 0, vstep: 0, vstepS: 0, ground: -.6 };

  function put(o, i, ax, ay, bx, by, r, lit, layer) { var k = i * STRIDE; o[k] = ax; o[k + 1] = ay; o[k + 2] = bx; o[k + 3] = by; o[k + 4] = r; o[k + 5] = lit; o[k + 6] = 1; o[k + 7] = layer; }
  function pt(o, i, x, y, r) { put(o, i, x, y, x, y, r, 0, 0); }

  function ringGeo() {
    if (portrait) { var R = Math.min(.3, A * .6); return { c: [0, .47], R: R }; }
    var R2 = .64; return { c: [Math.max(.3, A - R2 - .32), .02], R: R2 };
  }

  // layout of state k at local progress L, time t
  function layout(k, L, t, o) {
    var i, f, x, y, r;
    if (k <= 0 || (k >= 5 && k <= 7)) {
      // molten drop (hero), calm drop beside the text (how it works, privacy) or above it (install)
      var hero = k <= 0, side = k === 5 || k === 6;
      var C = hero ? (portrait ? [0, .44] : [0, .42]) : side ? (portrait ? [A * .3, -.58] : [A * .68, k === 5 ? .52 : .55]) : [0, .5];
      var rc = hero ? (portrait ? Math.min(.32, A * .6) : .33) : side ? (portrait ? .13 : .15) : (portrait ? Math.min(.18, A * .36) : .19);
      if (hero) rc *= eout(g.intro);
      g.dropC = C; g.dropR = Math.max(rc, .05);
      var wob = hero ? 1 : .55, sp = hero ? .16 : .07;
      var ca = Math.cos(t * sp), sa = Math.sin(t * sp), cb = Math.cos(t * sp * .7 + 1), sb = Math.sin(t * sp * .7 + 1);
      for (i = 0; i < NF; i++) {
        f = F[i]; var d = f.dir;
        var x0 = d[0] * ca + d[2] * sa, z0 = -d[0] * sa + d[2] * ca, y0 = d[1] * cb - z0 * sb, z1 = d[1] * sb + z0 * cb;
        var lobe = f.lobe;
        var rho = (lobe ? .5 + .12 * Math.sin(t * .5 + f.seed * 9) : f.rho * .8) * (1 + .05 * Math.sin(t * 1.3 + f.seed * 9) * wob);
        x = C[0] + x0 * rc * rho; y = C[1] + y0 * rc * rho;
        r = lobe ? rc * (.46 + .08 * Math.sin(t * .7 + f.seed * 5)) : rc * (.14 + .08 * f.sz);
        pt(o, i, x, y, r); o[i * STRIDE + 6] = lobe ? .85 : .025;
      }
      var br = 1 + .012 * Math.sin(t * 1.1);
      pt(o, CORE, C[0] + .006 * Math.sin(t * .7), C[1] + .008 * Math.cos(t * .9), rc * .86 * br);
      if (hero) {
        var dx = g.ptr[0] - C[0], dy = g.ptr[1] - C[1], dist = Math.sqrt(dx * dx + dy * dy);
        var near = (touch || !ptrClient) ? 0 : sstep(rc * 2.1, rc * 1.15, dist) * eout(g.intro);
        pt(o, PTR, g.ptr[0], g.ptr[1], .055 * near);
      } else pt(o, PTR, C[0], C[1], 0);
      return;
    }
    if (k === 1 || k === 2) {
      var G = ringGeo(); g.ringC = G.c; g.ringR = G.R;
      var rot = t * .018 + (k === 2 ? .05 : 0);
      for (i = 0; i < NF; i++) {
        f = F[i]; var a = f.ang + rot;
        var R = G.R * (1 + .012 * Math.sin(t * .8 + f.seed * 20));
        x = G.c[0] + Math.cos(a) * R; y = G.c[1] + Math.sin(a) * R;
        r = (.0105 + .022 * f.sz) * G.R / .64;
        if (i === g.hover) r *= 1.45;
        pt(o, i, x, y, r);
      }
      pt(o, CORE, G.c[0], G.c[1], 0); pt(o, PTR, G.c[0], G.c[1], 0);
      return;
    }
    if (k === 3) {
      var H = portrait ? [0, .46] : [Math.max(.3, A * .39), .02];
      var colX = portrait ? A * .44 : Math.min(.72, (A - .3 - H[0])), span = portrait ? .62 : 1.34;
      var ry = portrait ? -.18 : -.8;
      for (i = 0; i < NF; i++) {
        f = F[i];
        if (i === hub) { pt(o, i, H[0], H[1], portrait ? .05 : .068); continue; }
        if (f.rv) {
          var n = f.rv.n, kk = f.rv.k, yy = H[1] + (n > 1 ? (.5 - kk / (n - 1)) * span * Math.min(1, n / 14) : 0);
          x = H[0] + f.rv.side * colX; y = yy + .004 * Math.sin(t * 1.4 + kk);
          r = portrait ? .012 + .008 * f.sz : .016 + .012 * f.sz;
          if (i === g.hover) r *= 1.4;
          pt(o, i, x, y, r); continue;
        }
        // the rest flows as a river along the bottom
        var W = 2 * A + .5, base = (f.rest / Math.max(1, riverRest)) * W;
        x = ((base + t * .045) % W) - W / 2;
        y = ry + .028 * Math.sin(x * 3.2 + t * .9) + (hash(i, 31) - .5) * .05;
        r = portrait ? .014 + .012 * f.sz : .021 + .02 * f.sz;
        pt(o, i, x, y, r);
      }
      pt(o, CORE, H[0], H[1], 0); pt(o, PTR, H[0], H[1], 0);
      g.riverH = H;
      return;
    }
    if (k === 4) {
      var rc2 = vpRect ? { left: vpRect.left, width: vpRect.width, height: vpRect.height, top: vpRect.top } : null, c = [0, 0], hw = .8, hh = .45;
      if (rc2 && rc2.width) {
        var p0 = toWorld(rc2.left + rc2.width / 2, rc2.top + rc2.height / 2); c = p0;
        hw = px(rc2.width) / 2; hh = px(rc2.height) / 2;
      }
      var rx = hw + px(18), ryy = hh + px(26), rot2 = g.vstepS * (Math.PI * 2 / 6) * .5 + t * .02;
      for (i = 0; i < NF; i++) {
        f = F[i]; var a2 = f.ang + rot2;
        // a superellipse hugs the panel's rounded rectangle
        var ca2 = Math.cos(a2), sa2 = Math.sin(a2);
        var ex = Math.sign(ca2) * Math.pow(Math.abs(ca2), .55), ey = Math.sign(sa2) * Math.pow(Math.abs(sa2), .55);
        x = c[0] + ex * rx; y = c[1] + ey * ryy;
        r = (portrait ? .007 : .009) + (portrait ? .008 : .013) * f.sz;
        pt(o, i, x, y, r);
      }
      pt(o, CORE, c[0], c[1], 0); pt(o, PTR, c[0], c[1], 0);
      return;
    }
    if (k === 8) {
      var priv = true;
      var gy = g.footGround, maxH = g.footMaxH;
      var spanX = A * (portrait ? .98 : .94);
      g.ground = gy;
      for (i = 0; i < NF; i++) {
        f = F[i];
        var back = f.row === 1, gyy = gy + (back ? (portrait ? .04 : .06) : 0);
        var spacing = 2 * spanX / f.ncol;
        x = -spanX + f.col * 2 * spanX + spacing * .5;
        r = spacing * (back ? .3 : .36);
        var grow = priv ? 1 : eout(clamp(L * 2.4 - f.seed * .9, 0, 1));
        var hgt = (.04 + maxH * (.12 + .88 * f.sz) * (back ? .82 : 1) + .05 * hash(i, 41)) * grow;
        var lit = priv ? 1 : clamp((L - .42) * 4 - f.seed * 1.2, 0, 1);
        put(o, i, x, gyy + r * .2, x, gyy + r * .2 + hgt, r, lit, back ? 1 : 0);
      }
      // the optional cloud: one drop that floats above the city in step four
      var cl = priv ? 0 : sstep(.74, .86, L);
      var cx = portrait ? A * .5 : A * .64, cy = portrait ? -.02 : .3;
      pt(o, CORE, cx + .02 * Math.sin(t * .6), cy + .015 * Math.sin(t * .9), .075 * cl);
      pt(o, PTR, cx, cy, 0);
      return;
    }
  }

  // ---------------------------------------------------------------- scroll story state
  var scaleNow = 0, vpRect = null, footTop = 0, stageTop = 0, stageH = 0;
  var chapters = [], tops = [], heights = [], pinH = [], MORPH = [.1, .5, .5, .5, .82, .78, .5, 1];
  var scrollY = window.scrollY, P = 0, Ps = 0, Pv = 0;
  function measure() {
    measureView();
    chapters = $$('.ch');
    tops = chapters.map(function (c) { return c.getBoundingClientRect().top + window.scrollY; });
    heights = chapters.map(function (c) { return c.offsetHeight; });
    pinH = chapters.map(function (c) { var p = c.firstElementChild; return p ? p.offsetHeight : 0; });
    // the views panel sits in a sticky pin: its box on screen is fixed while that chapter is shown
    var ft = document.querySelector('.foot'); footTop = ft ? ft.getBoundingClientRect().top + window.scrollY : 0;
    var stg = $('city-stage'); if (stg) { var sr = stg.getBoundingClientRect(); stageTop = sr.top + window.scrollY; stageH = sr.height; }
    var vp = $('vpanel'), vc = $('views');
    if (vp && vc) { var r0 = vp.getBoundingClientRect(), c0 = vc.firstElementChild.getBoundingClientRect(); vpRect = { left: r0.left, width: r0.width, height: r0.height, top: r0.top - c0.top }; }
  }
  function progress(y) {
    var n = tops.length; if (!n) return 0;
    for (var i = n - 1; i >= 0; i--) {
      if (y >= tops[i]) {
        if (i === n - 1) return n - 1;
        return i + clamp((y - tops[i]) / Math.max(1, tops[i + 1] - tops[i]), 0, 1);
      }
    }
    return 0;
  }

  // ---------------------------------------------------------------- threads
  var tverts = new Float32Array(512 * 26 * 2 * 8), tcount = 0;
  var SEG = 22;
  function bez(p0, c1, c2, p3, s) {
    var u = 1 - s, a = u * u * u, b = 3 * u * u * s, c = 3 * u * s * s, d = s * s * s;
    return [a * p0[0] + b * c1[0] + c * c2[0] + d * p3[0], a * p0[1] + b * c1[1] + c * c2[1] + d * p3[1]];
  }
  function addCurve(p0, c1, c2, p3, alpha, reveal, seed, wpx) {
    if (alpha < .01 || reveal <= .001) return;
    var hw = px(wpx) * .5, pts = [], s, j;
    for (j = 0; j <= SEG; j++) { s = j / SEG * reveal; pts.push(bez(p0, c1, c2, p3, s)); }
    var startIdx = tcount;
    for (j = 0; j <= SEG; j++) {
      var a = pts[Math.max(0, j - 1)], b = pts[Math.min(SEG, j + 1)];
      var dx = b[0] - a[0], dy = b[1] - a[1], l = Math.sqrt(dx * dx + dy * dy) || 1;
      var nx = -dy / l, ny = dx / l, along = j / SEG * reveal;
      var taper = Math.min(1, j / 3 + .2, (SEG - j) / 3 + .2);
      var w = hw * taper;
      for (var sd = -1; sd <= 1; sd += 2) {
        if (tcount >= tverts.length / 8 - 2) return;
        var o = tcount * 8;
        tverts[o] = pts[j][0] + nx * w * sd; tverts[o + 1] = pts[j][1] + ny * w * sd;
        tverts[o + 2] = nx; tverts[o + 3] = ny; tverts[o + 4] = sd; tverts[o + 5] = along; tverts[o + 6] = alpha; tverts[o + 7] = seed;
        tcount++;
        // degenerate joins between strips
        if (j === 0 && sd === -1 && startIdx > 0) { copyVert(tcount - 1, tcount); tcount++; }
      }
    }
    copyVert(tcount - 1, tcount); tcount++;
  }
  function copyVert(from, to) { for (var q = 0; q < 8; q++) tverts[to * 8 + q] = tverts[from * 8 + q]; }

  function posOf(i, o) { var k = i * STRIDE; return [o[k], o[k + 1]]; }

  // ---------------------------------------------------------------- DOM: labels, tip, copy
  var labelsEl = $('labels'), tip = $('tip'), secLabels = [], riverLabels = [];
  function mkLab(text, cls) { var s = doc.createElement('span'); s.className = 'lab ' + (cls || ''); s.textContent = text; labelsEl.appendChild(s); return s; }
  function base(p) { return p.split('/').pop(); }
  function buildLabels() {
    if (!labelsEl || !eng) return;
    secLabels = secMid.map(function (s) { return { el: mkLab(s.name, 'sec'), ang: s.ang }; });
    riverLabels = [{ el: mkLab(D.files[hub].p, 'hub'), i: hub, side: 0 }];
    callers.forEach(function (fi) { riverLabels.push({ el: mkLab(base(D.files[fi].p), 'l'), i: fi, side: -1 }); });
    callees.forEach(function (fi) { riverLabels.push({ el: mkLab(base(D.files[fi].p)), i: fi, side: 1 }); });
  }
  var labVis = { sec: -1, riv: -1 };
  function placeLabels(o, wRing, wRiver, t) {
    if (!secLabels.length) return;
    var op = wRing > .02 ? wRing : 0;
    if (op || labVis.sec) {
      secLabels.forEach(function (s) {
        var a = s.ang + t * .018, R = g.ringR + px(portrait ? 24 : 38);
        var p = toScreen(g.ringC[0] + Math.cos(a) * R, g.ringC[1] + Math.sin(a) * R);
        s.el.style.transform = 'translate3d(' + (p[0]).toFixed(1) + 'px,' + (p[1]).toFixed(1) + 'px,0) translate(-50%,-50%)';
        s.el.style.opacity = (op * .9).toFixed(3);
      });
      labVis.sec = op;
    }
    var or = wRiver > .02 ? wRiver : 0;
    if (or || labVis.riv) {
      riverLabels.forEach(function (l) {
        var k = l.i * STRIDE, p = toScreen(o[k], o[k + 1]), r = o[k + 4] / 2 * cssH;
        var dx = l.side === 0 ? 0 : l.side * (r + 10);
        var tx = l.side < 0 ? 'translate(-100%,-50%)' : l.side > 0 ? 'translate(0,-50%)' : 'translate(-50%,' + (r + 14) + 'px)';
        l.el.style.transform = 'translate3d(' + (p[0] + dx).toFixed(1) + 'px,' + p[1].toFixed(1) + 'px,0) ' + tx;
        l.el.style.opacity = (or * (l.side === 0 ? 1 : .85)).toFixed(3);
      });
      labVis.riv = or;
    }
  }

  var ptrClient = null, lastPtr = null, rip = 0, ptrS = [0, .3], ptrV = [0, 0];
  function showTip(i, cx, cy) {
    if (!tip || !D) return;
    if (i < 0) { tip.classList.remove('on'); if (tip.dataset.i) { tip.dataset.i = ''; setTimeout(function () { if (!tip.classList.contains('on')) tip.hidden = true; }, 220); } return; }
    var f = D.files[i];
    if (tip.dataset.i !== String(i)) {
      tip.dataset.i = String(i);
      tip.textContent = '';
      var p = doc.createElement('p'); p.className = 'tp'; p.textContent = f.p; tip.appendChild(p);
      var r = doc.createElement('span'); r.className = 'tr'; r.textContent = f.r; tip.appendChild(r);
      if (f.d) { var d = doc.createElement('p'); d.className = 'td'; d.textContent = f.d; tip.appendChild(d); }
      var n = doc.createElement('p'); n.className = 'tn';
      n.innerHTML = '<b>' + f.fi + '</b> ' + (f.fi === 1 ? 'file uses' : 'files use') + ' it &middot; it uses <b>' + f.fo + '</b> &middot; <b>' + f.loc + '</b> lines';
      tip.appendChild(n);
    }
    tip.hidden = false;
    var w = 300, x = cx + 22, y = cy + 18;
    if (x + w > cssW - 12) x = cx - w - 22;
    var h = tip.offsetHeight || 140; if (y + h > cssH - 12) y = cy - h - 18;
    tip.style.transform = 'translate3d(' + Math.max(12, x) + 'px,' + Math.max(12, y) + 'px,0)';
    tip.classList.add('on');
  }

  function pickTower(o) {
    if (!ptrClient) return -1;
    var w = toWorld(ptrClient[0], ptrClient[1]), best = -1, bd = 1e9;
    for (var i = 0; i < NF; i++) {
      var k = i * STRIDE, r = o[k + 4], dx = Math.abs(o[k] - w[0]);
      if (dx < r * 1.1 && w[1] > o[k + 1] - r && w[1] < o[k + 3] + r && dx < bd) { bd = dx; best = i; }
    }
    return best;
  }
  function pick(o, wPick) {
    if (!ptrClient || wPick < .5) return -1;
    var w = toWorld(ptrClient[0], ptrClient[1]), best = -1, bd = 1e9;
    for (var i = 0; i < NF; i++) {
      var k = i * STRIDE, dx = o[k] - w[0], dy = o[k + 1] - w[1], d = Math.sqrt(dx * dx + dy * dy), lim = o[k + 4] * 1.4 + px(8);
      if (o[k + 4] > .004 && d < lim && d < bd) { bd = d; best = i; }
    }
    return best;
  }

  // copy fades, rail, steps
  var rail = $$('#rail a'), steps = $$('#steps li'), vitems = $$('#vlist li'), vshots = $$('.vshot'), vlabel = $('vlabel');
  var curRail = -1, curStep = -1, curV = -1, cue = document.querySelector('.cue');
  function domUpdate(k, frac) {
    var vh = cssH;
    chapters.forEach(function (c, i) {
      if (Math.abs(i - (k + frac)) > 1.6) return;
      var pin = c.firstElementChild; if (!pin || pin.classList.contains('pin-install')) return;
      // where the sticky pin sits on screen, from cached boxes (reading the layout every frame forced a reflow)
      var y0 = tops[i] - scrollY, ph = pinH[i] || vh, top = y0 > 0 ? y0 : Math.min(0, y0 + heights[i] - ph);
      // a pin taller than the screen scrolls like a page: no fade while it is being read
      if (ph > vh * 1.05) top = top > 0 ? top : Math.min(0, top + ph - vh);
      var o = 1 - clamp(Math.abs(top) / vh * 1.5, 0, 1);
      if (i === k && i > 0 && i < 7) o *= 1 - sstep(MORPH[i] + .14, MORPH[i] + .36, frac);
      if (i === 0 && k === 0) o *= 1 - sstep(.04, .3, frac);
      if (i === 0 && cue) { var cs = Math.max(0, 1 - frac * 4).toFixed(2); if (cue._o !== cs) { cue._o = cs; cue.style.opacity = cs; } }
      var kids = pin.children, os = o.toFixed(3), ys = (top * -.18 + (1 - o) * 30 * (top > 0 ? 1 : -1)).toFixed(1) + 'px';
      if (pin._o === os && pin._y === ys) return;
      pin._o = os; pin._y = ys;
      var tf = 'translate3d(0,' + ys + ',0)';
      for (var j = 0; j < kids.length; j++) { kids[j].style.opacity = os; kids[j].style.transform = tf; }
    });
    var ri = clamp(Math.round(k + frac - .35), 0, rail.length - 1);
    if (ri !== curRail) { rail.forEach(function (a, i) { a.classList.toggle('on', i === ri); if (i === ri) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current'); }); curRail = ri; }
  }
  function setStep(s) {
    if (s === curStep) return; curStep = s;
    steps.forEach(function (li, i) { li.classList.toggle('on', i <= s && s >= 0 && (portrait ? i === s : true)); });
  }
  function setView(s) {
    if (s === curV) return;
    var prev = curV; curV = s;
    vitems.forEach(function (li, i) { li.classList.toggle('on', i === s); var b = li.querySelector('button'); if (b) b.setAttribute('aria-pressed', i === s ? 'true' : 'false'); });
    vshots.forEach(function (p, i) { p.classList.toggle('on', i === s); p.classList.toggle('was', i === prev); });
    if (vlabel && vitems[s]) vlabel.textContent = vitems[s].querySelector('.vt').textContent;
  }

  // ---------------------------------------------------------------- the frame
  var tSec = 0;
  function update(dt, t) {
    tSec = t;
    scrollY = window.scrollY;
    measureView();
    P = progress(scrollY);
    if (reduced || dt === 0) { Ps = P; Pv = 0; }
    else {
      var h = Math.min(dt, 1 / 30), K = 260, Cd = 2 * Math.sqrt(K);
      for (var s = 0; s < 2; s++) { Pv += (K * (P - Ps) - Cd * Pv) * h / 2; Ps += Pv * h / 2; }
    }
    if (!ready) intro(t);
    if (!D) { if (eng) preIntro(t); return; }
    var k = Math.floor(Ps + 1e-4), frac = Math.max(0, Ps - k);
    // render scale per chapter: a single drop keeps full resolution; spread drops (ring, threads, river, views)
    // cover the whole screen, where the field shader is costly, and their soft forms hide a lower resolution
    var want = (k <= 0 || k >= 7) ? 1 : (k >= 2 && k <= 4) ? .62 : .8;
    if (eng && eng.setScale && want !== scaleNow) { scaleNow = want; eng.setScale(want * (touch ? .8 : 1), true); }
    if (k >= 7) { k = 7; frac = 0; }
    var m0 = MORPH[k], f = sstep(m0, 1, frac), L = clamp(frac / m0, 0, 1);
    // the install drop pours into the footer city as the footer stage comes up
    var footW = 0;
    if (stageTop && k === 7) {
      var sTop = stageTop - scrollY;
      footW = sstep(.9, .35, sTop / cssH);
      g.footGround = toWorld(0, sTop + stageH * .9)[1];
      g.footMaxH = px(stageH) * (portrait ? .5 : .62);
      if (footW > 0) { f = footW; }
    }

    // pointer spring and ripple
    if (ptrClient) {
      var w = toWorld(ptrClient[0], ptrClient[1]);
      ptrV[0] += ((w[0] - ptrS[0]) * 90 - ptrV[0] * 14) * Math.min(dt, .033);
      ptrV[1] += ((w[1] - ptrS[1]) * 90 - ptrV[1] * 14) * Math.min(dt, .033);
      ptrS[0] += ptrV[0] * Math.min(dt, .033); ptrS[1] += ptrV[1] * Math.min(dt, .033);
    }
    g.ptr = ptrS;
    rip *= Math.exp(-dt * 1.6);

    // views step from its own progress
    if (k === 4) { g.vstep = clamp(Math.floor(L * 6), 0, 5); setView(g.vstep); }
    else if (k < 4) setView(0); else setView(5);
    g.vstepS += (g.vstep - g.vstepS) * (1 - Math.exp(-dt * 4));
    if (k === 5) setStep(clamp(Math.floor(L * 4.2), 0, 3)); else if (k < 5) setStep(-1); else setStep(3);

    // hover picking (ring, threads, river)
    var wPick = (k === 1 || k === 2 || k === 3) ? 1 - f : (k === 0 && f > .9 ? 1 : 0);
    var hv = touch ? g.tapped : -1;
    if (!touch && LA) hv = footW > .9 ? pickTower(LA) : pick(LA, wPick);
    if (footW > .9) wPick = 1;
    if (touch && wPick < .5) { hv = -1; g.tapped = -1; }
    if (hv !== g.hover) { g.hover = hv; if (CA.cursor) CA.cursor(hv >= 0 ? 'pick' : null); }

    if (!eng) {
      // no WebGL: the CSS drop shows in the opening and the install moment only
      if (fallbackEl) fallbackEl.style.opacity = String(k === 0 ? 1 - f : (k === 6 ? f : (k === 7 ? 1 : 0)));
      domUpdate(k, frac); return;
    }

    if (!LA) { LA = new Float32Array(N * STRIDE); LB = new Float32Array(N * STRIDE); OUT_A = new Float32Array(N * 4); OUT_B = new Float32Array(N * 4); }
    layout(k, L, t, LA);
    var kn = footW > 0 ? 8 : Math.min(7, k + 1);
    if (f > 0) layout(kn, 0, t, LB);

    for (var i = 0; i < N; i++) {
      var o = i * STRIDE, fi = f, fl = f;
      if (f > 0 && f < 1) {
        var d = k === 0 && i < NF ? F[i].ord * .45 : (i < NF ? F[i].seed * .4 : .2);
        var raw = clamp((f - d * .9) / (1 - .4), 0, 1);
        fi = ease(raw); fl = ease(clamp(raw - .07, 0, 1));
      }
      var ax = mix(LA[o], LB[o], fi), ay = mix(LA[o + 1], LB[o + 1], fi);
      var bx = mix(LA[o + 2], LB[o + 2], fl), by = mix(LA[o + 3], LB[o + 3], fl);
      // a light arc while a drop travels
      var arc = Math.sin(Math.PI * fi) * .06 * (i < NF ? (F[i].seed - .5) : 0);
      ay += arc; by += arc;
      if (f > 0 && f < 1) {
        var l0 = Math.hypot(LA[o + 2] - LA[o], LA[o + 3] - LA[o + 1]), l1 = Math.hypot(LB[o + 2] - LB[o], LB[o + 3] - LB[o + 1]);
        var cap = mix(l0, l1, fi) + .045, cl = Math.hypot(bx - ax, by - ay);
        if (cl > cap) { bx = ax + (bx - ax) * cap / cl; by = ay + (by - ay) * cap / cl; }
      }
      var r = mix(LA[o + 4], LB[o + 4], fi);
      if (fi > 0 && fi < 1 && i < NF) r *= 1 - .18 * Math.sin(Math.PI * fi);
      if (f === 0) { ax = LA[o]; ay = LA[o + 1]; bx = LA[o + 2]; by = LA[o + 3]; r = LA[o + 4]; }
      OUT_A[i * 4] = ax; OUT_A[i * 4 + 1] = ay; OUT_A[i * 4 + 2] = bx; OUT_A[i * 4 + 3] = by;
      OUT_B[i * 4] = r; OUT_B[i * 4 + 1] = mix(LA[o + 5], LB[o + 5], fi); OUT_B[i * 4 + 2] = mix(LA[o + 6], f > 0 ? LB[o + 6] : LA[o + 6], fi); OUT_B[i * 4 + 3] = (fi < .5 ? LA[o + 7] : LB[o + 7]);
      // keep current positions for picking and labels
      LA[o] = ax; LA[o + 1] = ay; LA[o + 2] = bx; LA[o + 3] = by; LA[o + 4] = r;
    }
    eng.setParticles(OUT_A, OUT_B, N);

    // uniforms
    var U = eng.uniforms;
    U.city = footW; // the city stands only in the footer
    U.lights = footW;
    U.ground = g.ground;
    U.ptr = ptrS; U.rip = (k === 0 ? 1 - f : 0) * Math.min(1, rip);
    U.envRot = .25 + Ps * .5 + (ptrClient ? (ptrClient[0] / cssW - .5) * .35 : 0);
    U.envTilt = (ptrClient ? (ptrClient[1] / cssH - .5) * .14 : 0);
    U.codeAmt = k === 0 ? 1 - f : (k === 6 ? f * f : (k === 7 ? 1 - footW : 0));
    U.codeC = g.dropC || [0, .4]; U.codeS = g.dropR || .34;
    U.fade = k === 6 ? mix(.55, 1, f) : (k === 5 ? mix(1, .55, sstep(.8, 1, frac)) : 1);


    // threads: the ring set pours in during state 1 to 2, gives way to the river set from 2 to 3
    tcount = 0;
    var wRingT = k === 1 ? f : (k === 2 ? 1 - f : 0);
    var wRiverT = k === 2 ? f : (k === 3 ? 1 - f : 0);
    var wpx = portrait ? 1.3 : 1.7;
    if (wRingT > 0) {
      var c = g.ringC;
      ringEdges.forEach(function (e) {
        var p0 = posOf(e.a, LA), p3 = posOf(e.b, LA);
        var c1 = [mix(p0[0], c[0], .78), mix(p0[1], c[1], .78)], c2 = [mix(p3[0], c[0], .78), mix(p3[1], c[1], .78)];
        var lit = g.hover < 0 ? 1 : (e.a === g.hover || e.b === g.hover ? 1.6 : .18);
        var rev = clamp(wRingT * 1.7 - e.seed * .7, 0, 1);
        addCurve(p0, c1, c2, p3, Math.min(1, .5 * lit) * Math.min(1, wRingT * 2), eout(rev), e.seed, wpx * (lit > 1 ? 1.5 : 1));
      });
    }
    if (wRiverT > 0) {
      riverEdges.forEach(function (e) {
        var p0 = posOf(e.a, LA), p3 = posOf(e.b, LA), dxh = (p3[0] - p0[0]) * .5;
        var c1 = [p0[0] + dxh, p0[1]], c2 = [p3[0] - dxh, p3[1]];
        var lit = g.hover < 0 ? 1 : (e.a === g.hover || e.b === g.hover ? 1.6 : .3);
        var rev = clamp(wRiverT * 1.6 - e.seed * .6, 0, 1);
        addCurve(p0, c1, c2, p3, Math.min(1, .75 * lit) * Math.min(1, wRiverT * 2), eout(rev), e.seed, wpx * 1.3);
      });
    }
    eng.setThreads(tverts, tcount);

    // labels and tip
    var wRing = (k === 1 ? 1 - f * .0 : (k === 2 ? 1 - f : (k === 0 ? sstep(.6, 1, f) : 0)));
    if (k === 1) wRing = 1;
    var wRiver = k === 3 ? 1 - f : (k === 2 ? sstep(.5, 1, f) : 0);
    placeLabels(LA, wRing * (g.hover >= 0 ? .4 : 1), wRiver, t);
    if (g.hover >= 0 && (ptrClient || touch)) {
      var hp = toScreen(LA[g.hover * STRIDE + (footW > .9 ? 2 : 0)], LA[g.hover * STRIDE + (footW > .9 ? 3 : 1)]);
      showTip(g.hover, touch ? hp[0] : ptrClient[0], touch ? hp[1] : ptrClient[1]);
    } else showTip(-1);

    domUpdate(k, frac);
  }

  // ---------------------------------------------------------------- intro with a real loading count
  var introEl = $('intro'), pctEl = $('intro-pct'), barEl = $('intro-bar');
  var real = { data: 0, gpu: eng ? 1 : 0, img: 0 }, shown = 0, ready = false;
  function realPct() { return real.data * .7 + real.gpu * .1 + real.img * .2; }
  function intro(t) {
    var target = realPct();
    shown += (target - shown) * .12;
    if (target >= 1 && shown > .995) shown = 1;
    if (pctEl) pctEl.textContent = String(Math.round(shown * 100));
    if (barEl) barEl.style.transform = 'scaleX(' + shown.toFixed(3) + ')';
    g.intro = Math.max(g.intro, shown * .9);
  }
  // before the data arrives: the drop starts forming on its own
  var PRE_A = new Float32Array(4), PRE_B = new Float32Array(4);
  function preIntro() {
    var C = [0, .4], rc = (portrait ? Math.min(.34, A * .62) : .34) * eout(shown * .9) * .86;
    PRE_A[0] = C[0]; PRE_A[1] = C[1]; PRE_A[2] = C[0]; PRE_A[3] = C[1]; PRE_B[0] = rc; PRE_B[2] = 1;
    eng.setParticles(PRE_A, PRE_B, 1);
  }
  function finishIntro() {
    if (ready) return; ready = true;
    body.classList.add('is-ready');
    setTimeout(function () { body.classList.remove('is-loading'); if (introEl) introEl.hidden = true; }, 1000);
    // once in, the scroll story owns opacity
    setTimeout(function () { $$('.rise').forEach(function (el) { el.classList.remove('rise'); }); }, 2200);
    $$('.chrome-text').forEach(function (el) { watchSweep(el); });
  }

  // ---------------------------------------------------------------- start
  function start() {
    measure();
    if (reduced || !eng) { root.classList.add('no-intro'); g.intro = 1; }
    // a static introduction count for the first real picture
    var first = doc.querySelector('.vshot.on img');
    if (first) { if (first.complete) real.img = 1; else { first.addEventListener('load', function () { real.img = 1; }); first.addEventListener('error', function () { real.img = 1; }); } } else real.img = 1;
    if (CA.onProgress) CA.onProgress(function (p) { real.data = p; });
    var dataP = CA.data ? CA.data() : Promise.reject(new Error('no data'));
    dataP.then(function (d) {
      real.data = 1;
      prepare(d);
      waitIntro();
    }).catch(function () { real.data = 1; real.img = 1; g.intro = 1; finishIntro(); });

    function waitIntro() {
      if (reduced || !eng) { g.intro = 1; finishIntro(); renderStill(); return; }
      var t0 = performance.now();
      (function poll() {
        if (shown >= 1 || performance.now() - t0 > 6000) {
          var t1 = performance.now();
          (function grow() { g.intro = Math.min(1, .9 + (performance.now() - t1) / 900 * .1); if (g.intro < 1) requestAnimationFrame(grow); })();
          setTimeout(finishIntro, 250);
          return;
        }
        requestAnimationFrame(poll);
      })();
    }

    if (eng && !reduced) {
      eng.start();
      doc.addEventListener('visibilitychange', function () { if (doc.hidden) eng.stop(); else eng.start(); });
    } else if (!eng) {
      // no WebGL: still drive the words
      (function loop() { update(1 / 60, tSec + 1 / 60); requestAnimationFrame(loop); })();
    }

    // the frame reads the scroll position itself, first thing (reading it in a scroll handler after the
    // frame wrote styles forced a layout every scroll event)
    if (reduced && eng) window.addEventListener('scroll', function () { scrollY = window.scrollY; renderStill(); }, { passive: true });
    var rt = 0;
    window.addEventListener('resize', function () {
      clearTimeout(rt);
      rt = setTimeout(function () { measure(); if (eng) { eng.resize(); if (reduced) renderStill(); } }, 120);
    });
    window.addEventListener('load', function () { measure(); });

    // pointer
    if (!touch) {
      window.addEventListener('pointermove', function (e) {
        if (e.pointerType === 'touch') return;
        var c = [e.clientX, e.clientY];
        if (lastPtr) { var sp = Math.hypot(c[0] - lastPtr[0], c[1] - lastPtr[1]); rip = Math.min(1.4, rip + sp * .004); }
        lastPtr = c; ptrClient = c;
      }, { passive: true });
      doc.addEventListener('pointerleave', function () { ptrClient = null; });
    } else {
      canvas.parentNode && window.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('a,button,input,.glass')) return;
        if (!LA) return;
        ptrClient = [e.clientX, e.clientY];
        g.tapped = pick(LA, 1); ptrClient = null;
      });
      g.tapped = -1;
    }

    // views list buttons jump to their step
    vitems.forEach(function (li, i) {
      var b = li.querySelector('button'); if (!b) return;
      b.addEventListener('click', function () {
        var c = $('views'), top = c.getBoundingClientRect().top + window.scrollY, h = c.offsetHeight;
        var y = top + (i + .5) / 6 * MORPH[4] * h;
        if (CA.scrollTo) CA.scrollTo(y); else window.scrollTo(0, y);
      });
    });

    tiltPanels();
    wipes();
    setView(0);
  }

  function renderStill() {
    if (!eng || !D) return;
    if (!renderStill.q) renderStill.q = requestAnimationFrame(function () { renderStill.q = 0; eng.render(); });
  }

  // chrome headline sweep once when it comes into view
  var sweepIO = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('sweep'); sweepIO.unobserve(e.target); } });
  }, { threshold: .6 }) : null;
  function watchSweep(el) { if (reduced) return; if (sweepIO) sweepIO.observe(el); }

  // smooth number counters from the real data
  function fillCounts() {
    var vals = { files: D.stats.files, functions: D.stats.functions, loc: D.stats.loc, sections: D.sections.length, calls: D.stats.calls, edges: D.stats.edges };
    var els = $$('[data-count]');
    var fmt = CA.fmt || function (n) { return String(n); };
    if (reduced || !('IntersectionObserver' in window)) { els.forEach(function (el) { var v = vals[el.dataset.count]; if (v != null) el.textContent = fmt(v); }); return; }
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return; io.unobserve(e.target);
        var el = e.target, v = vals[el.dataset.count]; if (v == null) return;
        var t0 = performance.now(), dur = 1600;
        (function step() {
          var p = clamp((performance.now() - t0) / dur, 0, 1), q = 1 - Math.pow(1 - p, 4);
          el.textContent = fmt(Math.round(v * q));
          if (p < 1) requestAnimationFrame(step);
        })();
      });
    }, { threshold: .5 });
    els.forEach(function (el) { io.observe(el); });
  }

  function tiltPanels() {
    if (touch || reduced) return;
    $$('.tilt').forEach(function (el) {
      var glare = el.querySelector('.glare');
      el.addEventListener('pointermove', function (e) {
        var r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        el.classList.add('live');
        el.style.setProperty('--ry', ((x - .5) * 7).toFixed(2) + 'deg');
        el.style.setProperty('--rx', ((.5 - y) * 6).toFixed(2) + 'deg');
        if (glare) { el.style.setProperty('--gx', (x * 100).toFixed(1) + '%'); el.style.setProperty('--gy', (y * 100).toFixed(1) + '%'); }
      });
      el.addEventListener('pointerleave', function () { el.classList.remove('live'); el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
    });
  }
  // mask wipes: revealed by an IntersectionObserver (works inside sticky stages too)
  var wipeEls = [];
  function wipes() {
    wipeEls = $$('.wipe');
    if (reduced) { wipeEls.forEach(function (e) { e.classList.add('in'); }); wipeEls = []; }
    checkWipes();
  }
  // reveals: an observer, never a layout read in the frame
  function checkWipes() {
    if (!wipeEls.length) return;
    if (!('IntersectionObserver' in window)) { wipeEls.forEach(function (e) { e.classList.add('in'); }); wipeEls = []; return; }
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { rootMargin: '0px 0px -12% 0px' });
    wipeEls.forEach(function (e) { io.observe(e); }); wipeEls = [];
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})();
