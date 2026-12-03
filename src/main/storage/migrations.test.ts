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
 * Where a top-level bookmark goes: nowhere before 008, "Other bookmarks" from 008 on (the
 * seeds also run on later schemas).
 */
const topLevelParent = (db: DatabaseSync): number | null => {
  const hasRoots =
    db.prepare("SELECT 1 FROM pragma_table_info('bookmarks') WHERE name = 'root'").get() !==
    undefined
  if (!hasRoots) return null
  const row = db.prepare("SELECT id FROM bookmarks WHERE root = 'other'").get() as { id: number }
  return row.id
}

/**
 * Data written by the app at each schema version, used to check upgrades keep it. When a
 * migration is added, add a seed for the version before it. Each seed runs on its version's
 * schema and every later one.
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
    // From 008 on, ids 1 and 2 are the roots.
    const parent = topLevelParent(db)
    const [folder, bookmark] = parent === null ? [1, 2] : [11, 12]
    db.prepare(
      "INSERT INTO bookmarks (id, parent_id, url, title, position, created_at, updated_at) VALUES (?, ?, NULL, 'Folder', 0, 1, 1), (?, ?, 'https://a.example/', 'A', 0, 1, 1)",
    ).run(folder, parent, bookmark, folder)
  },
  4: (db) => {
    db.prepare('DELETE FROM shortcuts WHERE id = 2').run()
    db.prepare(
      "INSERT INTO shortcuts (url, title, position, created_at, updated_at) VALUES ('https://a.example/', 'A', 4, 1, 1)",
    ).run()
  },
  5: (db) => {
    db.prepare(
      'INSERT INTO session_tabs (window_ordinal, position, active, title, entries, entry_index) VALUES (0, 0, 1, \'A\', \'[{"url":"https://a.example/","title":"A"}]\', 0)',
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
  7: (db) => {
    // Phase 1's flat bookmarks: root-level rows with gaps in their positions.
    const parent = topLevelParent(db)
    db.prepare(
      "INSERT INTO bookmarks (id, parent_id, url, title, position, created_at, updated_at) VALUES (5, ?, 'https://b.example/', 'B', 7, 3, 3), (6, ?, 'https://c.example/', 'C', 4, 4, 4)",
    ).run(parent, parent)
    db.prepare(
      'UPDATE history_visits SET typed = 1 WHERE id = 2; UPDATE history_urls SET typed_count = 1 WHERE id = 1',
    ).run()
  },
  8: (db) => {
    // A pinned tab in each window, a bookmark on the bar.
    db.prepare(
      "INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at) VALUES ((SELECT id FROM bookmarks WHERE root = 'bar'), 'https://d.example/', 'D', 0, 5, 5)",
    ).run()
    db.prepare(
      'INSERT INTO session_tabs (window_ordinal, position, active, title, entries, entry_index, pinned) VALUES (1, 0, 1, \'B\', \'[{"url":"https://b.example/","title":"B"}]\', 0, 1), (0, 1, 0, \'P\', \'[{"url":"https://p.example/","title":"P"}]\', 0, 1)',
    ).run()
  },
  9: (db) => {
    // The first window's placement (D6).
    db.prepare(
      "INSERT INTO session_windows (window_ordinal, x, y, width, height, state) VALUES (0, 10, 20, 900, 700, 'maximized')",
    ).run()
  },
  10: (db) => {
    db.prepare("INSERT INTO muted_sites VALUES ('https://a.example', 7)").run()
    db.prepare("INSERT INTO session_tab_groups VALUES (0, 1, 'G', 'blue', 0)").run()
  },
  11: (db) => {
    db.prepare("INSERT INTO adblock_exceptions VALUES ('news.example', 8)").run()
  },
  12: (db) => {
    // An encrypted login (bytes stand in for safeStorage's) and a "Never saved" site.
    db.prepare(
      "INSERT INTO logins (origin, username_encrypted, password_encrypted, created_at, updated_at) VALUES ('https://a.example', X'7631310102', X'7631310304', 3, 4)",
    ).run()
    db.prepare("INSERT INTO logins_never_saved VALUES ('https://n.example', 9)").run()
  },
  13: (db) => {
    // A cloud provider with an encrypted key (bytes stand in for safeStorage's).
    db.prepare(
      "INSERT INTO ai_providers (id, kind, name, base_url, is_default, default_model, position, created_at, updated_at) VALUES ('anthropic-0a1b2c', 'anthropic', 'Anthropic', 'https://api.anthropic.com/v1', 1, 'claude-x', 0, 5, 6)",
    ).run()
    db.prepare(
      "INSERT INTO ai_provider_keys VALUES ('anthropic-0a1b2c', X'763131', 'https://api.anthropic.com', NULL, 7)",
    ).run()
  },
  14: (db) => {
    // "Don't ask again" for the provider 13 seeded.
    db.prepare(
      "INSERT INTO ai_page_consents VALUES ('anthropic-0a1b2c', 'https://api.anthropic.com', 8)",
    ).run()
  },
  15: (db) => {
    // A saved conversation with one message (P3-1).
    db.prepare(
      "INSERT INTO ai_conversations VALUES ('0b9e6c3a-6d1f-4c2e-9a51-2f3d4e5f6a7b', 'Trip ideas', 9, 10)",
    ).run()
    db.prepare(
      "INSERT INTO ai_messages VALUES ('0b9e6c3a-6d1f-4c2e-9a51-2f3d4e5f6a7b', 1, 'user', 'Where to go?', '{\"v\":1}', 9)",
    ).run()
  },
}

/**
 * 008 moves top-level bookmarks into "Other bookmarks" and renumbers positions densely; every
 * other value of their rows is kept.
 */
const MOVED_BY_008 = new Set(['parent_id', 'position'])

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
      // Each seed runs at its own version, as the app wrote it then: later schemas may
      // refuse older shapes (008's triggers refuse top-level bookmarks).
      for (let step = 0; step <= version; step += 1) {
        migrate(db, MIGRATIONS.slice(0, step), testLogger())
        SEEDS[step]?.(db)
      }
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
        // Migrations that seed AUTOINCREMENT tables (004's default shortcuts, 008's bookmark
        // roots) add counters or advance them.
        if (table === 'sqlite_sequence') {
          for (const row of rows as { name: string; seq: number }[]) {
            const counter = (after as { name: string; seq: number }[]).find(
              (candidate) => candidate.name === row.name,
            )
            expect(counter?.seq, row.name).toBeGreaterThanOrEqual(row.seq)
          }
        } else if (table === 'bookmarks' && version < 8) {
          const kept = rows.map((row) =>
            Object.fromEntries(
              Object.entries(row as Record<string, unknown>).filter(
                ([key]) => !MOVED_BY_008.has(key),
              ),
            ),
          )
          // The two roots are added.
          expect(after, table).toHaveLength(rows.length + 2)
          expect(after, table).toEqual(
            expect.arrayContaining(kept.map((row): unknown => expect.objectContaining(row))),
          )
        }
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

  it('moves flat bookmarks into "Other bookmarks" in order, keeping folders (008)', () => {
    const db = fresh()
    migrate(db, MIGRATIONS.slice(0, 7), testLogger())
    SEEDS[3]?.(db)
    SEEDS[5]?.(db)
    SEEDS[7]?.(db)
    migrate(db, MIGRATIONS, testLogger())
    const roots = db
      .prepare(
        'SELECT id, root, title, parent_id, url FROM bookmarks WHERE root IS NOT NULL ORDER BY position',
      )
      .all() as { id: number; root: string; title: string; parent_id: null; url: null }[]
    expect(
      roots.map(({ root, title, parent_id, url }) => ({ root, title, parent_id, url })),
    ).toEqual([
      { root: 'bar', title: 'Bookmarks bar', parent_id: null, url: null },
      { root: 'other', title: 'Other bookmarks', parent_id: null, url: null },
    ])
    const other = roots[1]?.id
    const rows = db
      .prepare(
        'SELECT id, parent_id, position FROM bookmarks WHERE root IS NULL ORDER BY parent_id, position',
      )
      .all()
    // Folder 1 (position 0), then C (was 4) and B (was 7); A stays in the folder.
    expect(rows).toEqual([
      { id: 2, parent_id: 1, position: 0 },
      { id: 1, parent_id: other, position: 0 },
      { id: 6, parent_id: other, position: 1 },
      { id: 5, parent_id: other, position: 2 },
    ])
    // A saved tab from before 008 is not pinned.
    expect(db.prepare('SELECT pinned FROM session_tabs').all()).toEqual([{ pinned: 0 }])
  })

  it('leaves saved tabs ungrouped, windows placed and no site muted (010)', () => {
    const db = fresh()
    migrate(db, MIGRATIONS.slice(0, 9), testLogger())
    SEEDS[5]?.(db)
    SEEDS[8]?.(db)
    SEEDS[9]?.(db)
    migrate(db, MIGRATIONS, testLogger())
    expect(
      db
        .prepare(
          'SELECT window_ordinal, position, pinned, group_key FROM session_tabs ORDER BY window_ordinal, position',
        )
        .all(),
    ).toEqual([
      { window_ordinal: 0, position: 0, pinned: 0, group_key: null },
      { window_ordinal: 0, position: 1, pinned: 1, group_key: null },
      { window_ordinal: 1, position: 0, pinned: 1, group_key: null },
    ])
    expect(db.prepare('SELECT window_ordinal, state FROM session_windows').all()).toEqual([
      { window_ordinal: 0, state: 'maximized' },
    ])
    expect(db.prepare('SELECT * FROM session_tab_groups').all()).toEqual([])
    expect(db.prepare('SELECT * FROM muted_sites').all()).toEqual([])
  })

  it('starts with no ad blocking exceptions, keeping muted sites (011)', () => {
    const db = fresh()
    migrate(db, MIGRATIONS.slice(0, 10), testLogger())
    SEEDS[10]?.(db)
    migrate(db, MIGRATIONS, testLogger())
    expect(db.prepare('SELECT * FROM adblock_exceptions').all()).toEqual([])
    expect(db.prepare('SELECT origin FROM muted_sites').all()).toEqual([
      { origin: 'https://a.example' },
    ])
  })

  it('keeps the bookmark tree well-formed (008 triggers)', () => {
    const db = fresh()
    migrate(db, MIGRATIONS, testLogger())
    const bar = (db.prepare("SELECT id FROM bookmarks WHERE root = 'bar'").get() as { id: number })
      .id
    const insert = db.prepare(
      'INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, 1, 1)',
    )
    expect(() => insert.run(null, 'https://a.example/', 'top level')).toThrow(/in a folder/)
    const url = Number(insert.run(bar, 'https://a.example/', 'A').lastInsertRowid)
    expect(() => insert.run(url, 'https://b.example/', 'inside a bookmark')).toThrow(/in a folder/)
    const folder = Number(insert.run(bar, null, 'F').lastInsertRowid)
    expect(() =>
      db.prepare('UPDATE bookmarks SET parent_id = ? WHERE id = ?').run(url, folder),
    ).toThrow(/in a folder/)
    expect(() =>
      db.prepare('UPDATE bookmarks SET parent_id = id WHERE id = ?').run(folder),
    ).toThrow(/in a folder/)
    expect(() =>
      db.prepare("UPDATE bookmarks SET url = 'https://x.example/' WHERE id = ?").run(folder),
    ).toThrow(/folder or the reverse/)
    expect(() => db.prepare('DELETE FROM bookmarks WHERE id = ?').run(bar)).toThrow(/roots/)
    expect(() => db.prepare("UPDATE bookmarks SET root = NULL WHERE root = 'other'").run()).toThrow(
      /roots/,
    )
    // Deleting a folder takes its subtree.
    insert.run(folder, 'https://c.example/', 'C')
    db.prepare('DELETE FROM bookmarks WHERE id = ?').run(folder)
    expect(db.prepare('SELECT count(*) AS n FROM bookmarks WHERE root IS NULL').get()).toEqual({
      n: 1,
    })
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
