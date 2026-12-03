import type { DatabaseSync } from 'node:sqlite'
import { escapeLike } from './history-repository'
import { scrubbing, settled, transaction } from './transaction'

/** A stored message (P3-1, D-136): `data` is the versioned JSON the store reads and writes. */
export interface AiMessageRow {
  readonly seq: number
  readonly role: string
  readonly text: string
  readonly data: string
  readonly createdAt: number
}

/** What one write of a conversation changes, in one transaction. */
export interface AiConversationWrite {
  readonly id: string
  readonly title: string
  /** `updated_at`, and `created_at` when the conversation is new. */
  readonly at: number
  readonly upserts: readonly AiMessageRow[]
  /**
   * Every message id the conversation has now: stored rows not in it are deleted (an answer
   * Regenerate replaced, rows a load skipped or did not reach).
   */
  readonly keep: readonly number[]
}

export interface AiConversationListRow {
  readonly id: string
  readonly title: string
  readonly updatedAt: number
  readonly messageCount: number
}

export interface AiStoredConversation {
  readonly id: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
  /** In order, at most the number asked for. */
  readonly messages: readonly AiMessageRow[]
  /** The highest message id stored (also of rows not returned); 0 without messages. */
  readonly maxSeq: number
}

export interface AiConversationListQuery {
  /** Only conversations whose title or a message's text contains it (ASCII case-insensitive). */
  readonly query?: string
  /** Only those after this one in the list's order (newest first). */
  readonly after?: { readonly updatedAt: number; readonly id: string }
  readonly limit: number
}

/**
 * Saved AI conversations and their messages (P3-1, D-135, D-136). Promise-based although
 * node:sqlite is sync. Deleting conversations overwrites the freed space (`scrubbing`, as for
 * logins and API keys): their messages carry page text.
 */
export interface AiConversationRepository {
  /**
   * Writes a conversation's changes; `created`: it was not stored before. A new conversation
   * past `cap.max` deletes the least recently changed ones (not those in `cap.keep`), in the
   * same call; `evicted` names them.
   */
  save(
    write: AiConversationWrite,
    cap?: { readonly max: number; readonly keep: ReadonlySet<string> },
  ): Promise<{ readonly created: boolean; readonly evicted: readonly string[] }>
  /** A page of the list, newest first (by `updated_at`, then id). */
  list(query: AiConversationListQuery): Promise<AiConversationListRow[]>
  /** A conversation with its first `maxMessages` messages; null if it is not stored. */
  load(id: string, maxMessages: number): Promise<AiStoredConversation | null>
  /** False if there is no such conversation. Does not change its place in the list. */
  rename(id: string, title: string): Promise<boolean>
  /** Deletes these conversations and their messages; resolves with how many were stored. */
  remove(ids: readonly string[]): Promise<number>
  /** Deletes every conversation and every message row; resolves with how many there were. */
  removeAll(): Promise<number>
  /** Conversations that changed at or after `start` (ms since epoch). */
  idsUpdatedSince(start: number): Promise<string[]>
  /** Which of `ids` are stored. */
  existing(ids: readonly string[]): Promise<string[]>
  /** Every stored conversation's id. */
  allIds(): Promise<string[]>
  count(): Promise<number>
  /**
   * Keeps the `max` most recently changed conversations (and every one in `keep`), deleting
   * the rest; resolves with the deleted ids.
   */
  evict(max: number, keep: ReadonlySet<string>): Promise<string[]>
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const integer = (value: unknown): number =>
  typeof value === 'number' || typeof value === 'bigint' ? Number(value) : 0

export function createAiConversationRepository(db: DatabaseSync): AiConversationRepository {
  const exists = db.prepare('SELECT 1 AS found FROM ai_conversations WHERE id = ?')
  const upsertConversation = db.prepare(
    `INSERT INTO ai_conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`,
  )
  const upsertMessage = db.prepare(
    `INSERT INTO ai_messages (conversation_id, seq, role, text, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (conversation_id, seq) DO UPDATE SET
       role = excluded.role, text = excluded.text, data = excluded.data`,
  )
  const deleteOthers = db.prepare(
    `DELETE FROM ai_messages WHERE conversation_id = ?
       AND seq NOT IN (SELECT value FROM json_each(?))`,
  )
  const selectConversation = db.prepare(
    'SELECT id, title, created_at, updated_at FROM ai_conversations WHERE id = ?',
  )
  const selectMessages = db.prepare(
    `SELECT seq, role, text, data, created_at FROM ai_messages
     WHERE conversation_id = ? ORDER BY seq LIMIT ?`,
  )
  const selectMaxSeq = db.prepare(
    'SELECT MAX(seq) AS max_seq FROM ai_messages WHERE conversation_id = ?',
  )
  const renameConversation = db.prepare('UPDATE ai_conversations SET title = ? WHERE id = ?')
  const deleteConversation = db.prepare('DELETE FROM ai_conversations WHERE id = ?')
  const deleteMessagesOf = db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?')
  const countAll = db.prepare('SELECT COUNT(*) AS n FROM ai_conversations')
  const selectAllIds = db.prepare('SELECT id FROM ai_conversations')
  const deleteAllMessages = db.prepare('DELETE FROM ai_messages')
  const deleteAllConversations = db.prepare('DELETE FROM ai_conversations')
  const selectSince = db.prepare('SELECT id FROM ai_conversations WHERE updated_at >= ?')
  const selectOverflow = db.prepare(
    'SELECT id FROM ai_conversations ORDER BY updated_at DESC, id DESC LIMIT -1 OFFSET ?',
  )
  // One statement per shape of the list query (search or not, after a row or not).
  const listSql = (search: boolean, after: boolean) =>
    `SELECT c.id, c.title, c.updated_at,
       (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) AS message_count
     FROM ai_conversations c
     WHERE 1 = 1
     ${
       search
         ? `AND (c.title LIKE ?1 ESCAPE '\\' OR EXISTS (
              SELECT 1 FROM ai_messages m WHERE m.conversation_id = c.id AND m.text LIKE ?1 ESCAPE '\\'))`
         : ''
     }
     ${after ? 'AND (c.updated_at < ?2 OR (c.updated_at = ?2 AND c.id < ?3))' : ''}
     ORDER BY c.updated_at DESC, c.id DESC LIMIT ?4`
  const listStatements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  const listStatement = (search: boolean, after: boolean) => {
    const key = `${String(search)}:${String(after)}`
    let statement = listStatements.get(key)
    if (statement === undefined) {
      statement = db.prepare(listSql(search, after))
      listStatements.set(key, statement)
    }
    return statement
  }

  /** Deletes conversations (messages first: the foreign key would cascade, but be explicit). */
  const removeIds = (ids: readonly string[]): number => {
    if (ids.length === 0) return 0
    return scrubbing(db, () =>
      transaction(db, () => {
        let removed = 0
        for (const id of ids) {
          deleteMessagesOf.run(id)
          removed += Number(deleteConversation.run(id).changes)
        }
        return removed
      }),
    )
  }

  /** Conversations past the `max` most recently changed, but those in `keep`. */
  const overflow = (max: number, keep: ReadonlySet<string>): string[] =>
    selectOverflow
      .all(max)
      .map((row) => text(row.id))
      .filter((id) => !keep.has(id))

  return {
    save: (write, cap) =>
      settled(() => {
        // Scrubbed as a whole: a replaced answer, a dropped row and the space an updated row
        // freed may hold page text (D-139).
        const created = scrubbing(db, () =>
          transaction(db, () => {
            const isNew = exists.get(write.id) === undefined
            upsertConversation.run(write.id, write.title, write.at, write.at)
            for (const row of write.upserts) {
              upsertMessage.run(write.id, row.seq, row.role, row.text, row.data, row.createdAt)
            }
            deleteOthers.run(write.id, JSON.stringify(write.keep))
            return isNew
          }),
        )
        const evicted = created && cap !== undefined ? overflow(cap.max, cap.keep) : []
        removeIds(evicted)
        return { created, evicted }
      }),

    list: ({ query, after, limit }) =>
      settled(() => {
        const search = query !== undefined && query !== ''
        const statement = listStatement(search, after !== undefined)
        // Numbered parameters (a statement may leave some unused; ?4 makes four): ?1 the
        // pattern, ?2 and ?3 the cursor, ?4 the limit.
        const values: (string | number | null)[] = [
          search ? `%${escapeLike(query)}%` : null,
          after?.updatedAt ?? null,
          after?.id ?? null,
          limit,
        ]
        return statement.all(...values).map((row) => ({
          id: text(row.id),
          title: text(row.title),
          updatedAt: integer(row.updated_at),
          messageCount: integer(row.message_count),
        }))
      }),

    load: (id, maxMessages) =>
      settled(() => {
        const row = selectConversation.get(id)
        if (row === undefined) return null
        const messages = selectMessages.all(id, maxMessages).map((message) => ({
          seq: integer(message.seq),
          role: text(message.role),
          text: text(message.text),
          data: text(message.data),
          createdAt: integer(message.created_at),
        }))
        return {
          id: text(row.id),
          title: text(row.title),
          createdAt: integer(row.created_at),
          updatedAt: integer(row.updated_at),
          messages,
          maxSeq: integer(selectMaxSeq.get(id)?.max_seq),
        }
      }),

    rename: (id, title) => settled(() => Number(renameConversation.run(title, id).changes) > 0),

    remove: (ids) => settled(() => removeIds(ids)),

    removeAll: () =>
      settled(() =>
        scrubbing(db, () =>
          transaction(db, () => {
            const removed = Number(countAll.get()?.n ?? 0)
            deleteAllMessages.run()
            deleteAllConversations.run()
            return removed
          }),
        ),
      ),

    idsUpdatedSince: (start) => settled(() => selectSince.all(start).map((row) => text(row.id))),

    existing: (ids) => settled(() => ids.filter((id) => exists.get(id) !== undefined)),

    allIds: () => settled(() => selectAllIds.all().map((row) => text(row.id))),

    count: () => settled(() => integer(countAll.get()?.n)),

    evict: (max, keep) =>
      settled(() => {
        const ids = overflow(max, keep)
        removeIds(ids)
        return ids
      }),
  }
}
