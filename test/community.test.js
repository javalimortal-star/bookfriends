// Cross-account checks exercise the real HTTP routes on an isolated database.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('cheerio');
const lib = require('./e2e/lib');
const { writeMadeUpEpub } = require('./made-up-epub');
const fs = require('node:fs');
const path = require('node:path');

let server, owner, ana, pedro, pub, priv, example, guest;

before(async () => {
  server = await lib.startServer();
  ({ owner, ana, pedro, pub, priv } = await lib.seed(server.url));
  guest = lib.client(server.url);
  const file = writeMadeUpEpub();
  const form = new FormData();
  form.append('epub', new Blob([fs.readFileSync(file)]), 'notes.epub');
  fs.rmSync(path.dirname(file), { recursive: true });
  const res = await owner.post('/upload', { body: form });
  example = res.headers.get('location').split('/')[2];
  await owner.post('/book/' + example + '/visibility');
});
after(() => server.stop());

async function chapter(client, slug, idx = 1) {
  const html = await (await client.get('/book/' + slug + '/' + idx + '?peek=1')).text();
  return Number(html.match(/chapterId: (\d+)/)[1]);
}

test('a private highlight spans inline markup and paragraphs, and only its author may read, edit or remove it', async () => {
  const url = '/api/chapter/' + await chapter(ana, example) + '/highlights';
  const json = { startPara: 0, startOffset: 4, endPara: 1, endOffset: 5, note: 'Minha nota <aside>' };
  assert.equal((await guest.post(url, { json })).status, 401);
  const post = await ana.post(url, { json });
  assert.equal(post.status, 201);
  const mark = await post.json();
  assert.equal(mark.quote, 'a.1\nOne b');
  assert.equal(mark.note, json.note);
  assert.deepEqual((await (await ana.get(url)).json()).highlights, [mark]);
  assert.deepEqual((await (await pedro.get(url)).json()).highlights, []);
  const edit = '/api/highlights/' + mark.id;
  assert.equal((await pedro.patch(edit, { json: { note: 'oops' } })).status, 404);
  assert.equal((await pedro.delete(edit)).status, 404);
  assert.equal((await ana.patch(edit, { json: { note: 'editada' } })).status, 200);
  const html = await (await ana.get('/highlights')).text();
  assert.match(load(html)('main').text(), /editada/);
  assert.doesNotMatch(await (await owner.get('/highlights')).text(), /editada/);
  assert.doesNotMatch(await (await ana.get('/book/' + example + '/1')).text(), /editada/);
  assert.equal((await ana.delete(edit)).status, 200);
  assert.deepEqual((await (await ana.get(url)).json()).highlights, []);
});

test('highlights reject invalid offsets and respect a change back to private', async () => {
  const url = '/api/chapter/' + await chapter(ana, example) + '/highlights';
  const json = { startPara: 0, startOffset: 0, endPara: 0, endOffset: 3, note: 'particular' };
  for (const invalid of [{ endOffset: -1 }, { endPara: 12 }, { startOffset: 4 }, { note: 'x'.repeat(3001) }]) {
    assert.equal((await ana.post(url, { json: { ...json, ...invalid } })).status, 400);
  }
  assert.equal((await guest.get(url)).status, 401);
  const mark = await (await ana.post(url, { json })).json();
  assert.equal(mark.quote, 'One');
  assert.equal((await ana.post(url, { json })).status, 409);
  await owner.post('/book/' + example + '/visibility');
  try {
    assert.equal((await ana.get(url)).status, 404);
    assert.equal((await ana.delete('/api/highlights/' + mark.id)).status, 404);
    assert.doesNotMatch(await (await ana.get('/highlights')).text(), /particular/);
  } finally {
    await owner.post('/book/' + example + '/visibility');
  }
});

test('emoji reactions handle replies, replacement, removal, other accounts and private books', async () => {
  const url = '/api/chapter/' + await chapter(ana, pub, 3) + '/comments';
  const top = await (await ana.post(url, { json: { body: 'surprise' } })).json();
  const reply = await (await pedro.post(url, { json: { parent_id: top.id, body: '!!!' } })).json();
  const react = (who, id, emoji) => who.post('/api/comments/' + id + '/reaction', { json: { emoji } });
  assert.equal((await react(guest, reply.id, '❤️')).status, 401);
  assert.equal((await react(ana, reply.id, 'abc')).status, 400);
  await react(ana, reply.id, '❤️');
  await react(owner, reply.id, '❤️');
  const item = async (who) => (await (await who.get(url)).json()).comments[0].replies[0];
  assert.deepEqual((await item(guest)).reactions, { '❤️': 2 });
  assert.equal((await item(ana)).myReaction, '❤️');
  assert.equal((await item(pedro)).myReaction, null);
  await react(ana, reply.id, '😂');
  assert.deepEqual((await item(ana)).reactions, { '❤️': 1, '😂': 1 });
  await react(ana, reply.id, '😂');
  assert.deepEqual((await item(pedro)).reactions, { '❤️': 1 });
  const privatePost = await owner.post('/api/chapter/' + await chapter(owner, priv) + '/comments', { json: { body: 'secret' } });
  assert.equal((await react(ana, (await privatePost.json()).id, '❤️')).status, 404);
});

test('a reader profile shows public favorites, ratings and stats only to signed-in readers', async () => {
  const page = await ana.get('/profile');
  assert.equal(page.status, 200);
  const link = load(await page.text())('main [data-profile]').attr('data-profile');
  assert.match(link, /^\/readers\/\d+$/);
  assert.equal((await guest.get(link)).status, 302);
  await ana.post('/book/' + pub + '/list', { form: { list: 'favorites', value: '1' } });
  await ana.post('/book/' + example + '/rate', { form: { stars: 4, review: 'Spoiler in a review' } });
  const html = await (await pedro.get(link)).text();
  const profile = load(html);
  assert.match(profile('main h1').text(), /Ana/);
  assert.match(profile('[data-profile-list="favorites"]').text(), /Dracula/);
  assert.match(profile('[data-profile-list="ratings"]').text(), /★★★★☆/);
  assert.equal(profile('[data-stat="finished"]').text(), '1');
  assert.doesNotMatch(html, /Spoiler in a review|ana@example.com/);
  await owner.post('/book/' + priv + '/list', { form: { list: 'favorites', value: '1' } });
  const ownPage = load(await (await owner.get('/profile')).text());
  const ownerLink = ownPage('main [data-profile]').attr('data-profile');
  assert.ok(ownPage('[data-profile-list="favorites"] a[href="/book/' + priv + '"]').length);
  const otherPage = await (await pedro.get(ownerLink)).text();
  assert.doesNotMatch(otherPage, new RegExp('/book/' + priv));
  assert.equal((await pedro.get('/readers/9999999')).status, 404);
});

test('monthly and annual goals count completions once, are private and can be cleared', async () => {
  const set = (monthly, yearly) => pedro.post('/profile/goals', { form: { monthly, yearly } });
  assert.equal((await set(2, 12)).status, 302);
  assert.equal((await set('1.5', 12)).status, 400);
  await pedro.post('/book/' + pub + '/finish');
  await pedro.post('/book/' + pub + '/rate', { form: { stars: 5 } });
  const profile = async () => load(await (await pedro.get('/profile')).text());
  const own = await profile();
  assert.match(own('[data-period=monthly]').text(), /1\s*\/\s*2/);
  assert.match(own('[data-period=yearly]').text(), /1\s*\/\s*12/);
  const friend = load(await (await ana.get(own('[data-profile]').attr('data-profile'))).text());
  assert.equal(friend('[data-period]').length, 0);
  await pedro.post('/book/' + pub + '/unfinish');
  assert.match((await profile())('[data-period=monthly]').text(), /0\s*\/\s*2/);
  assert.equal((await set('', '')).status, 302);
  assert.equal((await profile())('input[name=monthly]').val(), '');
});

test('a weekly club plan is shared, editable only by its organizer or owner, and respects book and reader privacy', async () => {
  const chapters = slug => '/api/club/' + slug + '/chapters';
  assert.equal((await guest.get(chapters(pub))).status, 401);
  assert.equal((await ana.get(chapters(priv))).status, 404);
  assert.equal((await owner.get(chapters(priv))).status, 404);
  const titles = (await (await ana.get(chapters(pub))).json()).titles;
  assert.equal(titles.length, 32);
  assert.match(titles[3], /CHAPTER I\b/);
  const index = await ana.get('/club');
  assert.equal(index.status, 200);
  const $ = load(await index.text());
  const week = $('#new-plan input[name=week]').val();
  assert.match(week, /^\d{4}-\d{2}-\d{2}$/);
  const form = { slug: pub, week, first: 3, last: 8 };
  const start = (user, extra) => user.post('/club', { form: { ...form, ...extra } });
  for (const invalid of [{ first: 0 }, { last: 33 }, { first: 10 }, { first: '1.5' }, { week: '2026-02-31' }]) {
    assert.equal((await start(ana, invalid)).status, 400);
  }
  assert.equal((await start(owner, { slug: priv })).status, 404);
  const res = await start(ana);
  assert.equal(res.status, 302);
  const url = res.headers.get('location');
  const id = url.match(/#plan-(\d+)/)[1];
  const path = '/club/' + id;
  assert.equal((await start(pedro)).status, 409);
  assert.equal((await guest.get(path)).headers.get('location'), '/login?next=' + encodeURIComponent(path));
  assert.equal((await guest.post(path + '/join', { json: {} })).status, 401);
  assert.equal((await pedro.post(path + '/edit', { form: { first: 1, last: 2 } })).status, 403);
  assert.equal((await pedro.post(path + '/delete')).status, 403);
  assert.equal((await pedro.post(path + '/join')).status, 302);
  assert.equal((await pedro.post(path + '/join')).status, 302);
  const plan = async (who) => load(await (await who.get(url)).text())('#plan-' + id);
  assert.equal((await plan(ana)).find('.club-member').length, 2);
  assert.equal((await plan(pedro)).find('.club-read').attr('href'), '/book/' + pub + '/5');
  await pedro.post(path + '/complete');
  assert.match((await plan(ana)).find('.club-member').last().text(), /Completed/);
  await pedro.post('/settings/privacy', { form: {} });
  assert.doesNotMatch((await plan(ana)).find('.club-member').last().text(), /Completed|%|ch\./);
  await pedro.post('/settings/privacy', { form: { share_progress: 1 } });
  await ana.post(path + '/edit', { form: { first: 2, last: 9 } });
  assert.doesNotMatch((await plan(ana)).find('.club-member').last().text(), /Completed/);
  await owner.post('/book/' + pub + '/visibility');
  try {
    assert.equal((await plan(pedro)).length, 0);
    assert.equal((await pedro.post(path + '/complete')).status, 404);
  } finally {
    await owner.post('/book/' + pub + '/visibility');
  }
  await pedro.post(path + '/leave');
  assert.equal((await plan(ana)).find('.club-member').length, 1);
  await owner.post(path + '/delete');
  assert.equal((await plan(ana)).length, 0);
});

test('the weekly reading goal follows members into the reader and links to the existing plan', async () => {
  const week = load(await (await ana.get('/club')).text())('#new-plan [name=week]').val();
  const res = await ana.post('/club', { form: { week, slug: pub, first: 3, last: 8 } });
  const id = res.headers.get('location').match(/#plan-(\d+)/)[1];
  const path = '/club/' + id;
  const html = async (who, route) => load(await (await who.get('/book/' + pub + route)).text());
  assert.equal((await html(ana, ''))('.book-page-links a[href^="/club"]').attr('href'), path);
  assert.equal((await html(ana, '/6?peek=1'))('.chapter-club a').attr('href'), path);
  assert.equal((await html(ana, '/6?peek=1'))('.chapter-club form').length, 0);
  assert.equal((await html(ana, '/7?peek=1'))('.chapter-club form').attr('action'), path + '/complete');
  assert.equal((await html(pedro, '/7?peek=1'))('.chapter-club').length, 0);
  assert.equal((await html(ana, '/10?peek=1'))('.chapter-club').length, 0);
  await ana.post(path + '/complete');
  assert.equal((await html(ana, '/7?peek=1'))('.chapter-club form').length, 0);
  assert.ok((await html(ana, ''))('#rate [action$="/finish"]').length);
  await ana.post(path + '/delete');
});

test('opening highlights for a book with no notes never shows passages from another book', async () => {
  const url = '/api/chapter/' + await chapter(pedro, example) + '/highlights';
  const json = { startPara: 0, startOffset: 0, endPara: 0, endOffset: 3, note: 'Different book' };
  assert.equal((await pedro.post(url, { json })).status, 201);
  const page = load(await (await pedro.get('/highlights?book=' + pub)).text());
  assert.equal(page('select[name=book]').val(), pub);
  assert.equal(page('.notebook-entry').length, 0);
  assert.doesNotMatch(page('main').text(), /Different book/);
  assert.match(await (await pedro.get('/highlights')).text(), /Different book/);
});

test('an incorrect password or switching to registration preserves the intended conversation', async () => {
  const user = lib.client(server.url);
  const dest = '/book/' + pub + '/15?peek=1&panel=4';
  const form = { email: 'ana@example.com', password: 'mistyped', next: dest };
  const bad = await user.post('/login', { form });
  assert.equal(bad.status, 401);
  const retry = load(await bad.text());
  assert.equal(retry('input[name=next]').val(), dest);
  const signup = retry('main a[href^="/register"]').attr('href');
  assert.equal(signup, '/register?next=' + encodeURIComponent(dest));
  const registration = load(await (await user.get(signup)).text());
  assert.equal(registration('input[name=next]').val(), dest);
  assert.equal(registration('main a[href^="/login"]').attr('href'), '/login?next=' + encodeURIComponent(dest));
  const ok = await user.post('/login', { form: { ...form, password: lib.PASSWORD } });
  assert.equal(ok.headers.get('location'), dest);
  const other = await guest.get('/login?next=' + encodeURIComponent('https://example.org/unrelated'));
  assert.equal(load(await other.text())('input[name=next]').val(), '/');
});

test('shelf filters work before scripts load and keep queued, reading and finished books distinct', async () => {
  const reader = await lib.register(server.url, 'fila@example.com', 'Fila');
  const book = '/book/' + pub;
  const list = key => reader.post(book + '/list', { form: { list: key, value: '1' } });
  const visible = async tab => {
    const html = load(await (await reader.get('/?tab=' + tab + '&q=stoker%20dracula')).text());
    return html('.book-card:not([hidden]) .book-cover-link').attr('href');
  };
  await list('want');
  await list('favorites');
  assert.equal(await visible('want'), book);
  assert.equal(await visible('reading'), undefined);
  await reader.get(book + '/3?peek=1&p=2');
  assert.equal(await visible('want'), book);
  await reader.get(book + '/3');
  assert.equal(await visible('reading'), book + '/3');
  await list('want');
  assert.equal(await visible('want'), undefined);
  await reader.post(book + '/finish');
  assert.equal(await visible('reading'), undefined);
  assert.equal(await visible('finished'), book);
  assert.equal(await visible('favorites'), book);
  await reader.post(book + '/unfinish');
  const remove = await reader.post(book + '/bookmark/remove', { form: { tab: 'reading' } });
  assert.equal(remove.headers.get('location'), '/?tab=reading#library');
  assert.equal(await visible('reading'), undefined);
  await list('want');
  await reader.post(book + '/rate', { form: { stars: 4 } });
  assert.equal(await visible('want'), undefined);
  assert.equal(await visible('finished'), book);
  assert.equal(await visible('favorites'), book);
  assert.equal((await reader.get('/?q=' + encodeURIComponent('a'.repeat(149) + '📚'))).status, 200);
});
