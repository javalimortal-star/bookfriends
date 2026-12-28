const books = require('./service');
const { canViewBook } = require('../auth/middleware');

function loadViewableChapter(req, res) {
  const chapter = books.getChapterById(Number(req.params.chapterId));
  const book = chapter && books.getBookById(chapter.book_id);
  if (!canViewBook(book, req.user)) {
    res.status(404).json({ error: 'not found' });
    return null;
  }
  return { chapter, book };
}

module.exports = { loadViewableChapter };
