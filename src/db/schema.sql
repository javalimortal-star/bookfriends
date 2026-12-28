CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'reader' CHECK (role IN ('owner', 'reader')),
  display_name TEXT,
  auth_provider TEXT NOT NULL DEFAULT 'local',
  created_at INTEGER NOT NULL,
  lang TEXT
);

CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  author TEXT,
  slug TEXT UNIQUE NOT NULL,
  cover_path TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_books_visibility ON books(visibility);

CREATE TABLE IF NOT EXISTS chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_html TEXT NOT NULL,
  UNIQUE (book_id, idx)
);

CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id, idx);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  para_index INTEGER,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  edited INTEGER NOT NULL DEFAULT 0,
  spoiler INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_comments_anchor ON comments(chapter_id, para_index);
CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id);

CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  UNIQUE (comment_id, user_id)
);

CREATE TABLE IF NOT EXISTS bookmarks (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_idx INTEGER NOT NULL,
  para_index INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'reply',
  created_at INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, seen);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sess TEXT NOT NULL,
  expire INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expire ON sessions(expire);

-- Friends ask the owner to upload a book; others add a "me too" vote.
-- book_id links a fulfilled request to the uploaded book.
CREATE TABLE IF NOT EXISTS book_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  author TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'declined')),
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_book_requests_status ON book_requests(status);

CREATE TABLE IF NOT EXISTS book_request_votes (
  request_id INTEGER NOT NULL REFERENCES book_requests(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (request_id, user_id)
);

-- One row per finished /backup/download (the off-site copy), so the owner can
-- see whether the nightly download still happens. Trimmed to the newest 100.
CREATE TABLE IF NOT EXISTS backup_downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  ip TEXT,
  created_at INTEGER NOT NULL
);

-- Search inside a book: one FTS5 row per paragraph (the data-p blocks of
-- chapters.content_html). The rowid packs book, chapter and paragraph
-- (src/books/search.js), so each book's rows are one rowid range in reading
-- order. remove_diacritics 2: "joao" finds "João". Virtual tables ignore
-- foreign keys: deleteBook() removes a book's rows itself. prefix = '3': a
-- 3-letter prefix search ("wol*") reads a ready-made index instead of
-- scanning every term (~100x faster, for ~50% more index).
CREATE VIRTUAL TABLE IF NOT EXISTS para_search USING fts5(
  text,
  book_id UNINDEXED,
  chapter_idx UNINDEXED,
  para_index UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '3'
);

-- How far each book's search indexing got: books are indexed in small
-- background batches (after an upload, and after boot for older books), and
-- a restart resumes at next_idx.
CREATE TABLE IF NOT EXISTS search_progress (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  next_idx INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0
);

-- Deleted books whose search rows are still being removed in the background
-- (deleting a big book's rows at once froze the site for seconds). Book ids
-- are AUTOINCREMENT, never reused, so leftover rows can't show up in searches.
CREATE TABLE IF NOT EXISTS search_purge (
  book_id INTEGER PRIMARY KEY
);

-- Web Push: one row per subscribed browser/device. The endpoint is the push
-- service URL that reaches that device, so it is unique; re-subscribing
-- the same device (e.g. another account on it) reassigns the row.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- A reader who finished a book; stars (1-5) and a short review are optional
-- and can be added or changed later.
CREATE TABLE IF NOT EXISTS book_ratings (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  stars INTEGER CHECK (stars BETWEEN 1 AND 5),
  review TEXT,
  finished_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id)
);

CREATE INDEX IF NOT EXISTS idx_book_ratings_book ON book_ratings(book_id);

-- "What's new" on the shelf reads the latest comments first.
CREATE INDEX IF NOT EXISTS idx_comments_created ON comments(created_at);

-- The reading and finished tabs come from bookmarks and book_ratings.
-- Only the two manually curated lists need additional storage.
CREATE TABLE IF NOT EXISTS book_lists (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  list TEXT NOT NULL CHECK (list IN ('want', 'favorites')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id, list)
);
CREATE INDEX IF NOT EXISTS idx_book_lists_book ON book_lists(book_id);

-- Moving a book out of the queue is part of the same write, including
-- when a reader finishes or rates a book without ever opening it here.
CREATE TRIGGER IF NOT EXISTS reading_clears_want AFTER INSERT ON bookmarks
BEGIN
  DELETE FROM book_lists WHERE user_id = NEW.user_id AND book_id = NEW.book_id AND list = 'want';
END;
CREATE TRIGGER IF NOT EXISTS finished_clears_want AFTER INSERT ON book_ratings
BEGIN
  DELETE FROM book_lists WHERE user_id = NEW.user_id AND book_id = NEW.book_id AND list = 'want';
END;

-- Offsets are UTF-16 positions within the original paragraph's text nodes,
-- excluding controls that reader.js adds. Notes never go into cached chapters.
CREATE TABLE IF NOT EXISTS highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  start_para INTEGER NOT NULL,
  start_offset INTEGER NOT NULL,
  end_para INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  quote TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, chapter_id, start_para, start_offset, end_para, end_offset)
);
CREATE INDEX IF NOT EXISTS idx_highlights_chapter ON highlights(chapter_id);
CREATE INDEX IF NOT EXISTS idx_highlights_recent ON highlights(user_id, updated_at DESC);

-- A reaction is separate from the existing helpfulness vote.
CREATE TABLE IF NOT EXISTS comment_reactions (
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);

CREATE TABLE IF NOT EXISTS reading_goals (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  monthly INTEGER CHECK (monthly BETWEEN 1 AND 9999),
  yearly INTEGER CHECK (yearly BETWEEN 1 AND 9999)
);

-- One shared plan per public book and Monday. Use the one-based numbers
-- readers see on the shelf. The chapter URLs themselves remain zero-based.
CREATE TABLE IF NOT EXISTS club_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  creator_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week TEXT NOT NULL,
  first_chapter INTEGER NOT NULL CHECK (first_chapter >= 1),
  last_chapter INTEGER NOT NULL CHECK (last_chapter >= first_chapter),
  UNIQUE (week, book_id)
);
CREATE INDEX IF NOT EXISTS idx_club_plans_book ON club_plans(book_id);

CREATE TABLE IF NOT EXISTS club_members (
  plan_id INTEGER NOT NULL REFERENCES club_plans(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  PRIMARY KEY (plan_id, user_id)
);
