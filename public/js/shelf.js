// A saved shelf may have been fetched with any tab, order or query. Derive
// the view from the current URL and the books on the page, even offline.
(function () {
  'use strict';
  const form = document.getElementById('shelf-tools');
  if (!form) return;
  const query = form.elements.q;
  const sort = form.elements.sort;
  const recent = form.querySelector('option[value="recent"]');
  const tabs = Array.from(document.querySelectorAll('.shelf-tabs [data-tab]'));
  const shelf = document.querySelector('.shelf');
  const cards = Array.from(shelf.querySelectorAll('.book-card'));
  const empty = document.getElementById('shelf-empty');
  const message = empty.querySelector('p');
  const count = document.getElementById('shelf-count');
  const title = document.getElementById('library-title');
  const collator = new Intl.Collator(document.documentElement.lang, { numeric: true, sensitivity: 'base' });
  let activeTab;
  let order;

  function defaultSort(key) {
    return key === 'reading' || key === 'friends' ? 'recent' : 'added';
  }

  function reorder() {
    if (!sort) return;
    const key = sort.value === 'recent' ? activeTab : sort.value;
    if (order === key) return;
    order = key;
    const added = (a, b) => b.dataset.added - a.dataset.added;
    if (['title', 'author', 'series'].includes(key)) {
      const names = new Map(cards.map(card => [card, card.querySelector('.book-' + key)?.textContent]));
      const compare = (a, b) => !a || !b ? Number(!a) - Number(!b) : collator.compare(a, b);
      cards.sort((a, b) => compare(names.get(a), names.get(b)) ||
        compare(a.querySelector('.book-title').textContent, b.querySelector('.book-title').textContent) || added(a, b));
    } else {
      cards.sort((a, b) => b.dataset[key] - a.dataset[key] || added(a, b));
    }
    cards.forEach((card, idx) => {
      if (shelf.children[idx] !== card) shelf.insertBefore(card, shelf.children[idx]);
    });
  }

  function linkTo(tab) {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    if (sort && (sort.value !== 'added' && sort.value !== 'recent' ||
        tab === activeTab && sort.value !== defaultSort(tab))) params.set('sort', sort.value);
    if (query.value.trim()) params.set('q', query.value.trim());
    return '/' + (params.toString() ? '?' + params : '') + '#library';
  }

  function apply() {
    const current = tabs.find(link => link.dataset.tab === activeTab);
    const terms = query.value.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/);
    let n = 0;
    cards.forEach(card => {
      card.hidden = !card.dataset.tabs.split(' ').includes(activeTab) ||
        !terms.every(word => card.dataset.search.includes(word));
      if (!card.hidden) n++;
    });
    count.textContent = (n === 1 ? count.dataset.one : count.dataset.many).replace('{count}', n);
    empty.hidden = n !== 0;
    message.textContent = query.value.trim() || !current ? message.dataset.noResults : current.dataset.empty;
    if (current) title.textContent = current.dataset.title;
    tabs.forEach(link => {
      if (link === current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
      link.href = linkTo(link.dataset.tab);
    });
  }

  function restore() {
    const params = new URLSearchParams(location.search);
    const requested = params.get('tab');
    const key = tabs.some(link => link.dataset.tab === requested) ? requested : 'all';
    if (activeTab !== key) {
      activeTab = key;
      shelf.dataset.view = form.elements.tab.value = key;
      if (recent) recent.hidden = defaultSort(key) !== 'recent';
      cards.forEach(card => {
        const cover = card.querySelector('.book-cover-link');
        if (cover.dataset.resume) cover.href = key === 'reading' ? cover.dataset.resume : cover.dataset.book;
        const detail = card.querySelector('.friends-reading');
        if (detail) detail.open = key === 'friends';
        const input = card.querySelector('input[name="tab"]');
        if (input) input.value = key;
      });
    }
    query.value = (params.get('q') || '').slice(0, 150);
    if (sort) {
      const chosen = params.get('sort');
      sort.value = Array.from(sort.options).some(o => o.value === chosen && !o.hidden) ? chosen : defaultSort(key);
      reorder();
    }
    apply();
  }

  function update() {
    history.replaceState(null, '', linkTo(activeTab));
    reorder();
    apply();
  }

  tabs.forEach(link => {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      if (link.dataset.tab !== activeTab) history.pushState(null, '', link.href);
      restore();
    });
  });
  form.addEventListener('submit', event => { event.preventDefault(); update(); });
  query.addEventListener('input', update);
  if (sort) sort.addEventListener('change', update);
  document.addEventListener('listschanged', apply);
  window.addEventListener('popstate', restore);
  window.addEventListener('pageshow', restore);
  restore();
}());
