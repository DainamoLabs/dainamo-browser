import type { DatabaseSync } from 'node:sqlite'
import type { Logger } from '../logging'

export interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

/** The profile was written by a newer Dainamo; it is left untouched. */
export class DatabaseTooNewError extends Error {
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(`database schema version ${found} is newer than the supported version ${supported}`)
    this.name = 'DatabaseTooNewError'
  }
}

export class MigrationError extends Error {
  constructor(
    readonly migration: Pick<Migration, 'version' | 'name'>,
    options: { cause: unknown },
  ) {
    super(`migration ${migration.version} (${migration.name}) failed`, options)
    this.name = 'MigrationError'
  }
}

/** migrate() wraps each migration in its own transaction; a migration must not end it. */
const TRANSACTION_CONTROL =
  /\b(?:COMMIT|ROLLBACK|END\s+TRANSACTION)\b|\bBEGIN\s*(?:;|$|TRANSACTION\b|IMMEDIATE\b|EXCLUSIVE\b|DEFERRED\b)/im

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  return row?.user_version ?? 0
}

/** Migrations must be numbered 1, 2, 3, … with no gaps or duplicates. */
export function assertValidMigrations(migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `migration "${migration.name}" has version ${migration.version}, expected ${index + 1}`,
      )
    }
    if (migration.sql.trim() === '') throw new Error(`migration "${migration.name}" is empty`)
    if (TRANSACTION_CONTROL.test(migration.sql)) {
      throw new Error(`migration "${migration.name}" must not control transactions itself`)
    }
  })
}

/**
 * Brings `db` up to the newest migration. The schema version lives in
 * `PRAGMA user_version`, which SQLite updates transactionally, so each migration and its
 * version bump commit together or not at all. Run it with foreign key enforcement off (so a
 * table rebuild can't cascade); violations are checked before each commit instead.
 *
 * Throws DatabaseTooNewError, without changing anything, for a profile from a newer version.
 */
export function migrate(
  db: DatabaseSync,
  migrations: readonly Migration[],
  log: Logger,
): { readonly from: number; readonly to: number } {
  assertValidMigrations(migrations)
  const latest = migrations.length
  const from = schemaVersion(db)
  if (from > latest) throw new DatabaseTooNewError(from, latest)

  for (const migration of migrations.slice(from)) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migration.sql)
      if (!db.isTransaction) throw new Error('the migration ended its transaction')
      const violations = db.prepare('PRAGMA foreign_key_check').all()
      if (violations.length > 0) {
        throw new Error(`${violations.length} foreign key violation(s)`)
      }
      // version is a validated integer, so interpolation is safe (PRAGMA takes no parameters).
      db.exec(`PRAGMA user_version = ${migration.version}`)
      db.exec('COMMIT')
    } catch (error) {
      // SQLite may already have rolled back (e.g. SQLITE_FULL); a second ROLLBACK would throw
      // and hide the real error.
      if (db.isTransaction) db.exec('ROLLBACK')
      throw new MigrationError(migration, { cause: error })
    }
    log.info('applied migration', { version: migration.version, name: migration.name })
  }
  return { from, to: latest }
}
