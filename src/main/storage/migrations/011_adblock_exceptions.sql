-- Sites where the user allowed ads and trackers (D15, D-097): blocking is off for pages of
-- the site. Keyed by host name (lowercase, no port), so http and https share an exception.
-- Private windows keep theirs in memory and never write here.
CREATE TABLE adblock_exceptions (
  site TEXT NOT NULL PRIMARY KEY,
  added_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
