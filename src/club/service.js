const { db } = require('../db');
const { weekOf } = require('../calendar');
const { displayName, initialOf, avatarTone } = require('../users');

function currentPlan(user, book) {
  if (!user || book.visibility !== 'public') return null;
  return db.prepare(`
    SELECT p.id, p.first_chapter, p.last_chapter, m.completed
    FROM club_plans p LEFT JOIN club_members m ON m.plan_id = p.id AND m.user_id = ?
    WHERE p.week = ? AND p.book_id = ?
  `).get(user.id, weekOf(), book.id);
}

function choices() {
  return db.prepare(`
    SELECT b.slug, b.title, b.author, COUNT(*) AS total
    FROM books b JOIN chapters c ON c.book_id = b.id
    WHERE b.visibility = 'public' GROUP BY b.id ORDER BY b.title COLLATE NOCASE
  `).all();
}

function range(input, total) {
  const valid = n => typeof n === 'string' && /^\d+$/.test(n);
  if (!valid(input.first) || !valid(input.last)) return null;
  const first = Number(input.first), last = Number(input.last);
  return first > 0 && last >= first && last <= total ? { first, last } : null;
}

function get(id) {
  return db.prepare(`
    SELECT p.* FROM club_plans p JOIN books b ON b.id = p.book_id
    WHERE p.id = ? AND b.visibility = 'public'
  `).get(id);
}

function join(planId, userId) {
  db.prepare('INSERT OR IGNORE INTO club_members (plan_id, user_id, joined_at) VALUES (?, ?, ?)')
    .run(planId, userId, Date.now());
}

const create = db.transaction((bookId, userId, week, { first, last }) => {
  const result = db.prepare(`
    INSERT INTO club_plans (book_id, creator_id, week, first_chapter, last_chapter) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(week, book_id) DO NOTHING
  `).run(bookId, userId, week, first, last);
  if (!result.changes) return null;
  join(result.lastInsertRowid, userId);
  return result.lastInsertRowid;
});

const edit = db.transaction((plan, { first, last }) => {
  if (plan.first_chapter === first && plan.last_chapter === last) return;
  db.prepare('UPDATE club_plans SET first_chapter = ?, last_chapter = ? WHERE id = ?').run(first, last, plan.id);
  db.prepare('UPDATE club_members SET completed = 0 WHERE plan_id = ?').run(plan.id);
});

function leave(planId, userId) {
  db.prepare('DELETE FROM club_members WHERE plan_id = ? AND user_id = ?').run(planId, userId);
}

function complete(planId, userId, done) {
  return db.prepare('UPDATE club_members SET completed = ? WHERE plan_id = ? AND user_id = ?')
    .run(done ? 1 : 0, planId, userId).changes > 0;
}

function remove(planId) {
  db.prepare('DELETE FROM club_plans WHERE id = ?').run(planId);
}

function canManage(viewer, plan) {
  return viewer.id === plan.creator_id || viewer.role === 'owner';
}

// Joining is explicit. The member's name is visible to the group, while
// chapters and the completion flag honor the same privacy switch as the shelf.
function plansFor(viewer, week) {
  const plans = db.prepare(`
    SELECT p.*, b.slug, b.title, b.author, b.cover_path, b.cover_thumb, b.created_at, b.updated_at,
      u.display_name, u.email, (SELECT COUNT(*) FROM chapters WHERE book_id = b.id) AS total
    FROM club_plans p JOIN books b ON b.id = p.book_id JOIN users u ON u.id = p.creator_id
    WHERE p.week = ? AND b.visibility = 'public' ORDER BY p.id DESC
  `).all(week);
  const byId = new Map();
  for (const plan of plans) {
    const { display_name, email, ...info } = plan;
    byId.set(plan.id, {
      ...info, creator: displayName({ display_name, email }), manage: canManage(viewer, plan),
      members: [], me: null, resume: plan.first_chapter,
    });
  }
  const rows = db.prepare(`
    SELECT m.plan_id, m.completed, u.id, u.email, u.display_name, u.share_progress,
      bm.chapter_idx, r.finished_at
    FROM club_members m JOIN club_plans p ON p.id = m.plan_id
    JOIN books b ON b.id = p.book_id JOIN users u ON u.id = m.user_id
    LEFT JOIN bookmarks bm ON bm.user_id = m.user_id AND bm.book_id = b.id
    LEFT JOIN book_ratings r ON r.user_id = m.user_id AND r.book_id = b.id
    WHERE p.week = ? AND b.visibility = 'public'
    ORDER BY m.joined_at, m.rowid
  `).all(week);
  for (const row of rows) {
    const plan = byId.get(row.plan_id);
    const name = displayName(row);
    const member = { id: row.id, name, initial: initialOf(name), tone: avatarTone(name) };
    if (row.id === viewer.id || row.share_progress) {
      member.chapter = row.chapter_idx === null ? null : row.chapter_idx + 1;
      member.completed = !!row.completed;
      member.finished = row.finished_at !== null;
    }
    plan.members.push(member);
    if (row.id === viewer.id) {
      plan.me = member;
      if (member.chapter >= plan.first_chapter && member.chapter <= plan.last_chapter) plan.resume = member.chapter;
    }
  }
  return Array.from(byId.values());
}

module.exports = { currentPlan, choices, range, get, create, join, leave, edit, remove, complete, canManage, plansFor };
