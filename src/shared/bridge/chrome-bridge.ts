import type {
  AvailableModels,
  HubChangedEvent,
  HubControlResponse,
  HubStatusAll,
  AdblockTabState,
  LoginAccounts,
  LoginTabState,
  AiSidebarState,
  AppInfo,
  AuthCredentials,
  Bookmark,
  BookmarkBarState,
  BookmarkDropSource,
  BookmarkEditRequest,
  BookmarkNode,
  ChatDelta,
  ChatModelListing,
  ChatSnapshot,
  ChatTabChoice,
  CitationOpenResult,
  ConversationCursor,
  ConversationList,
  ConversationOpenOutcome,
  PageActionResult,
  TabAttachResult,
  ContentInsets,
  DownloadSummary,
  OpenDisposition,
  SearchEngineInfo,
  SuggestionAnchor,
  SuggestionOpenOutcome,
  SuggestionPointer,
  SuggestionsResult,
  TabDragSubject,
  TabDropOutcome,
  TabGroupId,
  TabId,
  TabOrganizerEdits,
  TabOrganizerState,
  ScreenShareState,
  TabsSnapshot,
  TabStripLayout,
  WindowState,
  ZoomDirection,
} from '../ipc/contract'
import type { ChatSendOutcome } from '../chat'
import type { FindDirection } from '../find'
import type { HubAction } from '../llm-hub'
import type { TabGroupColor } from '../tab-groups'
import type { TabOrganizerApplyOutcome, TabOrganizerStartOutcome } from '../tab-organizer'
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
    /** Windows and Linux: shows the application menu at `anchor` (D-063). */
    showAppMenu(anchor: { readonly x: number; readonly y: number }): Promise<void>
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
    /**
     * Moves a tab within the strip (a drag). `groupId` is the group it joins there (null:
     * none); left out, main decides from its neighbours (D-064).
     */
    move(tabId: TabId, toIndex: number, groupId?: TabGroupId | null): Promise<void>
    /** Zooms the tab's page one step, or back to 100% (the zoom indicator). */
    zoom(tabId: TabId, direction: ZoomDirection): Promise<void>
    /** Shows the tab strip's native context menu for the tab (main runs its items). */
    showContextMenu(tabId: TabId): Promise<void>
    /** Mutes or unmutes the tab's audio (the speaker button, D-055). */
    setMuted(tabId: TabId, muted: boolean): Promise<void>
    /** Coalesced snapshots of this window's tabs. Returns an unsubscribe function. */
    onStateChanged(listener: (snapshot: TabsSnapshot) => void): () => void
    /** Where the strip draws its tabs and group chips (for drags from other windows). */
    setStripLayout(layout: TabStripLayout): Promise<void>
    /** A tab or group was dragged out of the strip: main follows the pointer (D-065). */
    dragDetach(subject: TabDragSubject): Promise<void>
    /** The pointer was released during a detached drag. */
    dragDrop(): Promise<TabDropOutcome>
    /** Esc or a lost pointer during a detached drag. */
    dragCancel(): Promise<void>
    /** Whether the pointer is over this window, not one in front of it (D-075). */
    dragIsOverOwnWindow(): Promise<boolean>
    /** Main shows (x, CSS px) or hides (null) where a drag would drop in this strip. */
    onDragMarker(listener: (x: number | null) => void): () => void
    /** Main ended this window's drag (it never ended, or failed). */
    onDragEnded(listener: () => void): () => void
    /**
     * During this window's detached drag: whether this window is the topmost one under the
     * pointer (D-086). Returns an unsubscribe function.
     */
    onDragOverOwnWindow(listener: (over: boolean) => void): () => void
  }
  /** Tab groups of this window (D-064); main owns them. */
  readonly tabGroups: {
    update(
      groupId: TabGroupId,
      changes: {
        readonly name?: string
        readonly color?: TabGroupColor
        readonly collapsed?: boolean
      },
    ): Promise<void>
    /** Moves a whole group (its chip dragged) to start at strip index `toIndex`. */
    move(groupId: TabGroupId, toIndex: number): Promise<void>
    /** The chip's native menu (rename, colour, ungroup, close, move to a new window). */
    showContextMenu(groupId: TabGroupId): Promise<void>
    /** The chip menu's "Rename" asks the UI to edit the group's name. */
    onEdit(listener: (groupId: TabGroupId) => void): () => void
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
    /** Cmd/Ctrl+F: focus the tab's find bar input. Returns an unsubscribe function. */
    onFocusFindBar(listener: (tabId: TabId) => void): () => void
    /** The focus-bookmarks-bar command (D-077). Returns an unsubscribe function. */
    onFocusBookmarksBar(listener: () => void): () => void
  }
  /**
   * The find bar. Main owns each tab's find state (`TabState.find`); opening it is the
   * Cmd/Ctrl+F command.
   */
  readonly find: {
    /** The input's text changed: search for it ('' clears the results). */
    setQuery(tabId: TabId, query: string): Promise<void>
    step(tabId: TabId, direction: FindDirection): Promise<void>
    /** Closes the bar; the page gets the focus back. */
    close(tabId: TabId): Promise<void>
  }
  /** The address bar's star, its bookmark editor and the bookmarks bar (D-054). */
  readonly bookmarks: {
    /** Bookmarks the tab's page, if it still shows `url` (what the UI displays). */
    bookmarkTab(
      tabId: TabId,
      url: string,
    ): Promise<{
      readonly bookmark: Bookmark
      readonly created: boolean
      readonly folderId: number
    }>
    rename(id: number, title: string): Promise<BookmarkNode>
    /** Edits a bookmark's title and URL (the bar's "Edit…"). */
    update(
      id: number,
      changes: { readonly title?: string; readonly url?: string },
    ): Promise<BookmarkNode>
    remove(id: number): Promise<void>
    /** Every folder, for the editor's folder picker. */
    getFolders(): Promise<BookmarkNode[]>
    /** Moves a bookmark into a folder; that folder becomes the default for new bookmarks. */
    move(id: number, parentId: number, index: number): Promise<BookmarkNode>
    getBar(): Promise<BookmarkBarState>
    /** Opens a bar bookmark by id; main reads its URL. */
    open(id: number, disposition: OpenDisposition): Promise<void>
    /** Shows a bar folder as a native menu below `anchor` (browser UI CSS px). */
    showFolderMenu(id: number, anchor: { readonly x: number; readonly y: number }): Promise<void>
    /** Shows the bar items from `fromIndex` on as a native menu (the "»" button). */
    showOverflow(
      fromIndex: number,
      anchor: { readonly x: number; readonly y: number },
    ): Promise<void>
    /** A bar item's right-click menu; below `anchor` when opened from the keyboard. */
    showContextMenu(id: number, anchor?: { readonly x: number; readonly y: number }): Promise<void>
    /**
     * A drop on the bar (D-075): a bar item moved, or a tab or a link bookmarked, into the bar
     * or a folder on it at `slot` (the gap, counted before the move). Main validates it all.
     */
    drop(source: BookmarkDropSource, parentId: number, slot: number): Promise<BookmarkNode>
    /**
     * A bar item started being dragged under the per-drag token `token` (D-084): a drop in
     * another window or on the bookmarks page names the token, and main moves the item.
     */
    dragStart(id: number, token: string): Promise<void>
    /** That drag ended; `settled`: dropped in this UI or cancelled (D-084). */
    dragEnd(token: string, settled: boolean): Promise<void>
    /** Returns an unsubscribe function. */
    onBarChanged(listener: (state: BookmarkBarState) => void): () => void
    /** The bar's "Edit…" asks the UI to show its editor. Returns an unsubscribe function. */
    onEditRequest(listener: (request: BookmarkEditRequest) => void): () => void
  }
  /** Site permission prompts (D-032). */
  readonly permissions: {
    /** Answers a tab's pending prompt; the answer is remembered for the site. */
    resolveRequest(tabId: TabId, requestId: number, allow: boolean): Promise<void>
  }
  /** HTTP and proxy sign-in prompts (D-046). */
  readonly auth: {
    /**
     * Answers a tab's pending sign-in prompt: the credentials go to the waiting request
     * (never stored by Dainamo); null cancels it.
     */
    resolveRequest(
      tabId: TabId,
      requestId: number,
      credentials: AuthCredentials | null,
    ): Promise<void>
  }
  /**
   * Model connections (P2-1), read-only: the enabled providers' models for the sidebar's
   * model picker, listed when the user asks (each call contacts the providers). No keys or
   * addresses.
   */
  readonly ai: {
    /**
     * Main reuses each provider's listing for a minute and shares concurrent calls;
     * `refresh` lists again now (a "refresh" the user clicked).
     */
    listAvailableModels(options?: { readonly refresh?: boolean }): Promise<AvailableModels>
    /**
     * The models may have changed (providers added, removed, enabled, re-pointed or re-keyed,
     * or the default changed). Do not re-list in response: listing contacts the providers,
     * so re-list only when the user opens the picker. Returns an unsubscribe function.
     */
    onModelsChanged(listener: () => void): () => void
    /**
     * LLM Hub (P2-5): the enabled hubs' config states, while the picker is open (main
     * reuses a read for a second). No paths, commands or output.
     */
    hubStatus(): Promise<HubStatusAll>
    /**
     * Asks an enabled hub to start, stop or restart a config. `confirmation`: the token of a
     * `needs-confirmation` answer the user then confirmed, or null (D-133).
     */
    hubControl(
      providerId: string,
      configId: string,
      action: HubAction,
      confirmation: string | null,
    ): Promise<HubControlResponse>
    /** Stops waiting for a started config (the hub keeps loading it). */
    hubCancelWait(providerId: string, configId: string): Promise<void>
    /** A config's state changed through Dainamo. Returns an unsubscribe function. */
    onHubChanged(listener: (change: HubChangedEvent) => void): () => void
  }
  /** The AI sidebar (D-033): state shared by every window, kept in settings. */
  readonly sidebar: {
    getState(): Promise<AiSidebarState>
    setOpen(open: boolean): Promise<void>
    /** Persists a width the user chose (within the schema's bounds). */
    setWidth(width: number): Promise<void>
    /** Opened, closed or resized anywhere. Returns an unsubscribe function. */
    onStateChanged(listener: (state: AiSidebarState) => void): () => void
  }
  /**
   * The AI sidebar's chat (P2-2): the window's conversation lives in main; the sidebar renders
   * its snapshots and appends deltas. Methods act on this window's conversation only.
   */
  readonly chat: {
    getState(): Promise<ChatSnapshot>
    /** Sends a message; `attachmentIds`: the attachments shown with it (P2-3, P3-2). */
    send(
      conversationId: string,
      text: string,
      attachmentIds?: readonly number[],
    ): Promise<{ outcome: ChatSendOutcome }>
    /**
     * Research (P3-3): answers `text` over the attached pages `attachmentIds` (two or more
     * pages, nothing else) with numbered citations.
     */
    research(
      conversationId: string,
      text: string,
      attachmentIds: readonly number[],
    ): Promise<{ outcome: ChatSendOutcome | 'too-soon' }>
    /**
     * A citation or source clicked (P3-3): main switches to its tab if it still shows the page,
     * otherwise says the tab moved on. Names the answer and the source number only.
     */
    openCitation(
      conversationId: string,
      messageId: number,
      source: number,
    ): Promise<CitationOpenResult>
    /** Opens the address the user attached for that source in a new tab (main's record). */
    openSource(
      conversationId: string,
      messageId: number,
      source: number,
    ): Promise<{ outcome: 'opened' | 'too-soon' }>
    /** "Ask about this page": main reads the window's active tab and attaches it (P2-3). */
    attachPage(conversationId: string): Promise<PageActionResult>
    /** The tab picker's list: this window's tabs (P3-2). Reads no page. */
    listTabs(conversationId: string): Promise<{ tabs: ChatTabChoice[] }>
    /**
     * "Add tabs" (P3-2): main reads and attaches these tabs of this window; unloaded ones are
     * loaded first only with `load` ("Load and attach").
     */
    attachTabs(
      conversationId: string,
      tabIds: readonly number[],
      load: boolean,
    ): Promise<{ results: TabAttachResult[] }>
    /** "My open tabs" (P3-2): attaches this window's tab titles and stripped addresses. */
    attachTabList(conversationId: string): Promise<{ outcome: 'attached' | 'empty' }>
    /** "Summarize this page": attaches the active tab's page and sends a fixed request. */
    summarizePage(conversationId: string): Promise<PageActionResult>
    removeAttachment(conversationId: string, attachmentId: number): Promise<void>
    /** Answers "Send this page's text to <provider>?" (P2-3, D-122). */
    confirmSend(
      conversationId: string,
      confirmationId: number,
      remember: boolean,
    ): Promise<{ outcome: ChatSendOutcome }>
    cancelSend(conversationId: string, confirmationId: number): Promise<void>
    stop(conversationId: string): Promise<void>
    /** `too-soon`: the answer is a research one, and research started under a second ago. */
    regenerate(conversationId: string): Promise<{ outcome: ChatSendOutcome | 'too-soon' }>
    newChat(): Promise<ChatSnapshot>
    listModels(): Promise<ChatModelListing>
    selectModel(conversationId: string, providerId: string, modelId: string): Promise<ChatSnapshot>
    /** Opens an answer's http(s) link in a new foreground tab (main checks the URL). */
    openLink(url: string): Promise<void>
    /** Opens Settings → AI. */
    openSettings(): Promise<void>
    copyText(text: string): Promise<void>
    onStateChanged(listener: (snapshot: ChatSnapshot) => void): () => void
    onDelta(listener: (delta: ChatDelta) => void): () => void
    /**
     * The sidebar shortcut, or Ask AI on the new-tab page, asks for the input. `draft`: a
     * new-tab question that could not be sent (D-125); `open`: open the sidebar in this
     * window only (D-128). Returns an unsubscribe function.
     */
    onFocusInput(
      listener: (request: { readonly draft?: string; readonly open?: true }) => void,
    ): () => void
    /** How a page action from the context menu ended (P2-3). */
    onNotice(listener: (result: PageActionResult) => void): () => void
    /**
     * Saved conversations (P3-1): a page of the list, newest first, optionally only those
     * matching `query`; `after` is the previous page's `next`. Refused in private windows.
     */
    listConversations(query?: string, after?: ConversationCursor): Promise<ConversationList>
    /** Opens a saved conversation here (moving it from another window, unless busy there). */
    openConversation(
      conversationId: string,
    ): Promise<{ outcome: ConversationOpenOutcome; snapshot: ChatSnapshot }>
    renameConversation(conversationId: string, title: string): Promise<void>
    /** Deletes a saved conversation with its page text. */
    deleteConversation(conversationId: string): Promise<void>
    /** The saved conversations changed (an open list reads again). */
    onConversationsChanged(listener: () => void): () => void
  }
  /**
   * AI tab organization (P3-4): the window's panel. A suggestion starts from the tab strip's
   * menu (main's own); these read and answer the panel. Each intent names the panel state it
   * answers; main ignores stale ones.
   */
  readonly tabOrganizer: {
    getState(): Promise<TabOrganizerState>
    /** "Send to <provider>" on the remote confirmation; `remember`: "Don't ask again". */
    start(id: number, remember: boolean): Promise<{ readonly outcome: TabOrganizerStartOutcome }>
    /** Closes the panel: stops a running suggestion, declines a confirmation. */
    cancel(id: number): Promise<void>
    /** Applies proposal `id` as edited: its groups by index, names, and a subset of tabs. */
    apply(
      id: number,
      groups: TabOrganizerEdits,
    ): Promise<{ readonly outcome: TabOrganizerApplyOutcome }>
    /** Main's panel state changed. Returns an unsubscribe function. */
    onStateChanged(listener: (state: TabOrganizerState) => void): () => void
  }
  /**
   * Screen sharing (D18): the window's picker and its sharing tabs. Each intent names the
   * request it answers; `choose` takes one of the rows main offered for it.
   */
  readonly screenShare: {
    getState(): Promise<ScreenShareState>
    /** Share row `sourceId`; `audio`: also the tab's sound (tabs only, when the page asked). */
    choose(
      requestId: number,
      sourceId: string,
      audio: boolean,
    ): Promise<{ readonly outcome: 'shared' | 'gone' }>
    /** Refuses the request: the page is told the user said no. */
    cancel(requestId: number): Promise<void>
    /** Ends the tab's shares by reloading its page. */
    stop(tabId: TabId): Promise<void>
    /** macOS: opens the Screen Recording settings. */
    openSystemSettings(requestId: number): Promise<void>
    /** Main's state changed. Returns an unsubscribe function. */
    onStateChanged(listener: (state: ScreenShareState) => void): () => void
  }
  readonly layout: {
    /** Reports where the web content area is, so the main process can position tab views. */
    setContentInsets(insets: ContentInsets): Promise<void>
  }
  /**
   * Address-bar suggestions (D2). Main keeps the latest result per window; rows are referred
   * to by request id and index.
   */
  readonly suggestions: {
    query(
      requestId: number,
      tabId: TabId,
      text: string,
      allowInline: boolean,
    ): Promise<SuggestionsResult>
    /** Opens row `index` in tab `tabId` (or switches to its tab). */
    open(requestId: number, tabId: TabId, index: number): Promise<SuggestionOpenOutcome>
    /** Deletes a history row's page from history. */
    remove(requestId: number, index: number): Promise<void>
    /** Shows the dropdown under `anchor` (the address bar's box) with row `selected` lit. */
    showOverlay(requestId: number, selected: number, anchor: SuggestionAnchor): Promise<void>
    hideOverlay(): Promise<void>
    /** A dropdown row was clicked. Returns an unsubscribe function. */
    onPointer(listener: (pointer: SuggestionPointer) => void): () => void
    /** Main closed the dropdown (focus left, resize, tab switch). Returns an unsubscribe. */
    onDismissed(listener: () => void): () => void
  }
  /**
   * The toolbar's ad and tracker blocking shield (D15). Tabs are named by id; the site of an
   * exception is the tab's own, read by main.
   */
  readonly adblock: {
    getTabState(tabId: TabId): Promise<AdblockTabState>
    /** "Allow ads on this site" (or block them again); the tab reloads. */
    setSiteAllowed(tabId: TabId, allowed: boolean): Promise<AdblockTabState>
    /** A tab's shield changed. Returns an unsubscribe function. */
    onTabStateChanged(listener: (state: AdblockTabState) => void): () => void
  }
  /**
   * The password manager (D17): the address bar's key, its chooser and the offer to save a
   * login. Tabs are named by id; main reads each tab's origin itself. No method returns a
   * password: filling and saving happen in main.
   */
  readonly passwords: {
    getTabState(tabId: TabId): Promise<LoginTabState>
    resolveOffer(tabId: TabId, offerId: number, action: 'save' | 'never' | 'dismiss'): Promise<void>
    /** The user names saved for the tab's page (exact origin). */
    accounts(tabId: TabId): Promise<LoginAccounts>
    /** Fills a saved login into the tab's page (the user picked it). */
    fill(tabId: TabId, loginId: number): Promise<{ outcome: 'filled' | 'no-field' | 'refused' }>
    /** The saved login for the tab's sign-in prompt `requestId` (D-046), if any. */
    authSaved(tabId: TabId, requestId: number): Promise<{ id: number; username: string } | null>
    /** Signs that prompt in with a saved login; main supplies the password. */
    authSignIn(tabId: TabId, requestId: number, loginId: number): Promise<void>
    /** A tab's state changed. Returns an unsubscribe function. */
    onTabStateChanged(listener: (state: LoginTabState) => void): () => void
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
