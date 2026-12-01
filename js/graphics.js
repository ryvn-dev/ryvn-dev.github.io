/* graphics.js: the graphics page only.
   1. The hero runs shaders/field.frag with plain WebGL2 over a still poster.
      Anything that goes wrong leaves the poster in place.
   2. The work index: a row opens in place on hover, keyboard focus or tap.
   Without JS, or with reduced motion, the poster stays and every row is open. */
(function () {
  'use strict';

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  field();
  rows();

  // ================================================================== the hero
  function field() {
    var hero = document.querySelector('[data-field]');
    if (!hero) return;
    var canvas = hero.querySelector('canvas');
    var copy = hero.querySelector('[data-copy]');
    var hud = hero.querySelector('[data-hud]');
    var head = document.querySelector('.gfx-head');
    var fig = hero.querySelector('[data-fig]');
    var cutEl = hero.querySelector('[data-fig-cut]');
    var stateEl = hero.querySelector('[data-hud-state]');
    var linesEl = hero.querySelector('[data-hud-lines]');
    var scaleEl = hero.querySelector('[data-hud-scale]');
    var btn = hero.querySelector('[data-hud-btn]');
    var SRC = hero.getAttribute('data-src');

    var LEVELS = [1, 0.85, 0.72, 0.6, 0.5];   // render scale ladder, floor 0.5
    var VIEW = 1.75;                          // view units across the solid's frame
    var coarse = window.matchMedia('(pointer: coarse)');

    var gl = null, prog = null, U = {}, source = null;
    var raf = 0, running = false, started = false, userPaused = false, onScreen = true;
    var level = 0, lastChange = 0, failsAt = [0, 0, 0, 0, 0], perf = [];
    var simTime = 0, lastNow = 0, frames = 0, readAt = 0;
    var ptr = [0, 0], ptrTarget = [0, 0], ptrSeen = -1e9;
    var scroll = 0, scrollTarget = 0;
    var box = { cx: 0, cy: 0, size: 1, w: 1, h: 1 }, k = 1, pitchCss = 7;
    var pose = [0, 0, 0], cut = 0, light = [0, 0];

    var REASONS = {
      'reduced-motion': 'Still frame: reduced motion is on',
      'no-webgl2': 'Still frame: this browser has no WebGL2',
      'context-lost': 'Still frame: the graphics context was lost',
      'shader-failed': 'Still frame: the shader did not compile',
      'fetch-failed': 'Still frame: the shader file did not load'
    };

    function setState(state, reason) {
      hero.setAttribute('data-state', state);
      hero.setAttribute('data-reason', reason || '');
      stateEl.textContent = state === 'live' ? 'Live' : state === 'paused' ? 'Paused' : (REASONS[reason] || 'Still frame');
      scaleEl.hidden = state !== 'live';
      if (state === 'live' || state === 'paused') {
        btn.hidden = false;
        btn.textContent = state === 'paused' ? 'Play' : 'Pause';
        btn.setAttribute('aria-label', (state === 'paused' ? 'Play' : 'Pause') + ' the background animation');
      } else {
        btn.hidden = reason !== 'reduced-motion';   // reduced motion: live only on request
        btn.textContent = 'Play';
        btn.setAttribute('aria-label', 'Play the background animation');
      }
    }

    function poster(reason) {
      stopLoop();
      started = false;
      if (gl && reason !== 'context-lost' && reason !== 'reduced-motion') {
        var lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
        gl = null; prog = null;
      }
      setState('poster', reason);
    }

    // ---------------------------------------------------------------- GL
    var VERT = '#version 300 es\n' +
      'void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}';

    function compile(type, text) {
      var s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      var log = (gl.getShaderInfoLog(s) || '').trim();
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error('compile: ' + log.slice(0, 300));
      }
      if (log) {
        hero.setAttribute('data-log', log.slice(0, 300));
        if (window.console) console.warn('field.frag: ' + log);
      }
      return s;
    }

    function initGL() {
      if (!gl) {
        try {
          gl = canvas.getContext('webgl2', {
            alpha: false, depth: false, stencil: false, antialias: false,
            premultipliedAlpha: false, preserveDrawingBuffer: false
          });
        } catch (e) { gl = null; }
        if (!gl) { poster('no-webgl2'); return false; }
      }
      try {
        var p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, source));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
        prog = p;
      } catch (e) {
        hero.setAttribute('data-log', String(e.message || e).slice(0, 300));
        poster('shader-failed');
        return false;
      }
      gl.useProgram(prog);
      gl.bindVertexArray(gl.createVertexArray());
      ['u_frame', 'u_pitch', 'u_pose', 'u_cut', 'u_light'].forEach(function (n) {
        U[n] = gl.getUniformLocation(prog, n);
      });
      return true;
    }

    // ---------------------------------------------------------------- layout
    // The solid sits in the space the text leaves free: right of the copy on
    // wide screens, between the top bar and the copy on narrow ones.
    function measure() {
      var r = hero.getBoundingClientRect();
      var c = copy.getBoundingClientRect(), u = hud.getBoundingClientRect(), t = head.getBoundingClientRect();
      var text = copy.firstElementChild.getBoundingClientRect();   // the headline: the copy box itself is padded
      var L, R, T, B;
      if (r.width >= 900) {
        L = c.right - r.left + 24; R = r.width - 24;
        T = t.bottom - r.top + 16; B = u.top - r.top - 16;
      } else {
        L = 8; R = r.width - 8;
        T = t.bottom - r.top + 4; B = text.top - r.top - 30;
      }
      box.w = r.width; box.h = r.height;
      box.size = Math.max(160, Math.min(R - L, (B - T) * 1.05));
      box.cx = (L + R) / 2;
      box.cy = (T + B) / 2;
      pitchCss = r.width >= 900 ? 7 : 6;
      hero.setAttribute('data-frame', [box.cx, box.cy, box.size, box.w, box.h].map(Math.round).join(','));
      // the drawn frame around the solid, in the overlay grid
      var f = box.size * 0.86;
      fig.style.left = Math.round(box.cx - f / 2) + 'px';
      fig.style.top = Math.round(box.cy - f / 2) + 'px';
      fig.style.width = Math.round(f) + 'px';
      fig.style.height = Math.round(f) + 'px';
      fig.classList.add('is-placed');
    }

    function dprCap() {
      return coarse.matches && Math.min(screen.width, screen.height) < 820 ? 1.5 : 2;
    }

    function resize() {
      measure();
      if (!gl) return;
      var scale = Math.min(window.devicePixelRatio || 1, dprCap()) * LEVELS[level];
      var w = Math.max(1, Math.round(box.w * scale));
      var h = Math.max(1, Math.round(box.h * scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      k = w / box.w;
      scaleEl.textContent = 'Render scale ' + LEVELS[level].toFixed(2);
    }

    // ---------------------------------------------------------------- frame
    function params() {
      pose[0] = 0.55 + simTime * 0.11 + ptr[0] * 0.35 + scroll * 1.3;   // spin
      pose[1] = 0.62 + ptr[1] * 0.18;                                    // tilt
      pose[2] = 0.3;                                                     // roll
      cut = 0.62 + 0.24 * Math.sin(simTime * 0.23) - scroll * 0.9;
      light[0] = -1.05 + ptr[0] * 0.9;                                   // follows the pointer
      light[1] = 1.0 + ptr[1] * 0.3;
    }

    function draw() {
      params();
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform3f(U.u_frame, box.cx * k, (box.h - box.cy) * k, box.size * k / VIEW);
      gl.uniform1f(U.u_pitch, pitchCss * k * (1 + 0.6 * scroll));
      gl.uniform3f(U.u_pose, pose[0], pose[1], pose[2]);
      gl.uniform1f(U.u_cut, cut);
      gl.uniform2f(U.u_light, light[0], light[1]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function readout() {
      var v = Math.abs(cut) < 0.005 ? 0 : cut;
      cutEl.textContent = (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2);
    }

    // dynamic resolution: rolling frame time over ~20 ms steps the render scale
    // down (two steps if far over); comfortably fast for 4 s steps it back up.
    // A level that failed twice is not retried.
    function adapt(now) {
      if (perf.length < 8 || now - lastChange < 500) return;
      var avg = mean(perf);
      if (avg > 20) {
        var n = avg > 45 ? 2 : 1, moved = false;
        while (n-- > 0 && level < LEVELS.length - 1) { failsAt[level]++; level++; moved = true; }
        if (moved) changed(now);
      } else if (avg < 17.5 && perf.length >= 30 && now - lastChange > 4000) {
        if (level > 0 && failsAt[level - 1] < 2) { level--; changed(now); }
      }
    }
    function changed(now) { lastChange = now; perf.length = 0; resize(); }
    function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s / a.length; }

    function step(now) {
      raf = requestAnimationFrame(step);
      var dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0;
      if (lastNow && frames > 3) { perf.push(now - lastNow); if (perf.length > 40) perf.shift(); }
      lastNow = now;
      simTime += dt;
      frames++;
      if (now - ptrSeen > 6000) { ptrTarget[0] = 0; ptrTarget[1] = 0; }
      var e = 1 - Math.exp(-dt / 0.6);
      ptr[0] += (ptrTarget[0] - ptr[0]) * e;
      ptr[1] += (ptrTarget[1] - ptr[1]) * e;
      scroll += (scrollTarget - scroll) * (1 - Math.exp(-dt / 0.25));
      adapt(now);
      draw();
      if (frames === 2) setState('live');
      if (now - readAt > 150) { readAt = now; readout(); }
    }

    function startLoop() {
      if (running || !gl || !prog) return;
      running = true; lastNow = 0; perf.length = 0;
      raf = requestAnimationFrame(step);
    }
    function stopLoop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0; running = false;
    }
    function update() {
      var go = started && !userPaused && onScreen && document.visibilityState === 'visible';
      if (go) startLoop(); else stopLoop();
    }

    function getSource() {
      if (source) return Promise.resolve(source);
      return fetch(SRC, { credentials: 'same-origin' }).then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.text();
      });
    }

    function start() {
      if (started) return;
      getSource().then(function (text) {
        source = text;
        linesEl.textContent = text.replace(/\n$/, '').split('\n').length + ' lines of GLSL';
        if (!initGL()) return;
        started = true; userPaused = false; frames = 0;
        resize();
        update();
      }).catch(function () { poster('fetch-failed'); });
    }

    // ---------------------------------------------------------------- events
    btn.addEventListener('click', function () {
      if (!started) { start(); return; }            // reduced motion: opt in
      userPaused = !userPaused;
      setState(userPaused ? 'paused' : 'live');
      update();
    });

    window.addEventListener('pointermove', function (ev) {
      var r = hero.getBoundingClientRect();
      if (ev.clientY < r.top || ev.clientY > r.bottom) return;
      ptrTarget[0] = Math.max(-1, Math.min(1, ((ev.clientX - r.left) / r.width) * 2 - 1));
      ptrTarget[1] = Math.max(-1, Math.min(1, 1 - ((ev.clientY - r.top) / r.height) * 2));
      ptrSeen = performance.now();
    }, { passive: true });

    function onScroll() {
      var r = hero.getBoundingClientRect();
      scrollTarget = Math.max(0, Math.min(1, -r.top / Math.max(1, r.height)));
    }
    window.addEventListener('scroll', onScroll, { passive: true });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
        update();
      }).observe(hero);
    }
    document.addEventListener('visibilitychange', update);

    var queued = false;
    function queueResize() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        resize();
        if (gl && prog && started && !running) draw();
      });
    }
    if ('ResizeObserver' in window) new ResizeObserver(queueResize).observe(hero);
    window.addEventListener('resize', queueResize);

    canvas.addEventListener('webglcontextlost', function (ev) {
      ev.preventDefault();                          // ask for it back
      prog = null;
      poster('context-lost');
    });
    canvas.addEventListener('webglcontextrestored', function () {
      if (reduce.matches || !source) return;
      if (!initGL()) return;
      started = true; frames = 0;
      resize();
      update();
    });

    if (reduce.addEventListener) {
      reduce.addEventListener('change', function () { if (reduce.matches) poster('reduced-motion'); });
    }

    // ---------------------------------------------------------------- go
    measure();
    onScroll();
    getSource().then(function (text) {
      linesEl.textContent = text.replace(/\n$/, '').split('\n').length + ' lines of GLSL';
    }).catch(function () { /* the link to the file stays */ });
    if (reduce.matches) poster('reduced-motion');
    else if (typeof WebGL2RenderingContext === 'undefined') poster('no-webgl2');
    else start();
  }

  // ================================================================== the index
  function rows() {
    var list = document.querySelector('[data-rows]');
    if (!list) return;
    var items = Array.prototype.slice.call(list.querySelectorAll('[data-row]'));
    if (!items.length) return;
    if (reduce.matches) { list.classList.add('is-static'); return; }   // every preview simply shown

    var hoverable = window.matchMedia('(hover: hover) and (pointer: fine)');
    var intent = 0, holdRaf = 0, lastPointer = '';
    window.addEventListener('pointerdown', function (ev) { lastPointer = ev.pointerType; }, { passive: true, capture: true });

    items.forEach(function (row) {
      var title = row.querySelector('[data-row-title]');
      var panel = row.querySelector('[data-row-panel]');
      var head = row.querySelector('.gfx-row__head');
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'gfx-row__toggle';
      b.setAttribute('aria-controls', panel.id);
      b.setAttribute('aria-expanded', 'false');
      title.parentNode.replaceChild(b, title);
      b.appendChild(title);
      row._btn = b;
      row._video = panel.querySelector('video');
      row._head = head;

      b.addEventListener('click', function (ev) {
        var open = row.classList.contains('is-open');
        // with a mouse, hover already opens rows: a click keeps it open. Keys and taps toggle.
        if (open && ev.detail > 0 && lastPointer === 'mouse' && hoverable.matches) return;
        choose(row, !open);
      });
      b.addEventListener('focus', function () {
        var kb = true;
        try { kb = b.matches(':focus-visible'); } catch (e) { /* older engines: treat as keyboard */ }
        if (kb) choose(row, true);
      });
      head.addEventListener('pointermove', function (ev) {
        if (!hoverable.matches || ev.pointerType !== 'mouse') return;
        clearTimeout(intent);
        if (row.classList.contains('is-open')) return;
        intent = setTimeout(function () { choose(row, true); }, 140);
      });
      head.addEventListener('pointerleave', function () { clearTimeout(intent); });
    });

    set(items[0], true);
    list.classList.add('is-live');

    function set(row, open) {
      row.classList.toggle('is-open', open);
      row._btn.setAttribute('aria-expanded', String(open));
      var v = row._video;
      if (!v) return;
      if (open) { var p = v.play(); if (p && p.catch) p.catch(function () { /* controls stay */ }); }
      else v.pause();
    }

    // open one row, close the rest; the chosen row's header stays where it
    // was on screen while rows above it fold away
    function choose(row, open) {
      if (open === row.classList.contains('is-open')) return;
      var top0 = row._head.getBoundingClientRect().top;
      items.forEach(function (r) { set(r, r === row ? open : false); });
      hold(row._head, top0);
    }

    function hold(el, top0) {
      cancelAnimationFrame(holdRaf);
      var until = performance.now() + 750;
      (function tick() {
        var dy = el.getBoundingClientRect().top - top0;
        if (Math.abs(dy) > 0.5) window.scrollBy(0, dy);
        if (performance.now() < until) holdRaf = requestAnimationFrame(tick);
      })();
    }
    function release() { cancelAnimationFrame(holdRaf); }
    window.addEventListener('wheel', release, { passive: true });
    window.addEventListener('touchstart', release, { passive: true });
    window.addEventListener('keydown', function (ev) {
      if (/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(ev.key)) release();
    });
  }
})();
