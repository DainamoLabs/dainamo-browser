import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { settled, transaction } from './transaction'

/** One visit, with its page's current title. */
export interface HistoryEntry {
  /** The visit's id (what "delete this entry" deletes). */
  readonly id: number
  readonly urlId: number
  readonly url: string
  readonly title: string
  readonly visitedAt: number
}

/** Position in the newest-first visit list; the next page starts after it. */
export interface HistoryCursor {
  readonly visitedAt: number
  readonly id: number
}

export interface HistoryQuery {
  /** Matched case-insensitively (ASCII) as a substring of the URL or title. */
  readonly text?: string
  readonly after?: HistoryCursor
  readonly limit: number
}

/**
 * A run of back-to-back visits to one page, as the history page shows it: starting at
 * `visitId` and going back in time through the visits matching `text`, while they are to the
 * same page and no older than `notBefore`.
 */
export interface HistoryRun {
  readonly visitId: number
  readonly notBefore: number
  readonly text?: string
}

/** Longest stored title; longer ones are cut. */
export const MAX_HISTORY_TITLE_LENGTH = 1024

/**
 * Browsing history: pages (`history_urls`) and their visits (`history_visits`). Callers pass
 * normalised page URLs (`historyUrlOf`); the repository stores what it is given. Deleting
 * visits removes pages left without any and returns their URLs, so callers can clear what
 * else is keyed by them (favicon links).
 *
 * Promise-based although node:sqlite is synchronous (docs/architecture.md, "Storage").
 */
export interface HistoryRepository {
  /** Records a visit and resolves to its id. An empty title keeps the page's known title. */
  recordVisit(url: string, title: string, visitedAt: number): Promise<number>
  /**
   * Turns an existing visit into a visit to `url` at `visitedAt` (a page that keeps changing
   * its URL leaves one visit, not one per change). Resolves to null if the visit is gone;
   * otherwise to the URLs of pages left without visits.
   */
  replaceVisit(
    visitId: number,
    url: string,
    title: string,
    visitedAt: number,
  ): Promise<{ readonly removed: string[] } | null>
  /** Sets a recorded page's title; no-op for pages not in history. */
  setTitle(url: string, title: string): Promise<void>
  /** Whether `url` has visits. */
  hasUrl(url: string): Promise<boolean>
  /** Visits, newest first. */
  query(query: HistoryQuery): Promise<HistoryEntry[]>
  /** Deletes visits by id. Resolves to the URLs of pages left with no visits (now removed). */
  deleteVisits(visitIds: readonly number[]): Promise<string[]>
  /** Deletes a run of visits (see HistoryRun), however long. Resolves as deleteVisits. */
  deleteRun(run: HistoryRun): Promise<string[]>
  /** Deletes visits at or after `from`. Resolves to the URLs of pages removed with them. */
  deleteSince(from: number): Promise<string[]>
  /** Deletes visits before `to` (expiry). Resolves to the URLs of pages removed with them. */
  deleteBefore(to: number): Promise<string[]>
  /** Deletes all history. */
  clear(): Promise<void>
}

interface EntryRow {
  id: number
  url_id: number
  url: string
  title: string
  visited_at: number
}

/** Escapes LIKE wildcards so user text matches literally (used with ESCAPE '\'). */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`)
}

export function createHistoryRepository(db: DatabaseSync): HistoryRepository {
  const upsertUrl = db.prepare(
    `INSERT INTO history_urls (url, title, visit_count, last_visit_at) VALUES (?, ?, 1, ?)
     ON CONFLICT (url) DO UPDATE SET
       title = CASE WHEN excluded.title = '' THEN title ELSE excluded.title END,
       visit_count = visit_count + 1,
       last_visit_at = max(last_visit_at, excluded.last_visit_at)
     RETURNING id`,
  )
  const insertVisit = db.prepare(
    'INSERT INTO history_visits (url_id, visited_at) VALUES (?, ?) RETURNING id',
  )
  const moveVisit = db.prepare('UPDATE history_visits SET url_id = ?, visited_at = ? WHERE id = ?')
  const updateTitle = db.prepare('UPDATE history_urls SET title = ? WHERE url = ?')
  const urlExists = db.prepare('SELECT 1 FROM history_urls WHERE url = ?')

  // Searches match pages first (a scan of history_urls, far smaller than the visits), then
  // reach their visits through the (url_id, visited_at) index. The cursor is written so the
  // visit-time index can seek to it.
  const columns = `SELECT v.id, v.url_id, u.url, u.title, v.visited_at
     FROM history_visits v JOIN history_urls u ON u.id = v.url_id`
  const order = 'ORDER BY v.visited_at DESC, v.id DESC'
  const atOrBefore = '(v.visited_at <= ? AND (v.visited_at < ? OR v.id <= ?))'
  const before = '(v.visited_at <= ? AND (v.visited_at < ? OR v.id < ?))'
  const matching = `v.url_id IN (SELECT id FROM history_urls
     WHERE url LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')`
  const queries = {
    all: db.prepare(`${columns} ${order} LIMIT ?`),
    after: db.prepare(`${columns} WHERE ${before} ${order} LIMIT ?`),
    text: db.prepare(`${columns} WHERE ${matching} ${order} LIMIT ?`),
    textAfter: db.prepare(`${columns} WHERE ${matching} AND ${before} ${order} LIMIT ?`),
  }
  const runFrom = {
    all: db.prepare(
      `SELECT v.id, v.url_id FROM history_visits v
       WHERE ${atOrBefore} AND v.visited_at >= ? ${order}`,
    ),
    text: db.prepare(
      `SELECT v.id, v.url_id FROM history_visits v
       WHERE ${matching} AND ${atOrBefore} AND v.visited_at >= ? ${order}`,
    ),
  }

  const visit = db.prepare('SELECT url_id, visited_at FROM history_visits WHERE id = ?')
  const deleteVisit = db.prepare('DELETE FROM history_visits WHERE id = ?')
  const urlsSince = db.prepare('SELECT DISTINCT url_id FROM history_visits WHERE visited_at >= ?')
  const deleteVisitsSince = db.prepare('DELETE FROM history_visits WHERE visited_at >= ?')
  const urlsBefore = db.prepare('SELECT DISTINCT url_id FROM history_visits WHERE visited_at < ?')
  const deleteVisitsBefore = db.prepare('DELETE FROM history_visits WHERE visited_at < ?')
  const deleteIfUnvisited = db.prepare(
    `DELETE FROM history_urls WHERE id = ?
     AND NOT EXISTS (SELECT 1 FROM history_visits WHERE url_id = ?) RETURNING url`,
  )
  const recount = db.prepare(
    `UPDATE history_urls SET
       visit_count = (SELECT COUNT(*) FROM history_visits WHERE url_id = ?),
       last_visit_at = (SELECT MAX(visited_at) FROM history_visits WHERE url_id = ?)
     WHERE id = ?`,
  )
  const deleteAllVisits = db.prepare('DELETE FROM history_visits')
  const deleteAllUrls = db.prepare('DELETE FROM history_urls')

  /** Removes pages left without visits and refreshes the others' aggregates. */
  const settle = (urlIds: Iterable<number>): string[] => {
    const removed: string[] = []
    for (const urlId of urlIds) {
      const row = deleteIfUnvisited.get(urlId, urlId) as { url: string } | undefined
      if (row === undefined) recount.run(urlId, urlId, urlId)
      else removed.push(row.url)
    }
    return removed
  }

  const visitOf = (id: number) =>
    visit.get(id) as { url_id: number; visited_at: number } | undefined

  const deleteByIds = (visitIds: Iterable<number>): string[] => {
    const urlIds = new Set<number>()
    for (const id of visitIds) {
      const row = visitOf(id)
      if (row === undefined) continue
      urlIds.add(row.url_id)
      deleteVisit.run(id)
    }
    return settle(urlIds)
  }

  const patternOf = (text: string | undefined) =>
    text === undefined || text === '' ? null : `%${escapeLike(text)}%`

  const run = (statement: StatementSync, ...params: SQLInputValue[]): HistoryEntry[] =>
    (statement.all(...params) as unknown as EntryRow[]).map((row) => ({
      id: row.id,
      urlId: row.url_id,
      url: row.url,
      title: row.title,
      visitedAt: row.visited_at,
    }))

  const upsert = (url: string, title: string, visitedAt: number): number =>
    (upsertUrl.get(url, title.slice(0, MAX_HISTORY_TITLE_LENGTH), visitedAt) as { id: number }).id

  return {
    recordVisit: (url, title, visitedAt) =>
      settled(() =>
        transaction(db, () => {
          const urlId = upsert(url, title, visitedAt)
          return (insertVisit.get(urlId, visitedAt) as { id: number }).id
        }),
      ),

    replaceVisit: (visitId, url, title, visitedAt) =>
      settled(() =>
        transaction(db, () => {
          const previous = visitOf(visitId)
          if (previous === undefined) return null
          const urlId = upsert(url, title, visitedAt)
          moveVisit.run(urlId, visitedAt, visitId)
          // Recounts both pages; removes the previous one if this was its only visit.
          return { removed: settle(new Set([previous.url_id, urlId])) }
        }),
      ),

    setTitle: (url, title) =>
      settled(() => {
        updateTitle.run(title.slice(0, MAX_HISTORY_TITLE_LENGTH), url)
      }),

    hasUrl: (url) => settled(() => urlExists.get(url) !== undefined),

    query: ({ text, after, limit }) =>
      settled(() => {
        const pattern = patternOf(text)
        const cursor = after === undefined ? [] : [after.visitedAt, after.visitedAt, after.id]
        if (pattern === null) {
          return after === undefined
            ? run(queries.all, limit)
            : run(queries.after, ...cursor, limit)
        }
        return after === undefined
          ? run(queries.text, pattern, pattern, limit)
          : run(queries.textAfter, pattern, pattern, ...cursor, limit)
      }),

    deleteVisits: (visitIds) => settled(() => transaction(db, () => deleteByIds(visitIds))),

    deleteRun: ({ visitId, notBefore, text }) =>
      settled(() =>
        transaction(db, () => {
          const start = visitOf(visitId)
          if (start === undefined) return []
          const pattern = patternOf(text)
          const from = [start.visited_at, start.visited_at, visitId, notBefore]
          const rows =
            pattern === null
              ? runFrom.all.iterate(...from)
              : runFrom.text.iterate(pattern, pattern, ...from)
          const ids: number[] = []
          for (const row of rows as Iterable<{ id: number; url_id: number }>) {
            if (row.url_id !== start.url_id) break
            ids.push(row.id)
          }
          return deleteByIds(ids)
        }),
      ),

    deleteSince: (from) =>
      settled(() =>
        transaction(db, () => {
          const urlIds = (urlsSince.all(from) as { url_id: number }[]).map((row) => row.url_id)
          deleteVisitsSince.run(from)
          return settle(urlIds)
        }),
      ),

    deleteBefore: (to) =>
      settled(() =>
        transaction(db, () => {
          const urlIds = (urlsBefore.all(to) as { url_id: number }[]).map((row) => row.url_id)
          deleteVisitsBefore.run(to)
          return settle(urlIds)
        }),
      ),

    clear: () =>
      settled(() => {
        transaction(db, () => {
          deleteAllVisits.run()
          deleteAllUrls.run()
        })
      }),
  }
}
