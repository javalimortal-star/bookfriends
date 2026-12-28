const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lib = require('./lib');
const { writeTypesetEpub } = require('../made-up-epub');

// Exercise real glyph rendering without checking third-party fonts into git.
function systemFont(family) {
  const font = spawnSync('fc-match', ['-f', '%{file}', family], { encoding: 'utf8' }).stdout;
  const name = family === 'serif' ? 'Times New Roman.ttf' : 'Courier New.ttf';
  const file = [font, '/System/Library/Fonts/Supplemental/' + name,
    'C:/Windows/Fonts/' + (family === 'serif' ? 'times.ttf' : 'cour.ttf')].find(f => f && fs.existsSync(f));
  if (!file) throw new Error('No local ' + family + ' font available for the typography test');
  return fs.readFileSync(file);
}

async function renderedFonts(page) {
  await page.waitForSelector('#book-typography', { state: 'attached', timeout: 8000 });
  await page.evaluate(() => document.fonts.ready);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const fonts = {};
    for (const selector of ['h3.title', '.lead', '.first', '.para-badge']) {
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#chapter-content ' + selector });
      const { fonts: used } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      fonts[selector] = used.filter(f => f.isCustomFont && f.glyphCount).map(f => f.familyName);
    }
    return fonts;
  } finally {
    await session.detach();
  }
}

module.exports = async function typography({ browser, srv, seed, check, shot }) {
  const file = writeTypesetEpub(systemFont('serif'), systemFont('monospace'));
  const form = new FormData();
  form.append('epub', new Blob([fs.readFileSync(file)]), 'type.epub');
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
  const upload = await seed.owner.post('/upload', { body: form });
  const book = upload.headers.get('location').replace(/\/0$/, '');
  const html = await (await seed.owner.get(book + '/1')).text();
  const url = html.match(/data-typography-src="([^"]+)"/)[1];
  const plain = await (await seed.owner.get(book + '/4?peek=1')).text();
  check(!plain.includes('data-typography-src') && !plain.includes('/js/typography.js'), 'fonts: chapters with no book typefaces skip the font download');
  const privateFonts = await seed.owner.get(url);
  check(privateFonts.ok && privateFonts.headers.get('cache-control').includes('no-store') && (await seed.ana.get(url)).status === 404 &&
    (await fetch(srv.url + url)).status === 404, 'fonts: private fonts are restricted to the book owner');
  await seed.owner.post(book + '/visibility');
  const ctx = await browser.newContext({ ...lib.SMALL_PHONE, locale: 'pt-BR' });
  try {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('https://fonts.**', r => r.abort());
    await page.goto(srv.url + '/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.goto(srv.url + book + '/1?peek=1&p=0');
    const fonts = await renderedFonts(page);
    const script = fonts['.lead'][0];
    check(script && fonts['h3.title'][0] === script && fonts['.first'].some(f => f !== script),
      'fonts: Chromium draws a different book face for heading, first words and prose');
    check(!fonts['.para-badge'].length, 'fonts: the comment count stays in the interface font');
    await shot(page, 'book-fonts');
    await page.click('[data-badge-for="0"]');
    check((await page.textContent('#panel-quote')).trim().startsWith('One a.'), 'fonts: paragraph comments retain the formatted passage');
    await page.click('#panel-close');
    await page.click('#font-toggle');
    check(await page.getByRole('button', { name: 'Fontes do livro', pressed: true }).isVisible(), 'fonts: publisher option selected by default');
    await page.click('#size-plus');
    await page.click('#lh-plus');
    await page.click('[data-theme="sepia"]');
    check(await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.lead'));
      return style.fontSize === '21px' && style.lineHeight === '26px' && document.documentElement.classList.contains('theme-sepia');
    }), 'fonts: size, spacing and theme remain adjustable');
    await page.click('[data-font="sourceserif"]');
    await page.reload();
    check(await page.locator('.lead').evaluate(el => getComputedStyle(el).fontFamily.includes('Source Serif')) &&
      !await page.locator('#book-typography').count(), 'fonts: the chosen alternative survives a reload');
    const keepsLayout = () => page.locator('.first').evaluate(el => {
      const style = getComputedStyle(el);
      return style.textIndent === '21px' && style.textAlign === 'justify' && style.lineHeight === '26px';
    });
    check(await keepsLayout(), 'fonts: switching typefaces preserves the book layout and manual line spacing');
    await page.click('#font-toggle');
    await page.click('[data-font="publisher"]');
    check((await renderedFonts(page))['.lead'][0] === script, 'fonts: restoring publisher fonts takes effect immediately');
    await page.waitForFunction(async url => !!(await caches.match(url, { ignoreVary: true })), url);
    await ctx.setOffline(true);
    await page.reload();
    const offline = await renderedFonts(page);
    check(await page.evaluate(() => window.__BF_SAVED_COPY__) && offline['.lead'][0] === script,
      'fonts: the saved chapter uses the book fonts offline');
    check(await keepsLayout(), 'fonts: the saved chapter retains its alignment and indent offline');
    check(!errors.length, 'fonts: no browser errors ' + errors.join(', '));
  } finally {
    await ctx.close();
  }

  const degraded = await browser.newContext({ ...lib.PHONE, serviceWorkers: 'block' });
  try {
    const page = await degraded.newPage();
    await page.route('https://fonts.**', r => r.abort());
    await page.route('**/typography-v1.json', r => r.fulfill({ status: 503 }));
    await page.goto(srv.url + book + '/1');
    await page.waitForSelector('[data-font="publisher"]', { state: 'detached' });
    check(await page.locator('.first .lead').isVisible() && await page.locator('[data-font=opensans]').getAttribute('aria-pressed') === 'true',
      'fonts: when the font pack is unavailable the chapter remains readable');
    check(await page.locator('.first').evaluate(el => getComputedStyle(el).textIndent === '20px'),
      'fonts: the original indent remains available when fonts cannot load');
    await page.evaluate(() => localStorage.setItem('bf-reader-settings', JSON.stringify({ v: 2, font: 'inter' })));
    await page.reload();
    check(await page.locator('.lead').evaluate(el => getComputedStyle(el).fontFamily.includes('Inter')) &&
      await page.locator('[data-font=publisher]').count() === 1, 'fonts: older explicit typeface choices are preserved');
  } finally {
    await degraded.close();
  }
};
