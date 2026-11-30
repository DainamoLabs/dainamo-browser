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
