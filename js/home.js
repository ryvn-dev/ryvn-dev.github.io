/* home.js: the home page only. A few pixels of pointer parallax on the featured tile, the
   looping CSS motion of a tile paused while it is off screen, and the looping clips (the featured
   tile's, the restaurant's, the paper demo's) played only while their tile is on screen. Reduced
   motion: no parallax, each clip stays on its poster (the featured tile on its still). */
(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var fine = window.matchMedia('(hover: hover) and (pointer: fine)');

  var tile = document.querySelector('.tile--feature');
  if (tile) {
    var tx = 0, ty = 0, x = 0, y = 0, raf = 0, last = 0;
    var step = function (now) {
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      var k = 1 - Math.exp(-dt / 0.18);
      x += (tx - x) * k; y += (ty - y) * k;
      tile.style.setProperty('--px', x.toFixed(4));
      tile.style.setProperty('--py', y.toFixed(4));
      if (Math.abs(tx - x) > 0.001 || Math.abs(ty - y) > 0.001) raf = requestAnimationFrame(step);
      else { raf = 0; last = 0; }
    };
    var kick = function () { if (!raf) raf = requestAnimationFrame(step); };
    tile.addEventListener('pointermove', function (e) {
      if (reduce.matches || !fine.matches) return;
      var r = tile.getBoundingClientRect();
      tx = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      ty = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
      kick();
    });
    tile.addEventListener('pointerleave', function () { tx = 0; ty = 0; kick(); });
  }

  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { e.target.classList.toggle('is-off', !e.isIntersecting); });
    });
    document.querySelectorAll('[data-tile]').forEach(function (el) { io.observe(el); });

    // looping clips: nothing is fetched until a clip's tile is a quarter on screen (the tile, not the
    // video: the featured clip is cropped larger than its tile); reduced motion keeps the poster.
    // A clip gets .is-live once it plays (the featured one fades in over its still then).
    var clips = [].slice.call(document.querySelectorAll('video[data-loop]'));
    var seen = new Map();
    var sync = function (v) {
      if (seen.get(v) && !reduce.matches) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
      else if (!v.paused) v.pause();
    };
    var tileOf = function (v) { return v.closest('[data-tile]') || v; };
    var vio = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        clips.forEach(function (v) {
          if (tileOf(v) === e.target) { seen.set(v, e.isIntersecting && e.intersectionRatio >= 0.24); sync(v); }
        });
      });
    }, { threshold: 0.25 });
    clips.forEach(function (v) {
      vio.observe(tileOf(v));
      v.addEventListener('playing', function () { v.classList.add('is-live'); });
    });
    var onReduce = function () { clips.forEach(sync); };
    if (reduce.addEventListener) reduce.addEventListener('change', onReduce);
  }
})();
