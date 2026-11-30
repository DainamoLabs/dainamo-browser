import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from '../logging'
import { DatabaseTooNewError, migrate, schemaVersion, type Migration } from './migrate'

/** SQLite result codes for a file that is not a usable database. */
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

/** Files SQLite keeps next to a database; they move with it. */
const COMPANION_SUFFIXES = ['', '-wal', '-shm', '-journal'] as const

export interface OpenDatabaseOptions {
  /** A file path (':memory:' only in tests). */
  readonly path: string
  readonly migrations: readonly Migration[]
  readonly log: Logger
  readonly now?: () => number
}

/**
 * Opens and migrates the profile database, then runs `init` (loading settings, pruning, …)
 * on it, and returns what `init` returns.
 *
 * If SQLite reports corruption at any point in that sequence, the database is closed, moved
 * aside with its companion files as `<name>.corrupt-<timestamp>` (kept for recovery), and the
 * whole sequence runs again on a fresh database (D-018). `init` is part of the guarded
 * sequence because a damaged file can have a readable header and broken pages behind it.
 * Every other error, including DatabaseTooNewError, is rethrown and the file left alone.
 *
 * Synchronous I/O: call it once at startup, never on a hot path.
 */
export async function openDatabase<T>(
  options: OpenDatabaseOptions,
  init: (db: DatabaseSync) => T | Promise<T>,
): Promise<T> {
  const { path, log } = options
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    return await openAndInit(options, init)
  } catch (error) {
    if (!isCorruption(error)) throw error
    const aside = `${path}.corrupt-${(options.now ?? Date.now)()}`
    log.error('profile database is unreadable; moving it aside and starting fresh', {
      aside,
      error,
    })
    for (const suffix of COMPANION_SUFFIXES) {
      if (existsSync(path + suffix)) renameSync(path + suffix, aside + suffix)
    }
    return openAndInit(options, init)
  }
}

/** A migrated in-memory database (tests). */
export function openMemoryDatabase(migrations: readonly Migration[], log: Logger): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  configure(db, migrations, log)
  return db
}

async function openAndInit<T>(
  { path, migrations, log }: OpenDatabaseOptions,
  init: (db: DatabaseSync) => T | Promise<T>,
): Promise<T> {
  const db = new DatabaseSync(path)
  try {
    configure(db, migrations, log)
    return await init(db)
  } catch (error) {
    if (db.isOpen) db.close()
    throw error
  }
}

function configure(db: DatabaseSync, migrations: readonly Migration[], log: Logger): void {
  // Checked before anything writes to the file, so a newer profile stays byte-for-byte as is.
  const version = schemaVersion(db)
  if (version > migrations.length) throw new DatabaseTooNewError(version, migrations.length)

  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA busy_timeout = 2000')
  // Migrations run with enforcement off, so a table rebuild can't cascade-delete rows;
  // migrate() runs PRAGMA foreign_key_check before each commit instead.
  db.exec('PRAGMA foreign_keys = OFF')
  const { from, to } = migrate(db, migrations, log)
  if (from !== to) log.info('profile database migrated', { from, to })
  db.exec('PRAGMA foreign_keys = ON')
}

/** Whether `error` (or its cause) is SQLite reporting a damaged or foreign file. */
export function isCorruption(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('errcode' in current) {
      const code = Number(current.errcode) & 0xff // extended codes keep the primary in the low byte
      if (code === SQLITE_CORRUPT || code === SQLITE_NOTADB) return true
    }
  }
  return false
}
