import type { DatabaseSync } from 'node:sqlite'

/** Runs `body` in a transaction, rolling back on error (unless SQLite already did). */
export function transaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec('BEGIN')
  try {
    const result = body()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Runs a synchronous query and settles a promise with its result, so the repositories'
 * Promise interfaces reject (rather than throw) when SQLite fails.
 */
export function settled<T>(body: () => T): Promise<T> {
  try {
    return Promise.resolve(body())
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}

/**
 * Runs `write` (a login or an API key deleted, or replaced) so that what it frees is not left
 * recoverable in the profile (D-104, D-112): SQLite's `secure_delete` overwrites the
 * freed space with zeros, then the write-ahead log, which still holds earlier copies of the
 * changed pages, is checkpointed into the database and truncated. Only around these writes:
 * the rest of the profile keeps SQLite's default, as secure_delete costs extra writes.
 * Filesystem copies (snapshots, an SSD's remapped blocks, backups) are out of reach.
 */
export function scrubbing<T>(db: DatabaseSync, write: () => T): T {
  const before = Number(db.prepare('PRAGMA secure_delete').get()?.secure_delete ?? 0)
  db.exec('PRAGMA secure_delete = ON')
  let result: T
  try {
    result = write()
  } finally {
    // 0, 1 or 2 (FAST), read from SQLite: safe to interpolate (PRAGMA takes no parameters).
    db.exec(`PRAGMA secure_delete = ${String(before === 1 || before === 2 ? before : 0)}`)
  }
  // Busy only while another connection reads the profile (none does): the log is then
  // checkpointed by SQLite later, and truncated at the next scrubbed write.
  db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
  return result
}
