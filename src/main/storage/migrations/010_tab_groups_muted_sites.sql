-- Tab groups in the saved session (D7, D-064). A saved tab names its group by a key that is
-- unique within its window (`group_key`, NULL for none); each window's groups are rows of
-- session_tab_groups. Both are rewritten as a whole with session_tabs. The colour is checked
-- by the app when loading (unknown ones are skipped), so the palette can change without a
-- table rebuild.
ALTER TABLE session_tabs ADD COLUMN group_key INTEGER CHECK (group_key IS NULL OR group_key >= 0);

CREATE TABLE session_tab_groups (
  window_ordinal INTEGER NOT NULL CHECK (window_ordinal >= 0),
  group_key INTEGER NOT NULL CHECK (group_key >= 0),
  name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL,
  collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
  PRIMARY KEY (window_ordinal, group_key)
) STRICT, WITHOUT ROWID;

-- Sites muted from the tab menu (D7, D-067): every tab of the origin is muted. One row per
-- origin; private windows keep theirs in memory and never write here.
CREATE TABLE muted_sites (
  origin TEXT NOT NULL PRIMARY KEY,
  muted_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
