/* holder-dither.js: the Hölder dither demo (lab/holder-dither/index.html).
   One WebGL2 program (shaders/holder-dither.frag, where every formula lives, with the paper's
   equation numbers). This file sizes the canvas, loads the stills, keeps the settings and draws
   only when one of them changes, or while the optional sweep of p or the pointer lens moves.
   Without WebGL2 the page keeps the original still and a one-line note. */
(function () {
  'use strict';

  var ROOT = '../../';
  var STILLS = [
    { file: '01-plain', focus: [0.74, 0.56], alt: 'An astronaut walks across a cracked ice plain towards a low sun; a ringed planet fills the upper right of the sky.' },
    { file: '02-ripple', focus: [0.74, 0.42], alt: 'Rings spread across a thin film of water on the ice; the sun sits on the far horizon.' },
    { file: '03-visor', focus: [0.66, 0.42], alt: 'A frosted helmet in profile; its visor reflects the low sun, the ice and the ringed planet.' },
    { file: '05-limb', focus: [0.7, 0.48], alt: 'The curved edge of a moon seen from orbit, the sun breaking over it; a ringed planet hangs above.' }
  ];
  // ink and paper, sRGB hex; the shader mixes them in linear light
  var PALETTES = [
    { ink: '#fffde0', paper: '#06080b' },   // cream on near-black (the site's own ink and ground)
    { ink: '#15130f', paper: '#ede4d0' },   // black on warm paper
    { ink: '#1b3fd1', paper: '#f2efe6' }    // ultramarine on paper (the site's accent)
  ];
  var SWEEP_MS = 18000;     // one full sweep of the dial, max to min and back
  var MAX_DPR = 2;

  var doc = document.documentElement;
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return [].slice.call(document.querySelectorAll(sel)); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  var canvas = $('[data-canvas]');
  var stageEl = $('[data-stage]');
  var stillSource = $('[data-still-source]');
  var stillImg = $('[data-still-img]');
  var stillPic = $('[data-still]');
  var reduceMq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function stillMode() { doc.classList.remove('lab-live', 'lab-ready'); }
  if (!canvas || !stageEl || !doc.classList.contains('lab-live')) { stillMode(); return; }

  var gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance'
  });
  if (!gl) { stillMode(); return; }

  // ---------------------------------------------------------------- settings
  var st = { still: 0, s: 30, n: 2, t: 10, rot: 30, a: 2, follow: false, palette: 0, compare: false, split: 0.5 };
  var sweeping = false, sweepT0 = 0;
  var lens = { x: 0, y: 0, tx: 0, ty: 0, amt: 0, tamt: 0, r: 160 };
  var touchDown = false, dragging = false;
  var stage = [0, 0, 1, 1];      // CSS px: the box the still covers
  var dprX = 1;
  var ready = false, prog = null, tex = null, focus = STILLS[0].focus;
  var hint = window.matchMedia && matchMedia('(hover: none)').matches
    ? 'touch the picture to change p' : 'hover the picture: p changes under the pointer';

  // ---------------------------------------------------------------- the exponent dial (mirrors pOf in the shader)
  var P_ANCH = [0, 0.5, 1, 2, 3, 4, 6, 8, 12, 24];
  function pOf(s) {
    var a = Math.min(Math.abs(s), 99), p;
    if (a >= 90) p = 24 + 40 * (a - 90) / 9;
    else {
      var k = Math.floor(a / 10), u = (a - 10 * k) / 10;
      p = P_ANCH[k] + (P_ANCH[k + 1] - P_ANCH[k]) * u;
    }
    return s < 0 ? -p : p;
  }
  function minus(str) { return str.replace(/^-/, '−'); }
  function pText(s) {
    if (s >= 100) return { v: '+∞', name: 'maximum' };
    if (s <= -100) return { v: '−∞', name: 'minimum' };
    if (s > 99) return { v: '64 → ∞', name: '' };
    if (s < -99) return { v: '−64 → −∞', name: '' };
    var p = pOf(s);
    var v = Math.abs(p) >= 10 ? p.toFixed(1) : p.toFixed(2);
    v = v.replace(/\.?0+$/, '');
    if (v === '-0' || v === '') v = '0';
    var names = { '0': 'geometric mean', '1': 'arithmetic mean', '2': 'quadratic mean', '-1': 'harmonic mean' };
    var exact = Math.abs(p - Math.round(p)) < 1e-9;
    return { v: minus(v), name: exact && names[String(Math.round(p))] ? names[String(Math.round(p))] : '' };
  }
  function lensTarget() { return -100 * clamp(st.s / 25, -1, 1); }

  // ---------------------------------------------------------------- GL
  var VERT = '#version 300 es\nin vec2 aPos;\nvoid main() { gl_Position = vec4(aPos, 0.0, 1.0); }';

  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('shader: ' + log);
    }
    return sh;
  }
  function program(fragSrc) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragSrc));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
    var u = {};
    var n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) {
      var info = gl.getActiveUniform(p, i);
      u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
    }
    return { p: p, u: u };
  }

  var vao, vbo;
  function geometry() {
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  function linear(hex) {
    return [1, 3, 5].map(function (k) {
      var c = parseInt(hex.substr(k, 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
  }
  function luminance(rgb) { return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; }

  // every uniform comes from the settings unless the caller overrides it (the tone check does)
  function draw(o) {
    if (!ready || !tex) return;
    o = o || {};
    function pick(k, v) { return o[k] !== undefined ? o[k] : v; }
    var W = pick('w', canvas.width), H = pick('h', canvas.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, pick('fb', null));
    gl.viewport(0, 0, W, H);
    gl.useProgram(prog.p);
    gl.bindVertexArray(vao);
    var u = prog.u;
    var pal = PALETTES[st.palette];
    var ink = pick('ink', linear(pal.ink)), paper = pick('paper', linear(pal.paper));
    var sg = pick('stage', stage);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    gl.uniform1i(u.uImg, 0);
    gl.uniform2f(u.uImgSize, tex.w, tex.h);
    gl.uniform2f(u.uRes, W, H);
    gl.uniform1f(u.uDpr, pick('dpr', dprX));
    gl.uniform4f(u.uStage, sg[0], sg[1], sg[2], sg[3]);
    gl.uniform2f(u.uFocus, focus[0], focus[1]);
    gl.uniform1f(u.uConst, pick('constF', -1));
    gl.uniform1f(u.uInvert, pick('invert', luminance(ink) > luminance(paper) ? 1 : 0));
    gl.uniform1f(u.uS, pick('s', st.s));
    gl.uniform1i(u.uN, pick('n', st.n));
    gl.uniform1f(u.uT, pick('t', st.t));
    gl.uniform1f(u.uTheta, pick('theta', st.rot * Math.PI / 180));
    gl.uniform1f(u.uA, pick('a', st.a));
    gl.uniform1i(u.uFollow, pick('follow', st.follow ? 1 : 0));
    gl.uniform3f(u.uInk, ink[0], ink[1], ink[2]);
    gl.uniform3f(u.uPaper, paper[0], paper[1], paper[2]);
    gl.uniform1f(u.uSplit, pick('split', st.compare ? stage[0] + st.split * stage[2] : -1));
    gl.uniform3f(u.uLens, lens.x, lens.y, lens.r);
    gl.uniform1f(u.uLensAmt, pick('lensAmt', lens.amt));
    gl.uniform1f(u.uLensS, lensTarget());
    gl.uniform1f(u.uAA, pick('aa', 1));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // ---------------------------------------------------------------- stills
  var texCache = [];
  function loadImage(i) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var jpg = false;
      img.decoding = 'async';
      img.onload = function () { resolve(img); };
      img.onerror = function () {
        if (jpg) { reject(new Error('still ' + STILLS[i].file)); return; }
        jpg = true;
        img.src = ROOT + 'assets/space/' + STILLS[i].file + '.jpg';
      };
      img.src = ROOT + 'assets/space/' + STILLS[i].file + '.webp';
    });
  }
  function textureFor(i) {
    if (texCache[i]) return texCache[i];
    var pr = loadImage(i).then(function (img) {
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return { t: t, w: img.naturalWidth, h: img.naturalHeight };
    });
    texCache[i] = pr;
    pr.catch(function () { if (texCache[i] === pr) texCache[i] = null; });
    return pr;
  }
  function showStillElement(i) {
    var s = STILLS[i];
    if (stillSource) stillSource.srcset = ROOT + 'assets/space/' + s.file + '.webp';
    if (stillImg) { stillImg.src = ROOT + 'assets/space/' + s.file + '.jpg'; stillImg.alt = s.alt; }
    if (stillPic) { stillPic.style.setProperty('--fx', (s.focus[0] * 100) + '%'); stillPic.style.setProperty('--fy', (s.focus[1] * 100) + '%'); }
  }
  function selectStill(i) {
    st.still = i;
    showStillElement(i);
    return textureFor(i).then(function (t) {
      if (st.still !== i) return;
      tex = t;
      focus = STILLS[i].focus;
      invalidate();
    }, function () { /* keep the picture that is showing */ });
  }

  // ---------------------------------------------------------------- size
  function measure() {
    var r = canvas.getBoundingClientRect();
    var d = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var W = Math.max(1, Math.round(r.width * d)), H = Math.max(1, Math.round(r.height * d));
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    dprX = W / Math.max(1, r.width);
    var s = stageEl.getBoundingClientRect();
    stage = [s.left - r.left, s.top - r.top, Math.max(1, s.width), Math.max(1, s.height)];
    lens.r = clamp(0.2 * Math.min(stage[2], stage[3]) + 40, 90, 200);
    invalidate();
  }

  // ---------------------------------------------------------------- frames, only when something moves
  var raf = 0, tPrev = 0, lastDom = 0, drawnOnce = false, frameWaiters = [];
  function invalidate() {
    if (!raf && ready && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function sweepAt(now) { return clamp(101 * Math.sin(2 * Math.PI * (now - sweepT0) / SWEEP_MS), -100, 100); }
  function easeLens(dt) {
    var instant = reduceMq.matches;
    var kp = instant ? 1 : 1 - Math.exp(-dt / 60);
    var ka = instant ? 1 : 1 - Math.exp(-dt / 150);
    lens.x += (lens.tx - lens.x) * kp;
    lens.y += (lens.ty - lens.y) * kp;
    lens.amt += (lens.tamt - lens.amt) * ka;
    var done = Math.abs(lens.tx - lens.x) < 0.2 && Math.abs(lens.ty - lens.y) < 0.2 && Math.abs(lens.tamt - lens.amt) < 0.003;
    if (done) { lens.x = lens.tx; lens.y = lens.ty; lens.amt = lens.tamt; }
    return !done;
  }
  function frame(now) {
    raf = 0;
    var dt = tPrev ? Math.min(64, now - tPrev) : 16;
    tPrev = now;
    var more = false;
    if (sweeping) { st.s = sweepAt(now); more = true; }
    if (easeLens(dt)) more = true;
    draw();
    if (now - lastDom > 90 || !more) { lastDom = now; syncReadouts(); }
    if (!drawnOnce) { drawnOnce = true; doc.classList.add('lab-ready'); }
    var w = frameWaiters; frameWaiters = [];
    w.forEach(function (f) { f(); });
    if (more) invalidate(); else tPrev = 0;
  }

  // ---------------------------------------------------------------- UI
  var ui = {
    p: $('[data-p]'), outP: $('[data-out-p]'),
    t: $('[data-t]'), outT: $('[data-out-t]'),
    rot: $('[data-rot]'), outRot: $('[data-out-rot]'),
    a: $('[data-a]'), outA: $('[data-out-a]'),
    follow: $('[data-follow]'), compare: $('[data-compare]'),
    sweep: $('[data-sweep]'),
    split: $('[data-split]'), grip: $('[data-split-grip]'),
    hudP: $('[data-hud-p]'), hudLens: $('[data-hud-lens]'),
    hide: $('[data-hide]'), show: $('[data-show]')
  };

  function fill(input) {
    var min = +input.min, max = +input.max, f = (+input.value - min) / (max - min);
    input.style.setProperty('--fill', 'calc(var(--thumb) / 2 + ' + f.toFixed(4) + ' * (100% - var(--thumb)))');
  }
  function syncReadouts() {
    var pt = pText(st.s);
    var full = pt.v + (pt.name ? ' · ' + pt.name : '');
    if (ui.outP) ui.outP.textContent = full;
    if (ui.p) {
      var rounded = String(Math.round(st.s));
      if (ui.p.value !== rounded) ui.p.value = rounded;
      ui.p.setAttribute('aria-valuetext', 'p ' + pt.v.replace('−', 'minus ').replace('∞', 'infinity') + (pt.name ? ', ' + pt.name : ''));
    }
    if (ui.hudP) ui.hudP.textContent = 'p ' + full;
    if (ui.hudLens) {
      if (lens.amt > 0.5 && !dragging) {
        var sl = st.s + (lensTarget() - st.s) * lens.amt;
        ui.hudLens.textContent = 'under the pointer p ' + pText(sl).v;
      } else ui.hudLens.textContent = hint;
    }
  }
  function syncControls() {
    if (ui.t) { ui.t.value = st.t; fill(ui.t); ui.outT.textContent = st.t + ' px'; }
    if (ui.rot) { ui.rot.value = st.rot; fill(ui.rot); ui.outRot.textContent = st.rot + '°'; }
    if (ui.a) { ui.a.value = st.a; fill(ui.a); ui.outA.textContent = (+st.a).toFixed(2); }
    if (ui.follow) ui.follow.checked = st.follow;
    if (ui.compare) ui.compare.checked = st.compare;
    $$('input[name="n"]').forEach(function (r) { r.checked = +r.value === st.n; });
    $$('input[name="palette"]').forEach(function (r) { r.checked = +r.value === st.palette; });
    $$('input[name="still"]').forEach(function (r) { r.checked = +r.value === st.still; });
    if (ui.split) {
      ui.split.hidden = !st.compare;
      ui.split.style.setProperty('--split', (st.split * 100).toFixed(2) + '%');
    }
    if (ui.grip) {
      var pc = Math.round(st.split * 100);
      ui.grip.setAttribute('aria-valuenow', String(pc));
      ui.grip.setAttribute('aria-valuetext', 'Original on the left ' + pc + ' percent');
    }
    syncReadouts();
  }

  function setSweep(on) {
    if (on === sweeping) return;
    sweeping = on;
    if (on) {
      var ph = Math.asin(clamp(st.s / 101, -1, 1));
      sweepT0 = performance.now() - ph / (2 * Math.PI) * SWEEP_MS;
    } else {
      st.s = Math.round(st.s);
    }
    if (ui.sweep) ui.sweep.setAttribute('aria-pressed', on ? 'true' : 'false');
    syncReadouts();
    invalidate();
  }

  function setSplit(v) {
    st.split = clamp(v, 0, 1);
    syncControls();
    invalidate();
  }

  function setHidden(on) {
    doc.classList.toggle('lab-hidden', on);
    if (ui.show) ui.show.hidden = !on;
    measure();
    if (on && ui.show) ui.show.focus();
    if (!on && ui.hide) ui.hide.focus();
  }

  function bindUi() {
    if (ui.p) ui.p.addEventListener('input', function () { setSweep(false); st.s = +ui.p.value; syncReadouts(); invalidate(); });
    if (ui.t) ui.t.addEventListener('input', function () { st.t = +ui.t.value; syncControls(); invalidate(); });
    if (ui.rot) ui.rot.addEventListener('input', function () { st.rot = +ui.rot.value; syncControls(); invalidate(); });
    if (ui.a) ui.a.addEventListener('input', function () { st.a = +ui.a.value; syncControls(); invalidate(); });
    if (ui.follow) ui.follow.addEventListener('change', function () { st.follow = ui.follow.checked; invalidate(); });
    if (ui.compare) ui.compare.addEventListener('change', function () { st.compare = ui.compare.checked; syncControls(); invalidate(); });
    if (ui.sweep) ui.sweep.addEventListener('click', function () { setSweep(!sweeping); });
    $$('input[name="n"]').forEach(function (r) { r.addEventListener('change', function () { if (r.checked) { st.n = +r.value; invalidate(); } }); });
    $$('input[name="palette"]').forEach(function (r) { r.addEventListener('change', function () { if (r.checked) { st.palette = +r.value; invalidate(); } }); });
    $$('input[name="still"]').forEach(function (r) { r.addEventListener('change', function () { if (r.checked) selectStill(+r.value); }); });
    if (ui.hide) ui.hide.addEventListener('click', function () { setHidden(true); });
    if (ui.show) ui.show.addEventListener('click', function () { setHidden(false); });

    // pointer lens: mouse and pen follow the hover; touch only while a finger is down on the picture
    function lensTo(e, snap) {
      var r = canvas.getBoundingClientRect();
      lens.tx = e.clientX - r.left;
      lens.ty = e.clientY - r.top;
      if (snap || lens.amt < 0.02) { lens.x = lens.tx; lens.y = lens.ty; }
      lens.tamt = 1;
      invalidate();
    }
    stageEl.addEventListener('pointermove', function (e) {
      if (dragging) return;
      if (e.pointerType === 'touch' && !touchDown) return;
      lensTo(e, false);
    });
    stageEl.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'touch' || dragging) return;
      if (e.target !== stageEl && !(e.target instanceof HTMLPictureElement) && e.target.tagName !== 'IMG') return;
      touchDown = true;
      try { stageEl.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
      lensTo(e, true);
    });
    function lensOff(e) {
      if (e.pointerType === 'touch') { if (!touchDown) return; touchDown = false; }
      lens.tamt = 0;
      invalidate();
    }
    stageEl.addEventListener('pointerup', function (e) { if (e.pointerType === 'touch') lensOff(e); });
    stageEl.addEventListener('pointercancel', lensOff);
    stageEl.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') lensOff(e); });

    // split handle: drag, or arrow keys
    if (ui.grip) {
      ui.grip.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        dragging = true;
        lens.tamt = 0;
        try { ui.grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        invalidate();
      });
      ui.grip.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        var r = canvas.getBoundingClientRect();
        setSplit((e.clientX - r.left - stage[0]) / stage[2]);
      });
      var end = function () { dragging = false; };
      ui.grip.addEventListener('pointerup', end);
      ui.grip.addEventListener('pointercancel', end);
      ui.grip.addEventListener('keydown', function (e) {
        var k = e.key, v = st.split;
        if (k === 'ArrowLeft' || k === 'ArrowDown') v -= 0.02;
        else if (k === 'ArrowRight' || k === 'ArrowUp') v += 0.02;
        else if (k === 'PageDown') v -= 0.1;
        else if (k === 'PageUp') v += 0.1;
        else if (k === 'Home') v = 0;
        else if (k === 'End') v = 1;
        else return;
        e.preventDefault();
        setSplit(v);
      });
    }


    window.addEventListener('resize', measure);
    document.addEventListener('visibilitychange', function () { tPrev = 0; invalidate(); });
    if (reduceMq.addEventListener) reduceMq.addEventListener('change', function () { if (reduceMq.matches) setSweep(false); });
  }

  // ---------------------------------------------------------------- boot, and a context that comes back
  function text(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.text();
    });
  }
  var fragSrc = null;
  function start(src) {
    prog = program(src);
    geometry();
    return textureFor(st.still).then(function (t) {
      tex = t;
      focus = STILLS[st.still].focus;
      ready = true;
      measure();
      syncControls();
      invalidate();
    });
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    ready = false;
    texCache = [];
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    stillMode();
  });
  canvas.addEventListener('webglcontextrestored', function () {
    if (!fragSrc) return;
    doc.classList.add('lab-live');
    drawnOnce = false;
    start(fragSrc).catch(stillMode);
  });

  bindUi();
  syncControls();
  Promise.all([text(ROOT + 'shaders/holder-dither.frag'), textureFor(0)])
    .then(function (res) {
      fragSrc = res[0];
      return start(fragSrc);
    })
    .then(function () {
      if (!reduceMq.matches) setSweep(true);
      // the other stills, one after another, so the picker answers at once
      var chain = Promise.resolve();
      for (var k = 1; k < STILLS.length; k++) (function (k) { chain = chain.then(function () { return textureFor(k); }).catch(function () {}); })(k);
    })
    .catch(function () { ready = false; stillMode(); });

  // ---------------------------------------------------------------- hooks for screen recording and the tone check
  function nextFrame() { return new Promise(function (res) { frameWaiters.push(res); invalidate(); }); }
  window.holderDither = {
    state: function () { var o = JSON.parse(JSON.stringify(st)); o.sweeping = sweeping; o.p = pText(st.s).v; return o; },
    // set({ s, n, t, rot, a, follow, palette, still, compare, split, sweep, lens: { x, y, amt } })
    set: function (o) {
      o = o || {};
      var waits = [];
      if (o.sweep !== undefined) setSweep(!!o.sweep);
      ['s', 'n', 't', 'rot', 'a', 'palette', 'split'].forEach(function (k) { if (o[k] !== undefined) st[k] = +o[k]; });
      if (o.follow !== undefined) st.follow = !!o.follow;
      if (o.compare !== undefined) st.compare = !!o.compare;
      if (o.still !== undefined && +o.still !== st.still) waits.push(selectStill(+o.still));
      if (o.lens) {
        lens.x = lens.tx = +o.lens.x; lens.y = lens.ty = +o.lens.y;
        lens.amt = lens.tamt = o.lens.amt !== undefined ? +o.lens.amt : 1;
      }
      syncControls();
      return Promise.all(waits).then(nextFrame).then(nextFrame);
    },
    // share of ink pixels (Eq. 1 hard step, black ink on white paper) for a constant input f = level
    inkFraction: function (o) {
      o = o || {};
      var size = o.size || 1024;
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
      var fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      draw({
        fb: fb, w: size, h: size, dpr: 1, stage: [0, 0, size, size],
        constF: o.level !== undefined ? o.level : 0.5, s: o.s !== undefined ? o.s : 0,
        n: o.n || 2, t: o.t || 16, theta: (o.rot || 0) * Math.PI / 180, a: o.a !== undefined ? o.a : 2,
        aa: o.aa ? 1 : 0, follow: 0, ink: [0, 0, 0], paper: [1, 1, 1], invert: 0, split: -1, lensAmt: 0
      });
      var px = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(t);
      var ink = 0, cov = 0, n = size * size;
      for (var i = 0; i < px.length; i += 4) {
        if (px[i] < 128) ink++;
        var c = px[i] / 255;
        cov += 1 - (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
      }
      invalidate();
      return { ink: ink / n, coverage: cov / n };
    },
    // GPU time of one full-canvas draw (timer query if the browser exposes it), else CPU-side
    // time to a finished frame (draw + 1 px read back)
    frameTime: function (frames) {
      frames = frames || 30;
      var ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      var samples = [];
      function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[s.length >> 1]; }
      if (!ext) {
        var one = new Uint8Array(4);
        for (var i = 0; i < frames; i++) {
          var t0 = performance.now();
          draw();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
          samples.push(performance.now() - t0);
        }
        return Promise.resolve({ method: 'cpu draw + readPixels', ms: median(samples), samples: samples.length, px: [canvas.width, canvas.height] });
      }
      return new Promise(function (resolve) {
        var pending = [], issued = 0;
        function tick() {
          if (issued < frames) {
            var q = gl.createQuery();
            gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
            draw();
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            pending.push(q);
            issued++;
          }
          pending = pending.filter(function (q) {
            if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
            if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) samples.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
            gl.deleteQuery(q);
            return false;
          });
          if (issued >= frames && !pending.length) {
            resolve({ method: 'EXT_disjoint_timer_query_webgl2', ms: median(samples), samples: samples.length, px: [canvas.width, canvas.height] });
          } else requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
    }
  };
})();
