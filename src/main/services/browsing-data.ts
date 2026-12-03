import type { Session } from 'electron'
import { clearRangeStart } from '@shared/history'
import type { ClearBrowsingDataRequest } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import type { HistoryService } from './history'

/** What "Cookies and other site data" clears (`Session.clearData` data types). */
export const SITE_DATA_TYPES = [
  'backgroundFetch',
  'cookies',
  'fileSystems',
  'indexedDB',
  'localStorage',
  'serviceWorkers',
  'webSQL',
] as const

export type BrowsingDataSession = Pick<
  Session,
  'clearData' | 'clearStorageData' | 'clearAuthCache' | 'clearCache' | 'clearCodeCaches'
>

export interface BrowsingDataOptions {
  /** The tabs' session (`persist:browsing`), never the browser UI's default session. */
  readonly session: () => BrowsingDataSession
  readonly history: Pick<HistoryService, 'clear'>
  /**
   * Deletes saved AI conversations with activity at or after `since` (all for null), with
   * their page text (P3-1, D-139); resolves with how many.
   */
  readonly clearConversations: (since: number | null) => Promise<number>
  readonly log: Logger
  readonly now?: () => number
}

/**
 * "Clear browsing data" (dainamo://settings/privacy). History is cleared for the chosen time
 * range through the history service, which also forgets the favicon links of removed pages;
 * saved AI conversations are deleted when they had activity in that range (P3-1). Chromium
 * cannot clear cookies, site data or the cache by time through Electron, so those are always
 * cleared for all time, and the page says so. Settings, bookmarks and shortcuts are never
 * touched.
 */
export function createBrowsingDataCleaner(options: BrowsingDataOptions) {
  const { log } = options
  const now = options.now ?? Date.now

  return async (request: ClearBrowsingDataRequest): Promise<void> => {
    if (request.history) await options.history.clear(request.range)
    let conversations = 0
    if (request.aiConversations === true) {
      conversations = await options.clearConversations(clearRangeStart(request.range, now()))
    }
    const session = options.session()
    if (request.siteData) {
      await session.clearData({ dataTypes: [...SITE_DATA_TYPES] })
      // Every storage type, including Cache Storage, which clearData's types do not name.
      await session.clearStorageData()
      // HTTP auth credentials sign the user in to sites, like cookies.
      await session.clearAuthCache()
    }
    if (request.cache) {
      await session.clearData({ dataTypes: ['cache'] })
      await session.clearCache()
      await session.clearCodeCaches({})
    }
    log.info('cleared browsing data', {
      range: request.range,
      history: request.history,
      siteData: request.siteData,
      cache: request.cache,
      aiConversations: conversations,
    })
  }
}
