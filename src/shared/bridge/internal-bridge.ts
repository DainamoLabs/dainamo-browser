import type {
  AppInfo,
  Bookmark,
  HistoryCursor,
  HistoryPage,
  NewTabPreferenceKey,
  NewTabPreferences,
  OpenDisposition,
  SearchEngineInfo,
  Shortcut,
  WallpaperOutcome,
} from '../ipc/contract'
import type { HistoryClearRange } from '../history'

/**
 * The API exposed as `window.dainamo` on dainamo:// pages only. Which methods actually work
 * depends on the page: the main process checks the calling page's host for every channel
 * (history only for dainamo://history, bookmarks only for dainamo://bookmarks, new tab and
 * shortcuts only for dainamo://newtab).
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
  /** Opens a web link from this page (history and bookmark entries, shortcuts). */
  readonly pages: {
    openUrl(url: string, disposition: OpenDisposition): Promise<void>
  }
  /** The configured search engine (the new-tab page's Enter hint). */
  readonly search: {
    getEngine(): Promise<SearchEngineInfo>
  }
  readonly newTab: {
    /** Navigates this page's tab to Web input (a URL or search terms). Rejects unopenable URLs. */
    navigate(input: string): Promise<void>
    getPreferences(): Promise<NewTabPreferences>
    setPreference(key: NewTabPreferenceKey, value: boolean): Promise<NewTabPreferences>
    /** Opens a native file dialog; the chosen image becomes the wallpaper. */
    chooseWallpaper(): Promise<{
      readonly outcome: WallpaperOutcome
      readonly preferences: NewTabPreferences
    }>
    removeWallpaper(): Promise<NewTabPreferences>
  }
  readonly shortcuts: {
    list(): Promise<Shortcut[]>
    add(shortcut: { readonly url: string; readonly title: string }): Promise<Shortcut>
    update(
      id: number,
      changes: { readonly url?: string; readonly title?: string },
    ): Promise<Shortcut>
    remove(id: number): Promise<void>
    /** Moves a shortcut to `toIndex`; resolves to the new order. */
    move(id: number, toIndex: number): Promise<Shortcut[]>
  }
}
