const cheerio = require('cheerio');
const { db } = require('../db');

const NOTE_MAX = 3000;
const QUOTE_MAX = 20000;
const PAGE_SIZE = 30;
const fields = `h.id, h.start_para AS startPara, h.start_offset AS startOffset,
  h.end_para AS endPara, h.end_offset AS endOffset, h.quote, h.note`;

function forChapter(userId, chapterId) {
  return db.prepare(`SELECT ${fields} FROM highlights h
    WHERE user_id = ? AND chapter_id = ? ORDER BY start_para, start_offset`).all(userId, chapterId);
}

// Rebuild the quote from the stored chapter. Do not trust supplied text or
// HTML. Offsets count the same UTF-16 units as the browser's Range methods.
function passage(chapter, { startPara, startOffset, endPara, endOffset }) {
  if (![startPara, startOffset, endPara, endOffset].every(n => Number.isSafeInteger(n) && n >= 0)
    || endPara < startPara || endPara - startPara > 200 || (startPara === endPara && endOffset <= startOffset)) return null;

  const $ = cheerio.load(chapter.content_html, null, false);
  const blocks = $('[data-p]').toArray();
  if (endPara >= blocks.length) return null;
  const lines = [];
  for (let i = startPara; i <= endPara; i++) {
    const block = $(blocks[i]);
    if (block.attr('data-p') !== String(i)) return null;
    const text = block.text();
    const from = i === startPara ? startOffset : 0;
    const to = i === endPara ? endOffset : text.length;
    if (from > to || to > text.length) return null;
    lines.push(text.slice(from, to));
  }
  const quote = lines.join('\n');
  if (!quote.trim() || quote.length > QUOTE_MAX || !quote.isWellFormed()) return null;
  return { startPara, startOffset, endPara, endOffset, quote };
}

function create(userId, chapterId, range, note) {
  // A second device could have saved this range already. Never replace
  // that note implicitly. Only an explicit edit changes it.
  return db.prepare(`
    INSERT INTO highlights
      (user_id, chapter_id, start_para, start_offset, end_para, end_offset, quote, note, updated_at)
    VALUES (@userId, @chapterId, @startPara, @startOffset, @endPara, @endOffset, @quote, @note, @now)
    ON CONFLICT DO NOTHING RETURNING id
  `).get({ userId, chapterId, ...range, note, now: Date.now() });
}

function find(viewer, id) {
  return db.prepare(`
    SELECT ${fields} FROM highlights h
    JOIN chapters c ON c.id = h.chapter_id JOIN books b ON b.id = c.book_id
    WHERE h.id = ? AND h.user_id = ? AND (b.visibility = 'public' OR ? = 'owner')
  `).get(id, viewer.id, viewer.role);
}

function update(userId, id, note) {
  db.prepare('UPDATE highlights SET note = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(note, Date.now(), id, userId);
}

function remove(userId, id) {
  db.prepare('DELETE FROM highlights WHERE id = ? AND user_id = ?').run(id, userId);
}

function notebook(viewer, slug, page) {
  const from = `FROM highlights h JOIN chapters c ON c.id = h.chapter_id
    JOIN books b ON b.id = c.book_id
    WHERE h.user_id = ? AND (b.visibility = 'public' OR ? = 'owner')`;
  const books = db.prepare(`SELECT b.slug, b.title, COUNT(*) AS count ${from}
    GROUP BY b.id ORDER BY b.title COLLATE NOCASE`).all(viewer.id, viewer.role);
  let selected = books.find(b => b.slug === slug);
  if (typeof slug === 'string' && slug && !selected) {
    selected = db.prepare("SELECT slug, title, 0 AS count FROM books WHERE slug = ? AND (visibility = 'public' OR ? = 'owner')")
      .get(slug, viewer.role);
    if (selected) books.push(selected);
  }
  const total = selected ? selected.count : books.reduce((sum, b) => sum + b.count, 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Number.isInteger(page) && page > 0 ? Math.min(page, pages) : 1;
  const filter = selected ? selected.slug : '';
  const items = db.prepare(`
    SELECT ${fields}, h.updated_at, b.title, b.slug, c.idx, c.title AS chapterTitle
    ${from} AND (? = '' OR b.slug = ?)
    ORDER BY h.updated_at DESC, h.id DESC LIMIT ? OFFSET ?
  `).all(viewer.id, viewer.role, filter, filter, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  return { books, items, total, page, pages, filter };
}

module.exports = { NOTE_MAX, QUOTE_MAX, passage, forChapter, create, find, update, remove, notebook };
