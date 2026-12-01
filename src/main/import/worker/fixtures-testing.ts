/**
 * Test-only: other browsers' databases in miniature, with the tables and columns the
 * importers read (and a few they ignore), for unit and e2e tests. Never import from app code.
 */
import { DatabaseSync } from 'node:sqlite'

export interface FixtureVisit {
  readonly url: string
  readonly title: string
  /** Milliseconds since 1970. */
  readonly at: number
  readonly typed?: boolean
  /** Chrome: a frame inside a page. Firefox: an embedded resource. */
  readonly subframe?: boolean
}

const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000n

/** Chrome's `History`: `urls` and `visits` (visit_time in µs since 1601). */
export function writeChromeHistory(path: string, visits: readonly FixtureVisit[]): void {
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR,
        visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL,
        last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL);
      CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER NOT NULL, visit_time INTEGER NOT NULL,
        from_visit INTEGER, transition INTEGER DEFAULT 0 NOT NULL, segment_id INTEGER);
      CREATE INDEX visits_time_index ON visits (visit_time);
    `)
    const ids = new Map<string, number>()
    const insertUrl = db.prepare(
      'INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, 0) RETURNING id',
    )
    const insertVisit = db.prepare(
      'INSERT INTO visits (url, visit_time, transition) VALUES (?, ?, ?)',
    )
    db.exec('BEGIN')
    for (const visit of visits) {
      let id = ids.get(visit.url)
      if (id === undefined) {
        id = (insertUrl.get(visit.url, visit.title) as { id: number }).id
        ids.set(visit.url, id)
      }
      // LINK (0) or TYPED (1), with a qualifier in the high bits as Chrome stores it.
      const core = visit.subframe === true ? 3 : visit.typed === true ? 1 : 0
      insertVisit.run(
        id,
        (BigInt(visit.at) + CHROME_EPOCH_OFFSET_MS) * 1000n,
        BigInt(core) | 0x30000000n,
      )
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

export interface FixtureFirefoxBookmark {
  readonly title: string
  readonly url?: string
  /** A folder's contents; a separator when `separator` is true. */
  readonly children?: readonly FixtureFirefoxBookmark[]
  readonly separator?: boolean
}

/**
 * Firefox's `places.sqlite`: `moz_places`, `moz_historyvisits` and `moz_bookmarks` with
 * the root folders. `wal`: leave the data in the write-ahead log, as a running Firefox does
 * (the returned function closes the database, which checkpoints it).
 */
export function writeFirefoxPlaces(
  path: string,
  content: {
    readonly toolbar?: readonly FixtureFirefoxBookmark[]
    readonly menu?: readonly FixtureFirefoxBookmark[]
    readonly visits?: readonly FixtureVisit[]
  },
  options: { readonly wal?: boolean } = {},
): () => void {
  const db = new DatabaseSync(path)
  if (options.wal === true) {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;')
  }
  db.exec(`
    CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR,
      visit_count INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0 NOT NULL, typed INTEGER DEFAULT 0 NOT NULL,
      last_visit_date INTEGER, guid TEXT);
    CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, from_visit INTEGER, place_id INTEGER,
      visit_date INTEGER, visit_type INTEGER, session INTEGER);
    CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER DEFAULT NULL,
      parent INTEGER, position INTEGER, title LONGVARCHAR, guid TEXT, dateAdded INTEGER);
    INSERT INTO moz_bookmarks (id, type, parent, position, title, guid) VALUES
      (1, 2, 0, 0, '', 'root________'),
      (2, 2, 1, 0, 'menu', 'menu________'),
      (3, 2, 1, 1, 'toolbar', 'toolbar_____'),
      (4, 2, 1, 2, 'tags', 'tags________'),
      (5, 2, 1, 3, 'unfiled', 'unfiled_____'),
      (6, 2, 1, 4, 'mobile', 'mobile______');
  `)
  const places = new Map<string, number>()
  const placeOf = (url: string, title: string) => {
    const known = places.get(url)
    if (known !== undefined) return known
    const row = db
      .prepare('INSERT INTO moz_places (url, title) VALUES (?, ?) RETURNING id')
      .get(url, title) as { id: number }
    places.set(url, row.id)
    return row.id
  }
  const insert = db.prepare(
    'INSERT INTO moz_bookmarks (type, fk, parent, position, title) VALUES (?, ?, ?, ?, ?) RETURNING id',
  )
  const add = (parent: number, items: readonly FixtureFirefoxBookmark[]) => {
    items.forEach((item, position) => {
      if (item.separator === true) {
        insert.run(3, null, parent, position, '')
      } else if (item.children !== undefined) {
        const row = insert.get(2, null, parent, position, item.title) as { id: number }
        add(row.id, item.children)
      } else {
        insert.run(1, placeOf(item.url ?? '', item.title), parent, position, item.title)
      }
    })
  }
  db.exec('BEGIN')
  add(3, content.toolbar ?? [])
  add(2, content.menu ?? [])
  const visit = db.prepare(
    'INSERT INTO moz_historyvisits (place_id, visit_date, visit_type) VALUES (?, ?, ?)',
  )
  for (const item of content.visits ?? []) {
    const type = item.subframe === true ? 4 : item.typed === true ? 2 : 1
    visit.run(placeOf(item.url, item.title), BigInt(item.at) * 1000n, type)
  }
  db.exec('COMMIT')
  if (options.wal === true) {
    return () => {
      db.close()
    }
  }
  db.close()
  return () => undefined
}

/** Safari's `History.db`: `history_items` and `history_visits` (seconds since 2001). */
export function writeSafariHistory(path: string, visits: readonly FixtureVisit[]): void {
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      CREATE TABLE history_items (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
        domain_expansion TEXT NULL, visit_count INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE history_visits (id INTEGER PRIMARY KEY AUTOINCREMENT,
        history_item INTEGER NOT NULL REFERENCES history_items(id) ON DELETE CASCADE,
        visit_time REAL NOT NULL, title TEXT NULL, load_successful BOOLEAN NOT NULL DEFAULT 1,
        http_non_get BOOLEAN NOT NULL DEFAULT 0, redirect_source INTEGER NULL,
        redirect_destination INTEGER NULL);
    `)
    const ids = new Map<string, number>()
    db.exec('BEGIN')
    for (const visit of visits) {
      let id = ids.get(visit.url)
      if (id === undefined) {
        id = (
          db.prepare('INSERT INTO history_items (url) VALUES (?) RETURNING id').get(visit.url) as {
            id: number
          }
        ).id
        ids.set(visit.url, id)
      }
      db.prepare(
        'INSERT INTO history_visits (history_item, visit_time, title, load_successful) VALUES (?, ?, ?, ?)',
      ).run(id, visit.at / 1000 - 978_307_200, visit.title, visit.subframe === true ? 0 : 1)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
