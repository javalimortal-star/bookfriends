const { db } = require('../db');
const { dayAt, dayLabel } = require('../calendar');

function target(value) {
  if (value === '' || value === undefined) return null;
  return typeof value === 'string' && /^[1-9]\d{0,3}$/.test(value) ? Number(value) : NaN;
}

function setGoals(userId, input) {
  const monthly = target(input.monthly);
  const yearly = target(input.yearly);
  if (Number.isNaN(monthly) || Number.isNaN(yearly)) return false;
  db.prepare(`
    INSERT INTO reading_goals (user_id, monthly, yearly) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET monthly = excluded.monthly, yearly = excluded.yearly
  `).run(userId, monthly, yearly);
  return true;
}

// Use the original finish time, never the date of an edit to a rating.
function progress(reader, locale, now = Date.now()) {
  const goals = db.prepare('SELECT monthly, yearly FROM reading_goals WHERE user_id = ?').get(reader.id);
  const today = dayAt(now);
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);
  const days = reader.finished.map(b => dayAt(b.finished_at));
  return [
    { period: 'monthly', label: dayLabel(today, locale, { month: 'long' }), count: days.filter(d => d.startsWith(month)).length, target: goals?.monthly },
    { period: 'yearly', label: year, count: days.filter(d => d.startsWith(year)).length, target: goals?.yearly },
  ];
}

module.exports = { setGoals, progress };
