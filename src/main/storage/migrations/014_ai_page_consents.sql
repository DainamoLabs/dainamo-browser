-- "Don't ask again" for sending page text to a remote model provider (P2-3, D-122). One row
-- per provider the user allowed, bound to the provider's origin at that time: a provider moved
-- to another origin asks again. Removing the provider removes its row. Private windows never
-- write here.
CREATE TABLE ai_page_consents (
  provider_id TEXT NOT NULL PRIMARY KEY REFERENCES ai_providers (id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
