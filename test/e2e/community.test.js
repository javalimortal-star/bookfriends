// Independent of run.js: all accounts and books are disposable.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const lib = require('./lib');

let server, browser, people, book;

before(async () => {
  server = await lib.startServer();
  people = await lib.seed(server.url);
  book = '/book/' + people.pub;
  browser = await lib.chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.stop();
});

async function visit(t, route, email, view = lib.SMALL_PHONE) {
  const ctx = await browser.newContext({ ...view, locale: 'pt-BR', serviceWorkers: 'block' });
  const errors = [];
  t.after(async () => {
    await ctx.close();
    assert.deepEqual(errors, []);
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (err) => errors.push(err.message));
  if (email) await lib.login(page, server.url, email);
  await page.goto(server.url + route);
  return page;
}

test('a visitor signs in to comment and returns to the same paragraph without moving their bookmark', async (t) => {
  const page = await visit(t, book + '/15');
  await page.locator('[data-badge-for="4"]').click();
  await page.locator('#panel-form a').first().click();
  await page.fill('input[name=email]', 'ana@example.com');
  await page.fill('input[name=password]', lib.PASSWORD);
  await page.click('form[action="/login"] button[type=submit]');
  assert.equal(new URL(page.url()).pathname, book + '/15');
  assert.equal(await page.locator('#panel-title').textContent(), 'Parágrafo 5');
  assert.ok(await page.locator('#panel-form textarea').isVisible());
  await page.goto(server.url + '/');
  assert.equal(await page.locator('.continue-card').getAttribute('href'), book + '/10');
});

test('the phone comment sheet shows the original passage, retains focus and offers a direct link', async (t) => {
  const page = await visit(t, book + '/10', 'ana@example.com');
  const badge = page.locator('[data-badge-for="5"]');
  const original = await badge.evaluate(el => el.parentNode.textContent.slice(0, -1).trim());
  await badge.click();
  const sheet = page.locator('#comment-panel');
  assert.ok((await sheet.boundingBox()).height < lib.SMALL_PHONE.viewport.height * 0.9);
  assert.equal((await page.textContent('#panel-quote')).trim(), original);
  await page.keyboard.press('Tab');
  assert.ok(await sheet.evaluate(el => el.contains(document.activeElement)));
  await page.evaluate(() => { navigator.share = async (data) => { window.shared = data; }; });
  await page.click('#panel-share');
  const url = await page.evaluate(() => window.shared.url);
  assert.equal(url, server.url + book + '/10?peek=1&p=5');
  await page.keyboard.press('Escape');
  assert.ok(await sheet.isHidden());
  await page.goto(url);
  assert.ok(await page.isVisible('.search-target[data-p="5"]'));
  await page.click('#badges-toggle');
  assert.ok(await badge.isHidden());
  assert.ok(await page.isVisible('#badges-toggle svg'));
});

test('shelf and book show chapter percentages and stop recommending finished books to me and friends', async (t) => {
  const page = await visit(t, '/', 'ana@example.com');
  assert.match(await page.innerText('.continue-card'), /34%/); // 11 of 32
  await page.goto(server.url + book);
  assert.match(await page.innerText('.book-page-progress'), /34%/);
  await page.goto(server.url + book + '/31');
  await page.click('.book-end button');
  await page.goto(server.url + '/');
  assert.equal(await page.locator('.continue-card').count(), 0);
  assert.match(await page.innerText('.book-card'), /100%/);
  const friend = await visit(t, '/', 'pedro@example.com');
  assert.equal(await friend.locator('.book-card .friends-reading').count(), 0);
  await people.ana.post(book + '/unfinish');
  await page.reload();
  assert.equal(await page.locator('.continue-card').getAttribute('href'), book + '/31');
});

test('shelf search combines accent-insensitive author, title and series with personal bookmarks and friends', async (t) => {
  const page = await visit(t, '/', 'ana@example.com', lib.DESKTOP);
  await people.owner.post(book + '/edit', { form: { title: 'Drácula', author: 'Bram Stoker', series: 'Clássicos' } });
  await page.reload();
  const search = page.locator('#shelf-query');
  assert.ok(await search.isVisible());
  await search.fill('dracula stoker classicos');
  assert.equal(await page.locator('.book-card:visible').count(), 1);
  await search.fill('machado');
  assert.equal(await page.locator('.book-card:visible').count(), 0);
  assert.ok(await page.isVisible('#shelf-empty'));
  await search.fill('CLASSICOS');
  await page.click('[data-tab="friends"]');
  assert.match(await page.innerText('.book-card:visible'), /Pedro/);
  await page.reload();
  assert.equal(await search.inputValue(), 'CLASSICOS');
  await page.click('.nav-bookmarks');
  assert.equal(await page.innerText('#library-title'), 'Meus marcadores');
  assert.match(await page.innerText('.book-card:visible'), /Drácula/);
  await people.pedro.post('/settings/privacy', { form: {} });
  await page.click('[data-tab="friends"]');
  await page.reload();
  assert.equal(await page.locator('.book-card:visible').count(), 0);
  await people.pedro.post('/settings/privacy', { form: { share_progress: 1 } });
});

test('want-to-read and favorite lists are personal, independent, and survive new visits', async (t) => {
  const other = await lib.register(server.url, 'lia@example.com', 'Lia');
  const page = await visit(t, book, 'lia@example.com');
  const want = page.locator('[data-list="want"] button');
  const favorite = page.locator('[data-list="favorites"] button');
  assert.ok(await want.isVisible());
  await want.click();
  await page.waitForSelector('[data-list="want"] [aria-pressed="true"]');
  await favorite.click();
  await page.waitForSelector('[data-list="favorites"] [aria-pressed="true"]');
  await page.goto(server.url + '/?tab=want#library');
  assert.equal(await page.locator('.book-card:visible').count(), 1);
  await page.click('[data-tab="favorites"]');
  assert.equal(await page.locator('.book-card:visible').count(), 1);
  const ana = await visit(t, '/?tab=favorites', 'ana@example.com');
  assert.equal(await ana.locator('.book-card:visible').count(), 0);
  assert.equal((await other.post('/book/' + people.priv + '/list', { form: { list: 'favorites', value: '1' } })).status, 404);
  await page.goto(server.url + book + '/2');
  await page.goto(server.url + '/?tab=want#library');
  assert.equal(await page.locator('.book-card:visible').count(), 0);
  await page.click('[data-tab="favorites"]');
  await favorite.click();
  await page.waitForSelector('.book-card', { state: 'hidden' });
  await page.reload();
  assert.equal(await page.locator('.book-card:visible').count(), 0);
  await page.click('[data-tab="reading"]');
  assert.equal(await page.locator('.book-card:visible').count(), 1);
});

test('a text selection becomes a private highlight, can be edited from the notebook and removed', async (t) => {
  const page = await visit(t, book + '/10', 'pedro@example.com');
  const text = await page.locator('#chapter-content [data-p="4"]').evaluate(p => {
    const range = document.createRange();
    range.selectNodeContents(p);
    range.setEndBefore(p.querySelector('.para-badge'));
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (walker.currentNode.length > 32) {
        range.setStart(walker.currentNode, 2);
        range.setEnd(walker.currentNode, 30);
        break;
      }
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  assert.ok(await page.locator('#selection-highlight').count());
  await page.click('#selection-highlight');
  assert.equal(await page.textContent('#highlight-quote'), text);
  await page.fill('#highlight-note', 'Ideia para o clube');
  await page.click('#highlight-save');
  await page.waitForSelector('mark.user-highlight');
  await page.reload();
  assert.equal(await page.locator('mark.user-highlight').first().textContent(), text);
  await page.goto(server.url + '/highlights');
  assert.equal(await page.textContent('.private-note'), 'Ideia para o clube');
  await page.click('.notebook-entry a[href*="edit=1"]');
  await page.waitForSelector('#highlight-dialog[open]');
  await page.fill('#highlight-note', 'Texto revisado');
  await page.click('#highlight-save');
  await page.waitForSelector('#highlight-dialog', { state: 'hidden' });
  await page.locator('mark.user-highlight').first().click();
  assert.equal(await page.inputValue('#highlight-note'), 'Texto revisado');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#highlight-delete');
  await page.waitForSelector('mark.user-highlight', { state: 'detached' });
  await page.goto(server.url + '/highlights');
  assert.equal(await page.locator('.notebook-entry').count(), 0);
});

test('readers can react, change an emoji and undo it from the comment sheet', async (t) => {
  const page = await visit(t, book + '/3?peek=1&panel=3', 'ana@example.com');
  await page.fill('#panel-form textarea', 'Que capítulo!');
  await page.click('#panel-form button[type=submit]');
  await page.waitForSelector('#panel-list .comment');
  const comment = page.locator('#panel-list .comment').first();
  assert.ok(await comment.locator('.reaction-toggle').isVisible());
  await comment.locator('.reaction-toggle').click();
  await comment.locator('[data-emoji="❤️"]').click();
  await page.waitForSelector('#panel-list [data-emoji="❤️"][aria-pressed="true"]');
  await page.reload();
  await page.waitForSelector('#panel-list [data-emoji="❤️"][aria-pressed="true"]');
  await comment.locator('.reaction-toggle').click();
  await comment.locator('[data-emoji="😂"]').click();
  await page.waitForSelector('#panel-list [data-emoji="😂"][aria-pressed="true"]');
  await comment.locator('[data-emoji="😂"]').click();
  await page.waitForSelector('#panel-list [data-emoji]', { state: 'hidden' });
  assert.equal(await comment.locator('.vote-btn').count(), 2);
});

test('private goal controls and reader profiles work from the mobile menu and other readers’ names', async (t) => {
  const page = await visit(t, '/', 'pedro@example.com');
  await page.click('.nav-avatar');
  await page.click('a[href="/profile#goals"]');
  await page.fill('[name=monthly]', '3');
  await page.fill('[name=yearly]', '24');
  await page.click('#goals button');
  assert.match(await page.innerText('[data-period=monthly]'), /0 \/ 3/);
  await page.goto(server.url + book);
  await page.click('#rate button');
  await page.goto(server.url + '/profile');
  assert.match(await page.innerText('[data-period=monthly]'), /1 \/ 3 · 33%/);
  assert.match(await page.innerText('[data-period=yearly]'), /1 \/ 24 · 4%/);
  const viewer = await visit(t, book, 'ana@example.com');
  await viewer.locator('.rating-item a.comment-user', { hasText: 'Pedro' }).first().click();
  assert.equal(await viewer.innerText('main h1'), 'Pedro');
  assert.equal(await viewer.locator('#goals').count(), 0);
  await people.pedro.post(book + '/unfinish');
});

test('weekly invitations survive sign-in, joining and completion without finishing the book', async (t) => {
  const organizer = await visit(t, '/club', 'ana@example.com', lib.DESKTOP);
  await organizer.locator('.club-week a').last().click();
  const chosenWeek = new URL(organizer.url()).searchParams.get('week');
  await organizer.fill('#new-plan input[name=first]', '4');
  await organizer.fill('#new-plan input[name=last]', '8');
  // The EPUB starts with front matter. Entry 4 is actually “CHAPTER I”.
  await organizer.locator('#new-plan .chapter-preview').first().waitFor();
  assert.match(await organizer.locator('#new-plan .chapter-preview').first().textContent(), /CHAPTER I\b/);
  assert.match(await organizer.locator('#new-plan .chapter-preview').last().textContent(), /CHAPTER V\b/);
  await organizer.click('#new-plan button');
  await organizer.evaluate(() => { navigator.share = async data => { window.invite = data.url; }; });
  await organizer.click('.club-plan button[data-share]');
  const invite = await organizer.evaluate(() => window.invite);
  assert.match(invite, /\/club\/\d+$/);
  const member = await visit(t, new URL(invite).pathname);
  assert.equal(new URL(member.url()).pathname, '/login');
  await member.fill('input[name=email]', 'pedro@example.com');
  await member.fill('input[name=password]', lib.PASSWORD);
  await member.click('form[action="/login"] button[type=submit]');
  assert.equal(new URL(member.url()).searchParams.get('week'), chosenWeek);
  await member.click('form[action$="/join"] button');
  assert.equal(await member.locator('.club-member').count(), 2);
  assert.match(await member.innerText('.club-book'), /Capítulos 4–8/);
  await member.click('form[action$="/complete"] button');
  assert.match(await member.innerText('.club-members'), /Concluída/);
  await member.goto(server.url + '/');
  assert.ok(await member.isVisible('.continue-card'));
});

test('bookmarks sort by latest reading, resume by tapping the cover and open the right chapter', async (t) => {
  const owner = await visit(t, '/book/' + people.priv + '/3', lib.OWNER);
  await owner.goto(server.url + book + '/4');
  await owner.locator('.nav-bookmarks').click();
  assert.equal(await owner.locator('.book-card:visible').count(), 2);
  const cover = owner.locator('.book-card:visible .book-cover-link').first();
  assert.equal(await cover.getAttribute('href'), book + '/4');
  await cover.click();
  assert.equal(new URL(owner.url()).pathname, book + '/4');
});

test('registration preserves the chapter thread and sharing never exposes the owner’s private books', async (t) => {
  const visitor = await visit(t, book + '/9', null, lib.DESKTOP);
  await visitor.click('#chapter-comment-form .login-prompt a:last-of-type');
  await visitor.fill('[name=email]', 'davi@example.com');
  await visitor.fill('[name=password]', lib.PASSWORD);
  await visitor.click('form[action="/register"] button[type=submit]');
  assert.equal(visitor.url(), server.url + book + '/9?peek=1#comments');
  assert.ok(await visitor.isVisible('#chapter-comment-form textarea'));
  const owner = await visit(t, '/book/' + people.priv + '/3?panel=2', lib.OWNER);
  assert.ok(await owner.isVisible('#comment-panel'));
  assert.equal(await owner.locator('[data-share]').count(), 0);
  assert.ok(await owner.isVisible('#panel-highlight'));
});

test('a phone saves a whole paragraph, supports overlapping passages and keeps note text out of shared links', async (t) => {
  const page = await visit(t, book + '/9?peek=1&panel=2', 'ana@example.com', lib.PHONE);
  await page.tap('#panel-highlight');
  const passage = await page.textContent('#highlight-quote');
  assert.ok(passage.length > 10);
  await page.fill('#highlight-note', '<b>Somente eu</b>');
  await page.tap('#highlight-save');
  await page.waitForSelector('#highlight-dialog', { state: 'hidden' });
  await page.tap('#panel-close');
  const mark = page.locator('[data-p="2"] .user-highlight').first();
  await mark.waitFor();
  await page.evaluate(() => { navigator.share = async data => { window.shared = data; }; });
  // "O<small>NE</small> of the..." crosses three text runs.
  const selectAcrossMarkup = () => mark.evaluate(node => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    const end = node.closest('[data-p]').querySelectorAll('mark.user-highlight')[2];
    range.setEnd(end.firstChild, 7);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await selectAcrossMarkup();
  await page.tap('#selection-share');
  assert.deepEqual(await page.evaluate(() => window.shared.url), server.url + book + '/9?peek=1&p=2');
  assert.doesNotMatch(await page.evaluate(() => window.shared.text), /Somente/);
  await selectAcrossMarkup();
  await page.tap('#selection-highlight');
  assert.equal(await page.textContent('#highlight-quote'), 'ONE of the');
  await page.tap('#highlight-save');
  await page.waitForSelector('#highlight-dialog', { state: 'hidden' });
  await page.reload();
  await page.waitForSelector('[data-p="2"] mark.user-highlight mark.user-highlight');
  await page.goto(server.url + '/highlights');
  assert.ok((await page.innerText('main')).includes('<b>Somente eu</b>'));
  assert.equal(await page.locator('.notebook-entry').count(), 2);
});

test('a saved shelf keeps tabs, accent-insensitive search, sorting and history usable offline', async (t) => {
  const privateBook = '/book/' + people.priv;
  await people.owner.post(privateBook + '/edit', { form: { title: 'Água', author: 'Zélia', series: 'Coleção' } });
  await people.owner.get(privateBook + '/6');
  await people.owner.get(book + '/12');
  const ctx = await browser.newContext({ ...lib.PHONE, locale: 'pt-BR' });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await lib.login(page, server.url, lib.OWNER);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.goto(server.url + '/?tab=reading#library');
  await page.waitForFunction(async () => {
    const saved = await caches.match('/', { ignoreVary: true });
    return saved && (await saved.text()).includes('data-view="reading"');
  });
  await ctx.setOffline(true);
  await page.reload();
  assert.equal(await page.evaluate(() => window.__BF_SAVED_COPY__), true);
  const firstBook = () => page.locator('.book-card:visible .book-title').first().getAttribute('href');
  const sort = page.locator('#shelf-tools [name=sort]');
  assert.equal(await firstBook(), book);
  await page.selectOption('#shelf-tools [name=sort]', 'title');
  assert.equal(await firstBook(), privateBook);
  await sort.selectOption('author');
  assert.equal(await firstBook(), book);
  const query = page.locator('#shelf-query');
  await query.fill('zelia colecao');
  await query.press('Enter');
  assert.equal(await firstBook(), privateBook);
  await page.click('[data-tab="finished"]');
  assert.ok(await page.isVisible('#shelf-empty'));
  await page.goBack();
  assert.equal(await query.inputValue(), 'zelia colecao');
  assert.equal(await firstBook(), privateBook);
  assert.equal(await sort.inputValue(), 'author');
  await query.fill('');
  await sort.selectOption('recent');
  assert.equal(await firstBook(), book);
  await page.click('[data-tab="all"]');
  assert.equal(await firstBook(), privateBook);
});

// Hold a real response until a second action has already completed.
async function delayGet(t, page, pattern) {
  let release, resolve;
  const ready = new Promise(r => { resolve = r; });
  const held = new Promise(r => { release = r; });
  t.after(() => release());
  await page.route(pattern, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    resolve();
    await held;
    await route.fulfill({ response });
  });
  return {
    ready,
    async finish() {
      const loaded = page.waitForResponse(pattern);
      release();
      await (await loaded).finished();
      await page.evaluate(() => new Promise(requestAnimationFrame));
    },
  };
}

test('a late notebook load does not lose a highlight saved on a slow connection', { timeout: 15000 }, async (t) => {
  const page = await visit(t, '/', 'pedro@example.com');
  const request = await delayGet(t, page, '**/api/chapter/*/highlights');
  await page.goto(server.url + book + '/7?peek=1&panel=3');
  await request.ready;
  await page.click('#panel-highlight');
  await page.fill('#highlight-note', 'Ainda estou aqui');
  await page.click('#highlight-save');
  await page.waitForSelector('#highlight-dialog', { state: 'hidden' });
  await page.click('#panel-close');
  const mark = page.locator('[data-p="3"] .user-highlight').first();
  await mark.waitFor();
  await request.finish();
  await mark.click();
  await page.waitForSelector('#highlight-dialog', { timeout: 1500 });
  assert.equal(await page.inputValue('#highlight-note'), 'Ainda estou aqui');
});

test('opening a second paragraph never mixes the first discussion with the new excerpt', { timeout: 15000 }, async (t) => {
  const page = await visit(t, book + '/12?peek=1', 'ana@example.com');
  const chapterId = await page.evaluate(() => window.__READER__.chapterId);
  await people.pedro.post('/api/chapter/' + chapterId + '/comments', {
    json: { para_index: 3, body: 'Uma mensagem no quarto parágrafo' },
  });
  const request = await delayGet(t, page, /\/comments\?para=2&sort=/);
  await page.tap('[data-badge-for="2"]');
  await request.ready;
  await page.tap('#panel-close');
  await page.tap('[data-badge-for="3"]');
  await page.locator('#panel-list .comment-body').first().waitFor();
  await request.finish();
  assert.equal(await page.textContent('#panel-title'), 'Parágrafo 4');
  assert.match(await page.innerText('#panel-list'), /Uma mensagem no quarto parágrafo/);
});

test('logging out on a shared device closes private notebooks and readers in other tabs', async (t) => {
  const ctx = await browser.newContext({ ...lib.PHONE, locale: 'pt-BR' });
  t.after(() => ctx.close());
  ctx.setDefaultTimeout(6000);
  const reader = await ctx.newPage();
  await lib.login(reader, server.url, 'ana@example.com');
  await reader.goto(server.url + book + '/13?peek=1&panel=3');
  await reader.tap('#panel-highlight');
  const note = 'Caderno particular da Ana';
  await reader.fill('#highlight-note', note);
  await reader.tap('#highlight-save');
  await reader.waitForSelector('#highlight-dialog', { state: 'hidden' });
  const notebook = await ctx.newPage();
  await notebook.goto(server.url + '/highlights');
  assert.ok((await notebook.innerText('main')).includes(note));
  const other = await ctx.newPage();
  await other.goto(server.url + '/');
  await other.tap('.nav-avatar');
  await other.tap('form[action="/logout"] button');
  await other.waitForSelector('form[action="/logout"]', { state: 'detached' });
  await notebook.locator('.notebook').waitFor({ state: 'detached' });
  await reader.locator('#chapter-content').waitFor({ state: 'detached' });
  await lib.login(other, server.url, 'pedro@example.com');
  await other.goto(server.url + '/highlights');
  assert.doesNotMatch(await other.textContent('body'), new RegExp(note));
  const saved = await other.evaluate(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const item of await cache.keys()) paths.push(new URL(item.url).pathname);
    }
    return paths;
  });
  assert.equal(saved.some(path => path.includes('/highlights') && !path.endsWith('.js')), false);
});

test('counts on the chapter and paragraph match their own discussions, including replies and deletions', async (t) => {
  const url = book + '/8?peek=1&panel=2';
  const html = await (await people.ana.get(url)).text();
  const chapter = html.match(/chapterId: (\d+)/)[1];
  const post = '/api/chapter/' + chapter + '/comments';
  const comment = await (await people.ana.post(post, { json: { para_index: 2, body: 'Sobre este trecho' } })).json();
  const rendered = await (await people.ana.get(url, { headers: { 'Accept-Language': 'pt-BR' } })).text();
  assert.equal(rendered.match(/id="chapter-comments-title">([^<]+)/)[1], '0 comentários');
  const page = await visit(t, url, 'ana@example.com');
  const badge = page.locator('[data-badge-for="2"]');
  await page.locator('#panel-list .comment').first().waitFor();
  assert.equal(await badge.textContent(), '1');
  await people.pedro.post(post, { json: { parent_id: comment.id, body: 'Uma resposta' } });
  await page.selectOption('#panel-sort', 'new');
  await page.waitForSelector('#panel-list .comment-replies .comment');
  assert.equal(await badge.textContent(), '2');
  assert.match(await badge.getAttribute('aria-label'), /2 comentários/);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#panel-list .danger').first().click();
  await page.waitForSelector('#panel-list .empty');
  assert.equal(await badge.textContent(), '0');
  assert.ok(!(await badge.getAttribute('class')).includes('has-comments'));
  await page.click('#panel-close');
  await page.fill('#chapter-comment-form textarea', 'Sobre o capítulo todo');
  await page.click('#chapter-comment-form button[type=submit]');
  await page.waitForSelector('#chapter-comment-list .comment');
  assert.equal(await page.innerText('#chapter-comments-title'), '1 comentário');
  assert.equal(await badge.textContent(), '0');
});
