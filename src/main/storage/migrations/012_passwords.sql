-- Saved logins (D17, D-104): the origin they belong to in plain text (it is how they are
-- found), the user name and the password each encrypted with Electron's safeStorage (the
-- OS keychain's key), never in plain text. Private windows never write here.
CREATE TABLE logins (
  id INTEGER PRIMARY KEY,
  origin TEXT NOT NULL,
  username_encrypted BLOB NOT NULL,
  password_encrypted BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  -- When the password last changed (saved, updated, edited or imported).
  updated_at INTEGER NOT NULL,
  -- When it was last filled or signed in with; null if never.
  last_used_at INTEGER,
  times_used INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX logins_origin ON logins (origin);

-- Sites where the user chose "Never" for saving (D-105), by exact origin.
CREATE TABLE logins_never_saved (
  origin TEXT NOT NULL PRIMARY KEY,
  added_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
