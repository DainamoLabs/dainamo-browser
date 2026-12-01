import { bookmarkUrlOf } from '@shared/url/web-page-url'
import type { Logger } from '../logging'
import type { Bookmark, BookmarkChanges, BookmarkRepository } from '../storage/bookmark-repository'

/** Longest stored bookmark title; longer ones are cut. */
export const MAX_BOOKMARK_TITLE_LENGTH = 1024

/** A URL that cannot be bookmarked (only http(s) pages can be). */
export class InvalidBookmarkUrlError extends Error {
  constructor() {
    super('only web pages can be bookmarked')
    this.name = 'InvalidBookmarkUrlError'
  }
}

export class BookmarkNotFoundError extends Error {
  constructor(readonly id: number) {
    super(`no bookmark ${id}`)
    this.name = 'BookmarkNotFoundError'
  }
}

/**
 * Bookmarks in effect. Every bookmarked URL is also kept in memory, so the address bar's
 * star (`TabState.isBookmarked`) is answered synchronously while tab snapshots are built.
 * Listeners hear about every change, so windows can republish their tabs.
 */
export interface BookmarkService {
  isBookmarked(pageUrl: string): boolean
  list(): Promise<Bookmark[]>
  /** Bookmarks whose URL or title contains `term` (address-bar suggestions; bounded). */
  search(term: string, limit: number): Promise<Bookmark[]>
  /**
   * The bookmark of `pageUrl`, created (titled `title`) if the page has none yet. Throws
   * InvalidBookmarkUrlError for non-web URLs. Credentials are dropped from the URL.
   */
  bookmarkPage(pageUrl: string, title: string): Promise<{ bookmark: Bookmark; created: boolean }>
  /** Throws BookmarkNotFoundError, or InvalidBookmarkUrlError for a non-web URL. */
  update(id: number, changes: BookmarkChanges): Promise<Bookmark>
  /** Removing a bookmark that no longer exists is a no-op. */
  remove(id: number): Promise<void>
  /** Normalised URLs of every bookmark (for keeping their favicons when history is cleared). */
  urls(): ReadonlySet<string>
  onChange(listener: () => void): () => void
  /** `listener` hears each URL that no bookmark has any more (removed or re-pointed). */
  onUrlReleased(listener: (url: string) => void): () => void
}

export async function createBookmarkService(
  repository: BookmarkRepository,
  log: Logger,
): Promise<BookmarkService> {
  /** Bookmarked URL → number of bookmarks with it. */
  const counts = new Map<string, number>()
  /** Adjusts `url`'s bookmark count; true when it drops to none. */
  const count = (url: string, delta: number): boolean => {
    const next = (counts.get(url) ?? 0) + delta
    if (next > 0) counts.set(url, next)
    else counts.delete(url)
    return next <= 0
  }
  for (const url of await repository.urls()) count(url, 1)

  const listeners = new Set<() => void>()
  const releaseListeners = new Set<(url: string) => void>()
  const notify = <T extends unknown[]>(targets: Set<(...args: T) => void>, ...args: T) => {
    for (const listener of targets) {
      try {
        listener(...args)
      } catch (error) {
        log.error('bookmark listener failed', { error })
      }
    }
  }
  const changed = (released: string | null = null) => {
    notify(listeners)
    if (released !== null) notify(releaseListeners, released)
  }

  const normalise = (url: string): string => {
    const normalised = bookmarkUrlOf(url)
    if (normalised === null) throw new InvalidBookmarkUrlError()
    return normalised
  }
  const cleanTitle = (title: string) => title.trim().slice(0, MAX_BOOKMARK_TITLE_LENGTH)

  return {
    isBookmarked(pageUrl) {
      const url = bookmarkUrlOf(pageUrl)
      return url !== null && counts.has(url)
    },

    list: () => repository.list(),

    search: (term, limit) => repository.search(term.toLowerCase(), limit),

    async bookmarkPage(pageUrl, title) {
      const url = normalise(pageUrl)
      const existing = await repository.findByUrl(url)
      if (existing !== null) return { bookmark: existing, created: false }
      const bookmark = await repository.add({ url, title: cleanTitle(title) })
      count(url, 1)
      changed()
      return { bookmark, created: true }
    },

    async update(id, changes) {
      const url = changes.url === undefined ? undefined : normalise(changes.url)
      const before = await repository.get(id)
      if (before === null) throw new BookmarkNotFoundError(id)
      const updated = await repository.update(id, {
        ...(url !== undefined && { url }),
        ...(changes.title !== undefined && { title: cleanTitle(changes.title) }),
      })
      if (updated === null) throw new BookmarkNotFoundError(id)
      let released: string | null = null
      if (updated.url !== before.url) {
        count(updated.url, 1)
        if (count(before.url, -1)) released = before.url
      }
      changed(released)
      return updated
    },

    async remove(id) {
      const before = await repository.get(id)
      if (before === null || !(await repository.remove(id))) return
      changed(count(before.url, -1) ? before.url : null)
    },

    urls: () => new Set(counts.keys()),

    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    onUrlReleased(listener) {
      releaseListeners.add(listener)
      return () => {
        releaseListeners.delete(listener)
      }
    },
  }
}
