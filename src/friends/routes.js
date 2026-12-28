const express = require('express');
const { requireAuth } = require('../auth/middleware');
const { profile } = require('./profiles');

const goals = require('./goals');
const router = express.Router();

router.post('/profile/goals', requireAuth, (req, res) => {
  if (!goals.setGoals(req.user.id, req.body)) {
    return res.status(400).render('error', { title: req.t('Error'), message: req.t('Use whole numbers from 1 to 9999.') });
  }
  res.redirect('/profile#goals');
});

router.get(['/profile', '/readers/:id'], requireAuth, (req, res) => {
  const id = req.params.id === undefined ? req.user.id : Number(req.params.id);
  const reader = Number.isSafeInteger(id) && profile(req.user, id);
  if (!reader) return res.status(404).render('error', { title: req.t('Not found'), message: req.t('Reader not found.') });
  res.set('Cache-Control', 'private, no-store');
  res.render('profile', {
    title: reader.name + ' · BookFriends', reader,
    goals: reader.own ? goals.progress(reader, res.locals.locale) : null,
  });
});

module.exports = router;
