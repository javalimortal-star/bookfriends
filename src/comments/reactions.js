const { db } = require('../db');

const emojis = ['❤️', '😂', '😮', '😢', '🔥', '🤔'];

// One grouped query for a whole thread, including replies. Keep the join
// separate from votes so reaction counts never multiply comment scores.
function summaries(userId, where, params) {
  const rows = db.prepare(`
    SELECT r.comment_id, r.emoji, COUNT(*) AS n, MAX(r.user_id = ?) AS mine
    FROM comments c JOIN comment_reactions r ON r.comment_id = c.id
    WHERE ${where} GROUP BY r.comment_id, r.emoji
  `).all(userId, ...params);
  const result = new Map();
  for (const row of rows) {
    if (!result.has(row.comment_id)) result.set(row.comment_id, empty());
    const summary = result.get(row.comment_id);
    summary.reactions[row.emoji] = row.n;
    if (row.mine) summary.myReaction = row.emoji;
  }
  return result;
}

function empty() {
  return { reactions: {}, myReaction: null };
}

function forThread(userId, chapterId, paraIndex) {
  return summaries(userId, 'c.chapter_id = ? AND c.para_index IS ?', [chapterId, paraIndex]);
}

const toggle = db.transaction((userId, commentId, emoji) => {
  const removed = db.prepare('DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?')
    .run(commentId, userId, emoji);
  if (!removed.changes) {
    db.prepare(`
      INSERT INTO comment_reactions (comment_id, user_id, emoji) VALUES (?, ?, ?)
      ON CONFLICT(comment_id, user_id) DO UPDATE SET emoji = excluded.emoji
    `).run(commentId, userId, emoji);
  }
  return summaries(userId, 'c.id = ?', [commentId]).get(commentId) || empty();
});

module.exports = { emojis, forThread, empty, toggle };
