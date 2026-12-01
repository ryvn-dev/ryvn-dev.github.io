/* source.js: on the graphics page, shows the header of the shader file behind the still glass picture.
   Same-origin fetch; without JS the link to the raw file stays. */
(function () {
  'use strict';
  var pre = document.querySelector('[data-shader-head]');
  var meta = document.querySelector('[data-shader-meta]');
  if (!pre || !window.fetch) return;
  fetch(pre.getAttribute('data-src'), { credentials: 'same-origin' })
    .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.text(); })
    .then(function (text) {
      var lines = text.split('\n');
      var end = lines.findIndex(function (l) { return /^precision\b/.test(l); });
      pre.textContent = lines.slice(0, end > 0 ? end : 40).join('\n').replace(/\s+$/, '');
      if (meta) meta.textContent = lines.length + ' lines of GLSL in the whole file; this is its opening comment.';
    })
    .catch(function () { /* keep the fallback text and the link */ });
})();
