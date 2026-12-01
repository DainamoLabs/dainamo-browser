import type { DatabaseSync } from 'node:sqlite'
import { settled, transaction } from './transaction'

export interface Bookmark {
  readonly id: number
  readonly url: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BookmarkChanges {
  readonly url?: string
  readonly title?: string
}

/**
 * URL bookmarks. The table also holds folders (rows without a URL) and a parent per row; the
 * Phase 1 UI is flat, so everything here works on root-level URL bookmarks and lists every
 * URL bookmark. Callers validate and normalise URLs (`bookmarkUrlOf`).
 *
 * Promise-based although node:sqlite is synchronous (docs/architecture.md, "Storage").
 */
export interface BookmarkRepository {
  /** Every URL bookmark, most recently added first. */
  list(): Promise<Bookmark[]>
  get(id: number): Promise<Bookmark | null>
  /** The oldest bookmark of `url`, if any. */
  findByUrl(url: string): Promise<Bookmark | null>
  /** Adds a bookmark at the end of the root folder. */
  add(bookmark: { readonly url: string; readonly title: string }): Promise<Bookmark>
  /** Resolves to the updated bookmark, or null if it does not exist. */
  update(id: number, changes: BookmarkChanges): Promise<Bookmark | null>
  /** Resolves to whether a bookmark was removed. */
  remove(id: number): Promise<boolean>
  /** The URL of every bookmark (with duplicates). */
  urls(): Promise<string[]>
  /**
   * Bookmarks whose URL or title contains `term` (lowercased; ASCII case-insensitive), among
   * the BOOKMARK_SEARCH_WINDOW most recently added, newest first: address-bar suggestions.
   */
  search(term: string, limit: number): Promise<Bookmark[]>
}

/** How many of the newest bookmarks an address-bar lookup looks through (bounds the scan). */
export const BOOKMARK_SEARCH_WINDOW = 5_000

interface BookmarkRow {
  id: number
  url: string
  title: string
  created_at: number
  updated_at: number
}

const COLUMNS = 'id, url, title, created_at, updated_at'

const toBookmark = (row: unknown): Bookmark | null => {
  if (row === undefined) return null
  const { id, url, title, created_at, updated_at } = row as BookmarkRow
  return { id, url, title, createdAt: created_at, updatedAt: updated_at }
}

export function createBookmarkRepository(
  db: DatabaseSync,
  now: () => number = Date.now,
): BookmarkRepository {
  const selectAll = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE url IS NOT NULL ORDER BY created_at DESC, id DESC`,
  )
  const selectOne = db.prepare(`SELECT ${COLUMNS} FROM bookmarks WHERE id = ? AND url IS NOT NULL`)
  const selectByUrl = db.prepare(
    `SELECT ${COLUMNS} FROM bookmarks WHERE url = ? ORDER BY id LIMIT 1`,
  )
  const nextRootPosition = db.prepare(
    'SELECT COALESCE(MAX(position) + 1, 0) AS position FROM bookmarks WHERE parent_id IS NULL',
  )
  const insert = db.prepare(
    `INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at)
     VALUES (NULL, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
  )
  const updateRow = db.prepare(
    `UPDATE bookmarks SET url = ?, title = ?, updated_at = ? WHERE id = ? AND url IS NOT NULL
     RETURNING ${COLUMNS}`,
  )
  const deleteRow = db.prepare('DELETE FROM bookmarks WHERE id = ? AND url IS NOT NULL')
  const selectUrls = db.prepare('SELECT url FROM bookmarks WHERE url IS NOT NULL')
  const searchRecent = db.prepare(
    `SELECT ${COLUMNS} FROM (
       SELECT ${COLUMNS} FROM bookmarks WHERE url IS NOT NULL
       ORDER BY created_at DESC, id DESC LIMIT ?
     ) WHERE instr(lower(url), ?) > 0 OR instr(lower(title), ?) > 0 LIMIT ?`,
  )

  return {
    list: () =>
      settled(() =>
        selectAll.all().flatMap((row) => {
          const bookmark = toBookmark(row)
          return bookmark === null ? [] : [bookmark]
        }),
      ),

    get: (id) => settled(() => toBookmark(selectOne.get(id))),

    search: (term, limit) =>
      settled(() =>
        searchRecent.all(BOOKMARK_SEARCH_WINDOW, term, term, limit).flatMap((row) => {
          const bookmark = toBookmark(row)
          return bookmark === null ? [] : [bookmark]
        }),
      ),

    findByUrl: (url) => settled(() => toBookmark(selectByUrl.get(url))),

    add: ({ url, title }) =>
      settled(() => {
        const added = transaction(db, () => {
          const { position } = nextRootPosition.get() as { position: number }
          const time = now()
          return toBookmark(insert.get(url, title, position, time, time))
        })
        if (added === null) throw new Error('bookmark insert returned no row')
        return added
      }),

    update: (id, changes) =>
      settled(() =>
        transaction(db, () => {
          const current = toBookmark(selectOne.get(id))
          if (current === null) return null
          return toBookmark(
            updateRow.get(changes.url ?? current.url, changes.title ?? current.title, now(), id),
          )
        }),
      ),

    remove: (id) => settled(() => Number(deleteRow.run(id).changes) > 0),

    urls: () => settled(() => (selectUrls.all() as { url: string }[]).map((row) => row.url)),
  }
}
