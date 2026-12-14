/* CodeArch site: shared behaviour (nav, reveals, copy buttons, tabs, the map data). No dependencies. */
(function () {
  'use strict';
  var CA = (window.CA = window.CA || {});
  var mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  CA.reduced = function () { return !!mq.matches; };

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
      if (!res.body || !res.body.getReader || !total || enc) {
        // Size unknown (compressed transfer): report as bytes arrive against the size we shipped.
        total = total && !enc ? total : 75000;
      }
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

  // ---- section colours (shared by the hero and the ring). No purple. ----
  CA.colors = { server: '#4fb3ff', web: '#ffb547', analyze: '#e9e7e1', local: '#7ee8a2', pack: '#9ccfff', git: '#ff9f7a', lab: '#8b919b' };
  CA.colorOf = function (name, i) {
    var fall = ['#4fb3ff', '#ffb547', '#e9e7e1', '#7ee8a2', '#9ccfff', '#ffd08a', '#8b919b'];
    return CA.colors[name] || fall[i % fall.length];
  };
  CA.fmt = function (n) { return Number(n).toLocaleString('en-US'); };

  // ---- run fn when an element is on screen and the tab is visible ----
  CA.liveWhen = function (el, onChange) {
    var onScreen = false, visible = !document.hidden;
    var fire = function () { onChange(onScreen && visible); };
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (es) { onScreen = es[0].isIntersecting; fire(); }, { rootMargin: '80px' }).observe(el);
    } else { onScreen = true; }
    document.addEventListener('visibilitychange', function () { visible = !document.hidden; fire(); });
    fire();
  };

  function ready(fn) { if (document.readyState !== 'loading') fn(); else document.addEventListener('DOMContentLoaded', fn); }

  ready(function () {
    // nav background after a little scroll
    var nav = document.getElementById('nav');
    if (nav) {
      var onScroll = function () { nav.classList.toggle('scrolled', window.scrollY > 24); };
      window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
    }

    // reveal on scroll
    var rv = document.querySelectorAll('.reveal, .wipe');
    if (CA.reduced() || !('IntersectionObserver' in window)) rv.forEach(function (e) { e.classList.add('in'); });
    else {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
      rv.forEach(function (e) { io.observe(e); });
    }

    // grid backgrounds: stop animating when not seen
    document.querySelectorAll('.gridbg').forEach(function (g) {
      CA.liveWhen(g.parentElement, function (on) { g.parentElement.classList.toggle('paused', !on); });
    });

    // copy buttons (explicit data-copy, or the text of the code next to it)
    document.addEventListener('click', function (ev) {
      var b = ev.target.closest && ev.target.closest('.copy');
      if (!b) return;
      var text = b.getAttribute('data-copy');
      if (text == null) { var pre = b.closest('.code'); var c = pre && pre.querySelector('code'); text = c ? c.innerText.replace(/\n$/, '') : ''; }
      var done = function () {
        var old = b.textContent; b.classList.add('ok'); b.textContent = 'Copied';
        var live = document.getElementById('copy-live'); if (live) live.textContent = 'Copied to clipboard';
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
