// A single calendar for the group, independent of the host machine's clock
// settings. Calendar days travel as ISO dates, never browser-local midnights.
const timeZone = process.env.BOOKFRIENDS_TZ || 'America/Sao_Paulo';
const date = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

function dayAt(timestamp = Date.now()) {
  return date.format(timestamp);
}

function weekLabel(week, locale) {
  const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return fmt.formatRange(new Date(week), new Date(shift(week, 6)));
}

function dayLabel(iso, locale, options) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
}

function shift(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekOf(iso = dayAt()) {
  if (typeof iso !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(iso)) return null;
  const day = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(day.getTime()) || shift(iso, 0) !== iso) return null;
  const monday = shift(iso, -((day.getUTCDay() + 6) % 7));
  // Both ends of a plan must fit the four-digit calendar used in links.
  return /^[1-9]/.test(monday) && /^[1-9]/.test(shift(monday, 6)) ? monday : null;
}

module.exports = { timeZone, dayAt, dayLabel, shift, weekOf, weekLabel };
