-- Model providers the user configured (P2-1, D-112): kind, name, endpoint, whether it is
-- used, its chosen model, and which one is the default. Nothing is contacted until a row
-- exists and the user asks for something.
CREATE TABLE ai_providers (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- The user confirmed plain http to a local-network address (never needed for loopback).
  allow_private_http INTEGER NOT NULL DEFAULT 0,
  -- The model this provider uses by default; null until one is chosen.
  default_model TEXT,
  -- 1 for the provider whose model is the app's default (at most one row).
  is_default INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX ai_providers_one_default ON ai_providers (is_default) WHERE is_default = 1;

-- API keys (D-112): encrypted with safeStorage (the D17 cipher rules), never in plain text.
-- `key_origin` is the endpoint origin the key was entered for: a key is only ever sent there,
-- and changing a provider's origin deletes its key. `key_hint` is the key's last four
-- characters (only for keys of 20 characters or more), shown as "Key ends in …".
CREATE TABLE ai_provider_keys (
  provider_id TEXT NOT NULL PRIMARY KEY REFERENCES ai_providers (id) ON DELETE CASCADE,
  key_encrypted BLOB NOT NULL,
  key_origin TEXT NOT NULL,
  key_hint TEXT,
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
