// Keep notes out of chapter HTML: chapters can live in the offline cache.
// All offsets refer to the original paragraph text, never the comment count.
window.bookHighlights = function (options) {
  'use strict';
  const { article, api, t, reader, params } = options;
  const toolbar = document.getElementById('selection-actions');
  const share = document.getElementById('selection-share');
  const login = document.getElementById('selection-login');
  const blocks = Array.from(article.querySelectorAll('[data-p]'));
  const selection = window.getSelection();
  const chapterPath = '/api/chapter/' + reader.chapterId + '/highlights';
  let highlights = [];
  // The first GET can still be on the wire while the reader saves a note.
  const changed = new Set();
  let selected = null;

  function rawText(fragment) {
    fragment.querySelectorAll('.para-badge').forEach(node => node.remove());
    return fragment.textContent;
  }

  function passage(startPara, startOffset, endPara, endOffset) {
    const lines = [];
    for (let i = startPara; i <= endPara; i++) {
      const text = rawText(blocks[i].cloneNode(true));
      lines.push(text.slice(i === startPara ? startOffset : 0, i === endPara ? endOffset : undefined));
    }
    const quote = lines.join('\n');
    return quote.trim() ? { startPara, startOffset, endPara, endOffset, quote } : null;
  }

  // The selection may start or finish on an element boundary, span multiple
  // paragraphs and cross inline links, italics or search-result marks.
  function fromSelection() {
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer)) return null;
    const touched = blocks.filter(block => range.intersectsNode(block));
    if (!touched.length) return null;
    const first = touched[0];
    const last = touched[touched.length - 1];
    function offset(block, container, index, fallback) {
      if (!block.contains(container)) return fallback;
      const before = document.createRange();
      before.selectNodeContents(block);
      before.setEnd(container, index);
      return rawText(before.cloneContents()).length;
    }
    const start = offset(first, range.startContainer, range.startOffset, 0);
    const end = offset(last, range.endContainer, range.endOffset, rawText(last.cloneNode(true)).length);
    return passage(Number(first.dataset.p), start, Number(last.dataset.p), end);
  }

  let timer;
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      selected = fromSelection();
      toolbar.hidden = !selected;
      if (!selected) return;
      const suffix = '?peek=1&p=' + selected.startPara;
      if (share) share.dataset.share = suffix;
      if (login) login.href = '/login?next=' + encodeURIComponent(location.pathname + suffix);
    }, 100);
  });
  toolbar.addEventListener('mousedown', event => event.preventDefault());
  function dismiss() {
    toolbar.hidden = true;
    selection.removeAllRanges();
  }
  document.getElementById('selection-close').addEventListener('click', dismiss);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !toolbar.hidden) dismiss();
  });
  if (!reader.user) return;

  const dialog = document.getElementById('highlight-dialog');
  const form = document.getElementById('highlight-form');
  const note = document.getElementById('highlight-note');
  const save = document.getElementById('highlight-save');
  const remove = document.getElementById('highlight-delete');
  const error = document.getElementById('highlight-error');
  const panelHighlight = document.getElementById('panel-highlight');
  let editing;

  function edit(mark) {
    if (!mark) return;
    editing = highlights.find(item => item.startPara === mark.startPara && item.endPara === mark.endPara &&
      item.startOffset === mark.startOffset && item.endOffset === mark.endOffset) || mark;
    dismiss();
    document.getElementById('highlight-quote').textContent = editing.quote;
    note.value = editing.note || '';
    error.hidden = true;
    remove.hidden = !editing.id;
    dialog.showModal();
  }

  document.getElementById('selection-highlight').addEventListener('click', () => edit(selected));
  panelHighlight.addEventListener('click', () => {
    const n = Number(panelHighlight.dataset.para);
    edit(passage(n, 0, n, rawText(blocks[n].cloneNode(true)).length));
  });
  document.getElementById('highlight-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });

  async function change(deleting) {
    if (save.disabled) return;
    save.disabled = remove.disabled = true;
    document.getElementById('highlight-close').disabled = true;
    error.hidden = true;
    try {
      const url = editing.id ? '/api/highlights/' + editing.id : chapterPath;
      const { startPara, endPara, startOffset, endOffset } = editing;
      const data = editing.id ? { note: note.value } : { startPara, endPara, startOffset, endOffset, note: note.value };
      const result = await api(deleting ? 'DELETE' : editing.id ? 'PATCH' : 'POST', url, deleting ? undefined : data);
      changed.add(deleting ? editing.id : result.id);
      highlights = highlights.filter(item => item.id !== editing.id);
      if (!deleting) highlights.push(result);
      dialog.close();
      render();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      save.disabled = remove.disabled = false;
      document.getElementById('highlight-close').disabled = false;
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); change(false); });
  remove.addEventListener('click', () => {
    if (window.confirm(t('Delete this highlight and its note?'))) change(true);
  });

  // Wrap individual text runs. This preserves links, inline formatting,
  // overlapping highlights, search results and the paragraph buttons.
  function paint(block, start, end, item) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let offset = 0;
    const runs = [];
    while (walker.nextNode() && offset < end) {
      const node = walker.currentNode;
      if (node.parentElement.closest('.para-badge')) continue;
      const left = Math.max(0, start - offset);
      const right = Math.min(node.length, end - offset);
      if (left < right) runs.push({ node, left, right });
      offset += node.length;
    }
    for (const { node, left, right } of runs) {
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, right);
      const mark = document.createElement('mark');
      mark.className = 'user-highlight';
      mark.dataset.highlight = item.id;
      if (!node.parentElement.closest('a[href]')) {
        mark.setAttribute('role', 'button');
        mark.setAttribute('aria-label', t('Edit highlight') + ' · ' + range.toString());
        if (runs[0].node === node && start === item.startOffset && Number(block.dataset.p) === item.startPara) mark.tabIndex = 0;
      }
      if (item.note) mark.classList.add('has-note');
      range.surroundContents(mark);
    }
  }

  function render() {
    article.querySelectorAll('mark.user-highlight').forEach(mark => mark.replaceWith(...mark.childNodes));
    article.normalize();
    for (const item of highlights) {
      for (let i = item.startPara; i <= item.endPara; i++) {
        if (blocks[i]) paint(blocks[i], i === item.startPara ? item.startOffset : 0,
          i === item.endPara ? item.endOffset : Infinity, item);
      }
    }
  }

  function activate(event) {
    const mark = event.target.closest('.user-highlight');
    if (!mark || event.target.closest('a[href]') || !selection.isCollapsed) return;
    event.preventDefault();
    edit(highlights.find(item => item.id === Number(mark.dataset.highlight)));
  }
  article.addEventListener('click', activate);
  article.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') activate(event);
  });
  if (window.__BF_SAVED_COPY__) return;
  api('GET', chapterPath).then(data => {
    const loaded = data.highlights.filter(item => !changed.has(item.id));
    if (loaded.length) {
      highlights = loaded.concat(highlights);
      render();
    }
    const target = highlights.find(item => item.id === Number(params.get('highlight')));
    if (target) {
      const mark = article.querySelector('[data-highlight="' + target.id + '"]');
      if (mark) options.jumpTo(mark);
      if (params.get('edit') === '1') edit(target);
    }
  }).catch(() => { /* An unavailable notebook must not interrupt reading. */ });
};
