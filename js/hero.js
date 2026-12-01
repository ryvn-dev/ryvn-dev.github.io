/* hero.js: runs shaders/hero.frag over the whole hero with plain WebGL2.
   One full-screen triangle, a handful of uniforms, no libraries.
   Anything that goes wrong leaves the still poster in place. */
(function () {
  'use strict';

  var hero = document.getElementById('hero');
  if (!hero) return;
  var canvas = hero.querySelector('.hero-canvas');
  var copy = hero.querySelector('.hero-copy');
  var hud = hero.querySelector('.hud');
  var modeEl = hero.querySelector('[data-hud-mode]');
  var fpsEl = hero.querySelector('[data-fps]');
  var btn = hero.querySelector('.hud-btn');
  var srcLink = hero.querySelector('.hud-src');
  var dialog = document.getElementById('hero-source');

  var SHADER_URL = 'shaders/hero.frag';
  var LEVELS = [1, 0.85, 0.72, 0.6, 0.5];        // render scale ladder, floor 0.5
  var forced = parseFloat(hero.getAttribute('data-force-scale'));   // testing: pin one render scale
  if (!(forced >= 0.25 && forced <= 1)) forced = 0;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var coarse = window.matchMedia('(pointer: coarse)');

  var gl = null, prog = null, U = {}, source = null;
  var raf = 0, running = false, userPaused = false, onScreen = true, started = false;
  var simTime = 0, lastNow = 0, frames = 0;
  var level = 0, spp = 1, sppMax = 1, failsAt = [0, 0, 0, 0, 0], lastChange = 0;
  var fpsWin = [], perfWin = [], fpsShownAt = 0;
  var ptr = [0.35, 0.2], ptrTarget = [0.35, 0.2], ptrRest = [0.35, 0.2], ptrSeen = -1e9;
  var center = [0, 0], fit = 1;
  var scroll = 0, scrollTarget = 0;                // how far the hero has scrolled away, 0..1 (eased)

  function setState(state, reason) {
    hero.setAttribute('data-state', state);
    if (reason) hero.setAttribute('data-reason', reason);
    var live = state === 'live' || state === 'paused';
    modeEl.textContent = state === 'live' ? 'live' : state === 'paused' ? 'paused' : 'still frame';
    fpsEl.parentNode.hidden = state !== 'live';
    if (live) {
      btn.hidden = false;
      btn.textContent = state === 'paused' ? 'Play' : 'Pause';
      btn.setAttribute('aria-label', state === 'paused' ? 'Play the live rendering' : 'Pause the live rendering');
    } else {
      // reduced motion: offer the live version on request; failures: nothing to play
      btn.hidden = reason !== 'reduced-motion';
      btn.textContent = 'Play';
      btn.setAttribute('aria-label', 'Play the live rendering');
    }
  }

  function poster(reason) {
    stopLoop();
    started = false;
    if (gl && reason !== 'context-lost' && reason !== 'reduced-motion') {
      var lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    }
    if (reason !== 'reduced-motion') { gl = null; prog = null; }
    setState('poster', reason);
  }

  // ------------------------------------------------------------------ GL setup
  var VERT = '#version 300 es\n' +
    'void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}';

  function compile(type, text) {
    var s = gl.createShader(type);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error('compile: ' + (gl.getShaderInfoLog(s) || '').slice(0, 200));
    }
    return s;
  }

  function initGL() {
    if (gl && prog) return true;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false, depth: false, stencil: false, antialias: false,
        premultipliedAlpha: false, preserveDrawingBuffer: false, desynchronized: false
      });
    } catch (e) { gl = null; }
    if (!gl) { poster('no-webgl2'); return false; }
    try {
      var p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, source));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link');
      prog = p;
    } catch (e) {
      hero.setAttribute('data-detail', String(e.message || e).slice(0, 200));
      poster('shader-failed');
      return false;
    }
    gl.useProgram(prog);
    gl.bindVertexArray(gl.createVertexArray());
    ['u_res', 'u_time', 'u_ptr', 'u_center', 'u_fit', 'u_spp', 'u_debug', 'u_scroll'].forEach(function (n) {
      U[n] = gl.getUniformLocation(prog, n);
    });
    gl.uniform1i(U.u_debug, 0);
    return true;
  }

  // ------------------------------------------------------------------ layout
  function dprCap() {
    var phone = coarse.matches && Math.min(screen.width, screen.height) < 820;
    return phone ? 1.25 : 1.5;
  }

  function resize() {
    if (!gl) return;
    var r = canvas.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    var scale = Math.min(window.devicePixelRatio || 1, dprCap()) * (forced || LEVELS[level]);
    var w = Math.max(1, Math.round(r.width * scale));
    var h = Math.max(1, Math.round(r.height * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    var k = w / r.width;

    // frame the scene in the space the text leaves free: right of the copy
    // on wide screens, between the copy and the HUD on narrow ones. Painting,
    // glass and shadow project to about 0.85 x 1.0 of u_fit (with the drift), centred.
    var c = copy.getBoundingClientRect(), u = hud.getBoundingClientRect();
    var L, R, T, B;
    if (r.width > 760) { L = c.right - r.left + 60; R = r.width - 28; T = 24; B = r.height - 24; }
    else { L = 12; R = r.width - 12; T = c.bottom - r.top + 12; B = u.top - r.top - 6; }
    var f = Math.max(140, Math.min((R - L) / 0.85, (B - T) / 1.0));
    center = [(L + R) / 2 * k, (r.height - (T + B) / 2) * k];
    fit = f * k;
    hero.setAttribute('data-render', w + 'x' + h + ' @' + (forced || LEVELS[level]) + ' spp' + spp);
  }

  // ------------------------------------------------------------------ loop
  function draw() {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(U.u_res, canvas.width, canvas.height);
    gl.uniform1f(U.u_time, simTime);
    gl.uniform2f(U.u_ptr, ptr[0], ptr[1]);
    gl.uniform2f(U.u_center, center[0], center[1]);
    gl.uniform1f(U.u_fit, fit);
    gl.uniform1i(U.u_spp, spp);
    gl.uniform1f(U.u_scroll, scroll);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // dynamic resolution: rolling frame time over ~20 ms steps the render scale
  // down (two steps if far over), down to 0.5, then drops the edge samples.
  // Comfortably at the display rate for 4 s steps back up; a level that
  // failed twice is not retried.
  function adapt(now) {
    if (forced || perfWin.length < 8 || now - lastChange < 500) return;
    var avg = mean(perfWin);
    if (avg > 20) {
      var n = avg > 45 ? 2 : 1, moved = false;
      while (n-- > 0) {
        if (level < LEVELS.length - 1) { failsAt[level]++; level++; moved = true; }
        else if (spp > 1) { spp = 1; moved = true; }
      }
      if (moved) changed(now);
    } else if (avg < 17.5 && perfWin.length >= 30 && now - lastChange > 4000) {
      if (spp < sppMax) { spp = sppMax; changed(now); }
      else if (level > 0 && failsAt[level - 1] < 2) { level--; changed(now); }
    }
  }
  function changed(now) { lastChange = now; perfWin.length = 0; resize(); }
  function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    var dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0;
    if (lastNow && frames > 3) {                     // skip the first frames (lazy shader compile)
      fpsWin.push(now - lastNow); if (fpsWin.length > 60) fpsWin.shift();
      perfWin.push(now - lastNow); if (perfWin.length > 40) perfWin.shift();
    }
    lastNow = now;
    simTime += dt;
    frames++;

    if (now - ptrSeen > 5000) { ptrTarget[0] = ptrRest[0]; ptrTarget[1] = ptrRest[1]; }
    var e = 1 - Math.exp(-dt / 0.5);                 // eased, ~0.5 s time constant
    ptr[0] += (ptrTarget[0] - ptr[0]) * e;
    ptr[1] += (ptrTarget[1] - ptr[1]) * e;
    scroll += (scrollTarget - scroll) * (1 - Math.exp(-dt / 0.14));   // follows the page, never drives it

    adapt(now);
    draw();

    if (frames === 2) setState('live');              // fade the canvas in over the poster
    if (now - fpsShownAt > 500 && fpsWin.length >= 10) {
      fpsShownAt = now;
      fpsEl.textContent = String(Math.round(1000 / mean(fpsWin)));
    }
  }

  function startLoop() {
    if (running || !gl) return;
    running = true; lastNow = 0; fpsWin.length = 0; perfWin.length = 0;
    raf = requestAnimationFrame(frame);
  }
  function stopLoop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0; running = false;
  }
  function update() {
    var go = started && !userPaused && onScreen && document.visibilityState === 'visible';
    if (go) startLoop(); else stopLoop();
  }

  function start() {
    if (started) return;
    getSource().then(function (text) {
      source = text;
      if (!initGL()) return;
      started = true; userPaused = false; frames = 0;
      spp = sppMax = (dprCap() > 1.25 && window.innerWidth > 900) ? 2 : 1;   // edge supersampling on desktop only
      readScroll(); scroll = scrollTarget;                   // a page opened mid-scroll starts where it is
      resize();
      update();
    }).catch(function () { poster('fetch-failed'); });
  }

  function getSource() {
    if (source) return Promise.resolve(source);
    return fetch(SHADER_URL, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.text();
    });
  }

  // ------------------------------------------------------------------ events
  btn.addEventListener('click', function () {
    if (!started) { start(); return; }                // reduced-motion opt-in
    userPaused = !userPaused;
    setState(userPaused ? 'paused' : 'live');
    if (userPaused) fpsEl.textContent = '0';
    update();
  });

  window.addEventListener('pointermove', function (ev) {
    var r = hero.getBoundingClientRect();
    if (ev.clientY < r.top || ev.clientY > r.bottom) return;
    ptrTarget[0] = Math.max(-1, Math.min(1, ((ev.clientX - r.left) / r.width) * 2 - 1));
    ptrTarget[1] = Math.max(-1, Math.min(1, 1 - ((ev.clientY - r.top) / r.height) * 2));
    ptrSeen = performance.now();
  }, { passive: true });

  // scrolling out of the hero orbits the camera and swings the key light (see main() in the shader).
  // Read-only and passive: the page scrolls as usual; reduced motion keeps the scene still.
  function readScroll() {
    var h = hero.offsetHeight || 1;
    scrollTarget = reduce.matches ? 0 : Math.max(0, Math.min(1, window.scrollY / h));
  }
  window.addEventListener('scroll', readScroll, { passive: true });

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) {
      onScreen = entries[entries.length - 1].isIntersecting;
      update();
    }).observe(hero);
  }
  document.addEventListener('visibilitychange', update);

  var resizeQueued = false;
  function queueResize() {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(function () { resizeQueued = false; resize(); if (gl && !running) draw(); });
  }
  if ('ResizeObserver' in window) new ResizeObserver(queueResize).observe(hero);
  window.addEventListener('resize', queueResize);
  window.addEventListener('orientationchange', queueResize);

  canvas.addEventListener('webglcontextlost', function () { poster('context-lost'); });

  function onReduceChange() {
    if (reduce.matches) poster('reduced-motion');
  }
  if (reduce.addEventListener) reduce.addEventListener('change', onReduceChange);

  // "view source": show the very file this page compiled, in a dialog.
  // Without JS (or without <dialog>) the link opens the raw file.
  if (dialog && typeof dialog.showModal === 'function') {
    var pre = dialog.querySelector('pre');
    var meta = dialog.querySelector('[data-src-meta]');
    srcLink.addEventListener('click', function (ev) {
      ev.preventDefault();
      getSource().then(function (text) {
        source = source || text;
        pre.textContent = text;
        meta.textContent = text.replace(/\n$/, '').split('\n').length + ' lines of GLSL ES 3.00';
        dialog.showModal();
        pre.scrollTop = 0;
      }).catch(function () { window.location.href = srcLink.href; });
    });
    dialog.addEventListener('click', function (ev) { if (ev.target === dialog) dialog.close(); });
  }

  // ------------------------------------------------------------------ go
  var webgl2 = typeof WebGL2RenderingContext !== 'undefined';
  if (reduce.matches) poster('reduced-motion');
  else if (!webgl2) poster('no-webgl2');
  else start();
})();
