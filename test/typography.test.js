const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { parseEpub } = require('../src/epub/parse');
const { writeMadeUpEpub, writeTypesetEpub, writeFormattedEpub } = require('./made-up-epub');
const { db, addUser } = require('./fresh-db');
const books = require('../src/books/service');
const bookmarks = require('../src/books/bookmarks');
const highlights = require('../src/highlights/service');
const { backfill } = require('../scripts/typography');

function fixture(t, create = writeTypesetEpub) {
  const file = create();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  return file;
}

test('the EPUB keeps the body face, a different heading and an inline face without changing paragraph anchors', (t) => {
  const { typography, chapters } = parseEpub(fixture(t));
  assert.ok(typography, 'publisher typefaces should survive import');
  assert.equal(Object.keys(typography.fonts).length, 2);
  assert.equal(typography.fonts['OEBPS/Fonts/Body Text.otf'], Buffer.from('OTTOserif').toString('base64'));
  const css = typography.chapters[1].map(id => typography.sheets[id]).join('\n');
  assert.match(css, /#chapter-content\.book-fonts\s*\{[^}]*font-family:BFBook0/);
  assert.match(css, /h3\.title[^{}]*\{[^}]*font-family:BFBook1/);
  assert.match(css, /\.lead[^{}]*\{[^}]*font-family:BFBook1/);
  assert.match(css, /text-align:center/);
  assert.match(css, /text-align:justify/);
  assert.match(typography.resources['fonts.xhtml'], /font-style:italic/);
  assert.deepEqual(typography.chapters[4], [], 'a different document does not inherit unrelated CSS');
  assert.match(chapters[1].contentHtml, /<p class="first" data-p="0"><span class="lead">One<\/span> a\./);
  assert.equal(chapters[1].paraCount, 2);
});

test('untrusted EPUB rules cannot change the site, hide text, install remote fonts or inject CSS', (t) => {
  const file = fixture(t);
  const zip = new AdmZip(file);
  const sheet = 'OEBPS/Styles/main.css';
  zip.updateFile(sheet, Buffer.from(zip.readAsText(sheet) + `
    @import "https://evil.test/file.css";
    @font-face { font-family: External; src: url("https://evil.test/evil.woff") }
    @font-face { font-family: Private; src: url("../book.xhtml") }
    #font-panel, body > .nav, *:has([class]) { font-family: Script; position:fixed }
    .lead { background: url(https://evil.test/b); display:none; color:transparent; font-size:999em;
            font-weight:var(--bad); font-family: External, Private; }
    .lead::before { content: "spoof" }
  `));
  zip.writeZip(file);
  const { typography, chapters } = parseEpub(file);
  assert.ok(typography);
  assert.doesNotMatch(JSON.stringify(typography), /evil|Private|External|font-panel|\.nav|:has|fixed|spoof|background|display:none|transparent|999em|--bad|book\.xhtml/);
  assert.doesNotMatch(chapters[1].contentHtml, /<style|\sstyle=/i);
});

test('ordinary books and broken optional stylesheets still open without a publisher mode', (t) => {
  assert.equal(parseEpub(fixture(t, writeMadeUpEpub)).typography, null);
  const file = fixture(t);
  const zip = new AdmZip(file);
  zip.updateFile('OEBPS/Styles/main.css', Buffer.from('@font-face { garbage'));
  zip.writeZip(file);
  const book = parseEpub(file);
  assert.equal(book.typography, null);
  assert.equal(book.chapters.length, 5);
});

test('document stylesheets work even with cyclic CSS imports, missing and external resources', (t) => {
  const file = fixture(t);
  const zip = new AdmZip(file);
  const replace = (name, from, to) => zip.updateFile(name, Buffer.from(zip.readAsText(name).replace(from, to)));
  replace('OEBPS/book.xhtml', '</head>', `<style>
    @font-face { font-family: Inline; src: url("../unknown.ttf"), url("Fonts/Script.woff") }
    .print span.lead { font-family: Inline; font-size: 110%; }
    .lead { color: red; }
  </style></head>`);
  replace('OEBPS/Styles/faces.css', '@font-face', '@import url("main.css"); @font-face');
  zip.writeZip(file);
  const { typography } = parseEpub(file);
  const css = typography.sheets.join('\n');
  assert.match(css, /#chapter-content\.book-fonts span\.lead\{font-family:BFBook\d+/);
  assert.doesNotMatch(css, /color/);
  assert.equal(Object.keys(typography.fonts).length, 2);
});

test('upload and backfill produce identical book fonts without touching existing chapter text, notes or IDs', async (t) => {
  const ownerId = addUser('fonts@example.com', 'owner');
  const book = books.createBookFromEpub(fixture(t), ownerId);
  const file = books.typographyFile(book.id);
  assert.equal(books.hasTypography(book.id), true);
  assert.match(books.chapterStyles(book.id, 1), /font-family:BFBook/);
  assert.equal(books.chapterStyles(book.id, 4), null);
  const original = fs.readFileSync(file);
  fs.rmSync(file);
  // Simulate a chapter with old, locally edited markup and an existing bookmark.
  db.prepare('UPDATE chapters SET content_html = ? WHERE book_id = ? AND idx = 1').run('<p data-p="0">Edited</p>', book.id);
  const chapters = () => db.prepare('SELECT * FROM chapters WHERE book_id = ? ORDER BY idx').all(book.id);
  const before = chapters();
  bookmarks.setBookmark(ownerId, book.id, 2);
  bookmarks.updatePosition(ownerId, book.id, 2, 0);
  const bookmark = bookmarks.getBookmark(ownerId, book.id);
  const passage = highlights.passage(before[1], { startPara: 0, startOffset: 0, endPara: 0, endOffset: 6 });
  highlights.create(ownerId, before[1].id, passage, 'A private note');
  const notes = highlights.forChapter(ownerId, before[1].id);
  assert.equal(notes[0].quote, 'Edited');
  assert.equal(backfill(book.id), '2 font files installed');
  assert.deepEqual(fs.readFileSync(file), original);
  assert.deepEqual(chapters(), before);
  assert.deepEqual(bookmarks.getBookmark(ownerId, book.id), bookmark);
  assert.deepEqual(highlights.forChapter(ownerId, before[1].id), notes);
  assert.equal(backfill(book.id), 'already installed');
  books.deleteBook(book.id);
  assert.equal(fs.existsSync(file), false);
  // Let the background indexer drain its purge before fresh-db closes.
  for (let i = 0; i < 10 && db.prepare('SELECT 1 FROM search_purge LIMIT 1').get(); i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  await new Promise(resolve => setImmediate(resolve));
});

test('backfill also updates books that have paragraph styles but no embedded fonts', async (t) => {
  const book = books.createBookFromEpub(fixture(t, writeMadeUpEpub), addUser('layout@example.com', 'owner'));
  const styled = fixture(t, () => writeFormattedEpub('p { text-indent: 1.5em; text-align: justify }', '<p>One b.</p>'));
  fs.copyFileSync(styled, path.join(books.bookDir(book.id), 'book.epub'));
  const before = books.getChapter(book.id, 1);
  backfill(book.id);
  assert.match(books.chapterStyles(book.id, 1), /text-align:justify/);
  assert.equal(fs.existsSync(books.typographyFile(book.id)), false);
  assert.deepEqual(books.getChapter(book.id, 1), before);
  assert.equal(backfill(book.id), 'already installed');
  books.deleteBook(book.id);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
});
