/* Docs: copy buttons, heading anchors, scroll spy, search filter with keyboard, mobile contents. */
(function () {
  'use strict';
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function slug(t) { return t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }

  function init() {
    var doc = $('#doc'), toc = $('#toc'), q = $('#q'), count = $('#q-count'), empty = $('#q-empty'), side = $('#side'), toggle = $('#side-toggle');

    // copy buttons on every code block
    $$('.code', doc).forEach(function (c) {
      if ($('.copy', c)) return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'copy'; b.textContent = 'Copy'; b.setAttribute('aria-label', 'Copy code');
      c.appendChild(b);
    });
    // comments in code are not copied: copy only the command text
    doc.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.code .copy'); if (!b) return;
      var code = $('code', b.parentNode), clone = code.cloneNode(true);
      $$('.c', clone).forEach(function (n) { n.remove(); });
      var text = clone.textContent.split('\n').map(function (l) { return l.replace(/\s+$/, ''); }).join('\n').replace(/\n+$/, '');
      b.setAttribute('data-copy', text);
    }, true);

    // anchors on headings
    $$('section > h2, section > h3', doc).forEach(function (h) {
      var id = h.tagName === 'H2' ? h.parentNode.id : (h.id || (h.id = slug(h.textContent)));
      var a = document.createElement('a'); a.className = 'anchor'; a.href = '#' + id; a.textContent = '#';
      a.setAttribute('aria-label', 'Link to ' + h.textContent);
      h.appendChild(a);
    });

    // search index: each section and each h3 block
    var links = $$('a', toc), items = links.map(function (a) {
      var id = a.getAttribute('href').slice(1), target = document.getElementById(id), text = '';
      if (!target) return { a: a, li: a.parentNode, text: '' };
      if (target.tagName === 'SECTION') text = target.textContent;
      else { var n = target; text = n.textContent; n = n.nextElementSibling; while (n && n.tagName !== 'H3' && n.tagName !== 'H2') { text += ' ' + n.textContent; n = n.nextElementSibling; } }
      return { a: a, li: a.parentNode, id: id, sub: a.parentNode.classList.contains('sub'), text: text.toLowerCase() };
    });
    var groups = $$('.group', toc), kb = -1;

    function clearMarks() { $$('mark', doc).forEach(function (m) { var p = m.parentNode; p.replaceChild(document.createTextNode(m.textContent), m); p.normalize(); }); }
    function mark(words) {
      if (!words.length) return;
      var re = new RegExp('(' + words.map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')', 'gi');
      var probe = new RegExp(re.source, 'i');
      var walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT, { acceptNode: function (n) { return n.parentNode.closest('.anchor, .copy, script, mark') || !probe.test(n.nodeValue) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; } });
      var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      nodes.slice(0, 400).forEach(function (n) {
        var frag = document.createDocumentFragment(), parts = n.nodeValue.split(re);
        parts.forEach(function (p, i) { if (!p) return; if (i % 2) { var m = document.createElement('mark'); m.textContent = p; frag.appendChild(m); } else frag.appendChild(document.createTextNode(p)); });
        n.parentNode.replaceChild(frag, n);
      });
    }
    function filter() {
      var v = q.value.trim().toLowerCase(), words = v.split(/\s+/).filter(Boolean);
      clearMarks(); kb = -1; links.forEach(function (a) { a.classList.remove('kb'); });
      if (!words.length) {
        items.forEach(function (it) { it.li.hidden = false; }); groups.forEach(function (g) { g.hidden = false; });
        count.textContent = ''; empty.hidden = true; return;
      }
      var hits = 0;
      items.forEach(function (it) { it.match = words.every(function (w) { return it.text.indexOf(w) >= 0; }); });
      // a parent stays visible when a child matches
      var parent = null;
      items.forEach(function (it) { if (!it.sub) parent = it; else if (it.match && parent) parent.childHit = true; });
      items.forEach(function (it) { var show = it.match || it.childHit; it.li.hidden = !show; if (it.match) hits++; it.childHit = false; });
      groups.forEach(function (g) { g.hidden = true; });
      count.textContent = hits ? hits + (hits === 1 ? ' place matches' : ' places match') + '. Enter opens the first.' : '';
      empty.hidden = hits > 0;
      mark(words);
    }
    var t = 0;
    q.addEventListener('input', function () { clearTimeout(t); t = setTimeout(filter, 90); });
    function visible() { return links.filter(function (a) { return !a.parentNode.hidden; }); }
    q.addEventListener('keydown', function (e) {
      var vis = visible();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!vis.length) return;
        kb = e.key === 'ArrowDown' ? Math.min(vis.length - 1, kb + 1) : Math.max(0, kb - 1);
        links.forEach(function (a) { a.classList.remove('kb'); }); vis[kb].classList.add('kb'); vis[kb].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        var pick = kb >= 0 ? vis[kb] : null;
        if (!pick && q.value) {
          // the most specific place: a matching sub heading before its whole section
          var mi = items.findIndex(function (it) { return it.match; });
          if (mi >= 0) {
            pick = items[mi].a;
            for (var j = mi + 1; j < items.length && items[j].sub && !items[mi].sub; j++) if (items[j].match) { pick = items[j].a; break; }
          }
        }
        if (pick) { go(pick.getAttribute('href').slice(1)); }
      } else if (e.key === 'Escape') { q.value = ''; filter(); q.blur(); }
    });
    function go(id) {
      var el = document.getElementById(id); if (!el) return;
      history.pushState(null, '', '#' + id);
      el.scrollIntoView({ behavior: window.CA && window.CA.reduced() ? 'auto' : 'smooth', block: 'start' });
      var h = el.tagName === 'SECTION' ? $('h2', el) : el; if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
      closeSide();
    }
    document.addEventListener('keydown', function (e) {
      var tag = (document.activeElement && document.activeElement.tagName) || '';
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(tag) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openSide(); q.focus(); q.select(); }
      if (e.key === 'Escape' && side.classList.contains('open')) closeSide();
    });

    // scroll spy
    var targets = items.map(function (it) { return document.getElementById(it.id); }).filter(Boolean), byId = {};
    items.forEach(function (it) { byId[it.id] = it.a; });
    function spy() {
      var y = 120, cur = null, curSub = null;
      targets.forEach(function (el) {
        var top = el.getBoundingClientRect().top;
        if (top <= y) { if (el.tagName === 'SECTION') { cur = el.id; curSub = null; } else curSub = el.id; }
      });
      links.forEach(function (a) { a.classList.remove('on'); a.removeAttribute('aria-current'); });
      [cur, curSub].forEach(function (id) { if (id && byId[id]) { byId[id].classList.add('on'); } });
      var active = byId[curSub || cur]; if (active) active.setAttribute('aria-current', 'location');
    }
    var sp = 0;
    window.addEventListener('scroll', function () { if (!sp) sp = requestAnimationFrame(function () { sp = 0; spy(); }); }, { passive: true });
    spy();


    // mobile contents
    function openSide() { if (window.innerWidth > 960) return; side.classList.add('open'); toggle.setAttribute('aria-expanded', 'true'); }
    function closeSide() { side.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); }
    toggle.addEventListener('click', function () { if (side.classList.contains('open')) closeSide(); else { openSide(); q.focus(); } });
    toc.addEventListener('click', function (e) { var a = e.target.closest('a'); if (!a) return; closeSide(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
