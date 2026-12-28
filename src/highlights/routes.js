const express = require('express');
const { requireAuth } = require('../auth/middleware');
const { loadViewableChapter } = require('../books/access');
const highlights = require('./service');
const router = express.Router();

const chapterPath = '/api/chapter/:chapterId/highlights';
const itemPath = '/api/highlights/:id';

// A reader's private notebook is fetched separately from the offline cache.
router.all(['/highlights', itemPath, chapterPath], requireAuth, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/highlights', (req, res) => {
  res.render('highlights', {
    title: req.t('My highlights'),
    ...highlights.notebook(req.user, req.query.book, Number(req.query.page)),
  });
});

router.get(chapterPath, (req, res) => {
  const ctx = loadViewableChapter(req, res);
  if (!ctx) return;
  res.json({ highlights: highlights.forChapter(req.user.id, ctx.chapter.id) });
});

function readNote(req, res, next) {
  const note = req.body.note === undefined ? '' : req.body.note;
  if (typeof note !== 'string' || note.length > highlights.NOTE_MAX) {
    return res.status(400).json({ error: req.t('The note is too long.') });
  }
  res.locals.note = note.trim();
  next();
}

router.post(chapterPath, readNote, (req, res) => {
  const ctx = loadViewableChapter(req, res);
  if (!ctx) return;
  const range = highlights.passage(ctx.chapter, req.body);
  if (!range) return res.status(400).json({ error: req.t('Choose a shorter passage within this chapter.') });
  const created = highlights.create(req.user.id, ctx.chapter.id, range, res.locals.note);
  if (!created) return res.status(409).json({ error: req.t('Already highlighted. Tap the highlight to edit it.') });
  res.status(201).json(highlights.find(req.user, created.id));
});

function owned(req, res, next) {
  const mark = highlights.find(req.user, Number(req.params.id));
  if (!mark) return res.status(404).json({ error: req.t('Highlight not found.') });
  res.locals.mark = mark;
  next();
}

router.patch(itemPath, owned, readNote, (req, res) => {
  const mark = res.locals.mark;
  highlights.update(req.user.id, mark.id, res.locals.note);
  res.json({ ...mark, note: res.locals.note });
});

router.delete(itemPath, owned, (req, res) => {
  highlights.remove(req.user.id, res.locals.mark.id);
  res.json({ ok: true });
});

module.exports = router;
