/* CodeArch liquid chrome. One WebGL2 metaball field shaded as mirror metal, plus liquid threads.
   Raw WebGL2, no libraries. Particles are capsules (a, b, radius) in a float texture; the page moves them. */
(function () {
  'use strict';
  var CA = (window.CA = window.CA || {});
  var MAXP = 104; // fits the WebGL2 minimum of 224 fragment uniform vectors

  var VS_QUAD = '#version 300 es\nin vec2 aP; void main(){ gl_Position = vec4(aP, 0., 1.); }';

  // Shared environment: a dark studio with soft light strips, a cool back rim, and a wall of code behind the viewer.
  var ENV = [
    'uniform sampler2D uCode; uniform float uTime; uniform float uEnvRot; uniform float uEnvTilt; uniform float uCodeAmt;',
    'float band(float x, float a, float b, float s){ return smoothstep(a - s, a + s, x) * (1. - smoothstep(b - s, b + s, x)); }',
    'vec3 env(vec3 r){',
    '  float c = cos(uEnvRot), s = sin(uEnvRot);',
    '  r = vec3(c*r.x + s*r.z, r.y, -s*r.x + c*r.z);',
    '  float ct = cos(uEnvTilt), st = sin(uEnvTilt);',
    '  r = vec3(r.x, ct*r.y - st*r.z, st*r.y + ct*r.z);',
    '  float y = r.y;',
    '  vec3 col = vec3(.012,.013,.015);',
    '  col += vec3(.40,.42,.46) * exp(-max(y, 0.) * 2.2) * smoothstep(-.08, .05, y);',
    '  col += vec3(.5,.5,.5) * exp(-abs(y - .015) * 14.);',
    '  col += vec3(.10,.085,.07) * smoothstep(-.15, -1., y);',
    '  col += vec3(1.35,1.34,1.30) * band(y, .42, .86, .16) * band(r.x, -.62, .5, .22);',
    '  col += vec3(.95,.82,.62) * band(r.x, -1.1, -.62, .2) * band(y, -.35, .6, .25);',
    '  col += vec3(.55,.70,.95) * band(r.x, .62, 1.1, .2) * band(y, -.3, .5, .25);',
    '  return col;',
    '}',
    'vec3 shade(vec3 n, float lite){',
    '  vec3 v = vec3(0., 0., 1.);',
    '  vec3 rd = reflect(-v, n);',
    '  float fr = pow(1. - clamp(n.z, 0., 1.), 3.);',
    '  vec3 c;',
    '  if (lite > .5) { c = env(rd); }',
    '  else {',
    '    vec3 o2 = vec3(n.xy, 0.) * (.004 + .12*fr);',
    '    vec3 A = vec3(1., .74, .42), B = vec3(.42, .72, 1.);',
    '    c = (env(normalize(rd + o2)) * A + env(normalize(rd - o2)) * B) / (A + B);',
    '  }',
    '  c *= .70 + .30*fr;',
    '  c += vec3(1.,.98,.95) * pow(max(dot(rd, normalize(vec3(-.35,.85,.4))), 0.), 160.) * 2.2;',
    '  return c;',
    '}',
    'vec3 tone(vec3 c){ return 1. - exp(-c * 1.25); }'
  ].join('\n');

  var FS_FIELD = [
    '#version 300 es',
    'precision highp float; precision highp sampler2D;',
    'uniform vec4 uA[104]; uniform vec4 uB[104]; uniform int uN; uniform vec2 uRes; uniform float uAspect; uniform vec4 uBox;',
    'uniform vec2 uPtr; uniform float uRip; uniform float uLights; uniform float uCity; uniform float uGround;',
    'uniform float uLite; uniform float uFade; uniform vec3 uBg; uniform vec2 uCodeC; uniform float uCodeS;',
    ENV,
    'out vec4 o;',
    'const float S2 = 2.89; const float T = .27974;',
    // accumulate the field for both layers. id/t/u describe the strongest front capsule (for city windows).
    'void acc(vec2 p, int onlyFront, out vec4 L0, out vec4 L1, out vec4 W){',
    '  L0 = vec4(0.); L1 = vec4(0.); W = vec4(-1., 0., 0., 0.);',
    '  float best = 0.;',
    '  if (p.x < uBox.x || p.x > uBox.z || p.y < uBox.y || p.y > uBox.w) return;',
    '  for (int i = 0; i < 104; i++) {',
    '    if (i >= uN) break;',
    '    vec4 B = uB[i];',
    '    float r = B.x; if (r <= 0.) continue;',
    '    if (onlyFront == 1 && B.w > .5) continue;',
    '    vec4 A = uA[i];',
    '    vec2 pa = p - A.xy, ba = A.zw - A.xy;',
    '    float bb = dot(ba, ba);',
    '    float h = bb > 1e-9 ? clamp(dot(pa, ba) / bb, 0., 1.) : 0.;',
    '    vec2 d = pa - ba * h; float d2 = dot(d, d); float R2 = r * r * S2;',
    '    if (d2 >= R2) continue;',
    '    float q = 1. - d2 / R2; float k = q*q*q * B.z; vec2 gk = -6.*q*q*d / R2 * B.z;',
    '    if (B.w > .5) { L1 += vec4(k, gk, k*r); }',
    '    else {',
    '      L0 += vec4(k, gk, k*r);',
    '      if (k > best) { best = k; float sd = bb > 1e-9 ? (pa.x*ba.y - pa.y*ba.x) / sqrt(bb) : 0.; W = vec4(float(i), h * sqrt(bb), sd / r, r); }',
    '    }',
    '  }',
    '}',
    'float hash(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }',
    // shade one layer: returns premultiplied colour
    'vec4 surf(vec4 L, vec2 p, float rip, out vec3 nOut){',
    '  float F = L.x; float e = F - T;',
    '  float aa = max(fwidth(F), 1e-4);',
    '  float a = smoothstep(-.6*aa, .6*aa, e);',
    '  nOut = vec3(0., 0., 1.);',
    '  if (a <= 0.) return vec4(0.);',
    '  float rw = L.w / max(F, 1e-5);',
    '  float ee = max(e, 0.);',
    '  vec2 gh = rw * L.yz / (2. * sqrt(max(ee, 2e-4) * (1. - T)));',
    '  if (rip > 0.) {',
    '    vec2 dp = p - uPtr; float dd = max(length(dp), 1e-4);',
    '    float w = rip * exp(-dd * 3.2);',
    '    float ph = dd * 34. - uTime * 7.;',
    '    float dh = w * (.010 * 34. * cos(ph) - 3.2 * .010 * sin(ph));',
    '    gh += dh * dp / dd * smoothstep(0., .25, ee);',
    '  }',
    '  vec3 n = normalize(vec3(-gh, 1.));',
    '  nOut = n;',
    '  vec3 c = shade(n, uLite);',
    '  if (uCodeAmt > .01) {',
    '    vec2 cu = (p - uCodeC) * vec2(1.1, 1.1) / max(uCodeS, .05) + n.xy * .12 + vec2(.1, uTime * .015);',
    '    vec3 t = texture(uCode, cu).rgb;',
    '    float m = smoothstep(.35, .9, n.z) * uCodeAmt;',
    '    c = c * (1. - .18 * m) + t * m * .38;',
    '  }',
    '  return vec4(c, a);',
    '}',
    'void main(){',
    '  vec2 uv = gl_FragCoord.xy / uRes;',
    '  vec2 p = vec2((uv.x * 2. - 1.) * uAspect, uv.y * 2. - 1.);',
    '  vec4 L0, L1, W; acc(p, 0, L0, L1, W);',
    '  vec3 n0, n1;',
    '  vec4 s0 = surf(L0, p, uRip, n0);',
    '  vec3 col = vec3(0.); float al = 0.;',
    '  if (L1.x > 0.) { vec4 s1 = surf(L1, p, 0., n1); col = s1.rgb * .42 * s1.a; al = s1.a; }',
    // city windows on the strongest tower under this pixel
    '  if (uCity > .001 && W.x >= 0. && s0.a > 0.) {',
    '    vec4 B = uB[int(W.x)];',
    '    float cell = .026; float row = floor(W.y / cell); float fy = fract(W.y / cell);',
    '    float cx = clamp(W.z * .5 + .5, 0., .999) * 3.; float colI = floor(cx); float fx = fract(cx);',
    '    float m = smoothstep(.18, .3, fx) * (1. - smoothstep(.68, .8, fx)) * smoothstep(.22, .34, fy) * (1. - smoothstep(.66, .78, fy));',
    '    m *= step(abs(W.z), .82) * step(.5, row);',
    '    float hz = hash(vec3(W.x, row, colI));',
    '    float on = step(hz, B.y * uLights * .9);',
    '    vec3 wc = mix(vec3(1., .74, .40), vec3(.86, .93, 1.), step(.72, hash(vec3(colI, W.x, row + 7.))));',
    '    s0.rgb = mix(s0.rgb, s0.rgb * .55, uCity * .6) + wc * m * on * 1.6 * uCity;',
    '  }',
    '  col = s0.rgb * s0.a + col * (1. - s0.a);',
    '  al = s0.a + al * (1. - s0.a);',
    // a soft halo around the front surface
    '  float g = clamp(L0.x / T, 0., 1.);',
    '  vec3 halo = vec3(.55, .62, .72) * pow(g, 4.) * .07 * (1. - s0.a);',
    // glass floor under the city: the towers mirrored, fading with depth
    '  if (uCity > .001 && uLite < .5 && p.y < uGround) {',
    '    vec2 q = vec2(p.x, 2. * uGround - p.y + (sin(p.x * 40. + uTime) * .002));',
    '    vec4 M0, M1, MW; acc(q, 1, M0, M1, MW);',
    '    vec3 nm; vec4 sm = surf(M0, q, 0., nm);',
    '    float f = .26 * exp(-(uGround - p.y) * 6.) * uCity;',
    '    col += sm.rgb * sm.a * f * (1. - al);',
    '  }',
    '  vec3 outc = tone(col) * uFade + halo * uFade;',
    '  o = vec4(outc, al * uFade);',
    '}'
  ].join('\n');

  var VS_THREAD = [
    '#version 300 es',
    'in vec2 aP; in vec2 aSide; in vec4 aD;', // aD: across (-1..1), along (0..1), alpha, seed
    'uniform float uAspect;',
    'out vec2 vSide; out vec4 vD;',
    'void main(){ vSide = aSide; vD = aD; gl_Position = vec4(aP.x / uAspect, aP.y, 0., 1.); }'
  ].join('\n');

  var FS_THREAD = [
    '#version 300 es',
    'precision highp float; precision highp sampler2D;',
    'uniform float uLite;',
    ENV,
    'in vec2 vSide; in vec4 vD; out vec4 o;',
    'void main(){',
    '  float v = clamp(vD.x, -1., 1.);',
    '  vec3 n = normalize(vec3(vSide * v, sqrt(max(1. - v*v, 0.)) + .05));',
    '  vec3 c = shade(n, 1.);',
    '  float pulse = exp(-pow((fract(vD.y * 1.6 - uTime * .32 + vD.w * 13.7) - .5) * 9., 2.));',
    '  c += mix(vec3(1., .75, .42), vec3(.55, .78, 1.), step(.5, fract(vD.w * 7.3))) * pulse * 1.1;',
    '  float a = (1. - smoothstep(.55, 1., abs(v))) * vD.z;',
    '  c = tone(c);',
    '  o = vec4(c * a, a);',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { var log = gl.getShaderInfoLog(s); gl.deleteShader(s); throw new Error(log); }
    return s;
  }
  function program(gl, vs, fs, attribs) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    (attribs || []).forEach(function (a, i) { gl.bindAttribLocation(p, i, a); });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) { var info = gl.getActiveUniform(p, i); u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
    return { p: p, u: u };
  }

  // A texture of real code: function names from the map, set as lines of a source file.
  function codeCanvas(names) {
    var W = 1024, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    g.font = '500 19px ui-monospace, "Cascadia Code", Consolas, Menlo, monospace';
    g.textBaseline = 'top';
    var pick = function (i) { return names.length ? names[(i * 7919) % names.length] : 'read'; };
    var y = 8, i = 0, lh = 26;
    while (y < H - lh) {
      var kind = i % 6, ind = (i % 3) * 22, a = pick(i), b = pick(i + 13), line;
      if (kind === 0) line = 'function ' + a + '(graph, file) {';
      else if (kind === 1) line = '  const calls = ' + b + '(file);';
      else if (kind === 2) line = '  if (!calls.length) return ' + a + ';';
      else if (kind === 3) line = '  for (const c of calls) ' + b + '(c);';
      else if (kind === 4) line = '  return ' + a + '(calls);';
      else line = '}';
      var x = 14 + ind;
      // keyword dim, names bright: reads as code at a glance
      var parts = line.split(/(\b(?:function|const|return|for|of|if)\b)/);
      parts.forEach(function (p) {
        if (!p) return;
        var kw = /^(function|const|return|for|of|if)$/.test(p);
        g.fillStyle = kw ? 'rgba(160,168,180,.55)' : (i % 11 === 3 ? 'rgba(255,200,130,.95)' : 'rgba(235,240,248,.92)');
        g.fillText(p, x, y); x += g.measureText(p).width;
      });
      y += lh; i++;
    }
    return c;
  }

  CA.createChrome = function (canvas, opt) {
    opt = opt || {};
    var gl;
    try { gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false }); } catch (e) { gl = null; }
    if (!gl) return null;
    var lite = !!opt.lite;
    var field, thread;
    try {
      field = program(gl, VS_QUAD, FS_FIELD, ['aP']);
      thread = program(gl, VS_THREAD, FS_THREAD, ['aP', 'aSide', 'aD']);
    } catch (err) { if (window.console) console.warn('chrome shader', err && err.message); return null; }

    // full-screen triangle
    var quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var vaoQ = gl.createVertexArray(); gl.bindVertexArray(vaoQ);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // threads: interleaved [x, y, sx, sy, across, along, alpha, seed] per vertex
    var tbuf = gl.createBuffer(), vaoT = gl.createVertexArray();
    gl.bindVertexArray(vaoT); gl.bindBuffer(gl.ARRAY_BUFFER, tbuf);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 32, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);

    // particles: uploaded as uniform arrays each frame
    var pA = new Float32Array(MAXP * 4), pB = new Float32Array(MAXP * 4), box = [-9, -9, 9, 9];

    // code texture
    var ctex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ctex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    function setCode(names) {
      gl.bindTexture(gl.TEXTURE_2D, ctex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, codeCanvas(names || []));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    }
    setCode([]);

    var st = {
      n: 0, threads: null, threadCount: 0,
      u: { ptr: [0, 0], rip: 0, lights: 0, city: 0, ground: -0.6, envRot: 0, envTilt: 0, codeAmt: 1, codeC: [0, 0], codeS: .34, fade: 1, time: 0 },
      dprCap: opt.dprCap || 1.25, scale: lite ? 0.7 : 1, minScale: 0.7, maxScale: 1, resizedAt: 0,
      W: 1, H: 1, cssW: 1, cssH: 1, aspect: 1, running: false, raf: 0, last: 0,
      ema: 16.7, slow: 0, fast: 0, frames: [], onFrame: opt.onFrame || null
    };

    function resize(force) {
      var cw = canvas.clientWidth || window.innerWidth, ch = canvas.clientHeight || window.innerHeight;
      var dpr = Math.min(window.devicePixelRatio || 1, st.dprCap) * st.scale;
      var w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
      st.cssW = cw; st.cssH = ch; st.aspect = cw / ch;
      if (force || w !== st.W || h !== st.H) { canvas.width = w; canvas.height = h; st.W = w; st.H = h; }
    }

    function setParticles(A, B, n) {
      st.n = Math.min(n, MAXP);
      var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (var i = 0; i < st.n; i++) {
        var k = i * 4;
        pA[k] = A[k]; pA[k + 1] = A[k + 1]; pA[k + 2] = A[k + 2]; pA[k + 3] = A[k + 3];
        pB[k] = B[k]; pB[k + 1] = B[k + 1]; pB[k + 2] = B[k + 2]; pB[k + 3] = B[k + 3];
        var r = B[k] * 1.75;
        if (r <= 0) continue;
        x0 = Math.min(x0, A[k] - r, A[k + 2] - r); x1 = Math.max(x1, A[k] + r, A[k + 2] + r);
        y0 = Math.min(y0, A[k + 1] - r, A[k + 3] - r); y1 = Math.max(y1, A[k + 1] + r, A[k + 3] + r);
      }
      for (i = st.n * 4; i < MAXP * 4; i++) { pA[i] = 0; pB[i] = 0; }
      box[0] = x0; box[1] = y0; box[2] = x1; box[3] = y1;
    }
    function setThreads(arr, vertCount) { st.threads = arr; st.threadCount = vertCount; }

    function setEnvUniforms(P) {
      if (P.u.uCode) gl.uniform1i(P.u.uCode, 1);
      gl.uniform1f(P.u.uTime, st.u.time);
      gl.uniform1f(P.u.uEnvRot, st.u.envRot);
      gl.uniform1f(P.u.uEnvTilt, st.u.envTilt);
      if (P.u.uCodeAmt) gl.uniform1f(P.u.uCodeAmt, st.u.codeAmt);
    }

    function draw() {
      gl.viewport(0, 0, st.W, st.H);
      var bg = opt.bg || [0.02, 0.02, 0.024];
      gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ctex);
      if (st.threadCount > 0 && st.threads) {
        gl.useProgram(thread.p);
        setEnvUniforms(thread);
        gl.uniform1f(thread.u.uAspect, st.aspect);
        if (thread.u.uLite) gl.uniform1f(thread.u.uLite, 1);
        gl.bindVertexArray(vaoT); gl.bindBuffer(gl.ARRAY_BUFFER, tbuf);
        gl.bufferData(gl.ARRAY_BUFFER, st.threads.subarray(0, st.threadCount * 8), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, st.threadCount);
      }
      gl.useProgram(field.p);
      setEnvUniforms(field);
      gl.uniform4fv(field.u.uA, pA); gl.uniform4fv(field.u.uB, pB);
      gl.uniform4f(field.u.uBox, box[0], box[1], box[2], box[3]);
      gl.uniform1i(field.u.uN, st.n);
      gl.uniform2f(field.u.uRes, st.W, st.H);
      gl.uniform1f(field.u.uAspect, st.aspect);
      gl.uniform2f(field.u.uPtr, st.u.ptr[0], st.u.ptr[1]);
      gl.uniform1f(field.u.uRip, lite ? 0 : st.u.rip);
      gl.uniform1f(field.u.uLights, st.u.lights);
      gl.uniform1f(field.u.uCity, st.u.city);
      gl.uniform1f(field.u.uGround, st.u.ground);
      gl.uniform1f(field.u.uLite, lite ? 1 : 0);
      gl.uniform1f(field.u.uFade, st.u.fade);
      if (field.u.uCodeC) gl.uniform2f(field.u.uCodeC, st.u.codeC[0], st.u.codeC[1]);
      if (field.u.uCodeS) gl.uniform1f(field.u.uCodeS, st.u.codeS);
      gl.bindVertexArray(vaoQ);
      // only the pixels the drops can reach (their box plus the halo): most of the screen skips the shader
      if (box[2] > box[0] && st.u.city < .001) {
        var m = .06, sx0 = Math.floor(((box[0] - m) / st.aspect + 1) / 2 * st.W), sx1 = Math.ceil(((box[2] + m) / st.aspect + 1) / 2 * st.W);
        var sy0 = Math.floor((box[1] - m + 1) / 2 * st.H), sy1 = Math.ceil((box[3] + m + 1) / 2 * st.H);
        sx0 = Math.max(0, sx0); sy0 = Math.max(0, sy0); sx1 = Math.min(st.W, sx1); sy1 = Math.min(st.H, sy1);
        if (sx1 > sx0 && sy1 > sy0) { gl.enable(gl.SCISSOR_TEST); gl.scissor(sx0, sy0, sx1 - sx0, sy1 - sy0); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.SCISSOR_TEST); }
      } else gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }

    function tick(now) {
      st.raf = 0;
      if (!st.running) return;
      var dt = st.last ? Math.min(100, now - st.last) : 16.7;
      st.last = now;
      st.u.time += dt / 1000;
      // adaptive resolution: frame time high for a while, render fewer pixels; quick for long, go back up
      st.ema += (dt - st.ema) * 0.08;
      if (st.frames.length < 2000) st.frames.push(dt);
      if (st.lock) { st.slow = st.fast = 0; } else if (st.ema > 23) { st.slow++; st.fast = 0; } else if (st.ema < 17.5) { st.fast++; st.slow = 0; } else { st.slow = 0; st.fast = 0; }
      var canResize = now - st.resizedAt > 2000;
      if (canResize && st.slow > 12 && st.scale > st.minScale) { st.scale = Math.max(st.minScale, st.scale * 0.85); st.slow = 0; st.ema = 16.7; st.resizedAt = now; resize(); }
      if (canResize && st.fast > 150 && st.scale < st.maxScale) { st.scale = Math.min(st.maxScale, st.scale * 1.1); st.fast = 0; st.resizedAt = now; resize(); }
      if (st.onFrame) st.onFrame(dt / 1000, st.u.time);
      draw();
      st.raf = requestAnimationFrame(tick);
    }

    var api = {
      gl: gl, state: st, lite: lite,
      setParticles: setParticles, setThreads: setThreads, setCode: setCode,
      uniforms: st.u,
      resize: resize,
      render: function () { if (st.onFrame) st.onFrame(0, st.u.time); draw(); },
      start: function () { if (st.running) return; st.running = true; st.last = 0; st.raf = requestAnimationFrame(tick); },
      stop: function () { st.running = false; if (st.raf) cancelAnimationFrame(st.raf); st.raf = 0; },
      frameStats: function () {
        var f = st.frames.slice(5).sort(function (a, b) { return a - b; });
        if (!f.length) return null;
        var avg = f.reduce(function (s, x) { return s + x; }, 0) / f.length;
        return { avg: avg, p95: f[Math.floor(f.length * 0.95)], n: f.length, scale: st.scale, W: st.W, H: st.H };
      },
      resetStats: function () { st.frames = []; },
      setScale: function (v, lock) { st.scale = v; st.lock = !!lock; resize(); }
    };
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); api.stop(); if (opt.onLost) opt.onLost(); });
    resize(true);
    return api;
  };
})();
