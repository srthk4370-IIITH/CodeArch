/* Reduce motion, chosen in Settings: every script that asks the browser about it gets "reduce". Loaded first. */
(() => {
  let on = false;
  try { on = localStorage.getItem('ca-motion') === 'reduce'; } catch {}
  if (!on) return;
  document.documentElement.dataset.motion = 'reduce';
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => {
    const r = mm(q);
    if (!/prefers-reduced-motion:\s*reduce/.test(String(q))) return r;
    return new Proxy(r, { get: (t, k) => (k === 'matches' ? true : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  };
})();
