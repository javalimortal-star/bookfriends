const fs = require('fs');
const os = require('os');
const nodePath = require('path');
const express = require('express');
const multer = require('multer');
const { requireAuth, requireOwner, canViewBook, viewableBook } = require('../auth/middleware');
const books = require('./service');
const bookmarks = require('./bookmarks');
const ratings = require('./ratings');
const { filters } = require('./library');
const search = require('./search');
const { checkQuery } = require('./search-text');
const commentsService = require('../comments/service');
const { emojis } = require('../comments/reactions');
const friends = require('../friends/service');
const { currentPlan } = require('../club/service');
const feed = require('../friends/feed');
const { LANGS } = require('../i18n');
const { searchLimiter } = require('../rate-limit');
const { initialOf, avatarTone } = require('../users');
const samples = require('../about/samples');

const router = express.Router();

const bookFromSlug = (req, res) => viewableBook(req, res, books.getBookBySlug(req.params.slug));

const MAX_EPUB_MB = Number(process.env.MAX_EPUB_MB) || 200;
const UPLOAD_TMP = nodePath.join(os.tmpdir(), 'bookfriends-uploads');
const upload = multer({
  // Re-create the temp folder on every upload rather than using multer's
  // `dest`, which creates it only once at boot: the OS tmp cleaner (Ubuntu's
  // systemd-tmpfiles, 30 days) deletes it after a quiet month, and every
  // upload after that failed with ENOENT.
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      fs.mkdir(UPLOAD_TMP, { recursive: true }, (err) => cb(err, UPLOAD_TMP));
    },
  }),
  limits: { fileSize: MAX_EPUB_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, file.originalname.toLowerCase().endsWith('.epub'));
  },
});

router.get('/', (req, res) => {
  const sort = ['added', 'title', 'author', 'series'].includes(req.query.sort) ? req.query.sort : 'added';
  const shelf = books.getShelf(req.user, sort);
  const ratingsByBook = ratings.shelfSummary(req.user && req.user.id);
  const marks = bookmarks.forShelf(req.user && req.user.id);
  // The most recently read book gets a "Continue reading" card above the shelf
  let current = null;
  let currentAt = 0;
  if (req.user) {
    for (const book of shelf) {
      const mark = marks.get(book.id);
      book.finished = !!ratingsByBook.get(book.id)?.mine;
      if (mark) {
        book.bookmarkIdx = mark.chapter_idx;
        book.chapterTotal = mark.total;
        book.lastRead = mark.updated_at;
        book.markTitle = mark.title;
        if (!book.finished && mark.updated_at > currentAt) {
          current = book;
          currentAt = mark.updated_at;
        }
      }
    }
  }
  const currentChapter = current?.markTitle;
  // Friends' bookmarks for every card in one query, grouped per book.
  const friendsByBook = friends.groupByBook(friends.friendsProgress(req.user));
  const currentFriend = current ? friends.closestFriend(current.bookmarkIdx, friendsByBook.get(current.id)) : null;
  res.render('shelf', {
    title: 'BookFriends', books: shelf, sort, current, currentChapter, friendsByBook, currentFriend,
    ratingsByBook, library: filters(req, shelf, friendsByBook),
    feed: feed.feedFor(req.user),
    demo: req.user ? null : welcomeDemo(req.lang),
  });
});

// For visitors, the welcome shows what the margins look like: the last
// paragraph of /about's sample passage and its first comment.
function welcomeDemo(lang) {
  const sample = samples[lang];
  const first = sample.comments[0];
  return {
    book: sample.book,
    chapter: sample.chapterTitle,
    paragraph: sample.paragraphs[sample.paragraphs.length - 1],
    count: sample.comments.length,
    comment: { name: first.name, initial: initialOf(first.name), tone: avatarTone(first.name), text: first.text, at: Date.now() - first.hours * 60 * 60 * 1000 },
  };
}

router.get('/upload', requireOwner, (req, res) => {
  res.render('upload', { title: req.t('Upload a book'), error: null });
});

router.post('/upload', requireOwner, (req, res) => {
  // Run multer manually so its errors (e.g. file too large) render a helpful
  // message on the upload page instead of falling through to the 500 handler.
  upload.single('epub')(req, res, (uploadErr) => {
    if (uploadErr) {
      const message = uploadErr.code === 'LIMIT_FILE_SIZE'
        ? req.t('That file is too large — the limit is {mb} MB (MAX_EPUB_MB in .env changes it).', { mb: MAX_EPUB_MB })
        : req.t('Upload failed: {error}', { error: uploadErr.message });
      return res.status(400).render('upload', { title: req.t('Upload a book'), error: message });
    }
    if (!req.file) {
      return res.status(400).render('upload', { title: req.t('Upload a book'), error: req.t('Choose a .epub file.') });
    }
    try {
      const book = books.createBookFromEpub(req.file.path, req.user.id);
      res.redirect(`/book/${book.slug}/0`);
    } catch (err) {
      res.status(400).render('upload', { title: req.t('Upload a book'), error: req.t('Could not parse that EPUB: {error}', { error: err.message }) });
    } finally {
      fs.rmSync(req.file.path, { force: true });
    }
  });
});

router.post('/book/:slug/visibility', requireOwner, (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  const next = book.visibility === 'public' ? 'private' : 'public';
  // published_at: when friends' What's new announces it
  require('../db').db.prepare('UPDATE books SET visibility = ?, published_at = COALESCE(?, published_at) WHERE id = ?')
    .run(next, next === 'public' ? Date.now() : null, book.id);
  res.redirect('/');
});

router.post('/book/:slug/delete', requireOwner, (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  books.deleteBook(book.id);
  res.redirect('/');
});

router.get('/book/:slug/download', (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  const file = nodePath.join(books.bookDir(book.id), 'book.epub');
  if (!fs.existsSync(file)) {
    return res.status(404).render('error', { title: req.t('Not found'), message: req.t('No EPUB stored for this book.') });
  }
  res.download(file, `${book.slug}.epub`);
});

// Search inside a book. Registered before /book/:slug/:idx, which would
// otherwise read "search" as a chapter number (and 404).
router.get('/book/:slug/search', searchLimiter, (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const check = q ? checkQuery(q) : 'empty';
  // "Back" returns to the chapter the search was opened from (?from=),
  // else to the bookmark, else to the start.
  const total = books.chapterCount(book.id);
  const from = Number.parseInt(req.query.from, 10);
  const mark = req.user ? bookmarks.getBookmark(req.user.id, book.id) : null;
  const backIdx = Number.isInteger(from) && from >= 0 && from < total ? from : (mark ? mark.chapter_idx : 0);
  res.render('search', {
    title: req.t('Search in {book}', { book: book.title }),
    book,
    q,
    check,
    result: check === 'ok' ? search.searchBook(book.id, q) : null,
    status: search.indexStatus(book.id),
    backIdx,
    total,
    maxResults: search.MAX_RESULTS,
  });
});

router.get('/book/:slug/:idx', (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  const idx = Number.parseInt(req.params.idx, 10);
  const chapter = Number.isInteger(idx) && idx >= 0 ? books.getChapter(book.id, idx) : null;
  if (!chapter) return res.status(404).render('error', { title: req.t('Not found'), message: req.t('No such chapter.') });
  const total = books.chapterCount(book.id);

  // Auto-bookmark like Wuxiaworld: opening a chapter ahead of the bookmark
  // moves it forward (Undo offered client-side); an older chapter never moves
  // it automatically — the reader gets a manual "Bookmark" prompt instead.
  // ?peek=1 (notification links) never advances: checking a reply far ahead
  // of where you are reading must not drag your bookmark there.
  const peek = req.query.peek === '1';
  let bookmark = null;
  if (req.user) {
    const existing = bookmarks.getBookmark(req.user.id, book.id);
    if (!existing || idx > existing.chapter_idx) {
      if (peek) {
        bookmark = { action: 'peek', bmIdx: existing ? existing.chapter_idx : -1 };
      } else {
        bookmarks.setBookmark(req.user.id, book.id, idx);
        bookmark = { action: 'advanced', prevIdx: existing ? existing.chapter_idx : null, bmIdx: idx };
      }
    } else if (idx < existing.chapter_idx) {
      bookmark = { action: 'older', bmIdx: existing.chapter_idx };
    } else {
      bookmark = { action: 'same', bmIdx: idx, para: existing.para_index };
    }
  }

  const bookStyles = books.chapterStyles(book.id, idx);
  res.render('reader', {
    bookStyles,
    hasBookFonts: bookStyles?.includes('font-family:BFBook'),
    hasBookLayout: bookStyles?.includes('#chapter-content.book-layout'),
    finished: req.user ? !!ratings.mine(req.user.id, book.id) : false,
    title: `${chapter.title} — ${book.title}`,
    og: { title: `${chapter.title} — ${book.title}`, description: req.t('Read it with your friends on BookFriends.'), image: book.cover_path ? req.app.locals.coverUrl(book) : null },
    book,
    chapter,
    prevIdx: idx > 0 ? idx - 1 : null,
    nextIdx: idx + 1 < total ? idx + 1 : null,
    emojis,
    badgeCounts: commentsService.badgeCounts(chapter.id),
    chapterCommentCount: commentsService.chapterCommentCount(chapter.id),
    toc: books.chapterList(book.id),
    bookmark,
    plan: currentPlan(req.user, book),
    ...readerFriends(req, book, idx),
  });
});

// The "Friends reading this book" strip above the chapter comments; friends
// on this very chapter come first and get a sentence of their own.
function readerFriends(req, book, idx) {
  const list = friends.friendsProgress(req.user, { bookId: book.id });
  const here = list.filter((f) => f.chapterIdx === idx);
  const others = list.filter((f) => f.chapterIdx !== idx);
  const names = here.length
    ? new Intl.ListFormat(LANGS[req.lang].locale, { type: 'conjunction' }).format(here.map((f) => f.name))
    : '';
  return { friends: here.concat(others), friendsHere: here.length, friendsHereNames: names };
}

function loadViewableBookById(req, res) {
  const book = books.getBookById(Number(req.params.bookId));
  if (!canViewBook(book, req.user)) {
    res.status(404).json({ error: 'not found' });
    return null;
  }
  return book;
}

// Used by the reader's Undo / "Bookmark this chapter" buttons.
router.put('/api/book/:bookId/bookmark', requireAuth, (req, res) => {
  const book = loadViewableBookById(req, res);
  if (!book) return;
  const idx = Number.parseInt(req.body.idx, 10);
  if (!Number.isInteger(idx) || idx < 0 || idx >= books.chapterCount(book.id)) {
    return res.status(400).json({ error: 'bad chapter index' });
  }
  bookmarks.setBookmark(req.user.id, book.id, idx);
  res.json({ ok: true, idx });
});

// Reading position inside the bookmarked chapter, pushed by the reader while
// scrolling. updatePosition no-ops unless the bookmark still points at idx.
router.put('/api/book/:bookId/position', requireAuth, (req, res) => {
  const book = loadViewableBookById(req, res);
  if (!book) return;
  const idx = Number.parseInt(req.body.idx, 10);
  const para = Number.parseInt(req.body.para, 10);
  if (!Number.isInteger(idx) || idx < 0 || !Number.isInteger(para) || para < 0 || para > 1000000) {
    return res.status(400).json({ error: 'bad position' });
  }
  res.json({ ok: true, applied: bookmarks.updatePosition(req.user.id, book.id, idx, para) });
});

router.delete('/api/book/:bookId/bookmark', requireAuth, (req, res) => {
  const book = loadViewableBookById(req, res);
  if (!book) return;
  bookmarks.removeBookmark(req.user.id, book.id);
  res.json({ ok: true });
});

// Plain-form variant for the shelf's ✕ button (no JS on that page).
router.post('/book/:slug/bookmark/remove', requireAuth, (req, res) => {
  const book = bookFromSlug(req, res);
  if (!book) return;
  bookmarks.removeBookmark(req.user.id, book.id);
  res.redirect(req.body.tab === 'reading' ? '/?tab=reading#library' : '/#library');
});

module.exports = router;
