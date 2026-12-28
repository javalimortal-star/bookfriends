// A single private, cacheable resource per book. Foliate resolves the EPUB's
// embedded fonts for this document; the page only uses local blob references
// and the narrow set of chapter rules compiled by src/epub/typography.js.
(function () {
  'use strict';
  var version = new URL(document.currentScript.src).searchParams.get('v');
  function fontBlob(base64) {
    if (Uint8Array.fromBase64) return new Blob([Uint8Array.fromBase64(base64)]);
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
    return new Blob([bytes]);
  }

  window.loadBookFonts = async function (url, css) {
    const [data, { EPUB }] = await Promise.all([
      fetch(url).then(response => {
        if (!response.ok) throw new Error('Book fonts unavailable');
        return response.json();
      }),
      import('/js/epub/' + version + '/epub.js'),
    ]);
    const book = await new EPUB({
      loadText: file => data.resources[file] || null,
      loadBlob: file => fontBlob(data.fonts[file]),
      getSize: () => 0,
    }).init();
    const style = document.createElement('style');
    try {
      const section = await book.sections[0].load();
      // Foliate owns the resulting object URLs. Release the base64 copy now,
      // especially on phones keeping more than one chapter in back/forward cache.
      data.fonts = null;
      const source = await fetch(section).then(response => response.text());
      const doc = new DOMParser().parseFromString(source, 'application/xhtml+xml');
      const faces = doc.querySelector('style').textContent;
      if (!faces.includes('url("blob:') || /url\((?!"blob:)/.test(faces)) throw new Error('Unresolved book font');
      style.id = 'book-typography';
      style.textContent = faces + '\n' + css;
      document.head.appendChild(style);
      // Re-anchor a bookmark only once both layout and the fonts have settled.
      await new Promise(resolve => requestAnimationFrame(resolve));
      await document.fonts.ready;
      const used = [...document.fonts].filter(f => /^BFBook\d+$/.test(f.family) && f.status !== 'unloaded');
      if (used.length && used.every(f => f.status === 'error')) throw new Error('Unsupported book fonts');
    } catch (err) {
      style.remove();
      book.destroy();
      throw err;
    }
    window.addEventListener('pagehide', event => {
      if (!event.persisted) book.destroy();
    });
  };
})();
