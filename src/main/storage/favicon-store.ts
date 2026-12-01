import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { historyUrlOf } from '@shared/url/web-page-url'
import { transaction } from './transaction'

/** Image types accepted as favicons, when fetched and again when served. */
export const FAVICON_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/svg+xml',
  'image/gif',
  'image/jpeg',
  'image/webp',
  'image/avif',
  'image/bmp',
])

/** Bounds on what the store keeps; enforced at startup and while browsing. */
export interface FaviconStoreLimits {
  /** Most recently linked pages kept. */
  readonly maxPages: number
  /** Total icon bytes kept, most recently used icons first. */
  readonly maxBytes: number
}

export const FAVICON_STORE_LIMITS: FaviconStoreLimits = {
  maxPages: 5_000,
  maxBytes: 32 * 1024 * 1024,
}

export interface FaviconImage {
  readonly mimeType: string
  readonly data: Uint8Array
}

export interface StoredFavicon extends FaviconImage {
  /** When the bytes were fetched (ms since epoch). */
  readonly fetchedAt: number
}

/**
 * Persistent favicon cache: icon bytes by icon URL, plus the icon each page last used (for
 * history, bookmarks and shortcuts). Page keys are http(s) URLs without credentials or
 * fragment. The page→icon map records visited pages, so clearing history clears it too.
 */
export interface FaviconStore {
  iconByUrl(iconUrl: string): Promise<StoredFavicon | null>
  iconForPage(pageUrl: string): Promise<StoredFavicon | null>
  /** Stores (or refreshes) an icon's bytes. */
  saveIcon(iconUrl: string, image: FaviconImage): Promise<void>
  /**
   * Records that `pageUrl` uses the stored icon at `iconUrl`, deleting the page's previous
   * icon if nothing else uses it. No-op if either is unknown.
   */
  linkPage(pageUrl: string, iconUrl: string): Promise<void>
  /**
   * Enforces `limits`: keeps the most recently linked pages, drops icons no page uses, then
   * drops the least recently used icons (and their pages) beyond the byte budget.
   */
  prune(limits: FaviconStoreLimits): Promise<{ readonly pages: number; readonly icons: number }>
  /**
   * Forgets which icon `pageUrls` used (they left history), except pages in `keep` (e.g.
   * bookmarked ones), and deletes icons no page uses any more. Returns the pages forgotten.
   */
  forgetPages(pageUrls: Iterable<string>, keep?: ReadonlySet<string>): Promise<number>
  /** Forgets every page except those in `keep`, and the icons they leave unused. */
  forgetAllPages(keep?: ReadonlySet<string>): Promise<number>
}

/**
 * The store key of a page, or null for pages whose icons are not remembered. The same key
 * as the page's history entry (`historyUrlOf`), so clearing history can clear its icon link.
 */
export function pageKey(pageUrl: string): string | null {
  return historyUrlOf(pageUrl)
}

/** The store key of an icon URL: data: icons are keyed by a hash rather than stored twice. */
export function iconKey(iconUrl: string): string {
  if (!iconUrl.startsWith('data:')) return iconUrl
  return `data:sha256,${createHash('sha256').update(iconUrl).digest('hex')}`
}

interface IconRow {
  mime_type: string
  data: Uint8Array
  fetched_at: number
}

export function createFaviconStore(db: DatabaseSync, now: () => number = Date.now): FaviconStore {
  const byUrl = db.prepare(
    'SELECT mime_type, data, fetched_at FROM favicon_images WHERE icon_url = ?',
  )
  const forPage = db.prepare(
    `SELECT i.mime_type, i.data, i.fetched_at FROM favicon_pages p
     JOIN favicon_images i ON i.id = p.icon_id WHERE p.page_url = ?`,
  )
  const upsertIcon = db.prepare(
    `INSERT INTO favicon_images (icon_url, mime_type, data, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (icon_url) DO UPDATE SET
       mime_type = excluded.mime_type, data = excluded.data, fetched_at = excluded.fetched_at`,
  )
  const linkedIcon = db.prepare('SELECT icon_id FROM favicon_pages WHERE page_url = ?')
  const deleteIfOrphan = db.prepare(
    `DELETE FROM favicon_images WHERE id = ?
     AND NOT EXISTS (SELECT 1 FROM favicon_pages WHERE icon_id = ?)`,
  )
  const link = db.prepare(
    `INSERT INTO favicon_pages (page_url, icon_id, updated_at)
     SELECT ?, id, ? FROM favicon_images WHERE icon_url = ?
     ON CONFLICT (page_url) DO UPDATE SET
       icon_id = excluded.icon_id, updated_at = excluded.updated_at`,
  )
  const prunePages = db.prepare(
    `DELETE FROM favicon_pages WHERE page_url NOT IN
       (SELECT page_url FROM favicon_pages ORDER BY updated_at DESC LIMIT ?)`,
  )
  const pruneIcons = db.prepare(
    `DELETE FROM favicon_images
     WHERE NOT EXISTS (SELECT 1 FROM favicon_pages p WHERE p.icon_id = favicon_images.id)`,
  )
  // Icons ranked by their most recent use; those past the byte budget go (with their pages).
  const pruneBytes = db.prepare(
    `DELETE FROM favicon_images WHERE id IN (
       SELECT id FROM (
         SELECT i.id, SUM(length(i.data)) OVER (
           ORDER BY MAX(p.updated_at) DESC, i.id DESC
         ) AS running
         FROM favicon_images i JOIN favicon_pages p ON p.icon_id = i.id
         GROUP BY i.id
       ) WHERE running > ?
     )`,
  )
  const forgetPage = db.prepare('DELETE FROM favicon_pages WHERE page_url = ?')
  const allPages = db.prepare('SELECT page_url FROM favicon_pages')
  const prunePagesWithoutIcon = db.prepare(
    'DELETE FROM favicon_pages WHERE icon_id NOT IN (SELECT id FROM favicon_images)',
  )

  const toStored = (row: unknown): StoredFavicon | null => {
    if (row === undefined) return null
    const { mime_type, data, fetched_at } = row as IconRow
    // Re-checked on the way out, so a tampered row is never served with another type.
    if (!FAVICON_IMAGE_TYPES.has(mime_type)) return null
    return { mimeType: mime_type, data, fetchedAt: fetched_at }
  }

  return {
    // Reads after the profile closed at quit (internal pages may still ask for icons while the
    // app shuts down) find no icon instead of failing on finalized statements.
    iconByUrl: (iconUrl) =>
      Promise.resolve(db.isOpen ? toStored(byUrl.get(iconKey(iconUrl))) : null),

    iconForPage(pageUrl) {
      const key = pageKey(pageUrl)
      return Promise.resolve(key === null || !db.isOpen ? null : toStored(forPage.get(key)))
    },

    saveIcon(iconUrl, image) {
      if (!FAVICON_IMAGE_TYPES.has(image.mimeType)) {
        return Promise.reject(new Error(`not a favicon type: ${image.mimeType}`))
      }
      upsertIcon.run(iconKey(iconUrl), image.mimeType, image.data, now())
      return Promise.resolve()
    },

    linkPage(pageUrl, iconUrl) {
      const key = pageKey(pageUrl)
      if (key === null) return Promise.resolve()
      transaction(db, () => {
        const previous = (linkedIcon.get(key) as { icon_id: number } | undefined)?.icon_id
        link.run(key, now(), iconKey(iconUrl))
        if (previous !== undefined) deleteIfOrphan.run(previous, previous)
      })
      return Promise.resolve()
    },

    prune({ maxPages, maxBytes }) {
      const result = transaction(db, () => {
        let pages = Number(prunePages.run(Math.max(0, Math.floor(maxPages))).changes)
        let icons = Number(pruneIcons.run().changes)
        icons += Number(pruneBytes.run(Math.max(0, Math.floor(maxBytes))).changes)
        // Foreign keys cascade this already (uncounted); repeated so pruning is right even
        // without them.
        pages += Number(prunePagesWithoutIcon.run().changes)
        return { pages, icons }
      })
      return Promise.resolve(result)
    },

    forgetPages(pageUrls, keep = new Set()) {
      const forgotten = transaction(db, () => {
        let count = 0
        for (const pageUrl of pageUrls) {
          const key = pageKey(pageUrl)
          if (key === null || keep.has(key)) continue
          count += Number(forgetPage.run(key).changes)
        }
        if (count > 0) pruneIcons.run()
        return count
      })
      return Promise.resolve(forgotten)
    },

    forgetAllPages(keep = new Set()) {
      const forgotten = transaction(db, () => {
        let count = 0
        for (const row of allPages.all() as { page_url: string }[]) {
          if (keep.has(row.page_url)) continue
          count += Number(forgetPage.run(row.page_url).changes)
        }
        pruneIcons.run()
        return count
      })
      return Promise.resolve(forgotten)
    },
  }
}
