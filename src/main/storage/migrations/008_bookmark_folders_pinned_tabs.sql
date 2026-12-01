-- Bookmark folders (D5, D-053). Bookmarks become a tree under two fixed roots, as in
-- Chrome: the bookmarks bar ('bar') and "Other bookmarks" ('other'). A row without a URL is
-- a folder (003); `root` marks the two roots, which have no parent. Every other row has a
-- folder as its parent, so deleting a folder (ON DELETE CASCADE, 003) takes its whole
-- subtree and no row is ever orphaned. Positions are dense (0, 1, 2, …) per folder and read
-- through bookmarks_parent_position (003). Cycles, depth (20) and counts (100,000) are
-- enforced by the repository, which these triggers back up for the structural rules.
ALTER TABLE bookmarks ADD COLUMN root TEXT CHECK (root IN ('bar', 'other'));
CREATE UNIQUE INDEX bookmarks_root ON bookmarks (root) WHERE root IS NOT NULL;
-- The folder tree (the bookmarks page, the star's folder picker) without reading bookmarks.
CREATE INDEX bookmarks_folders ON bookmarks (parent_id, position) WHERE url IS NULL;

INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at, root)
VALUES
  (NULL, NULL, 'Bookmarks bar', 0, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 'bar'),
  (NULL, NULL, 'Other bookmarks', 1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 'other');

-- Phase 1's flat bookmarks (and any folder rows at the top) move into "Other bookmarks",
-- keeping their order, so the bar starts empty (D-053). Every folder's positions are
-- renumbered densely: Phase 1 left gaps after deletions.
CREATE TEMP TABLE bookmark_positions AS
  SELECT id, row_number() OVER (
    PARTITION BY COALESCE(parent_id, -1) ORDER BY position, id
  ) - 1 AS position
  FROM bookmarks WHERE root IS NULL;

UPDATE bookmarks SET
  position = (SELECT p.position FROM bookmark_positions AS p WHERE p.id = bookmarks.id),
  parent_id = COALESCE(parent_id, (SELECT r.id FROM bookmarks AS r WHERE r.root = 'other'))
WHERE root IS NULL;

DROP TABLE bookmark_positions;

-- The roots stay where they are and what they are.
CREATE TRIGGER bookmarks_roots_kept BEFORE DELETE ON bookmarks
WHEN OLD.root IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'bookmark roots cannot be deleted'); END;

CREATE TRIGGER bookmarks_roots_fixed BEFORE UPDATE OF parent_id, url, root ON bookmarks
WHEN OLD.root IS NOT NULL OR NEW.root IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'bookmark roots cannot change'); END;

-- Every other row lives in a folder.
CREATE TRIGGER bookmarks_parent_insert BEFORE INSERT ON bookmarks
WHEN NEW.root IS NULL AND (
  NEW.parent_id IS NULL
  OR NOT EXISTS (SELECT 1 FROM bookmarks WHERE id = NEW.parent_id AND url IS NULL)
)
BEGIN SELECT RAISE(ABORT, 'a bookmark must be in a folder'); END;

CREATE TRIGGER bookmarks_parent_update BEFORE UPDATE OF parent_id ON bookmarks
WHEN NEW.parent_id IS NULL
  OR NEW.parent_id = NEW.id
  OR NOT EXISTS (SELECT 1 FROM bookmarks WHERE id = NEW.parent_id AND url IS NULL)
BEGIN SELECT RAISE(ABORT, 'a bookmark must be in a folder'); END;

-- A folder stays a folder and a bookmark a bookmark.
CREATE TRIGGER bookmarks_kind_fixed BEFORE UPDATE OF url ON bookmarks
WHEN (OLD.url IS NULL) != (NEW.url IS NULL)
BEGIN SELECT RAISE(ABORT, 'a bookmark cannot become a folder or the reverse'); END;

-- Pinned tabs (D5, D-055): restored pinned, at the left of the strip. Existing saved tabs are
-- not pinned.
ALTER TABLE session_tabs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1));
