const express = require('express');
const { requireAuth, bookNotFound } = require('../auth/middleware');
const { weekLabel, shift, weekOf } = require('../calendar');
const books = require('../books/service');
const club = require('./service');
const router = express.Router();

function locationFor(week, id) {
  return '/club?week=' + week + (id ? '#plan-' + id : '');
}

function fail(req, res, status, message) {
  return res.status(status).render('error', { title: req.t('Reading club'), message });
}

router.get('/club', requireAuth, (req, res) => {
  const current = weekOf();
  const week = weekOf(req.query.week) || current;
  const plans = club.plansFor(req.user, week);
  const planned = new Set(plans.map(plan => plan.slug));
  const choices = club.choices().filter(book => !planned.has(book.slug));
  const selected = choices.find(b => b.slug === req.query.book);
  res.render('club', {
    title: req.t('Reading club'), choices, selected,
    week, current, previous: shift(week, -7), next: shift(week, 7),
    dates: weekLabel(week, res.locals.locale), plans,
  });
});

// Load just the chosen book's table of contents, without opening the book
// or changing a bookmark. Some EPUBs put several pages before Chapter 1.
router.get('/api/club/:slug/chapters', requireAuth, (req, res) => {
  const book = books.getBookBySlug(req.params.slug);
  if (!book || book.visibility !== 'public') return res.status(404).json({ error: req.t('No such book.') });
  res.json({ titles: books.chapterList(book.id).map(chapter => chapter.title) });
});

router.post('/club', requireAuth, (req, res) => {
  const { week, slug } = req.body;
  if (!week || weekOf(week) !== week || week < weekOf()) {
    return fail(req, res, 400, req.t('Select this week or a future week.'));
  }
  const book = typeof slug === 'string' && books.getBookBySlug(slug);
  if (!book || book.visibility !== 'public') return bookNotFound(req, res);
  const range = club.range(req.body, books.chapterCount(book.id));
  if (!range) return fail(req, res, 400, req.t('Choose a valid chapter range for this book.'));
  const id = club.create(book.id, req.user.id, week, range);
  if (!id) return fail(req, res, 409, req.t('This book already has a plan for that week.'));
  res.redirect(locationFor(week, id));
});

// A short invitation URL survives login and always opens the right week.
router.get('/club/:id', (req, res) => {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.path));
  const plan = club.get(Number(req.params.id));
  if (!plan) return fail(req, res, 404, req.t('Plan not found.'));
  res.redirect(locationFor(plan.week, plan.id));
});

router.post('/club/:id/:action', requireAuth, (req, res) => {
  const plan = club.get(Number(req.params.id));
  if (!plan) return fail(req, res, 404, req.t('Plan not found.'));
  const action = req.params.action;
  if (['edit', 'delete'].includes(action) && !club.canManage(req.user, plan)) {
    return fail(req, res, 403, req.t('Only the organizer or site owner can change this plan.'));
  }
  if (action === 'delete') {
    club.remove(plan.id);
    return res.redirect(locationFor(plan.week));
  }
  if (action === 'leave') {
    club.leave(plan.id, req.user.id);
  } else if (action === 'complete' || action === 'reopen') {
    if (!club.complete(plan.id, req.user.id, action === 'complete')) {
      return fail(req, res, 403, req.t('Join the plan first.'));
    }
  } else if (action === 'join' || action === 'edit') {
    if (plan.week < weekOf()) return fail(req, res, 400, req.t('That week has ended.'));
    if (action === 'join') club.join(plan.id, req.user.id);
    else {
      const range = club.range(req.body, books.chapterCount(plan.book_id));
      if (!range) return fail(req, res, 400, req.t('Choose a valid chapter range for this book.'));
      club.edit(plan, range);
    }
  } else return fail(req, res, 404, req.t('Page not found.'));
  res.redirect(locationFor(plan.week, plan.id));
});

module.exports = router;
