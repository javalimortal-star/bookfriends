#!/usr/bin/env node
// Add publisher typography and formatting to existing books. No database writes, no replacement
// of the source EPUB or chapter HTML. Usage: node scripts/typography.js [slug ...]
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('../src/db');
const books = require('../src/books/service');
const { parseEpub } = require('../src/epub/parse');

function backfill(id) {
  if (books.hasTypography(id)) return 'already installed';
  const file = path.join(books.bookDir(id), 'book.epub');
  if (!fs.existsSync(file)) return 'no source EPUB';
  const { typography, chapters } = parseEpub(file);
  if (!typography) return 'no supported formatting or fonts';
  if (chapters.length !== books.chapterCount(id)) return 'different chapter count';
  books.saveTypography(id, typography);
  const faces = Object.keys(typography.fonts).length;
  return faces ? faces + ' font files installed' : 'formatting installed';
}

if (require.main === module) {
  const slugs = process.argv.slice(2);
  for (const { id, slug } of db.prepare('SELECT id, slug FROM books ORDER BY id').all()) {
    if (slugs.length && !slugs.includes(slug)) continue;
    try {
      console.log('Book', id, backfill(id));
    } catch (err) {
      console.error('Book', id, err.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { backfill };
