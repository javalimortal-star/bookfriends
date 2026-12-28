const { db } = require('../db');

function listsFor(userId, bookId = null) {
  const byBook = new Map();
  if (!userId) return byBook;
  const rows = db.prepare('SELECT book_id, list FROM book_lists WHERE user_id = ? AND (? IS NULL OR book_id = ?)')
    .all(userId, bookId, bookId);
  for (const row of rows) {
    if (!byBook.has(row.book_id)) byBook.set(row.book_id, []);
    byBook.get(row.book_id).push(row.list);
  }
  return byBook;
}

// Idempotent, so retries after a flaky connection do not undo a choice.
function setList(userId, bookId, list, selected) {
  if (!selected) {
    db.prepare('DELETE FROM book_lists WHERE user_id = ? AND book_id = ? AND list = ?').run(userId, bookId, list);
    return;
  }
  db.prepare(`
    INSERT OR IGNORE INTO book_lists (user_id, book_id, list, created_at)
    SELECT @user, @book, @list, @now
    WHERE @list = 'favorites' OR (
      NOT EXISTS (SELECT 1 FROM bookmarks WHERE user_id = @user AND book_id = @book)
      AND NOT EXISTS (SELECT 1 FROM book_ratings WHERE user_id = @user AND book_id = @book)
    )
  `).run({ user: userId, book: bookId, list, now: Date.now() });
}

// A shelf tab is a view over the same set of visible books. The client gets
// these tags too so it can filter a saved shelf without a network request.
function filters(req, books, friendsByBook) {
  const t = req.t;
  const tabs = [{ key: 'all', label: t('All books'), title: t('Bookshelf'), empty: t('No books here yet.') }];
  if (req.user) {
    tabs.push(
      { key: 'reading', label: t('Reading now'), title: t('My bookmarks'), empty: t('Start reading a book to save your place here.') },
      { key: 'want', label: t('Want to read'), title: t('Want to read'), empty: t('Use the bookmark on a cover to save a book for later.') },
      { key: 'finished', label: t('Books read'), title: t('Books read'), empty: t('Mark a book as finished to see it here.') },
      { key: 'favorites', label: t('Favorites'), title: t('Favorites'), empty: t('Tap the heart on a book to add it to your favorites.') },
      { key: 'friends', label: t('Friends'), title: t('What friends are reading'), empty: t('No friends are sharing an active book yet.') }
    );
  }
  const active = tabs.find((tab) => tab.key === req.query.tab) || tabs[0];
  const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 150).toWellFormed() : '';
  const terms = fold(query).split(/\s+/);
  const lists = listsFor(req.user?.id);
  let count = 0;
  for (const book of books) {
    book.tabs = ['all', ...(lists.get(book.id) || [])];
    if (book.finished) book.tabs.push('finished');
    else if (book.bookmarkIdx !== undefined) book.tabs.push('reading');
    const friends = friendsByBook.get(book.id);
    if (friends) {
      book.tabs.push('friends');
      book.friendAt = friends[0].updatedAt;
    }
    book.searchKey = fold([book.title, book.author, book.series].join(' '));
    book.shown = book.tabs.includes(active.key) && terms.every((word) => book.searchKey.includes(word));
    if (book.shown) count++;
  }
  return { tabs, active, query, count };
}

function fold(s) {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

module.exports = { filters, listsFor, setList };
