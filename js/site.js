/* site.js: scroll reveals and rolling figures. The finished state is the CSS default;
   this file only adds .is-in when an element enters the viewport. */
(function () {
  'use strict';

  // rolling figures: each digit becomes a column of 0-9 that rolls to its value
  document.querySelectorAll('[data-roll]').forEach(function (el) {
    var first = el.firstChild;
    if (!first || first.nodeType !== 3) return;
    var text = first.nodeValue;
    var label = el.textContent.replace(/\s+/g, ' ').trim();
    var wrap = document.createElement('span');
    wrap.className = 'roll__digits';
    wrap.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (!/[0-9]/.test(ch)) { wrap.appendChild(document.createTextNode(ch)); continue; }
      var col = document.createElement('span');
      col.className = 'roll__col';
      var strip = document.createElement('span');
      strip.className = 'roll__strip';
      strip.style.setProperty('--d', ch);
      strip.style.setProperty('--i', i);   // the digits 0-9 are drawn by CSS (::before), not page text
      col.appendChild(strip);
      wrap.appendChild(col);
    }
    var sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = label;
    el.replaceChild(wrap, first);
    el.insertBefore(sr, wrap);
    var rest = el.querySelector('small');
    if (rest) rest.setAttribute('aria-hidden', 'true');
    el.classList.add('roll');
  });

  var targets = document.querySelectorAll('[data-reveal], [data-wipe], .roll');
  if (!('IntersectionObserver' in window)) {
    targets.forEach(function (el) { el.classList.add('is-in'); });
    return;
  }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add('is-in');
      io.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.01 });
  targets.forEach(function (el) { io.observe(el); });
})();
