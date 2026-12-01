/* space.js: the scroll-driven film on space/index.html.
   Raw WebGL2, no libraries. One fixed canvas draws the current still and,
   between beats, an iris cut: a small disc of light opens on something that is
   in the shot we leave (the sun, the ripple, the visor's reflection, the porthole)
   and grows into the next shot. At the end the sun on the limb blooms into the
   page's closing section.
   Native scrolling is untouched: the page scrolls, this reads scrollY and
   follows it with a lerp. Without WebGL2, or with reduced motion, nothing
   here runs and the stills stay stacked as plain images with the same text.
   Scene 01 also has a generated 5 s loop of the same shot (see "the opening clip"). */
(function () {
  'use strict';

  // ---------------------------------------------------------------- manifest
  // One line per still, in scroll order. Positions are image uv (0..1 from the
  // top left); radii are in image heights.
  //   focus    cover-fit anchor on wide screens; phone = anchor on tall screens
  //   sun      [x, y, glow, mist warmth]
  //   horizon  image v of the horizon (depth ramp and mist start there)
  //   mist     ground-mist amount
  //   par      pointer parallax [near, far], fraction of screen height
  //   hints    depth overrides [x, y, rx, ry, depth]; sky = 0, nearest ground = 1
  //   enter    [x, y, r]: the cut INTO this still puts this point at the centre of the
  //            iris; r > 0 is a circle round it (ripple rings, visor, porthole) that the
  //            iris frames while it grows, the picture scaled with it
  //   exit     [x, y, r, cx, cy]: the cut OUT of this still opens on this point; r > 0 is
  //            a circle centred (cx, cy) that the iris moves onto and pauses on, when the
  //            next still has no circle of its own
  // Measured from the images (scripted edge fits and sun centroids, then checked by eye).
  var STILLS = [
    { file: '01-plain',    size: [1672, 941], focus: [0.60, 0.5], phone: [0.86, 0.5], sun: [0.6930, 0.5648, 1.00, 1.0], horizon: 0.572, mist: 1.00, par: [0.008, 0.0012], hints: [[0.810, 0.585, 0.036, 0.115, 0.33]],
      enter: [0.6930, 0.5648, 0],      exit: [0.6930, 0.5648, 0] },        // the sun on the horizon
    { file: '02-ripple',   size: [1672, 941], focus: [0.62, 0.5], phone: [0.78, 0.5], sun: [0.7737, 0.0960, 0.80, 1.0], horizon: 0.105, mist: 0.55, par: [0.009, 0.0015], hints: [],
      enter: [0.7763, 0.3953, 0.3507], exit: [0.7763, 0.3953, 0] },        // the ripple centre; rings 0.35 across
    { file: '03-visor',    size: [1671, 941], focus: [0.62, 0.5], phone: [0.70, 0.5], sun: [0.6259, 0.3926, 0.45, 0.6], horizon: 0.630, mist: 0.35, par: [0.004, 0.0012], hints: [[0.72, 0.48, 0.30, 0.60, 0.80]],
      enter: [0.6960, 0.3379, 0.3188], exit: [0.6259, 0.3926, 0] },        // the visor; leaves from the sun in it
    { file: '04-porthole', size: [1671, 941], focus: [0.62, 0.5], phone: [0.77, 0.5], sun: [0.8354, 0.4350, 0.55, 0.0], horizon: 0.000, mist: 0.00, par: [0.006, 0.0010], hints: [[0.7696, 0.4060, 0.17, 0.30, 0.02]],
      enter: [0.7696, 0.4060, 0.2922], exit: [0.8354, 0.4350, 0.2922, 0.7696, 0.4060] }, // the porthole glass; leaves from the sun in it
    { file: '05-limb',     size: [1671, 941], focus: [0.62, 0.5], phone: [0.70, 0.5], sun: [0.6912, 0.5165, 0.90, 0.0], horizon: 0.520, mist: 0.00, par: [0.006, 0.0008], hints: [],
      enter: [0.6912, 0.5165, 0],      exit: [0.6912, 0.5165, 0] }         // the sun on the limb (and the bloom)
  ];
  var BASE = '../assets/space/';
  var SHADERS = '../shaders/';

  var HOLD = 0.36;          // part of each beat that holds the still before the iris starts
  var P1 = 0.42, P2 = 0.56, P3 = 0.93; // iris: grows to frame the circle by P1, holds on it to P2, fills the frame by P3
  var FIT = 0.97;           // at the hold, the circle in the next still fills this much of the iris
  var OVERSCAN = 0.975;     // a little picture outside the frame for parallax to use
  var MAX_DENSITY = 1.5;    // drawing-buffer px per CSS px; the stills are only 1672 px wide

  var doc = document.documentElement;
  var canvas = document.querySelector('[data-film-canvas]');
  var beats = [].slice.call(document.querySelectorAll('[data-beat]'));
  var endEl = document.querySelector('[data-film-end]');
  var reduceMq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;

  function stacked() {
    doc.classList.remove('sp-live', 'sp-ready', 'sp-ended');
  }
  if (!canvas || !beats.length || !doc.classList.contains('sp-live')) { stacked(); return; }

  var gl = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance'
  });
  if (!gl) { stacked(); return; }

  // ---------------------------------------------------------------- DOM bits
  var hud = {
    count: document.querySelector('[data-hud-count]'),
    place: document.querySelector('[data-hud-place]'),
    clock: document.querySelector('[data-hud-clock]'),
    tempLabel: document.querySelector('[data-hud-temp-label]'),
    temp: document.querySelector('[data-hud-temp]'),
    cue: document.querySelector('[data-hud-cue]')
  };
  var railLinks = [].slice.call(document.querySelectorAll('[data-rail] a'));
  beats.forEach(function (b) {
    b.querySelectorAll('.sp-ln').forEach(function (ln, k) {
      ln.firstElementChild.style.setProperty('--d', String(k * 85));
    });
  });

  // the colour the page ends on (the closing section's ground), linear, for the bloom
  function linear(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  var paper = [0.896, 0.896, 0.863];
  var paperHex = (getComputedStyle(document.body).getPropertyValue('--paper') || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(paperHex)) {
    paper = [1, 3, 5].map(function (k) { return linear(parseInt(paperHex.substr(k, 2), 16)); });
  }

  // ---------------------------------------------------------------- GL helpers
  var VERT = '#version 300 es\nin vec2 aPos; out vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';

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
      var name = info.name.replace(/\[0\]$/, '');
      u[name] = gl.getUniformLocation(p, info.name);
    }
    return { p: p, u: u };
  }

  // one big triangle covers the screen
  var vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  var vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // ---------------------------------------------------------------- pointer-trail targets
  var floatOK = !!gl.getExtension('EXT_color_buffer_float');
  function makeTarget(w, h) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (floatOK) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.clearColor(0.5, 0.5, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { t: t, f: f, w: w, h: h };
  }
  var sim = null;   // { a, b, tmp, low, w, h }
  function makeSim(cw, ch) {
    var long = 192;
    var w = cw >= ch ? long : Math.max(32, Math.round(long * cw / ch));
    var h = cw >= ch ? Math.max(32, Math.round(long * ch / cw)) : long;
    if (sim && sim.w === w && sim.h === h) return;
    if (sim) [sim.a, sim.b, sim.tmp, sim.low].forEach(function (x) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); });
    sim = { a: makeTarget(w, h), b: makeTarget(w, h), tmp: makeTarget(w, h), low: makeTarget(w, h), w: w, h: h, idle: 999 };
  }
  // the mist is worked out at a third of the resolution (space-mist.frag), then filtered up
  var mistT = null;
  function makeMist(cw, ch) {
    var w = Math.max(16, Math.ceil(cw / 3)), h = Math.max(16, Math.ceil(ch / 3));
    if (mistT && mistT.w === w && mistT.h === h) return;
    if (mistT) { gl.deleteTexture(mistT.t); gl.deleteFramebuffer(mistT.f); }
    mistT = makeTarget(w, h);
  }

  // ---------------------------------------------------------------- stills
  var ext = 'jpg';
  var first = beats[0].querySelector('img');
  if (first && /\.webp(\?|$)/i.test(first.currentSrc || '')) ext = 'webp';
  else {
    try {
      var c2 = document.createElement('canvas'); c2.width = c2.height = 1;
      if (c2.toDataURL('image/webp').indexOf('data:image/webp') === 0) ext = 'webp';
    } catch (e) { /* jpg */ }
  }

  var tex = STILLS.map(function () { return null; });
  var blank = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, blank);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([6, 8, 11, 255]));

  function loadStill(i) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () {
        (img.decode ? img.decode() : Promise.resolve()).catch(function () {}).then(function () {
          var t = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, t);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          tex[i] = t;
          resolve();
        });
      };
      img.onerror = reject;
      img.src = BASE + STILLS[i].file + '.' + ext;
    });
  }

  // ---------------------------------------------------------------- the opening clip
  // A generated loop of scene 01 (camera locked; the ground mist drifts and the sun's glow
  // breathes). The still is the first paint. Once the clip has a decoded frame it becomes scene
  // 01's texture, crossfading in from the still (the figure stands feet together in the clip,
  // mid-step in the still). It plays and uploads only while scene 01 is on screen, cut included,
  // and pauses when the tab is hidden. Save-Data keeps the still; reduced motion never gets here.
  // If it cannot load or play, the still stays. At the loop point the figure in the file shifts a
  // little (frame 119 to frame 0), so the last frame is kept in a second texture and dissolved
  // into the first ones instead of cutting.
  var CLIP = { file: '01-plain-loop.mp4', fade: 0.6, mist: 0.4, wrap: 0.35 };   // mist: shader mist kept over the clip
  var clip = null;            // { v, t, t2 (held at the loop point), w, h, has, fresh, last, mix, wrap, want, dead }
  var clipOK = false;         // set after the first paint
  var saveData = !!(navigator.connection && navigator.connection.saveData);

  function clipStart() {
    var v = document.createElement('video');
    if (saveData || !v.canPlayType('video/mp4')) { clip = { dead: true }; return; }
    v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true; v.controls = false;
    v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
    v.tabIndex = -1; v.disablePictureInPicture = true; v.preload = 'none';
    clip = { v: v, t: null, t2: null, w: 0, h: 0, has: false, fresh: false, last: -1, mix: 0, wrap: 1, want: false, dead: false };
    v.addEventListener('error', clipDead);
    if (v.requestVideoFrameCallback) {
      var onFrame = function () { clip.fresh = true; v.requestVideoFrameCallback(onFrame); };
      v.requestVideoFrameCallback(onFrame);
    }
    v.src = BASE + CLIP.file;
  }
  function clipDead() {
    if (!clip || clip.dead) return;
    clip.dead = true; clip.want = false;
    if (clip.v && !clip.v.paused) clip.v.pause();
  }
  // play while scene 01 shows, pause otherwise
  function clipSync(on) {
    if (on && !clip && clipOK) clipStart();
    if (!clip || clip.dead) return;
    if (reduceMq && reduceMq.matches) on = false;
    if (on === clip.want) return;
    clip.want = on;
    if (!on) { clip.v.pause(); return; }
    var pr = clip.v.play();
    if (pr && pr.catch) pr.catch(function (e) {
      if (e && e.name === 'AbortError') { if (clip.want) clip.want = false; }   // paused before it started: try again later
      else clipDead();                                                       // refused (autoplay) or unplayable
    });
  }
  // copy the current video frame into scene 01's texture when there is a new one
  function clipUpload() {
    var v = clip.v;
    if (v.readyState < 2 || !v.videoWidth) return;
    if (v.requestVideoFrameCallback ? !clip.fresh : (clip.has && v.currentTime === clip.last)) return;
    if (clip.mix >= 1 && v.currentTime + 1 < clip.last) {   // looped: keep the last frame, dissolve from it
      var held = clip.t; clip.t = clip.t2; clip.t2 = held; clip.wrap = 0;
    }
    clip.fresh = false; clip.last = v.currentTime;
    gl.activeTexture(gl.TEXTURE4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (!clip.t || clip.w !== v.videoWidth || clip.h !== v.videoHeight) {
      if (!clip.t) clip.t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, clip.t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, v);   // as the stills: sRGB, sampled linear
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      clip.w = v.videoWidth; clip.h = v.videoHeight;
    } else {
      gl.bindTexture(gl.TEXTURE_2D, clip.t);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, v);
    }
    gl.generateMipmap(gl.TEXTURE_2D);          // the shader reads blurred levels (halation, iris light)
    clip.has = true;
  }

  // ---------------------------------------------------------------- state
  var W = 1, H = 1, DPR = 1, quality = 1;
  var cssW = 1, cssH = 1;
  var scrollCur = window.scrollY || 0, scrollPrev = scrollCur, vel = 0;
  var trackTop = 0, beatH = 1, endTop = 0;
  var pointer = { x: 0, y: 0, tx: 0, ty: 0, last: -1e9, has: false };
  var paintPt = { x: 0, y: 0, px: 0, py: 0, moved: false, on: false };
  var running = false, raf = 0, t0 = performance.now(), tPrev = t0, tNow = 0;
  var progs = null;
  var ready = false;
  var shown = { text: -2, hud: -1, cue: null, ended: null, clock: '' };
  var frameMs = [];
  var clockBase = 6 * 3600 + 12 * 60 + 9;   // the mission clock starts at 06:12:09 on the first beat's day

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function easeOut3(x) { x = clamp(x, 0, 1); return 1 - Math.pow(1 - x, 3); }

  function cover(st, w, h) {
    var phone = w / h < 1;
    var f = phone ? st.phone : st.focus;
    var rx = st.size[0] / w, ry = st.size[1] / h;
    var m = Math.min(rx, ry);
    var sx = m / rx * OVERSCAN, sy = m / ry * OVERSCAN;
    return [sx, sy, (1 - sx) * f[0], (1 - sy) * f[1]];
  }
  // image uv -> screen uv (y down) under a cover fit
  function toScreen(uv, cov) { return [(uv[0] - cov[2]) / cov[0], (uv[1] - cov[3]) / cov[1]]; }

  function measure() {
    var r = canvas.getBoundingClientRect();
    cssW = Math.max(1, r.width); cssH = Math.max(1, r.height);
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    var d = Math.min(DPR, MAX_DENSITY) * quality;
    W = Math.max(1, Math.round(cssW * d)); H = Math.max(1, Math.round(cssH * d));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    makeSim(W, H);
    makeMist(W, H);
    var y = window.scrollY || 0;
    var b0 = beats[0].getBoundingClientRect();
    trackTop = b0.top + y;
    beatH = Math.max(1, b0.height);
    endTop = endEl ? endEl.getBoundingClientRect().top + y : trackTop + STILLS.length * beatH;
  }

  // ---------------------------------------------------------------- input
  window.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    pointer.tx = (e.clientX / cssW) * 2 - 1;
    pointer.ty = 1 - (e.clientY / cssH) * 2;
    pointer.last = performance.now();
    pointer.has = true;
    paintPt.x = e.clientX; paintPt.y = e.clientY; paintPt.moved = true;
    if (!paintPt.on) { paintPt.px = e.clientX; paintPt.py = e.clientY; paintPt.on = true; }
    if (!running) start();
  }, { passive: true });
  document.addEventListener('pointerleave', function () { paintPt.on = false; });
  window.addEventListener('scroll', function () { if (!running) start(); }, { passive: true });
  window.addEventListener('resize', function () { measure(); if (!running) start(); });
  window.addEventListener('load', function () { measure(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stop(); else start();
  });
  if (reduceMq) {
    var onReduce = function () { if (reduceMq.matches) { stop(); stacked(); } };
    if (reduceMq.addEventListener) reduceMq.addEventListener('change', onReduce);
    else if (reduceMq.addListener) reduceMq.addListener(onReduce);
  }
  canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); stop(); stacked(); });

  // ---------------------------------------------------------------- the cut
  // Everything in drawing-buffer px, y down, except where marked.
  // The iris opens on the outgoing still's exit point (C) as a small disc of light. Inside it
  // the incoming still is placed so its enter point sits at the iris centre, scaled so the
  // circle round that point stays framed by the iris while both grow. The centre (and the
  // picture with it, so they stay concentric) moves to a hold point (Hc) where the whole
  // circle is on screen, pauses there, then goes on to where the incoming still sits on its
  // own (bF) while the iris fills the frame.
  function irisFor(i, p, covA, covB) {
    var A = STILLS[i], B = STILLS[i + 1];
    var C = toScreen(A.exit, covA), bF = toScreen(B.enter, covB);
    var Cx = C[0] * W, Cy = C[1] * H, Fx = bF[0] * W, Fy = bF[1] * H;
    var perHA = H / covA[1], perHB = H / covB[1];          // px per image height
    var zA = 1 + 0.07 * smooth(p);                          // the shot we leave pushes in a little, about C
    var zHold = 1 + 0.07 * smooth(P1);
    var framed = B.enter[2] > 0, heldOnA = !framed && A.exit[2] > 0;
    var rHold = framed ? B.enter[2] * perHB / FIT
              : heldOnA ? A.exit[2] * perHA * zHold * 0.98
              : 0.3 * Math.min(W, H);
    var Hx, Hy;
    if (heldOnA) {
      // the circle in the outgoing still, where the push-in has moved it by the hold
      var hs = toScreen([A.exit[3], A.exit[4]], covA);
      Hx = Cx + (hs[0] * W - Cx) * zHold; Hy = Cy + (hs[1] * H - Cy) * zHold;
    } else {
      var m = 0.1 * H;                                      // clear of the edges and the scene rail
      Hx = Cx + (Fx - Cx) * 0.35; Hy = Cy + (Fy - Cy) * 0.35;
      Hx = W > 2 * (rHold + m) ? clamp(Hx, rHold + m, W - rHold - m) : W * 0.5;
      Hy = H > 2 * (rHold + m) ? clamp(Hy, rHold + m, H - rHold - m) : clamp(Hy, H * 0.3, H * 0.7);
    }
    // a small disc first, then growth that speeds up and settles on the circle
    var rDot = 6 * W / cssW;
    var R, cx, cy, w;
    if (p < P1) {
      R = Math.max(rDot * easeOut3(p / 0.05), rHold * Math.pow(smooth(p / P1), 1.4));
      w = smooth((p - 0.08) / (P1 - 0.08));
      cx = Cx + (Hx - Cx) * w; cy = Cy + (Hy - Cy) * w;
    } else if (p < P2) {
      R = rHold * (1 + 0.03 * (p - P1) / (P2 - P1));
      cx = Hx; cy = Hy;
    } else {
      R = -1;                                               // filled in below, needs the far corner
      w = smooth((p - P2) / (P3 - P2));
      cx = Hx + (Fx - Hx) * w; cy = Hy + (Fy - Hy) * w;
    }
    if (R < 0) {
      var far = 0;
      [[0, 0], [W, 0], [0, H], [W, H]].forEach(function (c) {
        far = Math.max(far, Math.sqrt((c[0] - cx) * (c[0] - cx) + (c[1] - cy) * (c[1] - cy)));
      });
      far += 8 + far * 0.04;
      R = rHold * 1.03 + (far - rHold * 1.03) * smooth((p - P2) / (P3 - P2));
    }
    // the incoming picture grows with the iris (so its circle stays framed) up to its own size
    var zB = framed ? clamp(R / rHold, 0.02, 1) : 1;
    var su = cx / W, sv = cy / H;                           // iris centre, screen uv
    return {
      cx: cx, cy: cy, R: R,
      mapA: [1 / zA, C[0] * (1 - 1 / zA), C[1] * (1 - 1 / zA)],
      mapB: [1 / zB, bF[0] - su / zB, bF[1] - sv / zB],
      light: 1 - smooth((p - 0.06) / 0.18),                // the opening is only light at first
      rim: smooth((p - 0.10) / 0.14) * (1 - smooth((p - 0.70) / 0.22))
    };
  }
  // how much of the frame the incoming picture covers (a coarse grid is plenty for the HUD)
  function coverage(cx, cy, R) {
    var n = 0, NX = 24, NY = 14, R2 = R * R;
    for (var a = 0; a < NX; a++) {
      var x = (a + 0.5) / NX * W - cx;
      for (var b = 0; b < NY; b++) {
        var y = (b + 0.5) / NY * H - cy;
        if (x * x + y * y < R2) n++;
      }
    }
    return n / (NX * NY);
  }

  function stillUniforms(st, cov) {
    var hints = [], depths = [];
    for (var j = 0; j < 3; j++) {
      var h = st.hints[j];
      if (h) { hints.push(h[0], h[1], h[2], h[3]); depths.push(h[4]); }
      else { hints.push(0, 0, 1, 1); depths.push(-1); }
    }
    return { cover: cov, size: st.size, sun: st.sun, ground: [st.horizon, st.mist, st.par[0], st.par[1]], hints: hints, depths: depths };
  }

  // ---------------------------------------------------------------- per frame
  function frame(now) {
    raf = 0;
    if (!running) return;
    var dt = Math.min(0.1, Math.max(0.001, (now - tPrev) / 1000));
    tPrev = now;
    tNow = (now - t0) / 1000;

    // smoothed scroll (the page itself scrolls natively)
    var target = window.scrollY || 0;
    scrollCur += (target - scrollCur) * (1 - Math.exp(-dt * 7.5));
    if (Math.abs(target - scrollCur) < 0.05) scrollCur = target;
    var v = (scrollCur - scrollPrev) / dt / cssH;           // screens per second
    scrollPrev = scrollCur;
    vel += (v - vel) * (1 - Math.exp(-dt * 10));

    var N = STILLS.length;
    var s = clamp((scrollCur - trackTop) / beatH, 0, N - 1);
    var i = Math.floor(s), f = s - i;
    if (i >= N - 1) { i = N - 1; f = 0; }
    var p = clamp((f - HOLD) / (1 - HOLD), 0, 1);
    if (p >= 1) { i += 1; p = 0; }
    if (p > 0 && !tex[i + 1]) p = 0;                         // next still not loaded yet: hold
    // the clip runs while any of scene 01 is on screen (the iris covers the frame by P3)
    clipSync(i === 0 && p < P3);
    if (clip && clip.has && i === 0) { clip.mix = Math.min(1, clip.mix + dt / CLIP.fade); clip.wrap = Math.min(1, clip.wrap + dt / CLIP.wrap); }
    // the ending: after the last still's hold, its sun blooms into the closing section,
    // complete by the time that section's top reaches the bottom of the screen
    var bloom = 0;
    if (i === N - 1) {
      var b0 = trackTop + (N - 1 + HOLD) * beatH;
      var b1 = Math.max(b0 + 0.25 * beatH, endTop - cssH);
      bloom = clamp((scrollCur - b0) / (b1 - b0), 0, 1);
    }

    // pointer: follows the mouse, drifts slowly on its own when the mouse rests
    var idle = clamp((now - pointer.last) / 1000 - 2.5, 0, 3) / 3;
    var driftX = Math.sin(tNow * 0.11) * 0.45 + Math.sin(tNow * 0.047 + 1.3) * 0.25;
    var driftY = Math.sin(tNow * 0.083 + 0.7) * 0.3;
    var tx = pointer.has ? pointer.tx + (driftX - pointer.tx) * smooth(idle) : driftX;
    var ty = pointer.has ? pointer.ty + (driftY - pointer.ty) * smooth(idle) : driftY;
    pointer.x += (tx - pointer.x) * (1 - Math.exp(-dt * 2.6));
    pointer.y += (ty - pointer.y) * (1 - Math.exp(-dt * 2.6));

    stepPaint(dt);
    var cov = draw(i, p, bloom);
    updateDom(i, p, s, cov, bloom);

    frameMs.push(dt * 1000);
    if (frameMs.length > 120) frameMs.shift();
    adapt();

    // fully bloomed and settled: the frame is plain paper, nothing left to draw until the page scrolls
    if (bloom >= 1 && scrollCur === target) { running = false; return; }
    raf = requestAnimationFrame(frame);
  }

  function stepPaint(dt) {
    var P = progs.paint, B = progs.blur;
    var sx = sim.w / cssW, sy = sim.h / cssH;
    var moved = paintPt.on && paintPt.moved;
    var fx = paintPt.px * sx, fy = (cssH - paintPt.py) * sy;
    var tx = paintPt.x * sx, ty = (cssH - paintPt.y) * sy;
    var radius = 0.085 * sim.h;
    var vx = 0, vy = 0;
    if (moved) {
      vx = clamp((tx - fx) / sim.h * 5.0, -0.35, 0.35);
      vy = clamp((ty - fy) / sim.h * 5.0, -0.35, 0.35);
      sim.idle = 0;
    } else {
      sim.idle += dt;
    }
    paintPt.px = paintPt.x; paintPt.py = paintPt.y; paintPt.moved = false;
    if (sim.idle > 4) return;                               // settled: nothing to simulate

    gl.viewport(0, 0, sim.w, sim.h);
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sim.b.f);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sim.low.t);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, sim.a.t);
    gl.uniform1i(P.u.uLow, 0);
    gl.uniform1i(P.u.uPrev, 1);
    gl.uniform2f(P.u.uTexel, 1 / sim.w, 1 / sim.h);
    gl.uniform4f(P.u.uFrom, fx, fy, moved ? radius : 0, 1);
    gl.uniform4f(P.u.uTo, tx, ty, moved ? radius : 0, 1);
    gl.uniform2f(P.u.uVelIn, vx, vy);
    gl.uniform1f(P.u.uPush, 6.0);
    gl.uniform3f(P.u.uDiss, 0.955, 0.94, 0.9);
    gl.uniform1f(P.u.uCurlScale, 0.09);
    gl.uniform1f(P.u.uCurlStrength, 3.0);
    gl.uniform1f(P.u.uMinDecay, floatOK ? 0 : 1.5 / 255);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    var tmp = sim.a; sim.a = sim.b; sim.b = tmp;

    // blur across, then down (atlas 5)
    gl.useProgram(B.p);
    gl.uniform1i(B.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sim.tmp.f);
    gl.bindTexture(gl.TEXTURE_2D, sim.a.t);
    gl.uniform2f(B.u.uDelta, 1 / sim.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, sim.low.f);
    gl.bindTexture(gl.TEXTURE_2D, sim.tmp.t);
    gl.uniform2f(B.u.uDelta, 0, 1 / sim.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // draws one frame; returns how much of the frame the incoming still covers
  function draw(i, p, bloom) {
    var S = progs.scene, u = S.u;
    var A = STILLS[i], Bst = STILLS[Math.min(i + 1, STILLS.length - 1)];
    var covA = cover(A, W, H), covB = cover(Bst, W, H);
    var iris = p > 0 ? irisFor(i, p, covA, covB)
      : { cx: W * 0.5, cy: H * 0.5, R: 0, mapA: [1, 0, 0], mapB: [1, 0, 0], light: 0, rim: 0 };
    var a = stillUniforms(A, covA), b = stillUniforms(Bst, covB);
    // scene 01's clip: k is how far the crossfade from the still has gone (0 still, 1 clip only);
    // vmix crossfades uTexA into uTexV: the still into the clip, or the held frame across the loop point
    var texA = tex[i] || blank, texV = blank, k = 0, vmix = 0;
    if (i === 0 && clip && clip.want) clipUpload();
    if (i === 0 && clip && clip.has) {
      k = smooth(clip.mix);
      a.ground[1] = A.mist * (1 - k * (1 - CLIP.mist));      // the clip has its own mist: less of ours over it
      if (k < 1) { texV = clip.t; vmix = k; }
      else {
        a.size = [clip.w, clip.h];
        if (clip.wrap < 1) { texA = clip.t2; texV = clip.t; vmix = smooth(clip.wrap); } else texA = clip.t;
      }
    }

    // pass 1: mist thickness for both stills, at a third of the resolution
    var M = progs.mist, m = M.u;
    gl.bindFramebuffer(gl.FRAMEBUFFER, mistT.f);
    gl.viewport(0, 0, mistT.w, mistT.h);
    gl.useProgram(M.p);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, sim.low.t);
    gl.uniform1i(m.uPaint, 2);
    gl.uniform2f(m.uMainRes, W, H);
    gl.uniform1f(m.uTime, tNow);
    gl.uniform4fv(m.uCover, a.cover.concat(b.cover));
    gl.uniform2fv(m.uTexSize, a.size.concat(b.size));
    gl.uniform4fv(m.uGround, a.ground.concat(b.ground));
    gl.uniform4fv(m.uHint, a.hints.concat(b.hints));
    gl.uniform3fv(m.uHintDepth, a.depths.concat(b.depths));
    gl.uniform3fv(m.uMapA, iris.mapA);
    gl.uniform3fv(m.uMapB, iris.mapB);
    gl.uniform1f(m.uIrisP, p);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // pass 2: the picture
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(S.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texA);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[Math.min(i + 1, STILLS.length - 1)] || blank);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, sim.low.t);
    gl.uniform1i(u.uTexA, 0);
    gl.uniform1i(u.uTexB, 1);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, mistT.t);
    gl.uniform1i(u.uPaint, 2);
    gl.uniform1i(u.uMist, 3);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, texV);
    gl.uniform1i(u.uTexV, 4);
    gl.uniform1f(u.uVidMix, vmix);

    gl.uniform2f(u.uRes, W, H);
    gl.uniform1f(u.uTime, tNow);
    gl.uniform1f(u.uGrainSeed, Math.floor(tNow * 24) % 997);
    gl.uniform1f(u.uScale, W / cssW);
    gl.uniform2f(u.uPointer, pointer.x, pointer.y);
    var stretch = clamp(vel * 0.006, -0.02, 0.02);
    gl.uniform2f(u.uVel, 0, Math.abs(stretch) < 0.0004 ? 0 : stretch);
    gl.uniform1f(u.uZoomBlur, p > 0 && p < 1 ? clamp(Math.abs(vel) * 0.02, 0, 0.035) : 0);
    gl.uniform1f(u.uFade, 1);

    gl.uniform4fv(u.uCover, a.cover.concat(b.cover));
    gl.uniform2fv(u.uTexSize, a.size.concat(b.size));
    gl.uniform4fv(u.uSun, a.sun.concat(b.sun));
    gl.uniform4fv(u.uGround, a.ground.concat(b.ground));
    gl.uniform4fv(u.uHint, a.hints.concat(b.hints));
    gl.uniform3fv(u.uHintDepth, a.depths.concat(b.depths));

    gl.uniform4f(u.uIris, iris.cx, H - iris.cy, iris.R, iris.light);
    gl.uniform1f(u.uIrisP, p);
    gl.uniform1f(u.uIrisRim, iris.rim);
    gl.uniform3fv(u.uMapA, iris.mapA);
    gl.uniform3fv(u.uMapB, iris.mapB);
    var bc = toScreen(A.exit, covA);
    gl.uniform3f(u.uBloom, bc[0] * W, (1 - bc[1]) * H, bloom);
    gl.uniform3fv(u.uPaper, paper);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    return p > 0 ? coverage(iris.cx, iris.cy, iris.R) : 0;
  }

  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }

  function updateDom(i, p, s, cov, bloom) {
    // copy: the leaving beat goes as soon as the iris starts; the next one arrives once the
    // next picture covers the frame. At the end the last copy goes as the sun starts to bloom.
    var text = bloom > 0.04 ? -1 : p < 0.06 ? i : (cov > 0.96 ? i + 1 : -1);
    var pivot = text >= 0 ? text : i + 0.5;
    if (text !== shown.text) {
      shown.text = text;
      beats.forEach(function (b, k) {
        b.setAttribute('data-state', k === text ? 'in' : (k < pivot ? 'above' : 'below'));
      });
    }
    // the counter turns over once the incoming picture covers more than half the frame
    var cur = cov > 0.5 ? i + 1 : i;
    if (cur !== shown.hud) {
      shown.hud = cur;
      var d = beats[cur].dataset;
      if (hud.count) hud.count.textContent = pad(cur + 1, 2);
      if (hud.place) hud.place.textContent = d.place || '';
      if (hud.tempLabel) hud.tempLabel.textContent = d.tempLabel || '';
      if (hud.temp) hud.temp.innerHTML = d.temp || '';
      railLinks.forEach(function (a, k) {
        if (k === cur) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current');
      });
    }
    // mission clock: day of the current beat, time running from page load
    if (hud.clock) {
      var secs = Math.floor(clockBase + tNow);
      var day = parseInt(beats[cur].dataset.day || '1', 10) + Math.floor(secs / 86400);
      var str = pad(day, 3) + ' · ' + pad(Math.floor(secs / 3600) % 24, 2) + ':' + pad(Math.floor(secs / 60) % 60, 2) + ':' + pad(secs % 60, 2);
      if (str !== shown.clock) { shown.clock = str; hud.clock.textContent = str; }
    }
    var cueOff = s > 0.04;
    if (hud.cue && cueOff !== shown.cue) { shown.cue = cueOff; hud.cue.classList.toggle('is-off', cueOff); }
    var ended = bloom > 0.5;
    if (ended !== shown.ended) { shown.ended = ended; doc.classList.toggle('sp-ended', ended); }
  }

  // keep 60 fps: if frames run long for a while, draw fewer pixels
  var adaptAt = 0;
  function adapt() {
    if (frameMs.length < 90 || tNow < 3 || tNow - adaptAt < 2) return;
    var sorted = frameMs.slice().sort(function (x, y) { return x - y; });
    var median = sorted[sorted.length >> 1];
    if (median > 21 && quality > 0.55) {
      quality = Math.max(0.55, quality * 0.85);
      adaptAt = tNow;
      frameMs.length = 0;
      measure();
    }
  }

  function start() {
    if (running || !ready || document.hidden) return;
    running = true;
    tPrev = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clipSync(false);
  }

  // ---------------------------------------------------------------- boot
  function text(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.text();
    });
  }
  Promise.all([text(SHADERS + 'space-scene.frag'), text(SHADERS + 'space-paint.frag'), text(SHADERS + 'space-blur.frag'), text(SHADERS + 'space-mist.frag'), loadStill(0)])
    .then(function (src) {
      progs = { scene: program(src[0]), paint: program(src[1]), blur: program(src[2]), mist: program(src[3]) };
      measure();
      ready = true;
      start();
      requestAnimationFrame(function () { requestAnimationFrame(function () { doc.classList.add('sp-ready'); clipOK = true; }); });
      // the rest, in scroll order
      var chain = Promise.resolve();
      for (var k = 1; k < STILLS.length; k++) (function (k) { chain = chain.then(function () { return loadStill(k); }).catch(function () {}); })(k);
    })
    .catch(function () { stop(); stacked(); });
})();
