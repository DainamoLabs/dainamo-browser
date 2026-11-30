import {
  clearRangeStart,
  HISTORY_RETENTION_MS,
  MAX_HISTORY_URL_LENGTH,
  type HistoryClearRange,
} from '@shared/history'
import { historyUrlOf } from '@shared/url/web-page-url'
import { urlForLog, type Logger } from '../logging'
import { pageKey, type FaviconStore } from '../storage/favicon-store'
import type { HistoryRemoval } from '../tabs/session-entries'
import type {
  HistoryEntry,
  HistoryQuery,
  HistoryRepository,
  HistoryRun,
} from '../storage/history-repository'

/** What tabs report to history (docs/architecture.md, "History and bookmarks"). */
export interface VisitRecorder {
  /** Records a visit to `url`; resolves to its id, or null if nothing was recorded. */
  recordVisit(url: string, title: string): Promise<number | null>
  /**
   * Makes visit `visitId` a visit to `url` now (a page changing its URL in quick succession
   * leaves one visit). Records a new visit if that one is gone. Resolves as recordVisit.
   */
  replaceVisit(visitId: number, url: string, title: string): Promise<number | null>
  /** The page at `url` set its title. */
  recordTitle(url: string, title: string): void
}

export interface HistoryService extends VisitRecorder {
  query(query: HistoryQuery): Promise<HistoryEntry[]>
  /** Deletes one row of the history page: a run of back-to-back visits, however long. */
  deleteEntry(run: HistoryRun): Promise<void>
  clear(range: HistoryClearRange): Promise<void>
  /** Deletes visits older than the retention period. Resolves to the pages removed. */
  expire(): Promise<number>
  /**
   * Forgets `url`'s favicon link unless the page is in history or saved (called when a
   * bookmark or shortcut goes away).
   */
  forgetIconIfUnused(url: string): Promise<void>
  /**
   * The user deleted pages from history (a row, a time range, everything): back/forward
   * lists and closed tabs forget them too (D-029). Not called for retention expiry.
   */
  onRemoved(listener: (removed: HistoryRemoval) => void): () => void
}

export interface HistoryServiceOptions {
  readonly repository: HistoryRepository
  readonly favicons: Pick<FaviconStore, 'forgetPages' | 'forgetAllPages'>
  /** URLs the user saved (bookmarks, new-tab shortcuts): their favicon links outlive history. */
  readonly savedUrls: () => ReadonlySet<string>
  readonly log: Logger
  readonly now?: () => number
}

/**
 * Browsing history. Recording is fire-and-forget from tab events (failures are logged, never
 * surfaced to the page). Deleting history also forgets the favicon each removed page used,
 * because the favicon store's page map is browsing history too (D-019); bookmarked pages
 * keep their icon.
 */
export function createHistoryService(options: HistoryServiceOptions): HistoryService {
  const { repository, favicons, log } = options
  const now = options.now ?? Date.now
  const removedListeners = new Set<(removed: HistoryRemoval) => void>()

  const announce = (removed: HistoryRemoval) => {
    if (!removed.all && removed.urls.size === 0) return
    for (const listener of removedListeners) {
      try {
        listener(removed)
      } catch (error) {
        log.error('a history removal listener failed', { error })
      }
    }
  }

  const keptIconPages = () => {
    const keep = new Set<string>()
    for (const url of options.savedUrls()) {
      const key = pageKey(url)
      if (key !== null) keep.add(key)
    }
    return keep
  }

  const forgetIcons = async (urls: readonly string[]) => {
    if (urls.length > 0) await favicons.forgetPages(urls, keptIconPages())
  }

  /** The URL as history stores it, or null if it is not recorded at all. */
  const recordable = (url: string): string | null => {
    const key = historyUrlOf(url)
    return key === null || key.length > MAX_HISTORY_URL_LENGTH ? null : key
  }

  const failed = (what: string, url: string) => (error: unknown) => {
    log.error(`failed to ${what}`, { url: urlForLog(url), error })
    return null
  }

  const recordVisit = (url: string, title: string): Promise<number | null> => {
    const key = recordable(url)
    if (key === null) return Promise.resolve(null)
    return repository.recordVisit(key, title, now()).catch(failed('record a visit', key))
  }

  return {
    recordVisit,

    replaceVisit(visitId, url, title) {
      const key = recordable(url)
      if (key === null) return Promise.resolve(null)
      return repository
        .replaceVisit(visitId, key, title, now())
        .then(async (replaced) => {
          if (replaced === null) return recordVisit(key, title)
          await forgetIcons(replaced.removed)
          return visitId
        })
        .catch(failed('replace a visit', key))
    },

    recordTitle(url, title) {
      const key = recordable(url)
      if (key === null) return
      repository.setTitle(key, title).catch(failed('record a page title', key))
    },

    query: (query) => repository.query(query),

    async deleteEntry(run) {
      const removed = await repository.deleteRun(run)
      await forgetIcons(removed)
      announce({ all: false, urls: new Set(removed) })
    },

    async clear(range) {
      const from = clearRangeStart(range, now())
      if (from === null) {
        await repository.clear()
        const forgotten = await favicons.forgetAllPages(keptIconPages())
        log.info('cleared all history', { favicons: forgotten })
        announce({ all: true })
        return
      }
      // Pages visited in the range keep their entries if they were also visited before it
      // (they stay in history); only pages history no longer has are removed.
      const removed = await repository.deleteSince(from)
      await forgetIcons(removed)
      log.info('cleared history', { range, pages: removed.length })
      announce({ all: false, urls: new Set(removed) })
    },

    async expire() {
      const removed = await repository.deleteBefore(now() - HISTORY_RETENTION_MS)
      await forgetIcons(removed)
      return removed.length
    },

    onRemoved(listener) {
      removedListeners.add(listener)
      return () => {
        removedListeners.delete(listener)
      }
    },

    async forgetIconIfUnused(url) {
      const key = pageKey(url)
      if (key === null || keptIconPages().has(key) || (await repository.hasUrl(key))) return
      await favicons.forgetPages([key])
    },
  }
}
