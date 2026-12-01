import {
  ImportTreeBuilder,
  type ImportLimits,
  type ParsedBookmarks,
} from '../../bookmarks/import-tree'
import type { SqlDatabase, SqlValue } from './sqlite'
import {
  chromeTimeToMs,
  firefoxTimeToMs,
  msToChromeTime,
  msToFirefoxTime,
  msToSafariTime,
  safariTimeToMs,
} from './time'

/**
 * Reading bookmarks and history out of copies of other browsers' SQLite databases (D-072,
 * D-073). Queries name only the columns they need and every value is checked for its type,
 * so an unexpected schema or a damaged row is skipped or reported, never trusted.
 */

/** A visit as read, before its URL is checked. */
export interface RawVisit {
  readonly url: string
  readonly title: string
  readonly visitedAt: number
  readonly typed: boolean
}

/** The visits wanted: newest first, from `since` to `until` (ms since 1970), at most `limit`. */
export interface VisitRange {
  readonly since: number
  readonly until: number
  readonly limit: number
}

/** The database is not the browser's (a table or column is missing). */
export class UnexpectedSchemaError extends Error {
  constructor(what: string) {
    super(`unexpected database schema: ${what}`)
    this.name = 'UnexpectedSchemaError'
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const first = (db: SqlDatabase, sql: string, params: readonly SqlValue[]) => {
  for (const row of db.rows(sql, params)) return row
  return undefined
}

const hasTable = (db: SqlDatabase, table: string): boolean =>
  first(db, "SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?", [table]) !==
  undefined

/** Whether `table` has `column` (browser schemas change between versions). */
export function hasColumn(db: SqlDatabase, table: string, column: string): boolean {
  for (const row of db.rows('SELECT name FROM pragma_table_info(?)', [table]))
    if (row.name === column) return true
  return false
}

function requireTables(db: SqlDatabase, ...tables: string[]): void {
  for (const table of tables) if (!hasTable(db, table)) throw new UnexpectedSchemaError(table)
}

/**
 * Rows of `sql`. Integers come as numbers, or as bigints when they do not fit a double
 * (Chrome's times): `bigintOf` reads both exactly.
 */
function rows(
  db: SqlDatabase,
  sql: string,
  ...params: SqlValue[]
): Iterable<Record<string, unknown>> {
  return db.rows(sql, params)
}

const bigintOf = (value: unknown): bigint | null =>
  typeof value === 'bigint' ? value : typeof value === 'number' ? BigInt(Math.trunc(value)) : null

// --- Chrome -----------------------------------------------------------------------------

/** Chrome's page transition types (ui::PageTransition): the low byte is the core type. */
const CHROME_TYPED = 1
const CHROME_AUTO_SUBFRAME = 3
const CHROME_MANUAL_SUBFRAME = 4

/** Visits from Chrome's `History` database (tables `urls` and `visits`), newest first. */
export function* chromeVisits(db: SqlDatabase, range: VisitRange): Generator<RawVisit> {
  requireTables(db, 'urls', 'visits')
  const hidden = hasColumn(db, 'urls', 'hidden') ? 'AND u.hidden = 0' : ''
  for (const row of rows(
    db,
    `SELECT u.url AS url, u.title AS title, v.visit_time AS time, v.transition AS transition
     FROM visits v JOIN urls u ON u.id = v.url
     WHERE v.visit_time >= ? AND v.visit_time <= ? ${hidden}
       AND (v.transition & 255) NOT IN (${String(CHROME_AUTO_SUBFRAME)}, ${String(CHROME_MANUAL_SUBFRAME)})
     ORDER BY v.visit_time DESC LIMIT ?`,
    msToChromeTime(range.since),
    msToChromeTime(range.until),
    range.limit,
  )) {
    const time = bigintOf(row.time)
    const core = Number((bigintOf(row.transition) ?? 0n) & 0xffn)
    // Frames inside a page are not pages the user visited.
    if (time === null || core === CHROME_AUTO_SUBFRAME || core === CHROME_MANUAL_SUBFRAME) {
      continue
    }
    yield {
      url: text(row.url),
      title: text(row.title),
      visitedAt: chromeTimeToMs(time),
      typed: core === CHROME_TYPED,
    }
  }
}

// --- Firefox ----------------------------------------------------------------------------

/** Firefox's root folders (by GUID), in order, with the names Dainamo gives them. */
const FIREFOX_ROOTS = [
  ['toolbar_____', 'Bookmarks Toolbar'],
  ['menu________', 'Bookmarks Menu'],
  ['unfiled_____', 'Other Bookmarks'],
  ['mobile______', 'Mobile Bookmarks'],
] as const

const FIREFOX_BOOKMARK = 1n
const FIREFOX_FOLDER = 2n

/** Most rows of `moz_bookmarks` read (the builder keeps at most the import's item limit). */
const MAX_FIREFOX_BOOKMARK_ROWS = 1_000_000

/**
 * Bookmarks from Firefox's `places.sqlite`: one folder per non-empty root (toolbar, menu,
 * other, mobile). Separators and `place:` queries (Firefox's smart folders) are left out
 * without counting; other non-web URLs are counted as skipped.
 */
export function firefoxBookmarks(db: SqlDatabase, limits: ImportLimits): ParsedBookmarks {
  requireTables(db, 'moz_bookmarks', 'moz_places')
  interface Row {
    readonly id: bigint
    readonly type: bigint
    readonly title: string
    readonly url: string
  }
  const children = new Map<bigint, Row[]>()
  const roots = new Map<string, bigint>()
  for (const row of rows(
    db,
    `SELECT b.id AS id, b.type AS type, b.parent AS parent, b.title AS title, b.guid AS guid,
       p.url AS url
     FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk
     ORDER BY b.parent, b.position LIMIT ?`,
    MAX_FIREFOX_BOOKMARK_ROWS,
  )) {
    const id = bigintOf(row.id)
    const parent = bigintOf(row.parent)
    const type = bigintOf(row.type)
    if (id === null || type === null) continue
    const guid = text(row.guid)
    if (FIREFOX_ROOTS.some(([rootGuid]) => rootGuid === guid)) roots.set(guid, id)
    if (parent === null) continue
    const list = children.get(parent) ?? []
    list.push({ id, type, title: text(row.title), url: text(row.url) })
    children.set(parent, list)
  }
  if (roots.size === 0) throw new UnexpectedSchemaError('no bookmark roots')

  const builder = new ImportTreeBuilder(limits)
  // A damaged file could make a folder its own ancestor: each folder is walked once.
  const walked = new Set<bigint>()
  const walk = (into: ImportTreeBuilder['tree'], folder: bigint, depth: number) => {
    if (walked.has(folder)) return
    walked.add(folder)
    for (const row of children.get(folder) ?? []) {
      if (builder.done) {
        builder.markTruncated()
        return
      }
      if (row.type === FIREFOX_BOOKMARK) {
        if (row.url.startsWith('place:')) continue
        builder.addUrl(into, row.url, row.title)
      } else if (row.type === FIREFOX_FOLDER) {
        const list = builder.addFolder(into, row.title, depth)
        if (list !== null) walk(list, row.id, depth + 1)
      }
    }
  }
  for (const [guid, title] of FIREFOX_ROOTS) {
    const id = roots.get(guid)
    if (id === undefined || (children.get(id)?.length ?? 0) === 0) continue
    const list = builder.addFolder(builder.tree, title, 1)
    if (list !== null) walk(list, id, 2)
  }
  return builder.result()
}

/** Firefox's visit types (nsINavHistoryService.TRANSITION_*). */
const FIREFOX_TYPED = 2
/** Embedded resources, downloads and frames are not pages the user visited. */
const FIREFOX_NOT_PAGES = '4, 7, 8'

/** Visits from Firefox's `places.sqlite` (`moz_places`, `moz_historyvisits`), newest first. */
export function* firefoxVisits(db: SqlDatabase, range: VisitRange): Generator<RawVisit> {
  requireTables(db, 'moz_places', 'moz_historyvisits')
  const hidden = hasColumn(db, 'moz_places', 'hidden') ? 'AND p.hidden = 0' : ''
  for (const row of rows(
    db,
    `SELECT p.url AS url, p.title AS title, v.visit_date AS time, v.visit_type AS type
     FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
     WHERE v.visit_date >= ? AND v.visit_date <= ?
       AND v.visit_type NOT IN (${FIREFOX_NOT_PAGES}) ${hidden}
     ORDER BY v.visit_date DESC LIMIT ?`,
    msToFirefoxTime(range.since),
    msToFirefoxTime(range.until),
    range.limit,
  )) {
    const time = bigintOf(row.time)
    if (time === null) continue
    yield {
      url: text(row.url),
      title: text(row.title),
      visitedAt: firefoxTimeToMs(time),
      typed: bigintOf(row.type) === BigInt(FIREFOX_TYPED),
    }
  }
}

// --- Safari -----------------------------------------------------------------------------

/** Visits from Safari's `History.db` (`history_items`, `history_visits`), newest first. */
export function* safariVisits(db: SqlDatabase, range: VisitRange): Generator<RawVisit> {
  requireTables(db, 'history_items', 'history_visits')
  // Failed loads, and the first hops of redirects, are not pages the user saw.
  const filters = [
    hasColumn(db, 'history_visits', 'load_successful') ? 'AND v.load_successful != 0' : '',
    hasColumn(db, 'history_visits', 'redirect_destination')
      ? 'AND v.redirect_destination IS NULL'
      : '',
  ].join(' ')
  for (const row of rows(
    db,
    `SELECT i.url AS url, v.title AS title, v.visit_time AS time
     FROM history_visits v JOIN history_items i ON i.id = v.history_item
     WHERE v.visit_time >= ? AND v.visit_time <= ? ${filters}
     ORDER BY v.visit_time DESC LIMIT ?`,
    msToSafariTime(range.since),
    msToSafariTime(range.until),
    range.limit,
  )) {
    const time = typeof row.time === 'number' ? row.time : Number(bigintOf(row.time) ?? NaN)
    if (!Number.isFinite(time)) continue
    yield {
      url: text(row.url),
      title: text(row.title),
      visitedAt: safariTimeToMs(time),
      // Safari does not record how a visit started.
      typed: false,
    }
  }
}
