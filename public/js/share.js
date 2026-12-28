// Public book links and links to a paragraph. Never include the current
// search, a comment panel or the reader's personal notes.
(function () {
  'use strict';
  document.querySelectorAll('[data-share]').forEach(function (btn) {
    var label = btn.querySelector('span');
    var original = label.textContent;
    var timer;
    function copied() {
      clearTimeout(timer);
      label.textContent = btn.dataset.copied;
      timer = setTimeout(function () { label.textContent = original; }, 2000);
    }
    btn.addEventListener('click', function () {
      var url = location.origin + (btn.dataset.path || location.pathname) + (btn.dataset.share || '');
      function manual() { window.prompt(btn.dataset.prompt, url); }
      function copy() {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(copied, manual);
        } else manual();
      }
      if (!navigator.share) return copy();
      navigator.share({ title: document.title, text: btn.dataset.text, url: url }).catch(function (err) {
        if (err && err.name !== 'AbortError') copy();
      });
    });
  });
}());
