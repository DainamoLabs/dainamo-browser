import type { DatabaseSync } from 'node:sqlite'
import { MAX_NEVER_SAVED_SITES } from '@shared/passwords'
import { settled, transaction } from './transaction'

/** A saved login as stored (D-104): its user name and password are encrypted. */
export interface LoginRow {
  readonly id: number
  readonly origin: string
  readonly usernameEncrypted: Uint8Array
  readonly passwordEncrypted: Uint8Array
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastUsedAt: number | null
  readonly timesUsed: number
}

export interface NewLoginRow {
  readonly origin: string
  readonly usernameEncrypted: Uint8Array
  readonly passwordEncrypted: Uint8Array
  readonly createdAt: number
  readonly updatedAt: number
}

export interface NeverSavedRow {
  readonly origin: string
  readonly addedAt: number
}

/**
 * Saved logins and the "Never saved" sites (D-104, D-105). Promise-based although node:sqlite
 * is sync. It never sees a password in plain text: encryption is the store's job.
 */
export interface LoginRepository {
  all(): Promise<LoginRow[]>
  /** Logins of exactly `origin`, the most recently used first. */
  forOrigin(origin: string): Promise<LoginRow[]>
  get(id: number): Promise<LoginRow | undefined>
  count(): Promise<number>
  /** Every origin with at least one login. */
  origins(): Promise<string[]>
  /** Adds logins in one transaction; resolves with their ids, in order. */
  insert(rows: readonly NewLoginRow[]): Promise<number[]>
  /** Replaces the encrypted user name and/or password; false if there is no such login. */
  update(
    id: number,
    changes: {
      readonly usernameEncrypted?: Uint8Array
      readonly passwordEncrypted?: Uint8Array
      readonly at: number
    },
  ): Promise<boolean>
  /** Counts a use (a fill or a sign-in); false if there is no such login. */
  markUsed(id: number, at: number): Promise<boolean>
  remove(id: number): Promise<boolean>
  neverSaved(): Promise<NeverSavedRow[]>
  isNeverSaved(origin: string): Promise<boolean>
  /** Adds `origin` (again: its time is updated), keeping the newest MAX_NEVER_SAVED_SITES. */
  addNeverSaved(origin: string, at: number): Promise<void>
  removeNeverSaved(origin: string): Promise<boolean>
}

const COLUMNS =
  'id, origin, username_encrypted, password_encrypted, created_at, updated_at, last_used_at, times_used'

function rowOf(row: Record<string, unknown>): LoginRow | undefined {
  const {
    id,
    origin,
    username_encrypted: username,
    password_encrypted: password,
    created_at: createdAt,
    updated_at: updatedAt,
    last_used_at: lastUsedAt,
    times_used: timesUsed,
  } = row
  if (
    typeof origin !== 'string' ||
    !(username instanceof Uint8Array) ||
    !(password instanceof Uint8Array)
  ) {
    return undefined
  }
  return {
    id: Number(id),
    origin,
    usernameEncrypted: username,
    passwordEncrypted: password,
    createdAt: Number(createdAt),
    updatedAt: Number(updatedAt),
    lastUsedAt: lastUsedAt === null ? null : Number(lastUsedAt),
    timesUsed: Number(timesUsed),
  }
}

const rowsOf = (rows: readonly Record<string, unknown>[]): LoginRow[] =>
  rows.flatMap((row) => rowOf(row) ?? [])

/**
 * Runs `write` (a login deleted, or its user name or password replaced) so that what it frees
 * is not left recoverable in the profile (D-104): SQLite's `secure_delete` overwrites the
 * freed space with zeros, then the write-ahead log, which still holds earlier copies of the
 * changed pages, is checkpointed into the database and truncated. Only around these writes:
 * the rest of the profile keeps SQLite's default, as secure_delete costs extra writes.
 * Filesystem copies (snapshots, an SSD's remapped blocks, backups) are out of reach.
 */
function scrubbing<T>(db: DatabaseSync, write: () => T): T {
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

export function createLoginRepository(db: DatabaseSync): LoginRepository {
  const selectAll = db.prepare(`SELECT ${COLUMNS} FROM logins ORDER BY origin, id`)
  const selectOrigin = db.prepare(
    `SELECT ${COLUMNS} FROM logins WHERE origin = ?
     ORDER BY last_used_at IS NULL, last_used_at DESC, id`,
  )
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM logins WHERE id = ?`)
  const selectCount = db.prepare('SELECT COUNT(*) AS count FROM logins')
  const selectOrigins = db.prepare('SELECT DISTINCT origin FROM logins')
  const insertOne = db.prepare(
    `INSERT INTO logins (origin, username_encrypted, password_encrypted, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?) RETURNING id`,
  )
  const updateUsername = db.prepare(
    'UPDATE logins SET username_encrypted = ?, updated_at = ? WHERE id = ?',
  )
  const updatePassword = db.prepare(
    'UPDATE logins SET password_encrypted = ?, updated_at = ? WHERE id = ?',
  )
  const updateUsed = db.prepare(
    'UPDATE logins SET last_used_at = ?, times_used = times_used + 1 WHERE id = ?',
  )
  const deleteOne = db.prepare('DELETE FROM logins WHERE id = ?')
  const selectNever = db.prepare('SELECT origin, added_at FROM logins_never_saved ORDER BY origin')
  const selectNeverOne = db.prepare('SELECT 1 FROM logins_never_saved WHERE origin = ?')
  const upsertNever = db.prepare(
    `INSERT INTO logins_never_saved (origin, added_at) VALUES (?, ?)
     ON CONFLICT (origin) DO UPDATE SET added_at = excluded.added_at`,
  )
  const pruneNever = db.prepare(
    `DELETE FROM logins_never_saved WHERE origin NOT IN (
       SELECT origin FROM logins_never_saved ORDER BY added_at DESC, origin LIMIT ?)`,
  )
  const deleteNever = db.prepare('DELETE FROM logins_never_saved WHERE origin = ?')

  return {
    all: () => settled(() => rowsOf(selectAll.all())),
    forOrigin: (origin) => settled(() => rowsOf(selectOrigin.all(origin))),
    get: (id) =>
      settled(() => {
        const row = selectOne.get(id)
        return row === undefined ? undefined : rowOf(row)
      }),
    count: () => settled(() => Number(selectCount.get()?.count ?? 0)),
    origins: () =>
      settled(() =>
        selectOrigins.all().flatMap((row) => (typeof row.origin === 'string' ? [row.origin] : [])),
      ),
    insert: (rows) =>
      settled(() =>
        transaction(db, () =>
          rows.map((row) =>
            Number(
              insertOne.get(
                row.origin,
                row.usernameEncrypted,
                row.passwordEncrypted,
                row.createdAt,
                row.updatedAt,
              )?.id,
            ),
          ),
        ),
      ),
    update: (id, changes) =>
      settled(() =>
        scrubbing(db, () =>
          transaction(db, () => {
            let changed = false
            if (changes.usernameEncrypted !== undefined) {
              changed =
                Number(updateUsername.run(changes.usernameEncrypted, changes.at, id).changes) > 0
            }
            if (changes.passwordEncrypted !== undefined) {
              changed =
                Number(updatePassword.run(changes.passwordEncrypted, changes.at, id).changes) > 0
            }
            return changed
          }),
        ),
      ),
    markUsed: (id, at) => settled(() => Number(updateUsed.run(at, id).changes) > 0),
    remove: (id) => settled(() => scrubbing(db, () => Number(deleteOne.run(id).changes) > 0)),
    neverSaved: () =>
      settled(() =>
        selectNever
          .all()
          .flatMap((row) =>
            typeof row.origin === 'string'
              ? [{ origin: row.origin, addedAt: Number(row.added_at) }]
              : [],
          ),
      ),
    isNeverSaved: (origin) => settled(() => selectNeverOne.get(origin) !== undefined),
    addNeverSaved: (origin, at) =>
      settled(() => {
        transaction(db, () => {
          upsertNever.run(origin, at)
          pruneNever.run(MAX_NEVER_SAVED_SITES)
        })
      }),
    removeNeverSaved: (origin) => settled(() => Number(deleteNever.run(origin).changes) > 0),
  }
}
