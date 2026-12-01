/* review.js: the Pre-launch review page only (body.rv).
   1. Backdrops: hard-edge colour planes on a seeded quadtree, drawn as inline SVG. Nothing is fetched.
   2. Marks: as each finding is read (scrolled to, or reached with Tab) its severity tag stamps in,
      the title is highlighted and the margin note is written. The finished state is the CSS default;
      the head script only arms the "not yet drawn" state when motion is allowed.
   3. A severity filter on the report. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function reduced() { return !!(reduceQuery && reduceQuery.matches); }
  window.rvReady = true;

  /* ---------------- 1. backdrops ---------------- */

  var NS = 'http://www.w3.org/2000/svg';
  var PALETTES = {
    report: [
      ['#0b2a22', 3], ['#0f3b2e', 4], ['#174c3a', 4], ['#226048', 3], ['#2f7253', 3],
      ['#4f8c66', 2], ['#86b08a', 1.6], ['#c3d7b5', 1.2], ['#efe6cf', 0.9],
      ['#d9a63e', 0.7], ['#2c5a68', 1.3], ['#8fb7bd', 0.7]
    ],
    sheets: [
      ['#0b2a22', 2], ['#0f3b2e', 3], ['#174c3a', 3], ['#2f7253', 2], ['#86b08a', 1.4],
      ['#c3d7b5', 1.4], ['#efe6cf', 1.4], ['#d9a63e', 1.6], ['#b9862c', 0.8], ['#2c5a68', 1.4], ['#8fb7bd', 1]
    ]
  };

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function lum(hex) {
    var n = parseInt(hex.slice(1), 16);
    return (0.2126 * (n >> 16 & 255) + 0.7152 * (n >> 8 & 255) + 0.0722 * (n & 255)) / 255;
  }
  function picker(pal, rnd) {
    var total = pal.reduce(function (s, p) { return s + p[1]; }, 0);
    return function () {
      var r = rnd() * total;
      for (var i = 0; i < pal.length; i++) { r -= pal[i][1]; if (r <= 0) return pal[i][0]; }
      return pal[pal.length - 1][0];
    };
  }
  function el(name, attrs) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  function r2(v) { return Math.round(v * 100) / 100; }

  // one tile: a flat ground plus one hard-edge figure, turned by a multiple of 90 degrees
  function tile(g, x, y, s, rnd, pick) {
    var bg = pick(), fg = pick(), tries = 0;
    while ((fg === bg || Math.abs(lum(fg) - lum(bg)) < 0.12) && tries++ < 6) fg = pick();
    var t = el('g', { 'class': 'rv-tile' });
    t.appendChild(el('rect', { x: r2(x), y: r2(y), width: r2(s + 0.6), height: r2(s + 0.6), fill: bg }));
    var X = r2(x), Y = r2(y), S = r2(s), H = r2(s / 2), kind = rnd(), d;
    if (kind < 0.24) {            // quarter disc
      d = 'M' + X + ' ' + Y + 'h' + S + 'a' + S + ' ' + S + ' 0 0 1 ' + (-S) + ' ' + S + 'z';
      t.appendChild(el('path', { d: d, fill: fg }));
      if (rnd() < 0.45) {         // with an inner ring
        var q = r2(s * 0.56), third = pick();
        t.appendChild(el('path', { d: 'M' + X + ' ' + Y + 'h' + q + 'a' + q + ' ' + q + ' 0 0 1 ' + (-q) + ' ' + q + 'z', fill: third === fg ? bg : third }));
      }
    } else if (kind < 0.42) {     // half disc on an edge
      d = 'M' + X + ' ' + r2(y + s) + 'a' + H + ' ' + H + ' 0 0 1 ' + S + ' 0z';
      t.appendChild(el('path', { d: d, fill: fg }));
    } else if (kind < 0.56) {     // lens: two quarter arcs
      d = 'M' + X + ' ' + r2(y + s) + 'a' + S + ' ' + S + ' 0 0 1 ' + S + ' ' + (-S) + 'a' + S + ' ' + S + ' 0 0 1 ' + (-S) + ' ' + S + 'z';
      t.appendChild(el('path', { d: d, fill: fg }));
    } else if (kind < 0.70) {     // diagonal split
      d = 'M' + X + ' ' + Y + 'h' + S + 'L' + X + ' ' + r2(y + s) + 'z';
      t.appendChild(el('path', { d: d, fill: fg }));
    } else if (kind < 0.80) {     // disc
      t.appendChild(el('circle', { cx: r2(x + s / 2), cy: r2(y + s / 2), r: r2(s * 0.36), fill: fg }));
    } else if (kind < 0.90) {     // two bands
      t.appendChild(el('rect', { x: X, y: r2(y + s * 0.14), width: S, height: r2(s * 0.24), fill: fg }));
      t.appendChild(el('rect', { x: X, y: r2(y + s * 0.62), width: S, height: r2(s * 0.24), fill: fg }));
    }                             // else: the flat ground alone
    var rot = Math.floor(rnd() * 4) * 90;
    t.dataset.rot = rot;
    if (rot) t.style.transform = 'rotate(' + rot + 'deg)';
    g.appendChild(t);
    return t;
  }

  function cell(g, x, y, s, depth, rnd, pick, out) {
    var split = depth === 0 ? 0.62 : depth === 1 ? 0.22 : 0;
    if (rnd() < split) {
      var h = s / 2;
      cell(g, x, y, h, depth + 1, rnd, pick, out);
      cell(g, x + h, y, h, depth + 1, rnd, pick, out);
      cell(g, x, y + h, h, depth + 1, rnd, pick, out);
      cell(g, x + h, y + h, h, depth + 1, rnd, pick, out);
    } else {
      out.push({ node: tile(g, x, y, s, rnd, pick), x: x, y: y, s: s });
    }
  }

  function drawArt(box) {
    var stage = box.parentNode;
    var w = Math.round(stage.clientWidth), h = Math.round(stage.clientHeight);
    if (!w || !h) return null;
    var seed = parseInt(box.getAttribute('data-seed'), 10) || 1;
    var rnd = mulberry32(seed + w);   // same width, same picture; extra height only adds rows below
    var pick = picker(PALETTES[box.getAttribute('data-art')] || PALETTES.report, rnd);
    var base = w >= 1100 ? 184 : w >= 700 ? 148 : 112;
    var cols = Math.max(2, Math.round(w / base));
    var s = w / cols;
    var rows = Math.ceil(h / s);
    var id = 'rv-grain-' + box.getAttribute('data-art');

    var svg = el('svg', { width: w, height: h, viewBox: '0 0 ' + w + ' ' + h, preserveAspectRatio: 'xMidYMin slice', focusable: 'false' });
    var defs = el('defs', {});
    var f = el('filter', { id: id, x: '0', y: '0', width: '100%', height: '100%' });
    f.appendChild(el('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.8', numOctaves: '2', seed: String(seed % 97), stitchTiles: 'stitch' }));
    f.appendChild(el('feColorMatrix', { values: '0 0 0 0 0.06  0 0 0 0 0.09  0 0 0 0 0.07  0.55 0 0 0 -0.14' }));
    defs.appendChild(f);
    svg.appendChild(defs);
    var g = el('g', {});
    svg.appendChild(g);
    var tiles = [];
    for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) cell(g, c * s, r * s, s, 0, rnd, pick, tiles);
    svg.appendChild(el('rect', { width: '100%', height: '100%', filter: 'url(#' + id + ')' }));

    box.textContent = '';
    box.appendChild(svg);
    box.dataset.w = w; box.dataset.h = h;

    // tiles that are not hidden under the document card may turn, one at a time, slowly
    var doc = stage.querySelector('.rv-doc');
    var sr = stage.getBoundingClientRect(), dr = doc ? doc.getBoundingClientRect() : null;
    var dx0 = dr ? dr.left - sr.left : 0, dy0 = dr ? dr.top - sr.top : 0;
    return tiles.filter(function (t) {
      if (!dr) return true;
      return t.x + t.s < dx0 || t.x > dx0 + dr.width || t.y + t.s < dy0 || t.y > dy0 + dr.height;
    });
  }

  var arts = [].slice.call(document.querySelectorAll('.rv-art[data-art]'));
  arts.forEach(function (box) {
    var state = { turnable: drawArt(box) || [], visible: false, timer: 0 };
    var stage = box.parentNode;

    function turnOne() {
      if (reduced() || document.hidden || !state.visible || !state.turnable.length) return;
      var t = state.turnable[Math.floor(Math.random() * state.turnable.length)].node;
      var rot = (parseInt(t.dataset.rot, 10) || 0) + (Math.random() < 0.5 ? 90 : -90);
      t.dataset.rot = rot;
      t.style.transform = 'rotate(' + rot + 'deg)';
    }
    if (!reduced() && 'IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        state.visible = entries[0].isIntersecting;
      }).observe(stage);
      state.timer = window.setInterval(turnOne, 3400);
    }

    if ('ResizeObserver' in window) {
      var pending = 0;
      new ResizeObserver(function () {
        window.clearTimeout(pending);
        pending = window.setTimeout(function () {
          var w = Math.round(stage.clientWidth), h = Math.round(stage.clientHeight);
          if (String(w) === box.dataset.w && Math.abs(h - (parseInt(box.dataset.h, 10) || 0)) < 8) return;
          state.turnable = drawArt(box) || [];
        }, 180);
      }).observe(stage);
    }
  });

  /* ---------------- 2. marks on the report ---------------- */

  var report = document.getElementById('report');
  if (!report) return;
  var items = [].slice.call(report.querySelectorAll('.rv-f'));
  var armed = root.classList.contains('rv-arm') && !reduced() && 'IntersectionObserver' in window;

  if (!armed) {
    root.classList.remove('rv-arm');
  } else {
    var nextAt = 0;
    var mark = function (li) {
      if (li.dataset.queued) return;
      li.dataset.queued = '1';
      var now = Date.now(), at = Math.max(now, nextAt);
      nextAt = at + 170;
      window.setTimeout(function () { li.classList.add('is-marked'); }, at - now);
    };
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        mark(e.target);
        io.unobserve(e.target);
      });
    }, { rootMargin: '0px 0px -26% 0px', threshold: 0 });
    items.forEach(function (li) {
      io.observe(li);
      li.addEventListener('focus', function () { mark(li); });
    });
    if (reduceQuery && reduceQuery.addEventListener) {
      reduceQuery.addEventListener('change', function () {
        if (reduced()) items.forEach(function (li) { li.classList.add('is-marked'); });
      });
    }
  }

  /* ---------------- 3. severity filter ---------------- */

  var filter = report.querySelector('.rv-filter');
  var status = document.getElementById('filter-status');
  var bar = report.querySelector('.rv-report__bar');
  var groups = [].slice.call(report.querySelectorAll('.rv-report__group'));
  if (!filter) return;
  var buttons = [].slice.call(filter.querySelectorAll('button[data-sev]'));
  filter.hidden = false;
  report.classList.add('is-live');

  filter.addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-sev]');
    if (!b) return;
    var sev = b.getAttribute('data-sev');
    buttons.forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    var n = 0;
    items.forEach(function (li) {
      var show = sev === 'all' || li.getAttribute('data-sev') === sev;
      li.hidden = !show;
      if (show) n++;
    });
    groups.forEach(function (g) { g.hidden = !g.querySelector('.rv-f:not([hidden])'); });
    if (status) {
      status.textContent = sev === 'all'
        ? 'Showing all ' + n + ' findings.'
        : 'Showing ' + n + ' ' + sev + ' finding' + (n === 1 ? '' : 's') + '.';
    }
    // if the reader is already inside the report, bring its top back into view
    var top = report.getBoundingClientRect().top;
    if (top < 0) window.scrollTo({ top: window.pageYOffset + top, behavior: reduced() ? 'auto' : 'smooth' });
  });

  // a soft edge under the filter bar only while it is stuck to the top of the window
  var ticking = false;
  function checkStuck() {
    ticking = false;
    var rt = report.getBoundingClientRect();
    bar.classList.toggle('is-stuck', rt.top < -1 && rt.bottom > bar.offsetHeight + 40);
  }
  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; window.requestAnimationFrame(checkStuck); }
  }, { passive: true });
  checkStuck();
})();
