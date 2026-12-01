/* evidence.js: on the enquiries page, pressing a field lights up the words in the email it was taken from. */
(function () {
  'use strict';
  var buttons = document.querySelectorAll('.field-btn');
  var note = document.querySelector('[data-field-note]');
  var quotes = document.querySelectorAll('.q[data-f]');
  if (!buttons.length || !note) return;

  function quotesFor(key) {
    return Array.prototype.filter.call(quotes, function (q) {
      return q.getAttribute('data-f').split(' ').indexOf(key) !== -1;
    });
  }

  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-key');
      var on = btn.getAttribute('aria-pressed') !== 'true';
      buttons.forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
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
})();
