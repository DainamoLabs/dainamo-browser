import type {
  AppInfo,
  Bookmark,
  HistoryCursor,
  HistoryPage,
  OpenDisposition,
} from '../ipc/contract'
import type { HistoryClearRange } from '../history'

/**
 * The API exposed as `window.dainamo` on dainamo:// pages only. Which methods actually work
 * depends on the page: the main process checks the calling page's host for every channel
 * (history only for dainamo://history, bookmarks only for dainamo://bookmarks).
 */
export interface InternalBridge {
  readonly app: {
    getInfo(): Promise<AppInfo>
  }
  readonly history: {
    query(options: {
      readonly text?: string
      readonly after?: HistoryCursor
      readonly limit: number
    }): Promise<HistoryPage>
    /** Deletes a history page row (see `history:delete-entry`). */
    deleteEntry(entry: {
      readonly visitId: number
      readonly notBefore: number
      readonly text?: string
    }): Promise<void>
    clear(range: HistoryClearRange): Promise<void>
  }
  readonly bookmarks: {
    list(): Promise<Bookmark[]>
    update(
      id: number,
      changes: { readonly title?: string; readonly url?: string },
    ): Promise<Bookmark>
    remove(id: number): Promise<void>
  }
  /** Opens a web link from this page (history and bookmark entries). */
  readonly pages: {
    openUrl(url: string, disposition: OpenDisposition): Promise<void>
  }
}
