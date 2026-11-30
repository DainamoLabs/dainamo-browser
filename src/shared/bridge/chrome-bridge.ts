import type {
  AppInfo,
  Bookmark,
  ContentInsets,
  DownloadSummary,
  SearchEngineInfo,
  TabId,
  TabsSnapshot,
  WindowState,
} from '../ipc/contract'
import type { Platform } from '../platform'

/** The API the browser UI preload exposes as `window.dainamo`. */
export interface ChromeBridge {
  readonly platform: Platform
  readonly versions: Readonly<{ electron: string; chrome: string }>
  readonly app: {
    getInfo(): Promise<AppInfo>
  }
  readonly window: {
    getState(): Promise<WindowState>
    /** Returns an unsubscribe function. */
    onStateChanged(listener: (state: WindowState) => void): () => void
  }
  /** Tabs of this window. The main process owns tab state; these are intents. */
  readonly tabs: {
    getState(): Promise<TabsSnapshot>
    create(options?: { readonly url?: string; readonly active?: boolean }): Promise<TabId>
    activate(tabId: TabId): Promise<void>
    close(tabId: TabId): Promise<void>
    reload(tabId: TabId, options?: { readonly bypassCache?: boolean }): Promise<void>
    /** Navigates to address-bar input (a URL or search terms). Rejects unopenable URLs. */
    navigate(tabId: TabId, input: string): Promise<void>
    goBack(tabId: TabId): Promise<void>
    goForward(tabId: TabId): Promise<void>
    stop(tabId: TabId): Promise<void>
    /** Answers a tab's pending external-app request. */
    resolveExternalRequest(tabId: TabId, requestId: number, allow: boolean): Promise<void>
    move(tabId: TabId, toIndex: number): Promise<void>
    /** Coalesced snapshots of this window's tabs. Returns an unsubscribe function. */
    onStateChanged(listener: (snapshot: TabsSnapshot) => void): () => void
  }
  readonly search: {
    getEngine(): Promise<SearchEngineInfo>
    /** The engine changed in settings. Returns an unsubscribe function. */
    onEngineChanged(listener: (engine: SearchEngineInfo) => void): () => void
  }
  readonly browser: {
    /** The main process asks the UI to focus the address bar. Returns an unsubscribe function. */
    onFocusAddressBar(listener: () => void): () => void
    /** Cmd/Ctrl+D: bookmark the tab and edit it. Returns an unsubscribe function. */
    onEditBookmark(listener: (tabId: TabId) => void): () => void
  }
  /** The address bar's star and its bookmark editor. */
  readonly bookmarks: {
    /** The bookmark of the tab's page, created if there is none. Web pages only. */
    /** Bookmarks the tab's page, if it still shows `url` (what the UI displays). */
    bookmarkTab(
      tabId: TabId,
      url: string,
    ): Promise<{ readonly bookmark: Bookmark; readonly created: boolean }>
    rename(id: number, title: string): Promise<Bookmark>
    remove(id: number): Promise<void>
  }
  readonly layout: {
    /** Reports where the web content area is, so the main process can position tab views. */
    setContentInsets(insets: ContentInsets): Promise<void>
  }
  /** The toolbar's downloads button. */
  readonly downloads: {
    getSummary(): Promise<DownloadSummary>
    /** Shows the window's downloads page (an open one, else a new tab). */
    showPage(): Promise<void>
    /** Overall progress changed. Returns an unsubscribe function. */
    onSummaryChanged(listener: (summary: DownloadSummary) => void): () => void
  }
}
