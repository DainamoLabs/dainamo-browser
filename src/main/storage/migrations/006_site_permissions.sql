-- Remembered answers to site permission prompts (D-032): one row per top-level origin and
-- permission. The permission name is validated by the app (unknown names are ignored when
-- loading), so adding a permission later needs no table rebuild.
CREATE TABLE site_permissions (
  origin TEXT NOT NULL,
  permission TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'block')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (origin, permission)
) STRICT, WITHOUT ROWID;

CREATE INDEX site_permissions_updated_at ON site_permissions (updated_at);
