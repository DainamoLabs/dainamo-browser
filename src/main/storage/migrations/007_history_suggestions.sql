-- Address-bar suggestions (D2). Each visit gets:
-- * typed: it came from the address bar (typed or picked there).
-- Each page gets:
-- * typed_count: how many of its visits are typed (recounted from the visits whenever they
--   are deleted or moved, like visit_count), which ranks and inline-completes a page above
--   ones only reached through links;
-- * match_key: the URL lowercased, without http(s):// and a leading www. (urlMatchKey in
--   src/shared/suggestions/match.ts computes the same value for new rows), indexed so a
--   typed prefix is a range seek instead of a scan.
-- A last_visit_at index bounds the substring search to the most recently visited pages, and
-- a created_at index the bookmark search to the newest bookmarks.
-- Existing visits count as not typed. The backfill rewrites every history_urls row once
-- (about 0.1 s for 100,000 pages, measured in memory).
ALTER TABLE history_visits ADD COLUMN typed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE history_urls ADD COLUMN typed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE history_urls ADD COLUMN match_key TEXT NOT NULL DEFAULT '';

UPDATE history_urls SET match_key = (
  SELECT CASE WHEN rest LIKE 'www.%' THEN substr(rest, 5) ELSE rest END
  FROM (
    SELECT CASE
      WHEN lower(history_urls.url) LIKE 'https://%' THEN substr(lower(history_urls.url), 9)
      WHEN lower(history_urls.url) LIKE 'http://%' THEN substr(lower(history_urls.url), 8)
      ELSE lower(history_urls.url)
    END AS rest
  )
);

CREATE INDEX history_urls_match_key ON history_urls (match_key);
CREATE INDEX history_urls_last_visit_at ON history_urls (last_visit_at);
CREATE INDEX bookmarks_created_at ON bookmarks (created_at);
