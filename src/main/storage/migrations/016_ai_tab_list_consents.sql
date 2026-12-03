-- "Don't ask again" for sending lists of tab titles and addresses to a remote model provider
-- (P3-4, D-152), kept apart from page text (014): agreeing to one is not agreeing to the other.
-- One row per provider the user allowed, bound to the provider's origin at that time: a
-- provider moved to another origin asks again. Removing the provider removes its row. Private
-- windows never write here.
CREATE TABLE ai_tab_list_consents (
  provider_id TEXT NOT NULL PRIMARY KEY REFERENCES ai_providers (id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
