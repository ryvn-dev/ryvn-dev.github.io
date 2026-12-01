/* enquiries.js: the walkthrough window on the enquiries page (replaces js/evidence.js here).
   1. Pressing a field lights the words in the email it was taken from.
   2. Wide, tall screens with motion allowed: the window is pinned and the scroll position picks
      one of four states (fields filled, quotes found, route set, approve enabled). Native scroll only.
   3. Everywhere else (phones, short screens, reduced motion): the window shows its finished state
      and each step gets a copy of its own part of the window, stacked.
   Test hooks: ?step=1..4 holds one state (and scrolls to it when pinned); ?stacked forces layout 3. */
(function () {
  'use strict';

  var walk = document.querySelector('[data-walk]');
  if (!walk) return;
  var win = walk.querySelector('[data-win]');
  var track = walk.querySelector('[data-track]');
  var pin = walk.querySelector('[data-pin]');
  var note = walk.querySelector('[data-field-note]');
  var steps = [].slice.call(walk.querySelectorAll('[data-step]'));
  var rail = [].slice.call(walk.querySelectorAll('[data-go]'));
  var fields = [].slice.call(win.querySelectorAll('.fld'));
  var quotes = [].slice.call(win.querySelectorAll('.q[data-f]'));

  var params = new URLSearchParams(window.location.search);
  var held = parseInt(params.get('step'), 10);
  if (!(held >= 1 && held <= 4)) held = 0;
  var forceStacked = params.has('stacked');
  var wide = window.matchMedia('(min-width: 64rem) and (min-height: 45rem) and (prefers-reduced-motion: no-preference)');

  var pinned = false;
  var current = -1;
  var pinTop = 24;
  var queued = false;
  var ready = false;

  quotes.forEach(function (q, i) { q.style.setProperty('--qi', i); });

  /* ---------------------------------------------------------------- states */
  function stateClasses(el, n) {
    for (var k = 1; k <= 4; k++) el.classList.toggle('st-' + k, k <= n);
  }

  function show(n) {
    if (n === current) return;
    current = n;
    stateClasses(win, n);
    steps.forEach(function (li) {
      var on = Number(li.getAttribute('data-step')) === n;
      li.classList.toggle('is-on', on);
      if (on) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    rail.forEach(function (b) {
      if (Number(b.getAttribute('data-go')) === n) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    });
  }

  /* ---------------------------------------------------------------- 1. field -> quote */
  function quotesFor(key) {
    return quotes.filter(function (q) { return q.getAttribute('data-f').split(' ').indexOf(key) !== -1; });
  }

  fields.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-key');
      var on = btn.getAttribute('aria-pressed') !== 'true';
      fields.forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
      quotes.forEach(function (q) { q.classList.remove('is-lit'); });
      if (!on) { note.textContent = 'Press a field to see its quote.'; return; }
      btn.setAttribute('aria-pressed', 'true');
      var label = btn.querySelector('.k').textContent;
      var found = quotesFor(key);
      if (!found.length) {
        note.textContent = label + ': the email does not say, so the field stays empty.';
        return;
      }
      found.forEach(function (q) { q.classList.add('is-lit'); });
      note.textContent = label + ' quote, found in the email: "' + found[0].textContent + '"';
    });
  });

  /* ---------------------------------------------------------------- 2. pinned walkthrough */
  function range() { return Math.max(1, track.offsetHeight - pin.offsetHeight); }

  function progress() {
    var p = (pinTop - track.getBoundingClientRect().top) / range();
    return Math.min(1, Math.max(0, p));
  }

  function update() {
    queued = false;
    if (!pinned || !ready) return;
    var p = progress();
    walk.style.setProperty('--p', p.toFixed(4));
    if (!held) show(Math.min(4, 1 + Math.floor(p * 4)));
  }

  function onScroll() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(update);
  }

  // the page offset at which step n sits in the middle of its stretch of scroll
  function offsetFor(n) {
    var trackTop = track.getBoundingClientRect().top + window.pageYOffset;
    return Math.round(trackTop - pinTop + range() * ((n - 1) / 4 + 0.125));
  }

  rail.forEach(function (b) {
    b.addEventListener('click', function () {
      var n = Number(b.getAttribute('data-go'));
      if (held) held = n;
      show(n);
      if (pinned) window.scrollTo({ top: offsetFor(n), behavior: 'smooth' });
    });
  });

  function measurePin() {
    pin.style.removeProperty('--pin-top');
    pinTop = Math.max(16, Math.round((window.innerHeight - pin.offsetHeight) / 2));
    pin.style.setProperty('--pin-top', pinTop + 'px');
  }

  /* ---------------------------------------------------------------- 3. stacked: each step gets its part */
  var built = false;
  var parts = { 1: '.draft__fields', 2: '.mail__body', 3: '.route', 4: '.approve' };

  function buildShots() {
    if (built) return;
    built = true;
    steps.forEach(function (li) {
      var n = Number(li.getAttribute('data-step'));
      var src = win.querySelector(parts[n]);
      var inner = li.querySelector('.wstep__inner');
      if (!src || !inner) return;
      var copy = src.cloneNode(true);
      copy.removeAttribute('role');
      copy.removeAttribute('aria-label');
      [].forEach.call(copy.querySelectorAll('[aria-pressed]'), function (el) { el.removeAttribute('aria-pressed'); });
      [].forEach.call(copy.querySelectorAll('.is-lit'), function (el) { el.classList.remove('is-lit'); });
      [].forEach.call(copy.querySelectorAll('button'), function (el) { el.setAttribute('tabindex', '-1'); });
      var shot = document.createElement('div');
      shot.className = 'wshot';
      shot.setAttribute('aria-hidden', 'true');
      shot.setAttribute('inert', '');
      stateClasses(shot, n);
      shot.appendChild(copy);
      inner.appendChild(shot);
    });
  }

  /* ---------------------------------------------------------------- choose the layout */
  function apply() {
    var want = !forceStacked && wide.matches;
    walk.classList.toggle('is-stack', !want);
    walk.classList.toggle('is-pin', want);
    if (want) {
      measurePin();
      // a pinned panel taller than the screen would hide part of the window: stack instead
      if (pin.offsetHeight > window.innerHeight - 24) {
        want = false;
        walk.classList.remove('is-pin');
        walk.classList.add('is-stack');
      }
    }
    pinned = want;
    if (!want) {
      buildShots();
      show(held || 4);
      return;
    }
    if (ready) update();
  }

  apply();

  if (pinned && !held) {
    // entrance: the draft starts empty, then Claude's values fill in
    show(0);
    window.setTimeout(function () { ready = true; update(); }, 420);
  } else {
    ready = true;
    if (pinned) update();
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () { apply(); onScroll(); });
  if (wide.addEventListener) wide.addEventListener('change', apply);

  // test hook: ?step=N scrolls to that step once the layout has settled
  window.addEventListener('load', function () {
    if (pinned) { measurePin(); update(); }
    if (held) {
      show(held);
      if (pinned) window.scrollTo(0, offsetFor(held));
    }
  });
})();
