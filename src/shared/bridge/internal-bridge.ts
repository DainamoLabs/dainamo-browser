import type {
  AddProviderResult,
  HubChangedEvent,
  HubControlResponse,
  HubStatusResult,
  ListModelsResult,
  ProvidersState,
  SetKeyResult,
  UpdateProviderResult,
  AdblockException,
  LoginExportOutcome,
  LoginImportOutcome,
  LoginRevealOutcome,
  LoginSummaryState,
  PasswordsStatus,
  AdblockListsState,
  AppInfo,
  Bookmark,
  BookmarkExportOutcome,
  BookmarkFolderListing,
  BookmarkNode,
  BookmarkSubfolderPage,
  ClearBrowsingDataRequest,
  DefaultBrowserStatus,
  Download,
  DownloadDirectoryOutcome,
  MutedSite,
  DownloadEvent,
  HistoryCursor,
  HistoryPage,
  ImportBrowserInfo,
  ImportFinished,
  ImportProgress,
  ImportState,
  ImportResult,
  NewTabAiStatus,
  NewTabAskOutcome,
  NewTabPreferenceKey,
  NewTabPreferences,
  OpenDisposition,
  PageSettableSettingKey,
  SearchEngineInfo,
  Shortcut,
  ShowInFolderOutcome,
  WallpaperOutcome,
} from '../ipc/contract'
import type { ProviderKind } from '../ai-providers'
import type { HubAction } from '../llm-hub'
import type { HistoryClearRange } from '../history'
import type { ImportSource } from '../import'
import type { SitePermission, SitePermissionEntry } from '../permissions'
import type { SettingKey, Settings } from '../settings/schema'

/** What the bookmarks page drops (D-075, D-084): one of its rows, or another surface's drag. */
export type BookmarkPageDropSource =
  | { readonly kind: 'bookmark'; readonly id: number }
  | { readonly kind: 'registered'; readonly token: string }

/**
 * The API exposed as `window.dainamo` on dainamo:// pages only. Which methods actually work
 * depends on the page: the main process checks the calling page's host for every channel
 * (history only for dainamo://history, bookmarks only for dainamo://bookmarks, new tab and
 * shortcuts only for dainamo://newtab, settings and site permissions only for
 * dainamo://settings, downloads only for dainamo://downloads).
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
    ): Promise<BookmarkNode>
    /** Removes a bookmark, or a folder with everything in it. */
    remove(id: number): Promise<void>
    /** Every folder, roots first. */
    getFolders(): Promise<BookmarkNode[]>
    /** One page of a folder's children from position `offset` (default 0) on. */
    listFolder(folderId: number, offset?: number): Promise<BookmarkFolderListing>
    /** What deleting a folder would delete. */
    getContents(id: number): Promise<{ readonly bookmarks: number; readonly folders: number }>
    createFolder(parentId: number, title: string, index?: number): Promise<BookmarkNode>
    add(parentId: number, url: string, title: string, index?: number): Promise<Bookmark>
    move(id: number, parentId: number, index: number): Promise<BookmarkNode>
    /**
     * Drag and drop (D-075): moves the dragged bookmark or folder into `parentId` at `slot`, the
     * gap it was dropped in counted before the move. The source is a row of this page (`id`)
     * or a drag from the bookmarks bar or another bookmarks page, named by its token (D-084).
     */
    drop(source: BookmarkPageDropSource, parentId: number, slot: number): Promise<BookmarkNode>
    /** A row started being dragged under the per-drag token `token` (D-084). */
    dragStart(id: number, token: string): Promise<void>
    /** That drag ended; `settled`: dropped on this page or cancelled (D-084). */
    dragEnd(token: string, settled: boolean): Promise<void>
    /**
     * A page of a folder's subfolders for the lazy tree (D-076); without `parentId`, the two
     * roots. `after`: the previous page's `next`.
     */
    listSubfolders(parentId?: number, after?: number): Promise<BookmarkSubfolderPage>
    /** Main asks where to save in a native dialog. */
    exportHtml(): Promise<BookmarkExportOutcome>
  }
  /** Opens a web link from this page (history and bookmark entries, shortcuts). */
  readonly pages: {
    openUrl(url: string, disposition: OpenDisposition): Promise<void>
    /** The new-tab and downloads pages: whether this tab is in a private window (D-050). */
    getWindowKind(): Promise<{ readonly isPrivate: boolean }>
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
    /**
     * Ask AI (D-125, D-129): sends `text` to this window's chat and opens the sidebar, if the
     * window's model is still `expected` (the one the page showed; null: none). `no-model`,
     * `busy` and `full`: the question waits in the sidebar's input; `model-changed` and
     * `too-soon`: nothing was sent. `status` is the window's status after the call.
     */
    askAi(
      text: string,
      expected: { readonly providerId: string; readonly modelId: string } | null,
    ): Promise<{ readonly outcome: NewTabAskOutcome; readonly status: NewTabAiStatus }>
    /** The model Ask AI would use in this window, read from main's state (D-126). */
    getAiStatus(): Promise<NewTabAiStatus>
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
  readonly settings: {
    getAll(): Promise<Settings>
    /** Rejects values the key's schema refuses; resolves to every setting afterwards. */
    set<K extends PageSettableSettingKey>(key: K, value: Settings[K]): Promise<Settings>
    reset(key: SettingKey): Promise<Settings>
    /** Opens a native folder dialog; the chosen folder becomes the downloads location. */
    chooseDownloadDirectory(): Promise<{
      readonly outcome: DownloadDirectoryOutcome
      readonly settings: Settings
    }>
    clearBrowsingData(request: ClearBrowsingDataRequest): Promise<void>
    /** Settings changed anywhere. Returns an unsubscribe function. */
    onChanged(listener: (settings: Settings) => void): () => void
    /** Whether Dainamo opens web links from other apps, and whether it can be made to (D-052). */
    getDefaultBrowser(): Promise<DefaultBrowserStatus>
    /** Registers Dainamo for http and https links; rejected in development runs. */
    makeDefaultBrowser(): Promise<DefaultBrowserStatus>
  }
  /**
   * dainamo://settings only: importing from other browsers (D8). Browsers and profiles are
   * named by id from `listBrowsers`; a bookmark file is chosen in a dialog main opens.
   */
  readonly import: {
    listBrowsers(): Promise<ImportBrowserInfo[]>
    start(request: {
      readonly source: ImportSource
      readonly profile?: string
      readonly bookmarks: boolean
      readonly history: boolean
    }): Promise<ImportResult>
    cancel(): Promise<void>
    /** The import running now; this page then also hears its progress and its end. */
    state(): Promise<ImportState>
    /** Progress of an import this page started or followed. Returns an unsubscribe function. */
    onProgress(listener: (progress: ImportProgress) => void): () => void
    /** The end of an import this page started or followed. Returns an unsubscribe function. */
    onFinished(listener: (finished: ImportFinished) => void): () => void
  }
  /** dainamo://settings only: remembered answers to site permission prompts. */
  readonly permissions: {
    list(): Promise<SitePermissionEntry[]>
    /** Forgets a decision; the site is asked again next time. */
    revoke(origin: string, permission: SitePermission): Promise<void>
  }
  /** dainamo://settings only: sites muted from the tab menu (D-067). */
  readonly mutedSites: {
    list(): Promise<MutedSite[]>
    /** Unmutes a site: its tabs that it muted play sound again. */
    remove(origin: string): Promise<void>
  }
  /** dainamo://settings only: ad and tracker blocking's site exceptions and lists (D15). */
  readonly adblock: {
    listExceptions(): Promise<AdblockException[]>
    /** Blocks ads and trackers on the site again. */
    removeException(site: string): Promise<void>
    /** The filter lists in use and the last update check. */
    getLists(): Promise<AdblockListsState>
  }
  /**
   * dainamo://passwords only (D17). Logins are named by id. Passwords come back only from
   * `reveal`, after re-authentication; copying and exporting happen in main.
   */
  readonly passwords: {
    status(): Promise<PasswordsStatus>
    list(): Promise<LoginSummaryState[]>
    reveal(id: number): Promise<LoginRevealOutcome>
    copy(id: number): Promise<{ outcome: 'copied' | 'denied' | 'missing' }>
    edit(
      id: number,
      changes: { readonly username?: string; readonly password?: string },
    ): Promise<{ outcome: 'edited' | 'missing' | 'conflict' }>
    remove(id: number): Promise<void>
    listNeverSaved(): Promise<{ origin: string; addedAt: number }[]>
    removeNeverSaved(origin: string): Promise<void>
    exportCsv(): Promise<LoginExportOutcome>
    importCsv(): Promise<LoginImportOutcome>
    /** Saved logins changed (anywhere). Returns an unsubscribe function. */
    onChanged(listener: () => void): () => void
  }
  /**
   * dainamo://settings only: model providers (P2-1). API keys are write-only: no method
   * returns one, only whether one is set (and its last four characters).
   */
  readonly ai: {
    getProviders(): Promise<ProvidersState>
    addProvider(input: {
      readonly kind: ProviderKind
      readonly name?: string
      readonly baseUrl?: string
      readonly allowPrivateHttp: boolean
    }): Promise<AddProviderResult>
    updateProvider(
      id: string,
      changes: {
        readonly name?: string
        readonly baseUrl?: string
        readonly enabled?: boolean
        readonly allowPrivateHttp?: boolean
      },
    ): Promise<UpdateProviderResult>
    removeProvider(id: string): Promise<void>
    setKey(id: string, key: string): Promise<SetKeyResult>
    clearKey(id: string): Promise<void>
    /** "Ask again" before page text goes to this provider (P2-3, D-122). */
    askBeforePageText(id: string): Promise<void>
    /** How many AI conversations are saved (P3-1). */
    countConversations(): Promise<{ count: number }>
    /** Deletes every saved AI conversation with its page text (P3-1). */
    deleteAllConversations(): Promise<{ deleted: number }>
    /** "Ask again" before tab titles and addresses go to this provider (P3-4, D-152). */
    askBeforeTabLists(id: string): Promise<void>
    /** "Test connection": the provider's models, or a user-safe error. */
    listModels(id: string): Promise<ListModelsResult>
    setDefaultModel(
      selection: { readonly providerId: string; readonly modelId: string } | null,
    ): Promise<{ outcome: 'saved' | 'missing' }>
    /** Providers, keys or the default changed (anywhere). Returns an unsubscribe function. */
    onChanged(listener: (state: ProvidersState) => void): () => void
    /** LLM Hub (P2-5): a hub's configs and their states, read now (or within a second). */
    hubStatus(id: string): Promise<HubStatusResult>
    /**
     * Asks a hub to start, stop or restart a config. `confirmation`: the token of a
     * `needs-confirmation` answer the user then confirmed, or null (D-133).
     */
    hubControl(
      id: string,
      configId: string,
      action: HubAction,
      confirmation: string | null,
    ): Promise<HubControlResponse>
    /** Stops waiting for a started config (the hub keeps loading it). */
    hubCancelWait(id: string, configId: string): Promise<void>
    /** A config's state changed through Dainamo. Returns an unsubscribe function. */
    onHubChanged(listener: (change: HubChangedEvent) => void): () => void
  }
  /** dainamo://downloads only. Downloads are named by id; a page never sends a path. */
  readonly downloads: {
    list(): Promise<Download[]>
    cancel(id: number): Promise<void>
    pause(id: number): Promise<void>
    resume(id: number): Promise<void>
    /** Shows a completed download in the OS file manager; `missing` if the file is gone. */
    showInFolder(id: number): Promise<ShowInFolderOutcome>
    /** Removes a finished download from the list (the file stays). */
    remove(id: number): Promise<void>
    /** Removes every finished download from the list. */
    clear(): Promise<void>
    /** A download changed or the list was edited. Returns an unsubscribe function. */
    onChanged(listener: (event: DownloadEvent) => void): () => void
  }
}
