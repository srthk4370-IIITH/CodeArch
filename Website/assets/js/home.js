/* Landing page: the tour stage, the live ring map of CodeArch, the pipeline. Needs site.js. */
(function () {
  'use strict';
  var CA = window.CA;
  var reduced = CA.reduced();
  var SVGNS = 'http://www.w3.org/2000/svg';
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function el(tag, attrs, parent) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function ready(fn) { if (document.readyState !== 'loading') fn(); else document.addEventListener('DOMContentLoaded', fn); }

  ready(function () { tour(); ring(); pipeline(); engine(); });

  // ================= tour: sticky stage with wipes and a tilt =================
  function tour() {
    var steps = $$('.step'), shots = $('#stage-shots'), label = $('#stage-label'), dots = $('#stage-dots'), stage = $('#stage');
    if (!steps.length || !shots) return;
    var imgs = {}, cur = null;
    steps.forEach(function (s, i) {
      var name = s.getAttribute('data-shot');
      var img = document.createElement('img');
      img.alt = ''; img.decoding = 'async'; img.width = 1600; img.height = 900;
      img.setAttribute('data-src', 'assets/img/' + name + '.webp');
      shots.appendChild(img); imgs[name] = img;
      var li = document.createElement('li'); li.setAttribute('data-shot', name); dots.appendChild(li);
      if (i === 0) { img.src = img.getAttribute('data-src'); }
    });
    // load the rest when the tour comes near
    var near = new IntersectionObserver(function (es) {
      if (!es[0].isIntersecting) return;
      Object.keys(imgs).forEach(function (k) { var im = imgs[k]; if (!im.src) im.src = im.getAttribute('data-src'); });
      near.disconnect();
    }, { rootMargin: '600px 0px' });
    near.observe($('#tour'));

    function show(name) {
      if (name === cur) return;
      var prev = cur && imgs[cur];
      Object.keys(imgs).forEach(function (k) { imgs[k].classList.remove('was'); });
      if (prev) { prev.classList.remove('on'); prev.classList.add('was'); }
      var im = imgs[name]; if (!im.src) im.src = im.getAttribute('data-src');
      im.classList.add('on'); cur = name;
      label.textContent = name;
      $$('li', dots).forEach(function (d) { d.classList.toggle('on', d.getAttribute('data-shot') === name); });
      steps.forEach(function (s) { s.classList.toggle('on', s.getAttribute('data-shot') === name); });
    }
    show(steps[0].getAttribute('data-shot'));
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) show(e.target.getAttribute('data-shot')); });
    }, { rootMargin: '-45% 0px -45% 0px' });
    steps.forEach(function (s) { io.observe(s); });

    // tilt: base perspective plus a little pointer parallax, cards at different depths
    var cards = [$('.stage-card.back2'), $('.stage-card.back1'), $('.stage-card.front')], glare = $('#stage-glare');
    var tx = 0, ty = 0, cx = 0, cy = 0, raf = 0, live = false;
    function apply() {
      raf = 0;
      cx += (tx - cx) * 0.12; cy += (ty - cy) * 0.12;
      var rx = 5 - cy * 5, ry = -7 + cx * 8;
      var depth = [[-90, -34, 0.9], [-45, -17, 0.95], [0, 0, 1]];
      cards.forEach(function (c, i) {
        var d = depth[i];
        c.style.transform = 'rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg) translate3d(' + (cx * (3 - i) * 4).toFixed(1) + 'px,' + d[1] + 'px,' + d[0] + 'px) scale(' + d[2] + ')';
      });
      glare.style.setProperty('--gx', (50 + cx * 40).toFixed(1) + '%');
      glare.style.setProperty('--gy', (20 + cy * 40).toFixed(1) + '%');
      if (live && (Math.abs(tx - cx) > 0.002 || Math.abs(ty - cy) > 0.002)) raf = requestAnimationFrame(apply);
    }
    apply();
    if (!reduced) {
      var host = $('.tour');
      host.addEventListener('pointermove', function (e) {
        var r = stage.getBoundingClientRect();
        tx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2)));
        ty = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2)));
        if (live && !raf) raf = requestAnimationFrame(apply);
      }, { passive: true });
      CA.liveWhen(stage, function (on) { live = on; if (!on && raf) { cancelAnimationFrame(raf); raf = 0; } });
    }
  }

  // ================= live ring map =================
  function ring() {
    var svg = $('#ring'); if (!svg) return;
    var info = $('#ring-info'), find = $('#ring-find'), list = $('#ring-files'), legend = $('#ring-legend'), loading = $('#ring-loading'), def = $('#ring-default');
    CA.data().then(function (D) {
      loading.remove();
      var F = D.files, S = D.sections, E = D.edges, n = F.length;
      var col = S.map(function (s, i) { return CA.colorOf(s.name, i); });
      var R = 300, GAP = 2.2;
      // angles, with a gap between sections
      var bySec = S.map(function () { return []; });
      F.forEach(function (f, i) { bySec[f.s].push(i); });
      var used = bySec.filter(function (l) { return l.length; }).length, slots = n + used * GAP, step = Math.PI * 2 / slots;
      var ang = [], secRange = [], a = -Math.PI / 2 + step * GAP / 2;
      bySec.forEach(function (l, s) {
        if (!l.length) return;
        var start = a;
        l.forEach(function (fi) { ang[fi] = a + step / 2; a += step; });
        secRange[s] = [start, a]; a += step * GAP;
      });
      var pos = function (t, r) { return [Math.cos(t) * r, Math.sin(t) * r]; };
      var secMid = function (s) { return (secRange[s][0] + secRange[s][1]) / 2; };
      var gEdges = el('g', {}, svg), gArcs = el('g', {}, svg), gDots = el('g', {}, svg), gLabels = el('g', {}, svg), gPulse = el('g', {}, svg);

      // section arcs and names
      S.forEach(function (sec, s) {
        if (!secRange[s]) return;
        var r0 = secRange[s][0] + step * 0.2, r1 = secRange[s][1] - step * 0.2, ra = R - 16;
        var p0 = pos(r0, ra), p1 = pos(r1, ra), large = r1 - r0 > Math.PI ? 1 : 0;
        el('path', { d: 'M' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + 'A' + ra + ' ' + ra + ' 0 ' + large + ' 1 ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1), class: 'arc', stroke: col[s], 'stroke-opacity': 0.85 }, gArcs);
        var m = secMid(s), lp = pos(m, R - 62);
        var t = el('text', { x: lp[0].toFixed(1), y: lp[1].toFixed(1), class: 'arc-l', 'text-anchor': 'middle', 'dominant-baseline': 'middle' }, gArcs);
        t.textContent = sec.name;
      });

      // links, bundled through section anchors
      var paths = E.map(function (e) {
        var A = e[0], B = e[1], fa = F[A], fb = F[B], pa = pos(ang[A], R - 26), pb = pos(ang[B], R - 26), c1, c2;
        if (fa.s === fb.s) { c1 = pos(ang[A], R * 0.62); c2 = pos(ang[B], R * 0.62); }
        else {
          var ma = secMid(fa.s), mb = secMid(fb.s);
          c1 = pos(ang[A] * 0.35 + ma * 0.65, R * 0.34); c2 = pos(ang[B] * 0.35 + mb * 0.65, R * 0.34);
        }
        var d = 'M' + pa.map(f1).join(' ') + 'C' + c1.map(f1).join(' ') + ' ' + c2.map(f1).join(' ') + ' ' + pb.map(f1).join(' ');
        return el('path', { d: d, class: 'lk' + (e[2] ? ' cyc' : ''), stroke: col[fa.s] }, gEdges);
      });
      function f1(v) { return v.toFixed(1); }

      // dots and labels
      var maxFi = Math.max.apply(null, F.map(function (f) { return f.fi; })) || 1;
      var labels = F.map(function (f, i) {
        var t = ang[i], p = pos(t, R - 26);
        el('circle', { cx: f1(p[0]), cy: f1(p[1]), r: (2 + Math.sqrt(f.fi / maxFi) * 4.5).toFixed(2), fill: col[f.s], class: 'dot', 'fill-opacity': 0.9 }, gDots);
        var deg = t * 180 / Math.PI, flip = Math.cos(t) < 0, lp = pos(t, R - 8);
        var tx = el('text', {
          x: f1(lp[0]), y: f1(lp[1]), class: 'fl' + (f.fi >= 4 ? ' big' : ''),
          transform: 'rotate(' + (flip ? deg + 180 : deg).toFixed(2) + ' ' + f1(lp[0]) + ' ' + f1(lp[1]) + ')',
          'text-anchor': flip ? 'end' : 'start', 'dominant-baseline': 'middle'
        }, gLabels);
        tx.textContent = base(f.p);
        return tx;
      });
      function base(p) { return p.split('/').pop(); }

      // links per file
      var outs = F.map(function () { return []; }), ins = F.map(function () { return []; });
      E.forEach(function (e, k) { outs[e[0]].push(k); ins[e[1]].push(k); });

      // legend + find list + default text
      S.forEach(function (sec, s) {
        if (!bySec[s].length) return;
        var li = document.createElement('li'), i = document.createElement('i');
        i.style.background = col[s]; li.appendChild(i);
        li.appendChild(document.createTextNode(sec.name + ' ' + bySec[s].length)); legend.appendChild(li);
      });
      F.forEach(function (f) { var o = document.createElement('option'); o.value = f.p; list.appendChild(o); });
      var top = F.map(function (f, i) { return i; }).sort(function (x, y) { return F[y].fi - F[x].fi; })[0];
      def.textContent = CA.fmt(n) + ' files in ' + used + ' sections, ' + CA.fmt(E.length) + ' links between them. The most used file is ' + base(F[top].p) + ': ' + F[top].fi + ' files rely on it.';
      var defaultInfo = info.innerHTML;

      // ---- interaction ----
      var hot = -1, pinned = -1, pulses = [], praf = 0, liveOn = false;
      function setHot(i) {
        if (i === hot) return;
        if (hot >= 0) clear();
        hot = i;
        if (i < 0) { info.innerHTML = defaultInfo; return; }
        svg.classList.add('focus');
        labels[i].classList.add('hot');
        outs[i].forEach(function (k) { paths[k].classList.add('out'); labels[E[k][1]].classList.add('o'); paths[k].parentNode.appendChild(paths[k]); });
        ins[i].forEach(function (k) { paths[k].classList.add('in'); labels[E[k][0]].classList.add('i'); paths[k].parentNode.appendChild(paths[k]); });
        describe(i);
        startPulses(i);
      }
      function clear() {
        svg.classList.remove('focus');
        $$('.lk.out, .lk.in', svg).forEach(function (p) { p.classList.remove('out', 'in'); });
        $$('.fl.hot, .fl.o, .fl.i', svg).forEach(function (t) { t.classList.remove('hot', 'o', 'i'); });
        stopPulses();
      }
      function describe(i) {
        var f = F[i];
        info.textContent = '';
        var k = document.createElement('p'); k.className = 'info-k mono'; k.textContent = S[f.s].name + (f.r ? ' / ' + f.r : '') + (f.e ? ' / entry point' : '');
        var h = document.createElement('h3'); h.className = 'info-t'; h.textContent = f.p;
        var d = document.createElement('p'); d.className = 'info-d'; d.textContent = f.d || 'No summary for this file.';
        var ul = document.createElement('ul'); ul.className = 'info-meta';
        [['', CA.fmt(f.loc), ' lines'], ['', f.fn, ' functions'], ['o', outs[i].length, ' uses'], ['i', ins[i].length, ' used by'], ['', f.t, f.t === 1 ? ' test' : ' tests']].forEach(function (m) {
          var li = document.createElement('li'); if (m[0]) li.className = m[0];
          var b = document.createElement('b'); b.textContent = m[1]; li.appendChild(b); li.appendChild(document.createTextNode(m[2])); ul.appendChild(li);
        });
        info.appendChild(k); info.appendChild(h); info.appendChild(d); info.appendChild(ul);
      }
      function startPulses(i) {
        if (reduced) return;
        pulses = outs[i].concat(ins[i]).slice(0, 24).map(function (k, j) {
          var p = paths[k], len = p.getTotalLength();
          var c = el('circle', { r: 2.6, class: 'pulse' }, gPulse);
          return { p: p, len: len, c: c, off: j * 0.13 };
        });
        if (!praf && liveOn) praf = requestAnimationFrame(tick);
      }
      function stopPulses() { pulses.forEach(function (q) { q.c.remove(); }); pulses = []; if (praf) { cancelAnimationFrame(praf); praf = 0; } }
      function tick(t) {
        praf = 0;
        pulses.forEach(function (q) {
          var u = ((t / 1600) + q.off) % 1, pt = q.p.getPointAtLength(u * q.len);
          q.c.setAttribute('cx', pt.x.toFixed(1)); q.c.setAttribute('cy', pt.y.toFixed(1));
          q.c.setAttribute('fill-opacity', Math.sin(u * Math.PI).toFixed(2));
        });
        if (pulses.length && liveOn) praf = requestAnimationFrame(tick);
      }
      CA.liveWhen(svg, function (on) { liveOn = on; if (on && pulses.length && !praf) praf = requestAnimationFrame(tick); if (!on && praf) { cancelAnimationFrame(praf); praf = 0; } });

      function fromEvent(e) {
        var r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 1000 - 500, y = (e.clientY - r.top) / r.height * 1000 - 500;
        var d = Math.hypot(x, y); if (d < R * 0.55 || d > 500) return -1;
        var t = Math.atan2(y, x), best = -1, bd = 9;
        for (var i = 0; i < n; i++) { var dd = Math.abs(Math.atan2(Math.sin(t - ang[i]), Math.cos(t - ang[i]))); if (dd < bd) { bd = dd; best = i; } }
        return bd < step * 1.5 ? best : -1;
      }
      svg.addEventListener('pointermove', function (e) { if (pinned < 0) setHot(fromEvent(e)); });
      svg.addEventListener('pointerleave', function () { if (pinned < 0) setHot(-1); });
      svg.addEventListener('click', function (e) { var i = fromEvent(e); pinned = i; setHot(i); });
      svg.addEventListener('keydown', function (e) {
        var cur = pinned >= 0 ? pinned : hot, nx = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nx = cur < 0 ? 0 : (cur + 1) % n;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nx = cur < 0 ? n - 1 : (cur - 1 + n) % n;
        else if (e.key === 'Escape') { pinned = -1; setHot(-1); return; }
        else return;
        e.preventDefault(); pinned = nx; setHot(nx);
      });
      svg.addEventListener('blur', function () { if (pinned >= 0 && document.activeElement !== find) { /* keep it pinned for reading */ } });
      function pickByText() {
        var v = find.value.trim().toLowerCase(); if (!v) { pinned = -1; setHot(-1); return; }
        var i = F.findIndex(function (f) { return f.p.toLowerCase() === v; });
        if (i < 0) i = F.findIndex(function (f) { return base(f.p).toLowerCase() === v; });
        if (i < 0) i = F.findIndex(function (f) { return f.p.toLowerCase().indexOf(v) >= 0; });
        if (i >= 0) { pinned = i; setHot(i); }
      }
      find.addEventListener('input', pickByText);
      find.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); pickByText(); } if (e.key === 'Escape') { find.value = ''; pickByText(); } });
    }).catch(function () { loading.textContent = 'The map could not load.'; });
  }

  // ================= pipeline =================
  function pipeline() {
    var pipe = $('#pipe'); if (!pipe) return;
    var boxes = $$('.stage-box', pipe), started = false;
    CA.data().then(function (d) {
      var vals = { files: d.files.length, calls: d.calls.length, functions: d.fns.length };
      $$('[data-count]', pipe).forEach(function (b) { b.setAttribute('data-to', vals[b.getAttribute('data-count')]); b.textContent = CA.fmt(vals[b.getAttribute('data-count')]); });
    }).catch(function () {});
    function count(b) {
      var to = Number(b.getAttribute('data-to')); if (!to || reduced) return;
      var t0 = performance.now();
      (function f(t) { var u = Math.min(1, (t - t0) / 1100), e = 1 - Math.pow(1 - u, 3); b.textContent = CA.fmt(Math.round(to * e)); if (u < 1) requestAnimationFrame(f); })(t0);
    }
    function start() {
      if (started) return; started = true; pipe.classList.add('in');
      boxes.forEach(function (b, i) { setTimeout(function () { b.classList.add('on'); var c = $('[data-to]', b); if (c) count(c); }, reduced ? 0 : 250 + i * 520); });
      if (!reduced) packets();
    }
    if (reduced || !('IntersectionObserver' in window)) { start(); return; }
    var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { start(); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(pipe);

    function packets() {
      var dots = [0, 1, 2].map(function () { var p = document.createElement('span'); p.className = 'pipe-packet'; p.setAttribute('aria-hidden', 'true'); pipe.appendChild(p); return p; });
      var raf = 0, live = false;
      function tick(t) {
        raf = 0;
        var w = pipe.clientWidth;
        dots.forEach(function (p, i) {
          var u = ((t / 4200) + i / 3) % 1, x = u * 0.75 * w;
          p.style.transform = 'translateX(' + x.toFixed(1) + 'px)';
          p.style.opacity = (Math.sin(u * Math.PI) * 0.9).toFixed(2);
        });
        if (live) raf = requestAnimationFrame(tick);
      }
      CA.liveWhen(pipe, function (on) { live = on && window.innerWidth > 860; if (live && !raf) raf = requestAnimationFrame(tick); if (!live && raf) { cancelAnimationFrame(raf); raf = 0; } });
    }
  }

  // ================= engine card =================
  function engine() {
    var c = $('#eng-card'); if (!c) return;
    if (reduced || !('IntersectionObserver' in window)) { c.classList.add('in'); return; }
    var io = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { c.classList.add('in'); io.disconnect(); } }, { threshold: 0.4 });
    io.observe(c);
  }
})();
