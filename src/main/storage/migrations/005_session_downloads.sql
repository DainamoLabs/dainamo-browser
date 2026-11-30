-- The open tabs of each window, rewritten as a whole on every save (docs/architecture.md,
-- "Session restore"). `entries` is a JSON array of {url, title}: the tab's back/forward list,
-- sanitised (no credentials, no data:/file: entries, at most 50), never Chromium's page state.
CREATE TABLE session_tabs (
  window_ordinal INTEGER NOT NULL CHECK (window_ordinal >= 0),
  position INTEGER NOT NULL CHECK (position >= 0),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  title TEXT NOT NULL DEFAULT '',
  entries TEXT NOT NULL,
  entry_index INTEGER NOT NULL CHECK (entry_index >= 0),
  PRIMARY KEY (window_ordinal, position)
) STRICT, WITHOUT ROWID;

-- Downloads, listed on dainamo://downloads. Ids are AUTOINCREMENT so a page holding a stale
-- list never acts on a newer download that took an id. `path` is where the file was saved;
-- it is never sent to a page. URLs are stored without credentials.
CREATE TABLE downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  filename TEXT NOT NULL,
  path TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT '',
  total_bytes INTEGER NOT NULL DEFAULT 0,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK (state IN ('progressing', 'completed', 'cancelled', 'interrupted')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;

CREATE INDEX downloads_started_at ON downloads (started_at);
