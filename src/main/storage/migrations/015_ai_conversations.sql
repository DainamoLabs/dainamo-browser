-- Saved AI sidebar conversations (P3-1, D-135, D-136). Written by main for regular windows
-- only, while "Save AI conversations" is on; private windows never write here. Deleting a
-- conversation deletes its messages (and the page text they carry) with it.
CREATE TABLE ai_conversations (
  -- A random UUID (the chat session's conversation id).
  id TEXT NOT NULL PRIMARY KEY,
  -- The first question, shortened, or what the user renamed it to (D-137).
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- When a message was last added or changed (renaming does not change it, D-137): the
  -- list's order and what Clear browsing data's time range looks at.
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX ai_conversations_updated ON ai_conversations (updated_at, id);

CREATE TABLE ai_messages (
  conversation_id TEXT NOT NULL REFERENCES ai_conversations (id) ON DELETE CASCADE,
  -- The message's id in the conversation: its order.
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  -- The message's own text (the question or the answer), searched by the list.
  text TEXT NOT NULL,
  -- Everything else as versioned JSON (D-136): status, model, error, attachments with the
  -- page text that was sent. Validated when read; an invalid row is skipped.
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, seq)
) STRICT, WITHOUT ROWID;
