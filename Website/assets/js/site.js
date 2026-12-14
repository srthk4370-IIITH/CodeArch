/* CodeArch site: shared behaviour. Map data with honest progress, copy buttons, tabs, reveals,
   a magnetic cursor and smooth wheel scrolling on the home page. No dependencies. */
(function () {
  'use strict';
  var CA = (window.CA = window.CA || {});
  var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  CA.reduced = function () { return !!mq.matches; };
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  // ---- the map data, fetched once, with honest progress ----
  var dataP = null, progressFns = [];
  CA.onProgress = function (fn) { progressFns.push(fn); };
  CA.data = function () {
    if (dataP) return dataP;
    var emit = function (p) { progressFns.forEach(function (f) { try { f(p); } catch (e) { /* ignore */ } }); };
    dataP = fetch('data/codearch-map.json', { credentials: 'same-origin' }).then(function (res) {
      if (!res.ok) throw new Error('map data ' + res.status);
      var total = Number(res.headers.get('content-length')) || 0;
      var enc = res.headers.get('content-encoding');
      // compressed transfer: count bytes as they arrive against the size we ship
      if (!total || enc) total = 75188;
      if (!res.body || !res.body.getReader) return res.json().then(function (j) { emit(1); return j; });
      var reader = res.body.getReader(), chunks = [], got = 0;
      return (function pump() {
        return reader.read().then(function (r) {
          if (r.done) {
            emit(1);
            var buf = new Uint8Array(got), o = 0;
            chunks.forEach(function (c) { buf.set(c, o); o += c.length; });
            return JSON.parse(new TextDecoder().decode(buf));
          }
          chunks.push(r.value); got += r.value.length;
          emit(Math.min(0.99, got / total));
          return pump();
        });
      })();
    });
    return dataP;
  };
  CA.fmt = function (n) { return Number(n).toLocaleString('en-US'); };

  function ready(fn) { if (document.readyState !== 'loading') fn(); else document.addEventListener('DOMContentLoaded', fn); }

  // ---- smooth wheel scrolling (home only). Keyboard, scrollbar and touch stay native. ----
  function smoothScroll() {
    var root = document.documentElement;
    var target = window.scrollY, cur = target, running = false, last = 0;
    function max() { return root.scrollHeight - window.innerHeight; }
    function run() { if (!running) { running = true; last = performance.now(); requestAnimationFrame(step); } }
    function step(now) {
      var dt = Math.min(0.05, (now - last) / 1000); last = now;
      cur += (target - cur) * (1 - Math.exp(-dt * 7.5));
      if (Math.abs(target - cur) < 0.4) { cur = target; running = false; }
      window.scrollTo(0, cur);
      if (running) requestAnimationFrame(step);
    }
    CA.scrollTo = function (y) {
      if (CA.reduced()) { window.scrollTo(0, y); return; }
      if (!running) cur = window.scrollY;
      target = clamp(y, 0, max()); run();
    };
    // The wheel itself stays native: the page reacts the same frame the browser scrolls. Only jumps (rail,
    // anchors) are eased, with the browser's own smooth scroll.
    CA.scrollTo = function (y) { window.scrollTo({ top: clamp(y, 0, max()), behavior: CA.reduced() ? 'auto' : 'smooth' }); };
    return;
    window.addEventListener('wheel', function (e) {
      if (e.ctrlKey || e.defaultPrevented) return;
      for (var el = e.target; el && el !== document.body && el.nodeType === 1; el = el.parentElement) {
        if (el.scrollHeight > el.clientHeight + 1) { var oy = getComputedStyle(el).overflowY; if (oy === 'auto' || oy === 'scroll') return; }
      }
      e.preventDefault();
      var dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
      if (!running) cur = target = window.scrollY;
      target = clamp(target + dy, 0, max());
      run();
    }, { passive: false });
    window.addEventListener('scroll', function () { if (!running) target = cur = window.scrollY; }, { passive: true });
  }

  // ---- custom cursor: a ring that snaps to buttons and grows over links ----
  function cursor() {
    if (!window.matchMedia || !matchMedia('(pointer: fine)').matches || CA.reduced()) return;
    var root = document.documentElement;
    var ring = document.createElement('div'), dot = document.createElement('div');
    ring.className = 'cur is-hidden'; dot.className = 'cur-dot is-hidden';
    ring.setAttribute('aria-hidden', 'true'); dot.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ring); document.body.appendChild(dot);
    root.classList.add('has-cursor');
    var x = -200, y = -200, rx = x, ry = y, snap = null, mode = '', extra = null, mag = null;
    function setMode(m) { if (m === mode) return; ring.classList.remove('is-' + mode); mode = m; if (m) ring.classList.add('is-' + m); }
    window.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      x = e.clientX; y = e.clientY;
      ring.classList.remove('is-hidden'); dot.classList.remove('is-hidden');
      dot.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) translate(-50%,-50%)';
      var t = e.target && e.target.closest ? e.target : null;
      var m = t && t.closest('.btn, .pill, [role="tab"], .rail a, .vlist button, .copy');
      var link = t && !m && t.closest('a');
      var text = t && t.closest('input, textarea, [contenteditable]');
      if (m !== snap) {
        if (mag) { mag.style.setProperty('--mx', '0px'); mag.style.setProperty('--my', '0px'); mag = null; }
        snap = m;
      }
      if (snap && (snap.classList.contains('btn') || snap.classList.contains('pill'))) {
        var r = snap.getBoundingClientRect(), dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
        snap.style.setProperty('--mx', (dx * 0.22).toFixed(1) + 'px'); snap.style.setProperty('--my', (dy * 0.3).toFixed(1) + 'px'); mag = snap;
      }
      setMode(text ? 'text' : snap ? 'btn' : link ? 'link' : extra || '');
    }, { passive: true });
    document.addEventListener('pointerleave', function () { ring.classList.add('is-hidden'); dot.classList.add('is-hidden'); });
    window.addEventListener('pointerdown', function () { ring.classList.add('is-down'); });
    window.addEventListener('pointerup', function () { ring.classList.remove('is-down'); });
    CA.cursor = function (m) { extra = m; if (!snap && mode !== 'text' && mode !== 'link') setMode(m || ''); };
    var w = 34, h = 34;
    (function loop() {
      var tx = x, ty = y, tw = 34, th = 34, br = '999px';
      if (snap && mode === 'btn') {
        var r = snap.getBoundingClientRect();
        tx = r.left + r.width / 2 + (x - (r.left + r.width / 2)) * 0.12; ty = r.top + r.height / 2 + (y - (r.top + r.height / 2)) * 0.12;
        tw = r.width + 10; th = r.height + 10;
        var cs = getComputedStyle(snap).borderTopLeftRadius; br = (parseFloat(cs) + 5) + 'px';
      } else if (mode === 'link') { tw = th = 54; }
      else if (mode === 'pick') { tw = th = 46; }
      var k = snap ? 0.28 : 0.2;
      rx += (tx - rx) * k; ry += (ty - ry) * k; w += (tw - w) * 0.25; h += (th - h) * 0.25;
      var ws = w.toFixed(0) + 'px', hs = h.toFixed(0) + 'px'; // whole pixels, and only when changed: a size write is a layout
      if (ring._w !== ws || ring._h !== hs || ring._b !== br) { ring._w = ws; ring._h = hs; ring._b = br; ring.style.width = ws; ring.style.height = hs; ring.style.borderRadius = br; }
      ring.style.transform = 'translate3d(' + rx.toFixed(1) + 'px,' + ry.toFixed(1) + 'px,0) translate(-50%,-50%)';
      requestAnimationFrame(loop);
    })();
  }

  ready(function () {
    var isHome = document.body.classList.contains('home');
    if (isHome) smoothScroll();
    cursor();

    // anchors: smooth on home, focus the target for keyboard and screen readers
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href^="#"]');
      if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
      var id = a.getAttribute('href').slice(1), el = id ? document.getElementById(id) : null;
      if (!el || !isHome || !CA.scrollTo) return;
      e.preventDefault();
      history.pushState(null, '', '#' + id);
      CA.scrollTo(el.getBoundingClientRect().top + window.scrollY);
      var h = el.querySelector('h1, h2'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    });

    // reveal on scroll
    var rv = document.querySelectorAll('.reveal');
    if (CA.reduced() || !('IntersectionObserver' in window)) rv.forEach(function (e) { e.classList.add('in'); });
    else {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
      rv.forEach(function (e) { io.observe(e); });
    }

    // copy buttons (explicit data-copy, or the text of the code next to it)
    document.addEventListener('click', function (ev) {
      var b = ev.target.closest && ev.target.closest('.copy');
      if (!b) return;
      var text = b.getAttribute('data-copy');
      if (text == null) { var pre = b.closest('.code'); var c = pre && pre.querySelector('code'); text = c ? c.innerText.replace(/\n$/, '') : ''; }
      var isPill = b.classList.contains('pill');
      var done = function () {
        var live = document.getElementById('copy-live'); if (live) live.textContent = 'Copied to clipboard';
        if (isPill) { b.classList.add('ok'); setTimeout(function () { b.classList.remove('ok'); }, 1500); return; }
        var old = b.textContent; b.classList.add('ok'); b.textContent = 'Copied';
        setTimeout(function () { b.classList.remove('ok'); b.textContent = old === 'Copied' ? 'Copy' : old; }, 1400);
      };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { fallback(text); done(); });
      else { fallback(text); done(); }
    });
    function fallback(t) {
      var ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', '');
      ta.className = 'sr-only'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
    }
    if (!document.getElementById('copy-live')) {
      var live = document.createElement('div'); live.id = 'copy-live'; live.className = 'sr-only'; live.setAttribute('aria-live', 'polite'); document.body.appendChild(live);
    }

    // tabs (roving tabindex, arrow keys)
    document.querySelectorAll('[data-tabs]').forEach(function (root) {
      var tabs = Array.prototype.slice.call(root.querySelectorAll('[role="tab"]'));
      var pick = function (t, focus) {
        tabs.forEach(function (x) {
          var on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1;
          var p = document.getElementById(x.getAttribute('aria-controls')); if (p) p.hidden = !on;
        });
        if (focus) t.focus();
      };
      tabs.forEach(function (t, i) {
        t.addEventListener('click', function () { pick(t); });
        t.addEventListener('keydown', function (e) {
          var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
          if (j == null) return; e.preventDefault(); pick(tabs[(j + tabs.length) % tabs.length], true);
        });
      });
    });
  });
})();
