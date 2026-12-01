import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { urlMatchKey } from '@shared/suggestions/match'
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

/** A visit imported from another browser (D-073). */
export interface ImportedVisit {
  /** A normalised page URL (`historyUrlOf`). */
  readonly url: string
  readonly title: string
  readonly visitedAt: number
  readonly typed: boolean
}

/** A page that may be suggested in the address bar, with what ranks it. */
export interface HistorySuggestionCandidate {
  readonly url: string
  readonly title: string
  readonly visitCount: number
  readonly typedCount: number
  readonly lastVisitAt: number
}

/** What the address bar's suggestions look up (see `suggestionCandidates`). */
export interface HistorySuggestionQuery {
  /** Starts of `match_key` (URL lowercased, no scheme, no `www.`); at most a few. */
  readonly prefixes: readonly string[]
  /** One lowercased word every candidate of the recent-pages search contains. */
  readonly term: string | null
  /** Most rows per lookup. */
  readonly limit: number
}

/**
 * The most recently visited pages the word search looks through. It bounds the scan on the
 * main thread whatever the size of history (docs/architecture.md, "Address-bar suggestions").
 */
export const SUGGESTION_RECENT_WINDOW = 5_000

/**
 * Browsing history: pages (`history_urls`) and their visits (`history_visits`). Callers pass
 * normalised page URLs (`historyUrlOf`); the repository stores what it is given. Deleting
 * visits removes pages left without any and returns their URLs, so callers can clear what
 * else is keyed by them (favicon links).
 *
 * Promise-based although node:sqlite is synchronous (docs/architecture.md, "Storage").
 */
export interface HistoryRepository {
  /**
   * Records a visit and resolves to its id. An empty title keeps the page's known title.
   * `typed`: the visit came from the address bar (it counts in `typed_count`).
   */
  recordVisit(url: string, title: string, visitedAt: number, typed?: boolean): Promise<number>
  /**
   * Turns an existing visit into a visit to `url` at `visitedAt` (a page that keeps changing
   * its URL leaves one visit, not one per change). The visit keeps its typed flag, and
   * becomes typed with `typed`. Resolves to null if the visit is gone; otherwise to the URLs
   * of pages left without visits.
   */
  replaceVisit(
    visitId: number,
    url: string,
    title: string,
    visitedAt: number,
    typed?: boolean,
  ): Promise<{ readonly removed: string[] } | null>
  /** Sets a recorded page's title; no-op for pages not in history. */
  setTitle(url: string, title: string): Promise<void>
  /** Whether `url` has visits. */
  hasUrl(url: string): Promise<boolean>
  /** Visits, newest first. */
  query(query: HistoryQuery): Promise<HistoryEntry[]>
  /**
   * Pages for address-bar suggestions: those whose match key starts with one of the
   * prefixes (an index range seek, most typed and visited first), and, among the
   * SUGGESTION_RECENT_WINDOW most recently visited pages, those whose URL or title contains
   * the term. Deduplicated; the caller ranks them.
   */
  suggestionCandidates(query: HistorySuggestionQuery): Promise<HistorySuggestionCandidate[]>
  /** Deletes a page and all its visits. Resolves to [url] if it was in history, else []. */
  deleteUrl(url: string): Promise<string[]>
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
  /**
   * Adds imported visits in one transaction. A visit to the same URL at the same time
   * (to the millisecond) as one already stored is a duplicate and is skipped. A page takes
   * the title of its newest visit.
   */
  importVisits(visits: readonly ImportedVisit[]): Promise<{ added: number; duplicates: number }>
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
    `INSERT INTO history_urls (url, title, visit_count, last_visit_at, typed_count, match_key)
     VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT (url) DO UPDATE SET
       title = CASE WHEN excluded.title = '' THEN title ELSE excluded.title END,
       visit_count = visit_count + 1,
       last_visit_at = max(last_visit_at, excluded.last_visit_at),
       typed_count = typed_count + excluded.typed_count
     RETURNING id`,
  )
  const insertVisit = db.prepare(
    'INSERT INTO history_visits (url_id, visited_at, typed) VALUES (?, ?, ?) RETURNING id',
  )
  // A moved visit keeps its typed flag (a typed page that changes its URL), or becomes typed.
  const moveVisit = db.prepare(
    'UPDATE history_visits SET url_id = ?, visited_at = ?, typed = max(typed, ?) WHERE id = ?',
  )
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
       last_visit_at = (SELECT MAX(visited_at) FROM history_visits WHERE url_id = ?),
       typed_count = (SELECT COUNT(*) FROM history_visits WHERE url_id = ? AND typed = 1)
     WHERE id = ?`,
  )
  const candidateColumns = 'url, title, visit_count, typed_count, last_visit_at'
  // `match_key >= ? AND match_key < ?` is a range on the match_key index (a LIKE prefix
  // would need case_sensitive_like). Keys are ASCII (URLs are stored encoded), so every key
  // starting with the prefix sorts below prefix + U+FFFF.
  const byPrefix = db.prepare(
    `SELECT ${candidateColumns} FROM history_urls
     WHERE match_key >= ? AND match_key < ?
     ORDER BY typed_count DESC, visit_count DESC, last_visit_at DESC LIMIT ?`,
  )
  // The newest pages through the last_visit_at index, then a filter on those only.
  const byTerm = db.prepare(
    `SELECT ${candidateColumns} FROM (
       SELECT ${candidateColumns}, match_key FROM history_urls
       ORDER BY last_visit_at DESC LIMIT ?
     ) WHERE instr(match_key, ?) > 0 OR instr(lower(title), ?) > 0 LIMIT ?`,
  )
  const urlIdOf = db.prepare('SELECT id FROM history_urls WHERE url = ?')
  const deleteVisitsOfUrl = db.prepare('DELETE FROM history_visits WHERE url_id = ?')
  const deleteAllVisits = db.prepare('DELETE FROM history_visits')
  const deleteAllUrls = db.prepare('DELETE FROM history_urls')
  const visitAt = db.prepare(
    'SELECT 1 FROM history_visits WHERE url_id = ? AND visited_at = ? LIMIT 1',
  )
  const insertImportedUrl = db.prepare(
    `INSERT INTO history_urls (url, title, visit_count, last_visit_at, typed_count, match_key)
     VALUES (?, '', 0, 0, 0, ?) RETURNING id`,
  )
  // Column references on the right are the row's values before this update.
  const countImportedVisit = db.prepare(
    `UPDATE history_urls SET
       title = CASE WHEN ?1 != '' AND (title = '' OR ?2 >= last_visit_at) THEN ?1 ELSE title END,
       visit_count = visit_count + 1,
       typed_count = typed_count + ?3,
       last_visit_at = max(last_visit_at, ?2)
     WHERE id = ?4`,
  )

  /** Removes pages left without visits and refreshes the others' aggregates. */
  const settle = (urlIds: Iterable<number>): string[] => {
    const removed: string[] = []
    for (const urlId of urlIds) {
      const row = deleteIfUnvisited.get(urlId, urlId) as { url: string } | undefined
      if (row === undefined) recount.run(urlId, urlId, urlId, urlId)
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

  const upsert = (url: string, title: string, visitedAt: number, typed = false): number =>
    (
      upsertUrl.get(
        url,
        title.slice(0, MAX_HISTORY_TITLE_LENGTH),
        visitedAt,
        typed ? 1 : 0,
        urlMatchKey(url),
      ) as { id: number }
    ).id

  interface CandidateRow {
    url: string
    title: string
    visit_count: number
    typed_count: number
    last_visit_at: number
  }
  const candidates = (rows: unknown[]): HistorySuggestionCandidate[] =>
    (rows as CandidateRow[]).map((row) => ({
      url: row.url,
      title: row.title,
      visitCount: row.visit_count,
      typedCount: row.typed_count,
      lastVisitAt: row.last_visit_at,
    }))

  return {
    recordVisit: (url, title, visitedAt, typed = false) =>
      settled(() =>
        transaction(db, () => {
          const urlId = upsert(url, title, visitedAt, typed)
          return (insertVisit.get(urlId, visitedAt, typed ? 1 : 0) as { id: number }).id
        }),
      ),

    replaceVisit: (visitId, url, title, visitedAt, typed = false) =>
      settled(() =>
        transaction(db, () => {
          const previous = visitOf(visitId)
          if (previous === undefined) return null
          const urlId = upsert(url, title, visitedAt)
          moveVisit.run(urlId, visitedAt, typed ? 1 : 0, visitId)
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

    suggestionCandidates: ({ prefixes, term, limit }) =>
      settled(() => {
        const found = new Map<string, HistorySuggestionCandidate>()
        const add = (rows: HistorySuggestionCandidate[]) => {
          for (const row of rows) if (!found.has(row.url)) found.set(row.url, row)
        }
        for (const prefix of prefixes) {
          if (prefix === '') continue
          add(candidates(byPrefix.all(prefix, `${prefix}\uffff`, limit)))
        }
        if (term !== null && term !== '') {
          add(candidates(byTerm.all(SUGGESTION_RECENT_WINDOW, term, term, limit)))
        }
        return [...found.values()]
      }),

    deleteUrl: (url) =>
      settled(() =>
        transaction(db, () => {
          const row = urlIdOf.get(url) as { id: number } | undefined
          if (row === undefined) return []
          deleteVisitsOfUrl.run(row.id)
          return settle([row.id])
        }),
      ),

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

    importVisits: (visits) =>
      settled(() =>
        transaction(db, () => {
          let added = 0
          let duplicates = 0
          for (const { url, title, visitedAt, typed } of visits) {
            const existing = urlIdOf.get(url) as { id: number } | undefined
            if (existing !== undefined && visitAt.get(existing.id, visitedAt) !== undefined) {
              duplicates += 1
              continue
            }
            const urlId =
              existing?.id ?? (insertImportedUrl.get(url, urlMatchKey(url)) as { id: number }).id
            insertVisit.get(urlId, visitedAt, typed ? 1 : 0)
            countImportedVisit.run(
              title.slice(0, MAX_HISTORY_TITLE_LENGTH),
              visitedAt,
              typed ? 1 : 0,
              urlId,
            )
            added += 1
          }
          return { added, duplicates }
        }),
      ),
  }
}
