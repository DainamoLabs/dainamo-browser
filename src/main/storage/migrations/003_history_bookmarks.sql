-- Browsing history: one row per page (http(s) URL without credentials or fragment), and
-- one row per visit to it. Visit and bookmark ids are AUTOINCREMENT so a deleted id is never
-- reused: a page holding a stale list must not delete a newer row that took its id.
CREATE TABLE history_urls (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  visit_count INTEGER NOT NULL DEFAULT 0,
  last_visit_at INTEGER NOT NULL
) STRICT;

CREATE TABLE history_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url_id INTEGER NOT NULL REFERENCES history_urls (id) ON DELETE CASCADE,
  visited_at INTEGER NOT NULL
) STRICT;

CREATE INDEX history_visits_visited_at ON history_visits (visited_at);
-- Searches find pages first, then their visits in time order through this index.
CREATE INDEX history_visits_url_id_visited_at ON history_visits (url_id, visited_at);

-- Bookmarks. A row without a URL is a folder; parent_id is NULL at the root. The Phase 1 UI
-- only creates root-level URL bookmarks.
CREATE TABLE bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES bookmarks (id) ON DELETE CASCADE,
  url TEXT,
  title TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX bookmarks_url ON bookmarks (url);
CREATE INDEX bookmarks_parent_position ON bookmarks (parent_id, position);
