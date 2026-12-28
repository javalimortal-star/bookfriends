require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');

const { migrate } = require('./src/db/migrate');
const { SqliteStore } = require('./src/db/session-store');
const { loadUser } = require('./src/auth/middleware');

migrate();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PROD = process.env.NODE_ENV === 'production';

if (PROD) app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Security headers, and `user` set early: a request the body parsers reject
// skips loadUser, and the error page's nav still needs it.
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.locals.user = null;
  res.locals.origin = `${req.protocol}://${req.get('host')}`; // absolute URLs for link previews
  next();
});
// gzip pages, CSS, JS and JSON (~4x smaller on mobile data); images, EPUBs
// and backup archives are already compressed and pass through as they are
app.use(require('compression')());
// Uptime probe: before sessions and parsers, a monitor needs neither.
app.use(require('./src/backup/health'));
// Language before the body parsers too: their errors render the error page.
app.use(require('./src/i18n').middleware);
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
// Templates fingerprint static assets as ?v=<content hash>, so production can
// cache them long-term and a deploy still busts the cache (new hash, new URL).
const fingerprinted = [
  'css/app.css', 'css/about.css', 'js/reader.js', 'js/typography.js', 'js/share.js', 'js/shelf.js', 'js/lists.js',
  'js/highlights.js', 'js/push.js', 'js/about.js', 'logo.webp', 'og-image.jpg',
  ...fs.readdirSync(path.join(__dirname, 'public', 'img', 'about')).sort().map((name) => `img/about/${name}`),
];
const assetHash = crypto.createHash('md5');
for (const file of fingerprinted) assetHash.update(fs.readFileSync(path.join(__dirname, 'public', file)));
// The two browser modules used for EPUB fonts, including their MIT notice.
// A versioned directory also fingerprints the relative import of epubcfi.js.
const foliateDir = path.dirname(require.resolve('foliate-js/epub.js'));
const notice = fs.readFileSync(path.join(foliateDir, 'LICENSE'), 'utf8');
const modules = ['epub.js', 'epubcfi.js'].map(file => {
  const source = '/*\n' + notice + '\n*/\n' + fs.readFileSync(path.join(foliateDir, file), 'utf8');
  assetHash.update(source);
  return { file, source };
});
app.locals.assetVersion = assetHash.digest('hex').slice(0, 10);
for (const { file, source } of modules) {
  app.get('/js/epub/' + app.locals.assetVersion + '/' + file, (req, res) => {
    res.set('Cache-Control', 'public, max-age=2592000, immutable').type('js').send(source);
  });
}
// Offline reading + phone notifications (public/sw.js); SW_DISABLED=1 turns it off.
app.locals.swEnabled = process.env.SW_DISABLED !== '1';
app.locals.googleEnabled = require('./src/auth/google').enabled;
app.locals.displayName = require('./src/users').displayName;
// Covers are cached for 30 days as immutable: the URL changes with each edit,
// and once more when the small version replaces the original.
app.locals.coverUrl = (book) => `/media/book/${book.id}/cover?v=${book.updated_at || book.created_at}${book.cover_thumb ? 't' : ''}`;
// Progress follows the current chapter (one-based), as on the original shelf.
app.locals.percent = (count, total) => total > 0 ? Math.min(100, Math.round(100 * count / total)) : 0;
// "★★★★☆" for a 1-5 rating (averages rounded to the nearest star)
app.locals.stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
// /sw.js before express.static: it needs no-cache, never the 30-day caching
app.use(require('./src/offline/routes'));
app.use(express.static(path.join(__dirname, 'public'), PROD ? { maxAge: '30d', immutable: true } : {}));

if (!process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set (see .env.example)');
}
app.use(session({
  store: new SqliteStore(),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  // each visit extends the 30 days, so regular readers never get logged out
  // (a lapsed login also logged their phone notifications out)
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: PROD,
    maxAge: 30 * 24 * 60 * 60 * 1000,
  },
}));

app.use(loadUser);
app.use(require('./src/i18n').rememberUserLang);
// The nav's counters: unread notifications (bell); for the owner also open
// book requests and a warning dot when the backups are in trouble.
const notifications = require('./src/comments/notifications');
const bookRequests = require('./src/requests/service');
const backups = require('./src/backup');
app.use((req, res, next) => {
  const owner = !!(req.user && req.user.role === 'owner');
  res.locals.unseenNotifs = req.user ? notifications.unseenCount(req.user.id) : 0;
  res.locals.openRequests = owner ? bookRequests.openCount() : 0;
  res.locals.backupAlert = owner && backups.needsAttention();
  next();
});

app.use(require('./src/i18n/routes'));
app.use(require('./src/auth/routes'));
app.use(require('./src/auth/google'));
app.use(require('./src/backup/routes'));
app.use(require('./src/media/routes'));
app.use(require('./src/comments/routes'));
app.use(require('./src/highlights/routes'));
app.use(require('./src/friends/routes'));
app.use(require('./src/club/routes'));
app.use(require('./src/requests/routes'));
app.use(require('./src/push/routes'));
app.use(require('./src/about/routes'));
app.use(require('./src/books/details'));
app.use(require('./src/books/routes'));

app.use((req, res) => {
  res.status(404).render('error', { title: req.t('Not found'), message: req.t('Page not found.') });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // body-parser sets err.status (e.g. 400 entity.parse.failed); only true unknowns are 500s
  const status = err.status && err.status < 500 ? err.status : 500;
  if (status >= 500) console.error(err);
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ error: status >= 500 ? 'server error' : 'bad request' });
  }
  res.status(status).render('error', { title: req.t('Error'), message: req.t('Something went wrong.') });
});

app.listen(PORT, () => {
  console.log(`BookFriends listening on http://localhost:${PORT}`);
  // Index books uploaded before search existed, in small background batches
  // (src/books/search.js), once the server is already answering requests.
  require('./src/books/search').startBackfill();
  // small versions of covers uploaded before thumbnails existed
  require('./src/books/covers').backfillThumbs();
  // drop notifications older than ~6 months: now, and once a day after that
  notifications.prune();
  setInterval(() => notifications.prune(), 24 * 60 * 60 * 1000).unref();
});
