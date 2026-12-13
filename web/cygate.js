// Cytoscape runs two frame loops for as long as a graph exists, even while the map is hidden behind
// another page, the ring or the river. The server routes those frames here (window.cyRaf): while no
// graph container is on screen they wait, and resume the moment one shows again.
(() => {
  const raf = window.requestAnimationFrame.bind(window);
  let parked = [], checked = 0, seen = true, timer = 0;
  const onScreen = () => {
    const now = performance.now();
    if (now - checked > 300) {
      checked = now;
      seen = !document.hidden && ['cy', 'flowCy'].some((id) => { const el = document.getElementById(id); return !!el && el.clientWidth > 0 && el.getClientRects().length > 0; });
    }
    return seen;
  };
  const wake = () => {
    if (!onScreen()) return;
    clearInterval(timer); timer = 0;
    const q = parked; parked = [];
    for (const f of q) raf(f);
  };
  // On screen but nobody touching it: about 10 frames a second is plenty for changes made in code.
  let touched = performance.now();
  const poke = () => { touched = performance.now(); };
  for (const t of ['pointermove', 'pointerdown', 'wheel', 'keydown']) addEventListener(t, poke, { capture: true, passive: true });
  window.cyRaf = (fn) => {
    if (onScreen()) { if (performance.now() - touched < 2500) return raf(fn); setTimeout(() => raf(fn), 100); return 0; }
    parked.push(fn);
    if (!timer) timer = setInterval(wake, 250);
    return 0;
  };
  document.addEventListener('visibilitychange', () => { checked = 0; if (parked.length) wake(); });
})();
