-- Favicon bytes by icon URL, and which icon each page last used.
CREATE TABLE favicon_images (
  id INTEGER PRIMARY KEY,
  icon_url TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL,
  fetched_at INTEGER NOT NULL
) STRICT;

CREATE TABLE favicon_pages (
  page_url TEXT PRIMARY KEY NOT NULL,
  icon_id INTEGER NOT NULL REFERENCES favicon_images (id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX favicon_pages_icon_id ON favicon_pages (icon_id);
CREATE INDEX favicon_pages_updated_at ON favicon_pages (updated_at);
