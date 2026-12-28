const fs = require('fs');
const nodePath = require('path');
const { db, DATA_DIR } = require('../db');
const { parseEpub, MEDIA_BASE_PLACEHOLDER } = require('../epub/parse');
const search = require('./search');
const covers = require('./covers');

function slugify(title) {
  const base = String(title).toLowerCase().normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'book';
  let slug = base;
  let n = 2;
  while (db.prepare('SELECT id FROM books WHERE slug = ?').get(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
}

function bookDir(bookId) {
  return nodePath.join(DATA_DIR, 'books', String(bookId));
}

const typographyFile = bookId => nodePath.join(bookDir(bookId), 'typography-v1.json');
const stylesFile = bookId => nodePath.join(bookDir(bookId), 'chapter-styles-v2.json');

function hasTypography(bookId) {
  try {
    const { sheets, chapters } = JSON.parse(fs.readFileSync(stylesFile(bookId), 'utf8'));
    return Array.isArray(chapters) && Array.isArray(sheets) &&
      (!sheets.some(css => css.includes('font-family:BFBook')) || fs.existsSync(typographyFile(bookId)));
  } catch {
    return false;
  }
}

// Keep the small chapter index separate. A font used on one page (e.g. the
// colophon) should not require downloading fonts on the other 1,400 pages.
function chapterStyles(bookId, idx) {
  // Existing shelves retain their fonts while the new index is built.
  const file = fs.existsSync(stylesFile(bookId)) ? stylesFile(bookId) : nodePath.join(bookDir(bookId), 'chapter-styles-v1.json');
  if (!fs.existsSync(file)) return null;
  try {
    const { chapters, sheets } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const css = (chapters[idx] || []).map(i => sheets[i]).join('\n');
    return css || null;
  } catch {
    return null;
  }
}

// Separate from the chapters: backfilling old books must leave their stable
// paragraph numbers, note offsets, and chapter IDs exactly as they were.
function saveTypography(bookId, typography) {
  if (!typography) return;
  const { resources, fonts, sheets, chapters } = typography;
  const files = [[stylesFile(bookId), { sheets, chapters }]];
  if (resources) files.unshift([typographyFile(bookId), { resources, fonts }]);
  for (const [target, data] of files) {
    const temp = target + '.' + process.pid;
    try {
      fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(temp, target);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
}

function createBookFromEpub(epubPath, ownerId) {
  const parsed = parseEpub(epubPath);
  const slug = slugify(parsed.title);

  const insertBook = db.prepare(
    'INSERT INTO books (owner_id, title, author, slug, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertChapter = db.prepare(
    'INSERT INTO chapters (book_id, idx, title, content_html) VALUES (?, ?, ?, ?)'
  );

  const bookId = db.transaction(() => {
    const info = insertBook.run(ownerId, parsed.title, parsed.author, slug, 'private', Date.now());
    const id = info.lastInsertRowid;
    const mediaBase = `/media/book/${id}/img`;
    parsed.chapters.forEach((chapter, idx) => {
      const html = chapter.contentHtml.split(MEDIA_BASE_PLACEHOLDER).join(mediaBase);
      insertChapter.run(id, idx, chapter.title, html);
    });
    return id;
  })();

  const imagesDir = nodePath.join(bookDir(bookId), 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  // Keep the source EPUB so readers can download it (e.g. Send to Kindle).
  fs.copyFileSync(epubPath, nodePath.join(bookDir(bookId), 'book.epub'));
  saveTypography(bookId, parsed.typography);
  for (const image of parsed.images) {
    const data = parsed.readZipEntry(image.zipPath);
    if (data) fs.writeFileSync(nodePath.join(imagesDir, nodePath.basename(image.name)), data);
  }
  if (parsed.cover) {
    const data = parsed.readZipEntry(parsed.cover.zipPath);
    if (data) {
      const coverFile = `cover${parsed.cover.ext}`;
      fs.writeFileSync(nodePath.join(bookDir(bookId), coverFile), data);
      db.prepare('UPDATE books SET cover_path = ? WHERE id = ?').run(coverFile, bookId);
      covers.queueThumb(bookId);
    }
  }
  // Search index: built in small background batches, so a 2000-chapter
  // upload doesn't freeze the site while it is indexed.
  search.queueBook(bookId);
  return db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
}

function deleteBook(bookId) {
  db.transaction(() => {
    search.removeBook(bookId); // FTS rows don't cascade with the book
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  })();
  fs.rmSync(bookDir(bookId), { recursive: true, force: true });
}

// Whitelisted ORDER BY clauses; unknown keys fall back to newest-first.
const SHELF_ORDER = {
  added: 'created_at DESC',
  title: 'title COLLATE NOCASE, created_at DESC',
  author: 'author IS NULL, author COLLATE NOCASE, title COLLATE NOCASE',
  series: 'series IS NULL, series COLLATE NOCASE, series_index, title COLLATE NOCASE',
};

function getShelf(user, sort) {
  const order = SHELF_ORDER[sort] || SHELF_ORDER.added;
  if (user && user.role === 'owner') {
    return db.prepare(`SELECT * FROM books ORDER BY ${order}`).all();
  }
  return db.prepare(`SELECT * FROM books WHERE visibility = 'public' ORDER BY ${order}`).all();
}

function getBookBySlug(slug) {
  return db.prepare('SELECT * FROM books WHERE slug = ?').get(slug);
}

function getBookById(id) {
  return db.prepare('SELECT * FROM books WHERE id = ?').get(id);
}

function getChapter(bookId, idx) {
  return db.prepare('SELECT * FROM chapters WHERE book_id = ? AND idx = ?').get(bookId, idx);
}

function getChapterById(id) {
  return db.prepare('SELECT * FROM chapters WHERE id = ?').get(id);
}

function chapterCount(bookId) {
  return db.prepare('SELECT COUNT(*) AS n FROM chapters WHERE book_id = ?').get(bookId).n;
}

function chapterList(bookId) {
  return db.prepare('SELECT idx, title FROM chapters WHERE book_id = ? ORDER BY idx').all(bookId);
}

function chapterTitle(bookId, idx) {
  const row = db.prepare('SELECT title FROM chapters WHERE book_id = ? AND idx = ?').get(bookId, idx);
  return row ? row.title : null;
}

module.exports = {
  createBookFromEpub, deleteBook, getShelf, getBookBySlug, getBookById,
  getChapter, getChapterById, chapterCount, chapterList, chapterTitle, bookDir,
  typographyFile, hasTypography, saveTypography, chapterStyles,
};
