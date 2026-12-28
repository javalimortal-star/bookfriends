const { db } = require('../db');
const { displayName, initialOf, avatarTone } = require('../users');

// Other readers' profiles show only public books. A private reading queue,
// notes, email addresses and review text never leave their original views.
function profile(viewer, userId) {
  const reader = db.prepare('SELECT id, display_name, email, share_progress FROM users WHERE id = ?').get(userId);
  if (!reader) return null;
  const name = displayName(reader);
  const own = viewer.id === userId;
  const includePrivate = own && viewer.role === 'owner' ? 1 : 0;
  const fields = 'b.id, b.title, b.author, b.slug, b.cover_path, b.cover_thumb, b.created_at, b.updated_at, b.visibility';
  const favorites = db.prepare(`
    SELECT ${fields} FROM book_lists l JOIN books b ON l.book_id = b.id
    WHERE l.user_id = ? AND l.list = 'favorites' AND (b.visibility = 'public' OR ?)
    ORDER BY l.created_at DESC
  `).all(userId, includePrivate);
  const finished = db.prepare(`
    SELECT ${fields}, r.stars, r.finished_at FROM book_ratings r JOIN books b ON r.book_id = b.id
    WHERE r.user_id = ? AND (b.visibility = 'public' OR ?)
    ORDER BY r.updated_at DESC
  `).all(userId, includePrivate);
  const ratings = finished.filter(book => book.stars);
  const reading = own || reader.share_progress ? db.prepare(`
    SELECT ${fields}, m.chapter_idx, (SELECT COUNT(*) FROM chapters WHERE book_id = b.id) AS total
    FROM bookmarks m JOIN books b ON b.id = m.book_id
    WHERE m.user_id = ? AND (b.visibility = 'public' OR ?)
      AND NOT EXISTS (SELECT 1 FROM book_ratings WHERE user_id = m.user_id AND book_id = b.id)
    ORDER BY m.updated_at DESC
  `).all(userId, includePrivate) : [];
  return {
    id: userId, name, initial: initialOf(name), tone: avatarTone(name), own,
    favorites, ratings, reading, finished,
  };
}

module.exports = { profile };
