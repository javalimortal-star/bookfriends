const { test } = require('node:test');
const assert = require('node:assert/strict');
const { addUser } = require('./fresh-db');
process.env.BOOKFRIENDS_TZ = 'America/Sao_Paulo';
const { dayAt, weekOf, shift, weekLabel } = require('../src/calendar');
const { progress, setGoals } = require('../src/friends/goals');

test('club weeks run from Monday through Sunday across months, leap days and years', () => {
  assert.equal(weekOf('2024-02-29'), '2024-02-26');
  assert.equal(shift('2024-02-26', 7), '2024-03-04');
  assert.equal(weekOf('2027-01-03'), '2026-12-28');
  assert.equal(weekOf('2027-01-04'), '2027-01-04');
  assert.match(weekLabel('2026-12-28', 'pt-BR'), /2026.*2027/);
  for (const value of ['2026-02-29', '2026-05-00', '2024-13-01', '2027-1-01', 'eleven', null, [], '9999-12-31']) {
    assert.equal(weekOf(value), null);
  }
});

test('goals count the local month and year at midnight and keep their targets', () => {
  const id = addUser('reader@example.com');
  assert.ok(setGoals(id, { monthly: '2', yearly: '24' }));
  const reader = { id, finished: [
    { finished_at: Date.parse('2026-01-01T02:59:59Z') },
    { finished_at: Date.parse('2026-01-01T03:00:00Z') },
    { finished_at: Date.parse('2026-12-01T03:00:00Z') },
    { finished_at: Date.parse('2027-01-01T02:59:59Z') },
  ] };
  const compare = iso => progress(reader, 'pt-BR', Date.parse(iso)).map(g => [g.count, g.target]);
  assert.equal(dayAt(Date.parse('2027-01-01T02:59:59Z')), '2026-12-31');
  assert.deepEqual(compare('2027-01-01T02:59:59Z'), [[2, 2], [3, 24]]);
  assert.deepEqual(compare('2027-01-01T03:00:00Z'), [[0, 2], [0, 24]]);
  reader.finished.push({ finished_at: Date.parse('2027-01-30T03:00:00Z') });
  assert.deepEqual(compare('2027-02-01T03:00:00Z'), [[0, 2], [1, 24]]);
});
