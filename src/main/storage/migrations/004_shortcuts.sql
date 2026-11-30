-- New-tab page shortcuts, in the order the page shows them (position ascending). Ids are
-- AUTOINCREMENT so a page holding a stale list never edits a newer row that took an id.
CREATE TABLE shortcuts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL,
  -- 0 for the built-in defaults until the user points them elsewhere. Only shortcuts the
  -- user chose keep their favicon links when history is cleared (D-023).
  user_chosen INTEGER NOT NULL DEFAULT 1 CHECK (user_chosen IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX shortcuts_position ON shortcuts (position);

-- The default set is installed here, once per profile (D-023): a migration runs exactly
-- once, so a user who removes the defaults never gets them back.
INSERT INTO shortcuts (url, title, position, user_chosen, created_at, updated_at) VALUES
  ('https://www.youtube.com/', 'YouTube', 0, 0, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('https://github.com/', 'GitHub', 1, 0, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('https://www.reddit.com/', 'Reddit', 2, 0, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('https://x.com/', 'X', 3, 0, CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER));
