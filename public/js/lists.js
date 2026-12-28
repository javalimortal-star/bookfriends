(function () {
  'use strict';
  document.addEventListener('submit', async function (event) {
    var form = event.target;
    if (!form.matches('form[data-list]')) return;
    event.preventDefault();
    var button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    try {
      var response = await fetch(form.action, {
        method: 'POST', headers: { Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form)),
      });
      if (!response.ok) throw new Error();
      var data = await response.json();
      button.setAttribute('aria-pressed', String(data.selected));
      form.elements.value.value = data.selected ? '0' : '1';
      var card = form.closest('.book-card');
      if (card) {
        var tabs = new Set(card.dataset.tabs.split(' '));
        if (data.selected) tabs.add(form.dataset.list);
        else tabs.delete(form.dataset.list);
        card.dataset.tabs = Array.from(tabs).join(' ');
        card.dispatchEvent(new CustomEvent('listschanged', { bubbles: true }));
      }
    } catch {
      window.alert(form.dataset.error);
    } finally {
      button.disabled = false;
    }
  });
}());
