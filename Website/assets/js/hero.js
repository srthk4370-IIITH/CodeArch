/* Hero: CodeArch's own functions (points) and calls (threads), clustered by file and section, drawn with
   WebGL and passed through an ordered (Bayer) dither. Turns toward the pointer; pointing at a dot names it
   and lights its calls. Pauses when off screen or the tab is hidden. Canvas 2D fallback without WebGL. */
(function () {
  'use strict';
  var CA = window.CA || {};
  var canvas = document.getElementById('hero-canvas');
  if (!canvas) return;
  var loadEl = document.getElementById('hero-load'), pctEl = document.getElementById('hero-pct'), barEl = document.getElementById('hero-bar');
  var tip = document.getElementById('hero-tip'), statsEl = document.getElementById('hero-stats');
  var reduced = CA.reduced ? CA.reduced() : false;

  var shown = 0;
  function setPct(p) {
    var v = Math.max(shown, Math.round(p * 100)); shown = v;
    if (pctEl) pctEl.textContent = v + '%';
    if (barEl) barEl.style.transform = 'scaleX(' + (v / 100) + ')';
  }
  if (CA.onProgress) CA.onProgress(function (p) { setPct(p * 0.92); });

  // ---------- layout (deterministic) ----------
  function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; var t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function norm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function hex(h) { var n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }

  function layout(d) {
    var R = rng(7), S = d.sections.length, total = d.files.length;
    var bySec = d.sections.map(function () { return []; });
    d.files.forEach(function (f, i) { (bySec[f.s] || bySec[0]).push(i); });
    // section directions: a fibonacci sphere, largest sections first
    var order = bySec.map(function (l, i) { return i; }).sort(function (a, b) { return bySec[b].length - bySec[a].length; });
    var secDir = [];
    order.forEach(function (s, k) {
      var y = 1 - (k + 0.5) / S * 2, r = Math.sqrt(1 - y * y), th = k * 2.39996 + 0.6;
      secDir[s] = [Math.cos(th) * r, y * 0.82, Math.sin(th) * r];
    });
    var filePos = [];
    bySec.forEach(function (list, s) {
      var c = norm(secDir[s]), up = Math.abs(c[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      var u = norm(cross(c, up)), v = cross(c, u), spread = 0.28 + 0.95 * Math.sqrt(list.length / total);
      list.forEach(function (fi, j) {
        var a = j * 2.39996, rr = spread * Math.sqrt((j + 0.5) / list.length);
        var p = [c[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * rr, c[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * rr, c[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * rr];
        var n = norm(p), depth = 0.86 + 0.14 * R();
        filePos[fi] = [n[0] * depth, n[1] * depth, n[2] * depth];
      });
    });
    var fnPos = [], fnFile = [];
    var perFile = d.files.map(function () { return 0; });
    d.fns.forEach(function (fn) { perFile[fn[0]]++; });
    var seen = d.files.map(function () { return 0; });
    d.fns.forEach(function (fn, k) {
      var fi = fn[0], fp = filePos[fi], n = perFile[fi], j = seen[fi]++;
      var rad = 0.012 + 0.0095 * Math.sqrt(n), t = Math.acos(1 - 2 * (j + 0.5) / n), ph = j * 2.39996;
      var jitter = 0.65 + 0.35 * R();
      fnPos[k] = [fp[0] + Math.sin(t) * Math.cos(ph) * rad * jitter, fp[1] + Math.cos(t) * rad * jitter, fp[2] + Math.sin(t) * Math.sin(ph) * rad * jitter];
      fnFile[k] = fi;
    });
    return { fnPos: fnPos, fnFile: fnFile, filePos: filePos };
  }

  // ---------- state ----------
  var D = null, L = null, gl = null, ctx2d = null, prog = {}, buf = {}, fbo = null, tex = null;
  var W = 0, H = 0, dpr = 1, raf = 0, running = false, last = 0;
  var yaw = 0.6, pitch = -0.18, tYaw = 0, tPitch = 0, spin = 0, intro = reduced ? 1 : 0, introStart = 0;
  var mouse = { x: 9, y: 9, nx: 0, ny: 0, inside: false }, hover = -1, hoverDirty = true;
  var center = [0.3, 0.02], scale = 1;
  var nbrs = null;

  function rotMat(yw, pt) {
    var cy = Math.cos(yw), sy = Math.sin(yw), cp = Math.cos(pt), sp = Math.sin(pt);
    // R = Rx(pitch) * Ry(yaw), column major for GLSL
    return [cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy];
  }
  function geometry() {
    var aspect = W / H;
    if (aspect < 0.9) { center = [0, 0.3]; scale = Math.max(0.42, aspect * 1.12); }
    else if (aspect < 1.25) { center = [0.12, 0.12]; scale = 0.9; }
    else { center = [0.3, 0.04]; scale = 1.06; }
  }

  // ---------- WebGL ----------
  var VS_P = [
    'attribute vec3 aPos; attribute vec3 aCol; attribute float aSize; attribute float aSeed; attribute float aLit;',
    'uniform mat3 uRot; uniform float uAspect; uniform vec2 uCenter; uniform float uScale; uniform float uIntro; uniform vec2 uMouse; uniform float uDpr;',
    'varying vec3 vCol; varying float vA;',
    'vec3 unfurl(vec3 p, float seed){ float t = clamp(uIntro * 1.5 - seed * 0.5, 0.0, 1.0); float e = 1.0 - pow(1.0 - t, 3.0);',
    '  float a = (1.0 - e) * 2.4; float c = cos(a), s = sin(a); p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); return p * (0.04 + 0.96 * e); }',
    'void main(){',
    '  float t = clamp(uIntro * 1.5 - aSeed * 0.5, 0.0, 1.0);',
    '  vec3 p = uRot * unfurl(aPos, aSeed);',
    '  float z = p.z + 3.1; float f = 2.35 / z;',
    '  vec2 ndc = vec2(p.x * f * uScale / uAspect, p.y * f * uScale) + uCenter;',
    '  vec2 dm = (ndc - uMouse) * vec2(uAspect, 1.0); float d = length(dm); float k = smoothstep(0.32, 0.0, d);',
    '  ndc += normalize(dm + 1e-5) * k * 0.025 / vec2(uAspect, 1.0);',
    '  gl_Position = vec4(ndc, 0.0, 1.0);',
    '  float depth = clamp(1.25 - z * 0.28, 0.35, 1.0);',
    '  gl_PointSize = (aSize * f * 0.85 + 1.5) * uDpr * (1.0 + k * 0.9 + aLit * 1.6);',
    '  vCol = mix(aCol, vec3(1.0), aLit * 0.55 + k * 0.25); vA = depth * t * (1.05 + k * 0.5 + aLit);',
    '}'].join('\n');
  var FS_P = [
    'precision mediump float; varying vec3 vCol; varying float vA;',
    'void main(){ float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.05, d); gl_FragColor = vec4(vCol * a * vA, 1.0); }'].join('\n');
  var VS_L = [
    'attribute vec3 aA; attribute vec3 aB; attribute float aT; attribute float aBend; attribute vec3 aCol; attribute vec2 aIds; attribute float aSeed;',
    'uniform mat3 uRot; uniform float uAspect; uniform vec2 uCenter; uniform float uScale; uniform float uIntro; uniform vec2 uMouse; uniform float uHover; uniform float uLineA;',
    'varying vec3 vCol; varying float vA;',
    'vec3 unfurl(vec3 p, float seed){ float t = clamp(uIntro * 1.5 - seed * 0.5, 0.0, 1.0); float e = 1.0 - pow(1.0 - t, 3.0);',
    '  float a = (1.0 - e) * 2.4; float c = cos(a), s = sin(a); p = vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); return p * (0.04 + 0.96 * e); }',
    'void main(){',
    '  vec3 a = unfurl(aA, aSeed), b = unfurl(aB, aSeed); vec3 c = (a + b) * 0.5 * aBend;',
    '  float u = 1.0 - aT; vec3 q = u * u * a + 2.0 * u * aT * c + aT * aT * b;',
    '  vec3 p = uRot * q; float z = p.z + 3.1; float f = 2.35 / z;',
    '  vec2 ndc = vec2(p.x * f * uScale / uAspect, p.y * f * uScale) + uCenter;',
    '  vec2 dm = (ndc - uMouse) * vec2(uAspect, 1.0); float k = smoothstep(0.3, 0.0, length(dm));',
    '  ndc += normalize(dm + 1e-5) * k * 0.025 / vec2(uAspect, 1.0);',
    '  gl_Position = vec4(ndc, 0.0, 1.0);',
    '  float lit = (abs(aIds.x - uHover) < 0.5 || abs(aIds.y - uHover) < 0.5) ? 1.0 : 0.0;',
    '  float depth = clamp(1.25 - z * 0.28, 0.3, 1.0);',
    '  vCol = mix(aCol, vec3(1.0), lit * 0.3); vA = uLineA * depth * (0.1 + k * 0.14) + lit * 0.9;',
    '}'].join('\n');
  var FS_L = 'precision mediump float; varying vec3 vCol; varying float vA; void main(){ gl_FragColor = vec4(vCol * vA, 1.0); }';
  var VS_Q = 'attribute vec2 aQ; varying vec2 vUv; void main(){ vUv = aQ * 0.5 + 0.5; gl_Position = vec4(aQ, 0.0, 1.0); }';
  var FS_Q = [
    'precision mediump float; varying vec2 vUv; uniform sampler2D uTex; uniform float uLevels; uniform float uPix; uniform float uDither; uniform vec2 uGlow; uniform float uAspect; uniform float uGlowR;',
    'float b2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }',
    'float b4(vec2 a){ return b2(0.5 * a) * 0.25 + b2(a); }',
    'float b8(vec2 a){ return b4(0.5 * a) * 0.25 + b2(a); }',
    'void main(){',
    '  vec3 c = texture2D(uTex, vUv).rgb;',
    '  vec2 g = (vUv * 2.0 - 1.0 - uGlow) * vec2(uAspect, 1.0); float halo = exp(-dot(g, g) / (uGlowR * uGlowR));',
    '  c += vec3(0.16, 0.33, 0.5) * halo * 0.42 + vec3(0.5, 0.36, 0.14) * exp(-dot(g, g) / (uGlowR * uGlowR * 0.12)) * 0.1;',
    '  float th = b8(gl_FragCoord.xy / uPix);',
    '  vec3 q = floor(c * uLevels + th) / uLevels;',
    '  vec3 o = mix(c, q, uDither) + vec3(0.0196, 0.0196, 0.0235);',
    '  gl_FragColor = vec4(o, 1.0);',
    '}'].join('\n');

  function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  function program(vs, fs) {
    var p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    var o = { p: p, a: {}, u: {} }, n, i, info;
    n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); for (i = 0; i < n; i++) { info = gl.getActiveAttrib(p, i); o.a[info.name] = gl.getAttribLocation(p, info.name); }
    n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (i = 0; i < n; i++) { info = gl.getActiveUniform(p, i); o.u[info.name] = gl.getUniformLocation(p, info.name); }
    return o;
  }
  function vbo(data) { var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; }
  function bindAttrs(pr, b, stride, spec) {
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    var off = 0;
    spec.forEach(function (s) { var loc = pr.a[s[0]]; if (loc != null && loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, s[1], gl.FLOAT, false, stride * 4, off * 4); } off += s[1]; });
  }
  function unbindAttrs(pr) { Object.keys(pr.a).forEach(function (k) { if (pr.a[k] >= 0) gl.disableVertexAttribArray(pr.a[k]); }); }

  function buildGL() {
    prog.p = program(VS_P, FS_P); prog.l = program(VS_L, FS_L); prog.q = program(VS_Q, FS_Q);
    var R = rng(11), secCol = D.sections.map(function (s, i) { return hex(CA.colorOf ? CA.colorOf(s.name, i) : '#4fb3ff'); });
    var nF = D.fns.length, P = new Float32Array(nF * 8);
    var seeds = new Float32Array(nF);
    D.fns.forEach(function (fn, k) {
      var p = L.fnPos[k], f = D.files[fn[0]], c = secCol[f.s] || secCol[0], b = fn[3] === 2 ? 1 : fn[3] === 1 ? 0.82 : 0.6;
      var sd = R(); seeds[k] = sd;
      P.set([p[0], p[1], p[2], c[0] * b, c[1] * b, c[2] * b, 1.2 + Math.log2(1 + fn[2]) * 0.62, sd], k * 8);
    });
    buf.p = vbo(P); buf.pn = nF;
    buf.lit = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf.lit); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(nF), gl.DYNAMIC_DRAW);
    // calls: quadratic curves pulled toward the centre (bundled), 10 segments each
    var SEG = 10, calls = D.calls, Lb = new Float32Array(calls.length * SEG * 2 * 15), o = 0;
    calls.forEach(function (e) {
      var a = L.fnPos[e[0]], b = L.fnPos[e[1]], fa = D.files[D.fns[e[0]][0]], fb = D.files[D.fns[e[1]][0]];
      var same = D.fns[e[0]][0] === D.fns[e[1]][0], bend = same ? 1.0 : fa.s === fb.s ? 0.72 : 0.2;
      var c = secCol[fa.s] || secCol[0], sd = seeds[e[0]];
      for (var s = 0; s < SEG; s++) for (var h = 0; h < 2; h++) {
        Lb.set([a[0], a[1], a[2], b[0], b[1], b[2], (s + h) / SEG, bend, c[0], c[1], c[2], e[0], e[1], sd, 0], o); o += 15;
      }
    });
    buf.l = vbo(Lb); buf.ln = calls.length * SEG * 2;
    buf.q = vbo(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    nbrs = D.fns.map(function () { return []; });
    calls.forEach(function (e) { nbrs[e[0]].push(e[1]); nbrs[e[1]].push(e[0]); });
  }
  function sizeTargets() {
    if (!gl) return;
    if (!tex) { tex = gl.createTexture(); fbo = gl.createFramebuffer(); }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function setLit() {
    if (!gl) return;
    var a = new Float32Array(D.fns.length);
    if (hover >= 0) { a[hover] = 1; nbrs[hover].forEach(function (j) { a[j] = 0.55; }); }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.lit); gl.bufferSubData(gl.ARRAY_BUFFER, 0, a);
  }
  function common(pr, rot) {
    gl.uniformMatrix3fv(pr.u.uRot, false, rot); gl.uniform1f(pr.u.uAspect, W / H); gl.uniform2f(pr.u.uCenter, center[0], center[1]);
    gl.uniform1f(pr.u.uScale, scale); gl.uniform1f(pr.u.uIntro, intro); gl.uniform2f(pr.u.uMouse, mouse.inside ? mouse.nx : 9, mouse.inside ? mouse.ny : 9);
  }
  function drawGL() {
    var rot = rotMat(yaw + spin, pitch);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    // threads
    gl.useProgram(prog.l.p); common(prog.l, rot);
    gl.uniform1f(prog.l.u.uHover, hover); gl.uniform1f(prog.l.u.uLineA, Math.max(0, Math.min(1, (intro - 0.45) / 0.55)));
    bindAttrs(prog.l, buf.l, 15, [['aA', 3], ['aB', 3], ['aT', 1], ['aBend', 1], ['aCol', 3], ['aIds', 2], ['aSeed', 1], ['_pad', 1]]);
    gl.drawArrays(gl.LINES, 0, buf.ln); unbindAttrs(prog.l);
    // points
    gl.useProgram(prog.p.p); common(prog.p, rot); gl.uniform1f(prog.p.u.uDpr, dpr);
    bindAttrs(prog.p, buf.p, 8, [['aPos', 3], ['aCol', 3], ['aSize', 1], ['aSeed', 1]]);
    var ll = prog.p.a.aLit; if (ll >= 0) { gl.bindBuffer(gl.ARRAY_BUFFER, buf.lit); gl.enableVertexAttribArray(ll); gl.vertexAttribPointer(ll, 1, gl.FLOAT, false, 4, 0); }
    gl.drawArrays(gl.POINTS, 0, buf.pn); unbindAttrs(prog.p);
    gl.disable(gl.BLEND);
    // dither to screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
    gl.useProgram(prog.q.p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(prog.q.u.uTex, 0); gl.uniform1f(prog.q.u.uLevels, 5); gl.uniform1f(prog.q.u.uPix, Math.max(1, Math.round(dpr * 1.5))); gl.uniform1f(prog.q.u.uDither, 0.88); gl.uniform2f(prog.q.u.uGlow, center[0], center[1]); gl.uniform1f(prog.q.u.uAspect, W / H); gl.uniform1f(prog.q.u.uGlowR, 0.78 * scale);
    bindAttrs(prog.q, buf.q, 2, [['aQ', 2]]); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); unbindAttrs(prog.q);
  }

  // ---------- Canvas 2D fallback ----------
  function draw2d() {
    var c = ctx2d, rot = rotMat(yaw + spin, pitch), asp = W / H;
    c.fillStyle = '#050506'; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    var cols = D.sections.map(function (s, i) { return CA.colorOf(s.name, i); });
    for (var k = 0; k < D.fns.length; k++) {
      var q = project(k, rot, asp); if (!q) continue;
      c.fillStyle = cols[D.files[D.fns[k][0]].s]; c.globalAlpha = k === hover ? 1 : 0.7;
      var r = (k === hover ? 3 : 1.3) * dpr; c.fillRect(q[0] - r / 2, q[1] - r / 2, r, r);
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  // ---------- projection on the CPU (hover) ----------
  function project(k, rot, asp) {
    var p0 = L.fnPos[k];
    var x = rot[0] * p0[0] + rot[3] * p0[1] + rot[6] * p0[2], y = rot[1] * p0[0] + rot[4] * p0[1] + rot[7] * p0[2], z = rot[2] * p0[0] + rot[5] * p0[1] + rot[8] * p0[2];
    var f = 2.35 / (z + 3.1), nx = x * f * scale / asp + center[0], ny = y * f * scale + center[1];
    return [(nx * 0.5 + 0.5) * W, (1 - (ny * 0.5 + 0.5)) * H, z];
  }
  function pick() {
    if (!D || !mouse.inside || intro < 1) { if (hover !== -1) { hover = -1; setLit(); showTip(); } return; }
    var rot = rotMat(yaw + spin, pitch), asp = W / H, best = -1, bd = (16 * dpr) * (16 * dpr), bz = 9;
    for (var k = 0; k < D.fns.length; k++) {
      var q = project(k, rot, asp), dx = q[0] - mouse.x * dpr, dy = q[1] - mouse.y * dpr, d = dx * dx + dy * dy;
      if (d < bd || (d < bd * 1.2 && q[2] < bz)) { if (d < bd) bd = d; best = k; bz = q[2]; }
    }
    if (best !== hover) { hover = best; setLit(); showTip(); }
  }
  function showTip() {
    if (!tip) return;
    if (hover < 0) { tip.classList.remove('on'); canvas.style.cursor = ''; return; }
    var fn = D.fns[hover], f = D.files[fn[0]];
    tip.textContent = '';
    var a = document.createElement('span'); a.textContent = fn[1] + '()';
    var b = document.createElement('small'); b.textContent = f.p + '  ' + fn[2] + (fn[2] === 1 ? ' line, ' : ' lines, ') + nbrs[hover].length + (nbrs[hover].length === 1 ? ' call' : ' calls') + ' in or out';
    tip.appendChild(a); tip.appendChild(b); tip.classList.add('on'); canvas.style.cursor = 'pointer';
    placeTip();
  }
  function placeTip() {
    if (!tip || hover < 0) return;
    var x = mouse.x + 16, y = mouse.y + 16, w = tip.offsetWidth, h = tip.offsetHeight;
    if (x + w > W / dpr - 8) x = mouse.x - w - 16;
    x = Math.max(8, Math.min(x, W / dpr - w - 8));
    if (y + h > H / dpr - 8) y = mouse.y - h - 16;
    tip.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
  }

  // ---------- loop ----------
  function frame(t) {
    raf = 0;
    var dt = last ? Math.min(0.05, (t - last) / 1000) : 0.016; last = t;
    if (intro < 1) { if (!introStart) introStart = t; intro = Math.min(1, (t - introStart) / 2600); }
    if (!reduced) spin += dt * 0.045;
    var ease = 1 - Math.pow(0.0009, dt);
    yaw += (tYaw - yaw) * ease; pitch += (tPitch - pitch) * ease;
    if (hoverDirty) { pick(); hoverDirty = false; }
    if (gl) drawGL(); else if (ctx2d) draw2d();
    var moving = !reduced || intro < 1 || Math.abs(tYaw - yaw) > 1e-4 || Math.abs(tPitch - pitch) > 1e-4;
    if (running && moving) raf = requestAnimationFrame(frame);
    else last = 0;
  }
  function kick() { if (running && !raf && D) raf = requestAnimationFrame(frame); }

  function resize() {
    var r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    W = Math.max(2, Math.round(r.width * dpr)); H = Math.max(2, Math.round(r.height * dpr));
    canvas.width = W; canvas.height = H;
    geometry(); sizeTargets(); hoverDirty = true;
    if (D) { if (raf) cancelAnimationFrame(raf); raf = 0; frame(performance.now()); }
  }

  // ---------- input ----------
  function onMove(e) {
    var r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
    mouse.inside = mouse.y >= 0 && mouse.y <= r.height && mouse.x >= 0 && mouse.x <= r.width;
    mouse.nx = (mouse.x / r.width) * 2 - 1; mouse.ny = -((mouse.y / r.height) * 2 - 1);
    tYaw = mouse.nx * 0.55; tPitch = -0.18 - mouse.ny * 0.28;
    hoverDirty = true; placeTip(); kick();
  }
  function onLeave() { mouse.inside = false; hoverDirty = true; kick(); }

  // ---------- start ----------
  function init() {
    try {
      gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: 'high-performance' }) || null;
    } catch (e) { gl = null; }
    if (!gl) ctx2d = canvas.getContext('2d');
    CA.data().then(function (d) {
      D = d; L = layout(d);
      if (gl) { try { buildGL(); } catch (err) { gl = null; ctx2d = canvas.getContext('2d'); } }
      if (statsEl) statsEl.textContent = CA.fmt(d.fns.length) + ' functions in ' + CA.fmt(d.files.length) + ' files, ' + CA.fmt(d.calls.length) + ' calls between them.';
      setPct(1);
      resize();
      setTimeout(function () { if (loadEl) loadEl.classList.add('done'); }, reduced ? 0 : 250);
      CA.liveWhen(canvas, function (on) { running = on; if (on) kick(); else if (raf) { cancelAnimationFrame(raf); raf = 0; last = 0; } });
    }).catch(function () {
      if (pctEl) pctEl.textContent = 'Map unavailable';
      if (loadEl) loadEl.classList.add('done');
    });
    window.addEventListener('resize', function () { clearTimeout(resize.t); resize.t = setTimeout(resize, 120); });
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); gl = null; ctx2d = null; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
