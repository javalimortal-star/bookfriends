const fs = require('fs');
const nodePath = require('path');
const express = require('express');
const { canViewBook } = require('../auth/middleware');
const books = require('../books/service');

const router = express.Router();

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.json': 'application/json',
};

// Book assets are never served via express.static: every request passes the
// visibility check, and unauthorized access 404s like the book pages do.
function sendBookFile(req, res, book, filePath) {
  if (!canViewBook(book, req.user)) return res.status(404).end();
  const resolved = nodePath.resolve(filePath);
  if (!resolved.startsWith(nodePath.resolve(books.bookDir(book.id)) + nodePath.sep)) {
    return res.status(404).end();
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) return res.status(404).end();
    // sandbox CSP: an SVG opened directly can't run script in the app origin
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    // Book media never changes for a given book id (written once at upload);
    // 'private' because access is permission-checked, so only browsers cache.
    // Private book data must not survive logout in the shared HTTP cache.
    // The offline worker keeps an account-specific copy and purges on logout.
    res.set('Cache-Control', book.visibility === 'public' ? 'private, max-age=2592000, immutable' : 'private, no-store');
    res.set('Content-Type', MIME[nodePath.extname(resolved).toLowerCase()] || 'application/octet-stream');
    fs.createReadStream(resolved).pipe(res);
  });
}

router.get('/media/book/:id/img/:name', (req, res) => {
  const book = books.getBookById(Number(req.params.id));
  if (!book) return res.status(404).end();
  const name = nodePath.basename(req.params.name);
  sendBookFile(req, res, book, nodePath.join(books.bookDir(book.id), 'images', name));
});

router.get('/media/book/:id/typography-v1.json', (req, res) => {
  const book = books.getBookById(Number(req.params.id));
  if (!book) return res.status(404).end();
  sendBookFile(req, res, book, books.typographyFile(book.id));
});

router.get('/media/book/:id/cover', (req, res) => {
  const book = books.getBookById(Number(req.params.id));
  if (!book || !book.cover_path) return res.status(404).end();
  // the small version once src/books/covers.js has made it
  sendBookFile(req, res, book, nodePath.join(books.bookDir(book.id), nodePath.basename(book.cover_thumb || book.cover_path)));
});

module.exports = router;
