import { readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  DatabaseTooNewError,
  MigrationError,
  migrate,
  schemaVersion,
  type Migration,
} from './migrate'
import { urlMatchKey } from '@shared/suggestions/match'
import { MIGRATIONS } from './migrations'
import { testLogger } from './testing'

const LATEST = MIGRATIONS.length

const fresh = () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  return db
}

/** Tables, indexes and their SQL: what "the same schema" means. */
const schemaOf = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all()

/**
 * Data written by the app at each schema version, used to check upgrades keep it. When a
 * migration is added, add a seed for the version before it.
 */
const SEEDS: Readonly<Record<number, (db: DatabaseSync) => void>> = {
  1: (db) => {
    db.prepare("INSERT INTO settings VALUES ('search.engine', ?, 1)").run(
      JSON.stringify({ kind: 'preset', id: 'google' }),
    )
  },
  2: (db) => {
    db.prepare(
      "INSERT INTO favicon_images (id, icon_url, mime_type, data, fetched_at) VALUES (1, 'https://a.example/i.png', 'image/png', x'89504e47', 1)",
    ).run()
    db.prepare("INSERT INTO favicon_pages VALUES ('https://a.example/', 1, 1)").run()
  },
  3: (db) => {
    db.prepare(
      "INSERT INTO history_urls (id, url, title, visit_count, last_visit_at) VALUES (1, 'https://a.example/', 'A', 2, 20)",
    ).run()
    db.prepare(
      'INSERT INTO history_visits (id, url_id, visited_at) VALUES (1, 1, 10), (2, 1, 20)',
    ).run()
    db.prepare(
      "INSERT INTO bookmarks (id, parent_id, url, title, position, created_at, updated_at) VALUES (1, NULL, NULL, 'Folder', 0, 1, 1), (2, 1, 'https://a.example/', 'A', 0, 1, 1)",
    ).run()
  },
  4: (db) => {
    db.prepare('DELETE FROM shortcuts WHERE id = 2').run()
    db.prepare(
      "INSERT INTO shortcuts (url, title, position, created_at, updated_at) VALUES ('https://a.example/', 'A', 4, 1, 1)",
    ).run()
  },
  5: (db) => {
    db.prepare(
      'INSERT INTO session_tabs VALUES (0, 0, 1, \'A\', \'[{"url":"https://a.example/","title":"A"}]\', 0)',
    ).run()
    db.prepare(
      "INSERT INTO downloads (url, filename, path, total_bytes, received_bytes, state, started_at, ended_at) VALUES ('https://a.example/f.pdf', 'f.pdf', '/tmp/f.pdf', 3, 3, 'completed', 1, 2)",
    ).run()
  },
  6: (db) => {
    db.prepare(
      "INSERT INTO site_permissions VALUES ('https://a.example', 'geolocation', 'allow', 1), ('https://a.example', 'camera', 'block', 2)",
    ).run()
  },
}

describe('migration list', () => {
  it('matches the .sql files in migrations/', () => {
    const files = readdirSync(new URL('./migrations', import.meta.url))
      .filter((file) => file.endsWith('.sql'))
      .sort()
    expect(files).toEqual(
      MIGRATIONS.map((m) => `${String(m.version).padStart(3, '0')}_${m.name}.sql`),
    )
  })

  it('rejects gaps, duplicates and empty migrations', () => {
    const log = testLogger()
    const bad: Migration[][] = [
      [{ version: 2, name: 'x', sql: 'SELECT 1' }],
      [
        { version: 1, name: 'a', sql: 'SELECT 1' },
        { version: 1, name: 'b', sql: 'SELECT 1' },
      ],
      [{ version: 1, name: 'a', sql: '  ' }],
    ]
    for (const migrations of bad) expect(() => migrate(fresh(), migrations, log)).toThrow()
  })
})

describe('migrate', () => {
  it('builds the latest schema on an empty database', () => {
    const db = fresh()
    expect(migrate(db, MIGRATIONS, testLogger())).toEqual({ from: 0, to: LATEST })
    expect(schemaVersion(db)).toBe(LATEST)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('is a no-op when already up to date', () => {
    const db = fresh()
    migrate(db, MIGRATIONS, testLogger())
    const before = schemaOf(db)
    expect(migrate(db, MIGRATIONS, testLogger())).toEqual({ from: LATEST, to: LATEST })
    expect(schemaOf(db)).toEqual(before)
  })

  const expectedSchema = (() => {
    const db = fresh()
    migrate(db, MIGRATIONS, testLogger())
    return schemaOf(db)
  })()

  for (let version = 0; version < LATEST; version += 1) {
    it(`upgrades a version ${version} database to the latest schema, keeping its data`, () => {
      const db = fresh()
      migrate(db, MIGRATIONS.slice(0, version), testLogger())
      for (let seeded = 1; seeded <= version; seeded += 1) SEEDS[seeded]?.(db)
      const before = Object.fromEntries(
        (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
            name: string
          }[]
        ).map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
      )

      expect(migrate(db, MIGRATIONS, testLogger())).toEqual({ from: version, to: LATEST })
      expect(schemaOf(db)).toEqual(expectedSchema)
      for (const [table, rows] of Object.entries(before)) {
        const after = db.prepare(`SELECT * FROM "${table}"`).all()
        // Migrations that seed AUTOINCREMENT tables (004's default shortcuts) add counters.
        if (table === 'sqlite_sequence') expect(after, table).toEqual(expect.arrayContaining(rows))
        // Rows keep every value; columns added later (007's history_urls ones) may appear.
        else expect(after, table).toEqual(rows.map((row): unknown => expect.objectContaining(row)))
      }
    })
  }

  it('has a seed for every version but the latest, so upgrades are tested with data', () => {
    for (let version = 1; version < LATEST; version += 1)
      expect(SEEDS[version], `v${version}`).toBeDefined()
  })

  it('derives the history match keys of existing pages as urlMatchKey does (007)', () => {
    const db = fresh()
    migrate(db, MIGRATIONS.slice(0, 6), testLogger())
    const urls = [
      'https://www.Example.com/A?q=1',
      'http://www.www.example/',
      'https://github.com/x',
      'http://127.0.0.1:8080/a',
      'https://wwwx.example/',
      'https://xn--bcher-kva.example/%C3%BC',
    ]
    const insert = db.prepare(
      'INSERT INTO history_urls (url, title, visit_count, last_visit_at) VALUES (?, ?, 1, 1)',
    )
    for (const url of urls) insert.run(url, '')
    migrate(db, MIGRATIONS, testLogger())
    const rows = db.prepare('SELECT url, match_key, typed_count FROM history_urls').all()
    expect(rows).toEqual(urls.map((url) => ({ url, match_key: urlMatchKey(url), typed_count: 0 })))
  })

  it('refuses a database from a newer version without touching it', () => {
    const db = fresh()
    db.exec('CREATE TABLE future (x); PRAGMA user_version = 99')
    expect(() => migrate(db, MIGRATIONS, testLogger())).toThrow(DatabaseTooNewError)
    expect(schemaVersion(db)).toBe(99)
    expect(schemaOf(db)).toHaveLength(1)
  })

  it('rolls back a failing migration, including its version bump', () => {
    const db = fresh()
    const migrations: Migration[] = [
      ...MIGRATIONS,
      { version: LATEST + 1, name: 'broken', sql: 'CREATE TABLE half (x); SELECT * FROM nope;' },
    ]
    expect(() => migrate(db, migrations, testLogger())).toThrow(MigrationError)
    expect(schemaVersion(db)).toBe(LATEST)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").all()).toEqual([])
  })

  it('rejects a migration that leaves foreign key violations', () => {
    const db = fresh()
    migrate(db, MIGRATIONS, testLogger())
    const orphan: Migration = {
      version: LATEST + 1,
      name: 'orphan',
      sql: "PRAGMA defer_foreign_keys = ON; INSERT INTO favicon_pages VALUES ('https://x.example/', 42, 1);",
    }
    expect(() => migrate(db, [...MIGRATIONS, orphan], testLogger())).toThrow(MigrationError)
    expect(schemaVersion(db)).toBe(LATEST)
    expect(db.prepare('SELECT * FROM favicon_pages').all()).toEqual([])
  })
})
