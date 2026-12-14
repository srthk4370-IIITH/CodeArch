/* 404: a small chrome drop that lets one droplet go and takes it back. Same engine as the home page. */
(function () {
  'use strict';
  var CA = window.CA || {};
  function start() {
    var c = document.getElementById('nf-drop');
    if (!c || !CA.createChrome) return;
    var reduced = CA.reduced ? CA.reduced() : false;
    var A = new Float32Array(6 * 4), B = new Float32Array(6 * 4);
    function set(i, x, y, r, w) { A[i * 4] = x; A[i * 4 + 1] = y; A[i * 4 + 2] = x; A[i * 4 + 3] = y; B[i * 4] = r; B[i * 4 + 2] = w; }
    var eng = CA.createChrome(c, {
      bg: [5 / 255, 5 / 255, 6 / 255], dprCap: 2,
      onFrame: function (dt, t) {
        set(0, 0, .05 + .01 * Math.sin(t * .9), .46 * (1 + .015 * Math.sin(t * 1.3)), 1);
        for (var i = 1; i < 5; i++) {
          var a = t * .35 + i * 1.57;
          set(i, Math.cos(a) * .2, .05 + Math.sin(a) * .2, .22, .7);
        }
        // the lost droplet: falls away, then is pulled back
        var p = (t * .22) % 1, fall = Math.sin(p * Math.PI);
        set(5, .1 * fall, -.42 - .4 * fall, .1, 1);
        eng.uniforms.codeC = [0, .05]; eng.uniforms.codeS = .46; eng.uniforms.codeAmt = 1;
        eng.uniforms.envRot = .3 + t * .05;
        eng.setParticles(A, B, 6);
      }
    });
    if (!eng) return;
    document.documentElement.classList.add('nf-gl');
    eng.setCode(['notFound', 'resolveRoute', 'lookupPage', 'redirectTo', 'fallback', 'missingPath', 'openHome', 'readLink']);
    if (reduced) { eng.render(); return; }
    eng.start();
    document.addEventListener('visibilitychange', function () { if (document.hidden) eng.stop(); else eng.start(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
