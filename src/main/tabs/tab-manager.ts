import {
  webContents as webContentsModule,
  WebContentsView,
  type BaseWindow,
  type BrowserWindowConstructorOptions,
  type HandlerDetails,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron'
import type { FindDirection } from '@shared/find'
import type { AuthCredentials } from '@shared/ipc/contract'
import { NEW_TAB_URL, parseInternalUrl, type InternalHost } from '@shared/internal-url'
import type {
  ContentInsets,
  OpenDisposition,
  TabId,
  TabsSnapshot,
  ZoomDirection,
} from '@shared/ipc/contract'
import { isExternalSchemeUrl } from '@shared/security/navigation-policy'
import { isNewTabTarget, isOpenableUrl } from '@shared/security/openable-url'
import { classifyInput } from '@shared/url/classify-input'
import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import type { ContentsRegistry } from '../app/contents-registry'
import { buildPaths } from '../app/paths'
import { BROWSING_PARTITION } from '../app/sessions'
import { urlForLog, type Logger } from '../logging'
import { secureWebPreferences } from '../security/web-preferences'
import type { VisitRecorder } from '../services/history'
import type { FaviconLoader } from './favicon-loader'
import { computeViewBounds } from './layout'
import { createPopupLimiter, WINDOW_POPUP_LIMITS } from './popup-limiter'
import { PrintGuard } from './print-guard'
import { NavigationRefused } from './errors'
import type { SavedTab, SavedWindow } from '../storage/session-repository'
import { currentEntry, type HistoryRemoval } from './session-entries'
import { Tab, type ExternalApps, type TabHooks } from './tab'
import { insertAt, insertionIndexForChild, moveTo, pinnedFirst, successorOf } from './tab-order'
import { UnloadedTab } from './unloaded-tab'

/** The window a TabManager lays its views out in. */
export type TabHostWindow = Pick<
  BaseWindow,
  'contentView' | 'getContentSize' | 'isDestroyed' | 'isFocused' | 'setTitle' | 'on' | 'off'
>

export interface TabManagerOptions {
  readonly window: TabHostWindow
  readonly registry: ContentsRegistry
  readonly favicons: FaviconLoader
  readonly log: Logger
  /** Receives coalesced snapshots for the browser UI. */
  readonly publish: (snapshot: TabsSnapshot) => void
  /** Called when the last tab closes (the window should close). */
  readonly onEmpty: () => void
  /** Window title suffix. */
  readonly appName: string
  readonly externalApps: ExternalApps
  /** The search template for address-bar searches. */
  readonly searchTemplate: () => string
  /** Moves keyboard focus to the browser UI's address bar. */
  readonly focusAddressBar: () => void
  /** Moves keyboard focus to the browser UI (a sign-in prompt appeared on the active tab). */
  readonly focusBrowserUi?: () => void
  /** Receives every tab's visits (popups included). */
  readonly history?: VisitRecorder
  /** Whether a committed URL is bookmarked; call `republish()` when the answer changes. */
  readonly isBookmarked?: (url: string) => boolean
  /** A tab was closed by the user or its page (not by the window closing): reopen keeps it. */
  readonly onTabClosed?: (closed: ClosedTab) => void
  /**
   * Called with every tab's webContents when the tab gets one (new tabs, adopted popups,
   * restored tabs on activation): the keyboard shortcut dispatcher and the context menu
   * attach here. The function it returns, if any, runs when the tab closes.
   */
  readonly onTabContents?: (contents: WebContents) => (() => void) | undefined
  /** A tab's view was attached to the window (on top): views meant to float re-raise here. */
  readonly onViewAttached?: () => void
  /** The session partition of the window's tabs (default: the regular browsing session). */
  readonly partition?: string
  /** A private window's tabs (D-049); the caller leaves out `history` for them. */
  readonly isPrivate?: boolean
  /**
   * Hands a URL this window does not open itself to another window, e.g. a private window's
   * settings page (D-050). True if it did; the URL is then not opened here.
   */
  readonly openElsewhere?: (url: string) => boolean
  readonly coalesceMs?: number
}

/**
 * A tab taken out of its window to be adopted by another one (D-048). It stays pinned
 * (D-055) and muted: a loaded tab's webContents keeps its mute state itself.
 */
export type MovedTab =
  | { readonly kind: 'loaded'; readonly tab: Tab; readonly pinned: boolean }
  /** A restored tab that never loaded: only its saved state (pinned flag included) moves. */
  | { readonly kind: 'unloaded'; readonly saved: SavedTab; readonly muted: boolean }

/** A closed tab, as "reopen closed tab" brings it back. */
export interface ClosedTab extends SavedTab {
  /** Its position in the strip when it closed (`index` is its current history entry). */
  readonly position: number
}

/** A tab with a page (Tab), or a restored tab not activated yet (UnloadedTab). */
type AnyTab = Tab | UnloadedTab

export interface CreateTabOptions {
  readonly url?: string
  readonly active?: boolean
  /** Where in the strip; clamped to the unpinned tabs (pinned tabs come first, D-055). */
  readonly index?: number
  /** The tab this one was opened from (placement and return-on-close). */
  readonly openerId?: TabId
}

/** Key of the whole-window popup budget in `windowPopups`. */
const WINDOW_BUDGET = 0

/** Process-wide, so ids stay unique across windows (tabs will later move between them). */
let nextTabId = 1

/** Every open tab by webContents id, for app-wide hooks such as the navigation guard. */
const tabsByContents = new Map<number, Tab>()
/** The manager owning each open tab, by the tab's webContents id. */
const managersByContents = new Map<number, TabManager>()

export function tabForContents(contentsId: number): Tab | undefined {
  return tabsByContents.get(contentsId)
}

export function tabManagerForContents(contentsId: number): TabManager | undefined {
  return managersByContents.get(contentsId)
}

/** A tab's committed page, as the bookmark star sees it. */
export interface TabPage {
  readonly url: string
  readonly title: string
  /** The last load failed (the error panel shows). */
  readonly failed: boolean
}

/**
 * Owns the tabs of one window (docs/architecture.md, "Tabs"): one WebContentsView per tab,
 * only the active one attached, laid out from the insets the browser UI reports.
 */
export class TabManager {
  private readonly tabs = new Map<TabId, AnyTab>()
  private order: readonly TabId[] = []
  /** Pinned tabs (D-055): always first in `order`, which only `setOrder` changes. */
  private readonly pinned = new Set<TabId>()
  private activeId: TabId | null = null
  /** Tab that opened each tab, for placement. */
  private readonly openers = new Map<TabId, TabId>()
  /**
   * The tab whose popup budget each popup-created tab spends: the root of its popup chain,
   * so a page cannot multiply its budget by opening popups that open popups.
   */
  private readonly popupBudgetOf = new Map<TabId, TabId>()
  /** What `onTabContents` attached to each loaded tab's webContents, to detach on close. */
  private readonly contentsDetachers = new Map<TabId, () => void>()
  private readonly popups = createPopupLimiter()
  private readonly windowPopups = createPopupLimiter(WINDOW_POPUP_LIMITS)
  /** One browser-started print dialog per window (D-045). */
  private readonly printGuard = new PrintGuard()
  /** Tab to return to if the active tab closes before anything else is activated. */
  private returnTo: TabId | undefined
  private insets: ContentInsets = { top: TITLE_BAR_HEIGHT, right: 0, bottom: 0, left: 0 }
  private attachedId: TabId | null = null
  private publishTimer: NodeJS.Timeout | undefined
  private disposed = false
  private readonly coalesceMs: number

  private readonly onResize = () => {
    this.layout()
  }

  constructor(private readonly options: TabManagerOptions) {
    this.coalesceMs = options.coalesceMs ?? 16
    options.window.on('resize', this.onResize)
    options.window.on('enter-full-screen', this.onResize)
    options.window.on('leave-full-screen', this.onResize)
  }

  get activeTabId(): TabId | null {
    return this.activeId
  }

  /** Whether this is a private window's manager (D-049). */
  get isPrivate(): boolean {
    return this.options.isPrivate === true
  }

  get size(): number {
    return this.tabs.size
  }

  snapshot(): TabsSnapshot {
    return {
      tabs: this.order.flatMap((id) => {
        const tab = this.tabs.get(id)
        return tab === undefined ? [] : [{ ...tab.snapshot(), isPinned: this.pinned.has(id) }]
      }),
      activeTabId: this.activeId,
    }
  }

  has(id: TabId): boolean {
    return this.tabs.has(id)
  }

  /**
   * Opens a tab. Throws for URLs the browser must not load (see isOpenableUrl). Null if the
   * URL opened in another window instead (`openElsewhere`).
   */
  create({
    url = NEW_TAB_URL,
    active = true,
    index,
    openerId,
  }: CreateTabOptions = {}): TabId | null {
    if (!isOpenableUrl(url)) throw new Error(`refusing to open ${urlForLog(url)}`)
    if (this.openedElsewhere(url)) return null
    const tab = this.adopt(this.newTabView(), {
      index: index ?? this.order.length,
      active,
      openerId,
      url,
    })
    tab.load(url)
    return tab.id
  }

  /**
   * Opens a saved window's tabs (session restore). Only the active tab loads now; the others
   * stay UnloadedTabs, with no webContents, until they are activated. Opens a new tab if
   * nothing could be restored.
   */
  restoreSession(saved: SavedWindow): void {
    const ids = saved.tabs.map((savedTab) => {
      const id = nextTabId++
      const unloaded = new UnloadedTab({
        id,
        saved: savedTab,
        title: savedTab.title,
        ...(this.options.isBookmarked !== undefined && { isBookmarked: this.options.isBookmarked }),
        onChange: (changed) => {
          this.onTabChanged(changed)
        },
      })
      this.tabs.set(id, unloaded)
      if (savedTab.pinned === true) this.pinned.add(id)
      this.setOrder(insertAt(this.order, id, this.order.length))
      this.options.favicons
        .storedIcon(unloaded.url)
        .then((icon) => {
          unloaded.setFavicon(icon)
        })
        .catch((error: unknown) => {
          this.options.log.warn('could not read a restored tab icon', { tabId: id, error })
        })
      return id
    })
    const active = ids[saved.activeIndex] ?? ids[0]
    if (active === undefined) {
      this.create()
      return
    }
    this.setActive(active)
    this.schedulePublish()
  }

  /** Reopens a closed tab at its old position (clamped), with its back/forward list. */
  reopen(closed: ClosedTab): TabId {
    const tab = this.adopt(this.newTabView(), {
      index: Math.min(closed.position, this.order.length),
      active: true,
      openerId: undefined,
      url: currentEntry(closed).url,
      title: closed.title,
      pinned: closed.pinned === true,
    })
    tab.restore(closed)
    return tab.id
  }

  /** This window's tabs as a session keeps them, or null if none has anything to keep. */
  sessionWindow(): SavedWindow | null {
    const tabs: SavedTab[] = []
    let activeIndex = 0
    for (const id of this.order) {
      const tab = this.tabs.get(id)
      const session = tab?.sessionTab() ?? null
      if (tab === undefined || session === null) continue
      if (id === this.activeId) activeIndex = tabs.length
      tabs.push({ ...session, title: tab.title, ...(this.pinned.has(id) && { pinned: true }) })
    }
    return tabs.length === 0 ? null : { tabs, activeIndex }
  }

  activate(id: TabId): void {
    if (!this.tabs.has(id) || this.activeId === id) return
    this.returnTo = undefined
    this.setActive(id)
  }

  close(id: TabId): void {
    const tab = this.tabs.get(id)
    if (tab === undefined) return

    if (this.activeId === id) {
      const next = successorOf(this.order, id, this.returnTo)
      this.returnTo = undefined
      if (next !== null) this.setActive(next)
      else this.activeId = null
    }
    if (this.attachedId === id) this.detach()

    const position = this.order.indexOf(id)
    this.rememberClosed(tab, position)
    this.setOrder(this.order.filter((other) => other !== id))
    this.pinned.delete(id)
    this.tabs.delete(id)
    if (tab instanceof Tab) {
      tabsByContents.delete(tab.contentsId)
      managersByContents.delete(tab.contentsId)
    }
    this.openers.delete(id)
    for (const [child, opener] of this.openers) if (opener === id) this.openers.delete(child)
    this.popupBudgetOf.delete(id)
    if (![...this.popupBudgetOf.values()].includes(id)) this.popups.forget(id)
    this.printGuard.end(id)
    this.detachContents(id)
    tab.dispose()
    this.schedulePublish()

    if (this.tabs.size === 0 && !this.disposed) this.options.onEmpty()
  }

  reload(id: TabId, bypassCache = false): void {
    this.loadedTab(id)?.reload(bypassCache)
  }

  goBack(id: TabId): void {
    this.loadedTab(id)?.goBack()
  }

  goForward(id: TabId): void {
    this.loadedTab(id)?.goForward()
  }

  stop(id: TabId): void {
    this.loadedTab(id)?.stop()
  }

  resolveExternalRequest(id: TabId, requestId: number, allow: boolean): void {
    this.loadedTab(id)?.resolveExternal(requestId, allow)
  }

  resolvePermissionRequest(id: TabId, requestId: number, allow: boolean): void {
    this.loadedTab(id)?.resolvePermission(requestId, allow)
  }

  /** Answers the tab's sign-in prompt: credentials, or null to cancel (D-046). */
  resolveAuthRequest(id: TabId, requestId: number, credentials: AuthCredentials | null): void {
    this.loadedTab(id)?.resolveAuth(requestId, credentials)
  }

  /**
   * Opens the system print dialog for the tab's page (D-045). False if the tab has nothing
   * to print or the window already has a print dialog open.
   */
  print(id: TabId): boolean {
    const tab = this.loadedTab(id)
    if (tab === undefined) return false
    if (!this.printGuard.begin(id)) {
      this.options.log.info('ignored print: a print dialog is already open in this window', {
        tabId: id,
      })
      return false
    }
    const started = tab.print(() => {
      this.printGuard.end(id)
    })
    if (!started) this.printGuard.end(id)
    return started
  }

  /** Prints the tab with webContents `contentsId` (the page's context menu). */
  printContents(contentsId: number): boolean {
    const tab = this.tabWithContents(contentsId)
    return tab === undefined ? false : this.print(tab.id)
  }

  zoom(id: TabId, direction: ZoomDirection): void {
    this.loadedTab(id)?.zoom(direction)
  }

  /** Opens the tab's find bar. False if the tab cannot be searched (none, error, crash). */
  openFind(id: TabId): boolean {
    return this.loadedTab(id)?.openFind() ?? false
  }

  setFindQuery(id: TabId, query: string): void {
    this.loadedTab(id)?.setFindQuery(query)
  }

  /** Next or previous match, opening the bar if it is closed. False if it cannot. */
  stepFind(id: TabId, direction: FindDirection): boolean {
    return this.loadedTab(id)?.stepFind(direction) ?? false
  }

  /** Whether the tab's find bar is open with a query (find next can run without the UI). */
  hasFindQuery(id: TabId): boolean {
    return this.loadedTab(id)?.hasFindQuery ?? false
  }

  /** Closes the tab's find bar; the active tab's page gets the keyboard focus back. */
  closeFind(id: TabId): void {
    const tab = this.loadedTab(id)
    if (tab === undefined) return
    tab.closeFind()
    if (id === this.activeId) tab.focus()
  }

  /** The tab's position in the strip, or -1. */
  indexOf(id: TabId): number {
    return this.order.indexOf(id)
  }

  /** The tabs in strip order. */
  get tabIds(): readonly TabId[] {
    return this.order
  }

  /**
   * Opens a copy of the tab next to it, with its back/forward list (the tab menu's
   * Duplicate). False if the tab has nothing to copy.
   */
  duplicate(id: TabId): boolean {
    const tab = this.tabs.get(id)
    const session = tab?.sessionTab() ?? null
    if (tab === undefined || session === null) return false
    const copy = this.adopt(this.newTabView(), {
      index: this.order.indexOf(id) + 1,
      active: true,
      openerId: id,
      url: currentEntry(session).url,
      title: tab.title,
      pinned: this.pinned.has(id),
    })
    copy.restore(session)
    return true
  }

  /** The tabs "Close other tabs" closes for `id`: every unpinned tab but it (D-055). */
  othersOf(id: TabId): TabId[] {
    return this.order.filter((other) => other !== id && !this.pinned.has(other))
  }

  /** The tabs "Close tabs to the right" closes for `id`: unpinned ones after it (D-055). */
  rightOf(id: TabId): TabId[] {
    const index = this.order.indexOf(id)
    if (index === -1) return []
    return this.order.slice(index + 1).filter((other) => !this.pinned.has(other))
  }

  /** Closes every unpinned tab but `id` (the tab menu); pinned tabs stay, as in Chrome. */
  closeOthers(id: TabId): void {
    if (!this.tabs.has(id)) return
    const closing = this.othersOf(id)
    if (this.activeId !== null && closing.includes(this.activeId)) this.activate(id)
    for (const other of closing) this.close(other)
  }

  /** Closes the unpinned tabs after `id` in the strip (the tab menu). */
  closeToRight(id: TabId): void {
    const closing = this.rightOf(id)
    if (this.activeId !== null && closing.includes(this.activeId)) this.activate(id)
    for (const other of closing) this.close(other)
  }

  isPinned(id: TabId): boolean {
    return this.pinned.has(id)
  }

  /**
   * Pins or unpins a tab (the tab menu). A pinned tab moves to the end of the pinned tabs,
   * an unpinned one to the start of the others, as in Chrome.
   */
  setPinned(id: TabId, pinned: boolean): void {
    if (!this.tabs.has(id) || this.pinned.has(id) === pinned) return
    const pinnedBefore = this.pinned.size
    if (pinned) this.pinned.add(id)
    else this.pinned.delete(id)
    this.setOrder(moveTo(this.order, id, pinned ? pinnedBefore : this.pinned.size))
    this.schedulePublish()
  }

  isMuted(id: TabId): boolean {
    return this.tabs.get(id)?.snapshot().isMuted ?? false
  }

  /** Mutes or unmutes a tab's audio (its speaker button, the tab menu). */
  setMuted(id: TabId, muted: boolean): void {
    // A restored tab that has not loaded yet keeps the choice and applies it when it loads.
    this.tabs.get(id)?.setMuted(muted)
  }

  isLoading(id: TabId): boolean {
    return this.tabs.get(id)?.snapshot().isLoading ?? false
  }

  /** Activates the tab `delta` places from the active one, wrapping around (Ctrl+Tab). */
  activateRelative(delta: number): void {
    if (this.activeId === null || this.order.length < 2) return
    const index = this.order.indexOf(this.activeId)
    const length = this.order.length
    const target = this.order[(((index + delta) % length) + length) % length]
    if (target !== undefined) this.activate(target)
  }

  /** Activates the tab at strip position `index` (Cmd/Ctrl+1–8); nothing if there is none. */
  activateAt(index: number): void {
    const target = this.order[index]
    if (target !== undefined) this.activate(target)
  }

  /** Activates the last tab in the strip (Cmd/Ctrl+9). */
  activateLast(): void {
    const target = this.order.at(-1)
    if (target !== undefined) this.activate(target)
  }

  /** The committed page of a tab, or undefined if the tab does not exist. */
  /** Pages were deleted from browsing history: every tab's back/forward list drops them. */
  forgetHistory(removed: HistoryRemoval): void {
    for (const tab of this.tabs.values()) tab.forgetHistory(removed)
    this.schedulePublish()
  }

  pageOf(id: TabId): TabPage | undefined {
    const state = this.tabs.get(id)?.snapshot()
    if (state === undefined) return undefined
    return { url: state.url, title: state.title, failed: state.error !== null }
  }

  /**
   * Opens a link an internal page asked for, from the tab with webContents `contentsId`: in
   * that tab, or a new tab next to it. Callers validate the URL. False if no tab matches.
   */
  openFromTab(contentsId: number, url: string, disposition: OpenDisposition): boolean {
    const tab = this.tabWithContents(contentsId)
    if (tab === undefined) return false
    if (this.openedElsewhere(url)) return true
    if (disposition === 'current') tab.load(url)
    else this.openChild(tab.id, url, disposition === 'new-tab')
    return true
  }

  /**
   * Navigates the tab with webContents `contentsId` to address-bar-style input (the new-tab
   * page's Web input). False if no tab matches; throws NavigationRefused like `navigate`.
   */
  navigateFromTab(contentsId: number, input: string): boolean {
    const tab = this.tabWithContents(contentsId)
    if (tab === undefined) return false
    this.navigate(tab.id, input)
    return true
  }

  /**
   * Shows a tab with internal page `host`, e.g. Cmd/Ctrl+, returning to an open settings
   * page: the active tab if it shows it, else the first such tab in strip order. False if
   * no tab shows it.
   */
  activateInternalPage(host: InternalHost): boolean {
    const shows = (id: TabId) => this.tabs.get(id)?.internalHost === host
    if (this.activeId !== null && shows(this.activeId)) {
      this.tabs.get(this.activeId)?.focus()
      return true
    }
    const id = this.order.find(shows)
    if (id === undefined) return false
    this.activate(id)
    return true
  }

  /** Publishes a fresh snapshot (e.g. bookmarks changed, so stars may have). */
  republish(): void {
    this.schedulePublish()
  }

  /**
   * Navigates to address-bar input. Typed external links (mailto:, tel:, …) open directly:
   * the user asked for them. Throws NavigationRefused for URLs a tab must not load.
   */
  navigate(id: TabId, input: string): void {
    const tab = this.loadedTab(id)
    if (tab === undefined) return
    const target = classifyInput(input, this.options.searchTemplate())
    if (target === null) return
    if (target.kind === 'url' && isExternalSchemeUrl(target.url)) {
      this.options.externalApps.open(target.url).catch((error: unknown) => {
        this.options.log.warn('failed to open external app', { tabId: id, error })
      })
      return
    }
    if (!isOpenableUrl(target.url)) throw new NavigationRefused('this address cannot be opened')
    if (this.openedElsewhere(target.url)) return
    tab.load(target.url, true)
    if (id === this.activeId) tab.focus()
  }

  /**
   * Opens `url` in the tab as if typed: an address-bar suggestion the user picked. Throws
   * NavigationRefused for URLs a tab must not load. False if the tab is not in this window.
   */
  openTyped(id: TabId, url: string): boolean {
    if (!this.tabs.has(id)) return false
    const tab = this.loadedTab(id)
    if (tab === undefined) return false
    if (!isOpenableUrl(url)) throw new NavigationRefused('this address cannot be opened')
    if (this.openedElsewhere(url)) return true
    tab.load(url, true)
    if (id === this.activeId) tab.focus()
    return true
  }

  /**
   * Opens a bookmark (the bookmarks bar and its menus) in the active tab, or a new tab at
   * the end of the strip. Web pages only: throws NavigationRefused for anything else.
   */
  openBookmark(url: string, disposition: OpenDisposition): void {
    if (!/^https?:\/\//i.test(url) || !isOpenableUrl(url)) {
      throw new NavigationRefused('only web pages open from bookmarks')
    }
    const active = this.activeId === null ? undefined : this.loadedTab(this.activeId)
    if (disposition === 'current' && active !== undefined) {
      active.load(url)
      active.focus()
      return
    }
    this.create({ url, active: disposition !== 'background-tab' })
  }

  move(id: TabId, toIndex: number): void {
    this.setOrder(moveTo(this.order, id, toIndex))
    // Publish even for a no-op so the UI drops its optimistic drag preview.
    this.schedulePublish()
  }

  setInsets(insets: ContentInsets): void {
    this.insets = insets
    this.layout()
  }

  /**
   * Takes tab `id` out of this window without closing it, for another window to adopt
   * (D-048): its page keeps running. Undefined if there is no such tab or it is the window's
   * only one (moving it would just close the window).
   */
  release(id: TabId): MovedTab | undefined {
    const tab = this.tabs.get(id)
    if (tab === undefined || this.tabs.size < 2) return undefined
    if (this.activeId === id) {
      const next = successorOf(this.order, id, this.returnTo)
      this.returnTo = undefined
      if (next !== null) this.setActive(next)
    }
    if (this.attachedId === id) this.detach()
    const pinned = this.pinned.delete(id)
    this.order = this.order.filter((other) => other !== id)
    this.tabs.delete(id)
    this.openers.delete(id)
    for (const [child, opener] of this.openers) if (opener === id) this.openers.delete(child)
    this.popupBudgetOf.delete(id)
    if (![...this.popupBudgetOf.values()].includes(id)) this.popups.forget(id)
    this.printGuard.end(id)
    this.detachContents(id)
    this.schedulePublish()
    if (tab instanceof UnloadedTab) {
      tab.dispose()
      return {
        kind: 'unloaded',
        saved: { ...tab.saved, title: tab.title, ...(pinned && { pinned: true }) },
        muted: tab.muted,
      }
    }
    tabsByContents.delete(tab.contentsId)
    managersByContents.delete(tab.contentsId)
    return { kind: 'loaded', tab, pinned }
  }

  /**
   * Adopts a tab another window released, as this window's last and active tab. A loaded
   * tab keeps its page, back/forward list and state; a restored one loads here.
   */
  adoptMoved(moved: MovedTab): void {
    if (moved.kind === 'unloaded') {
      const before = new Set(this.tabs.keys())
      this.restoreSession({ tabs: [moved.saved], activeIndex: 0 })
      if (moved.muted) {
        for (const id of this.tabs.keys()) if (!before.has(id)) this.setMuted(id, true)
      }
      return
    }
    const { tab } = moved
    tab.setHooks(this.hooksFor(tab.id))
    this.register(tab)
    if (moved.pinned) this.pinned.add(tab.id)
    // Last among its group: a pinned tab joins the end of the pinned run (D-055).
    this.setOrder(insertAt(this.order, tab.id, this.order.length))
    this.setActive(tab.id)
    this.schedulePublish()
  }

  /** Closes every tab without triggering onEmpty. Call when the window closes. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.publishTimer)
    this.options.window.off('resize', this.onResize)
    this.options.window.off('enter-full-screen', this.onResize)
    this.options.window.off('leave-full-screen', this.onResize)
    if (!this.options.window.isDestroyed()) this.detach()
    for (const tab of this.tabs.values()) {
      if (tab instanceof Tab) {
        tabsByContents.delete(tab.contentsId)
        managersByContents.delete(tab.contentsId)
      }
      this.detachContents(tab.id)
      tab.dispose()
    }
    this.tabs.clear()
    this.openers.clear()
    this.pinned.clear()
    this.order = []
    this.activeId = null
  }

  private adopt(
    view: WebContentsView,
    {
      index,
      active,
      openerId,
      url,
      title,
      isPopup = false,
      pinned = false,
    }: {
      index: number
      active: boolean
      openerId: TabId | undefined
      url?: string
      title?: string
      isPopup?: boolean
      pinned?: boolean
    },
  ): Tab {
    const id = nextTabId++
    const tab = this.makeTab(id, view, { url, title, isPopup })
    if (pinned) this.pinned.add(id)
    this.setOrder(insertAt(this.order, id, index))
    const knownOpener = openerId !== undefined && this.tabs.has(openerId) ? openerId : undefined
    if (knownOpener !== undefined) this.openers.set(id, knownOpener)
    if (active || this.activeId === null) {
      this.returnTo = knownOpener
      this.setActive(id)
    }
    this.schedulePublish()
    return tab
  }

  /** Builds the Tab for `view` under `id` and registers it (not placed in the strip). */
  private makeTab(
    id: TabId,
    view: WebContentsView,
    {
      url,
      title,
      favicon,
      isPopup,
    }: {
      url?: string | undefined
      title?: string | undefined
      favicon?: string | null
      isPopup: boolean
    },
  ): Tab {
    this.options.registry.register(view.webContents, 'tab')
    const tab = new Tab({
      id,
      view,
      favicons: this.options.favicons,
      externalApps: this.options.externalApps,
      ...(url !== undefined && { initialUrl: url }),
      ...(title !== undefined && { initialTitle: title }),
      ...(favicon !== undefined && { initialFavicon: favicon }),
      isPopup,
      log: this.options.log,
      ...(this.options.history !== undefined && { history: this.options.history }),
      ...(this.options.isBookmarked !== undefined && { isBookmarked: this.options.isBookmarked }),
      hooks: this.hooksFor(id),
    })
    this.register(tab)
    return tab
  }

  /** This window's callbacks for tab `id`. */
  private hooksFor(id: TabId): TabHooks {
    return {
      onChange: (changed) => {
        this.onTabChanged(changed)
      },
      onWindowOpen: (opener, details) => this.onWindowOpen(opener, details),
      onAuthPrompt: (prompted, takeFocus) => {
        // Only from the page (it had the focus): the prompt takes the typing it would get.
        // Never from the address bar or another browser UI field (D-046).
        if (takeFocus && prompted.id === id && id === this.activeId) this.options.focusBrowserUi?.()
      },
    }
  }

  /** Makes `tab` one of this window's tabs (not placed in the strip). */
  private register(tab: Tab): void {
    const id = tab.id
    const detach = this.options.onTabContents?.(tab.contents)
    // The tab can be destroyed from outside (e.g. window.close() in the page).
    const onDestroyed = () => {
      if (this.tabs.get(id) === tab && !this.disposed) this.close(id)
    }
    tab.contents.once('destroyed', onDestroyed)
    // Removed when the tab leaves this window (closed, or moved to another one), so a moved
    // tab's page holds no reference to the window it left.
    this.contentsDetachers.set(id, () => {
      tab.contents.off('destroyed', onDestroyed)
      detach?.()
    })
    this.tabs.set(id, tab)
    tabsByContents.set(tab.contentsId, tab)
    managersByContents.set(tab.contentsId, this)
  }

  /** Whether `url` is not for this window and another one opened it (`openElsewhere`). */
  private openedElsewhere(url: string): boolean {
    return this.options.openElsewhere?.(url) === true
  }

  /** A view for a new tab: secure preferences, the internal preload, the window's session. */
  private newTabView(): WebContentsView {
    return new WebContentsView({
      webPreferences: secureWebPreferences({
        preload: buildPaths.preload.internal,
        partition: this.options.partition ?? BROWSING_PARTITION,
      }),
    })
  }

  /** Detaches what `onTabContents` attached to tab `id`'s webContents. */
  private detachContents(id: TabId): void {
    const detach = this.contentsDetachers.get(id)
    this.contentsDetachers.delete(id)
    detach?.()
  }

  /** The tab with a page, if `id` is one (not a restored tab that has not loaded yet). */
  private loadedTab(id: TabId): Tab | undefined {
    const tab = this.tabs.get(id)
    return tab instanceof Tab ? tab : undefined
  }

  private tabWithContents(contentsId: number): Tab | undefined {
    for (const tab of this.tabs.values()) {
      if (tab instanceof Tab && tab.contentsId === contentsId) return tab
    }
    return undefined
  }

  /**
   * Gives a restored tab its webContents and loads its saved back/forward list (its first
   * activation). Its id, position and openers are unchanged.
   */
  private load(unloaded: UnloadedTab): Tab {
    const tab = this.makeTab(unloaded.id, this.newTabView(), {
      url: unloaded.url,
      title: unloaded.title,
      favicon: unloaded.favicon,
      isPopup: false,
    })
    unloaded.dispose()
    if (unloaded.muted) tab.setMuted(true)
    tab.restore(unloaded.saved)
    return tab
  }

  private rememberClosed(tab: AnyTab, position: number): void {
    if (this.options.onTabClosed === undefined || this.disposed) return
    const session = tab.sessionTab()
    if (session === null) return
    this.options.onTabClosed({
      ...session,
      title: tab.title,
      position,
      ...(this.pinned.has(tab.id) && { pinned: true }),
    })
  }

  /** The only way `order` changes: pinned tabs stay first whatever asked (D-055). */
  private setOrder(next: readonly TabId[]): void {
    this.order = pinnedFirst(next, (id) => this.pinned.has(id))
  }

  private setActive(id: TabId): void {
    const target = this.tabs.get(id)
    if (target instanceof UnloadedTab) this.load(target)
    this.activeId = id
    this.layout()
    const tab = this.tabs.get(id)
    // Zoom is per origin: another tab may have changed this one's while it was hidden.
    if (tab instanceof Tab) tab.refreshZoom()
    if (tab?.wantsAddressBarFocus === true) this.options.focusAddressBar()
    else tab?.focus()
    this.updateWindowTitle()
    this.schedulePublish()
  }

  /** Attaches the active tab's view (unless it crashed) and sizes it to the content area. */
  private layout(): void {
    if (this.disposed || this.options.window.isDestroyed()) return
    const active = this.activeId === null ? undefined : this.loadedTab(this.activeId)
    const wanted = active === undefined || active.hidesView ? null : active

    if (this.attachedId !== (wanted?.id ?? null)) {
      this.detach()
      if (wanted !== null) {
        this.options.window.contentView.addChildView(wanted.view)
        this.options.onViewAttached?.()
        this.attachedId = wanted.id
      }
    }
    if (wanted !== null) {
      const [width = 0, height = 0] = this.options.window.getContentSize()
      wanted.view.setBounds(computeViewBounds({ width, height }, this.insets))
    }
  }

  private detach(): void {
    if (this.attachedId === null) return
    const attached = this.loadedTab(this.attachedId)
    if (attached !== undefined) this.options.window.contentView.removeChildView(attached.view)
    this.attachedId = null
  }

  private onTabChanged(tab: AnyTab): void {
    if (tab.id === this.activeId) {
      this.layout() // crash state may have changed
      this.updateWindowTitle()
    }
    this.schedulePublish()
  }

  private onWindowOpen(opener: Tab, details: HandlerDetails): WindowOpenHandlerResponse {
    const { url, disposition } = details
    const active = disposition !== 'background-tab'
    // External schemes are never opened from window.open / target=_blank: the handler does
    // not say which frame asked, so a cross-origin iframe could borrow the top page's origin
    // in the prompt, and subframes may not launch external apps (navigation policy).
    if (!isNewTabTarget(url)) {
      this.options.log.info('blocked popup target', { tabId: opener.id, url: urlForLog(url) })
      return { action: 'deny' }
    }

    // Internal pages are trusted and only open links the user clicked. They open plain new
    // tabs: a website must never hold a window.opener reference to a privileged page.
    if (parseInternalUrl(opener.contents.getURL()) !== null) {
      if (url !== 'about:blank') this.openChild(opener.id, url, active)
      return { action: 'deny' }
    }

    // Electron has no popup blocker and reports no user gesture, so web pages get a budget
    // per popup chain and per window.
    const now = Date.now()
    const budget = this.popupBudgetOf.get(opener.id) ?? opener.id
    if (!this.popups.tryAcquire(budget, now) || !this.windowPopups.tryAcquire(WINDOW_BUDGET, now)) {
      this.options.log.info('blocked popup (rate limit)', { tabId: opener.id })
      return { action: 'deny' }
    }

    // Web pages keep their opener relationship (OAuth and payment popups rely on it): the
    // popup's webContents is created by Chromium in the opener's session and adopted into a
    // tab view. Electron applies the override's Blink-level preferences when it creates the
    // guest, but Electron-level ones (preload, safeDialogs) only take effect when passed to
    // the adopting view, so both get the secure defaults (D-014). The features string the
    // page passed to window.open is never used.
    const webPreferences = secureWebPreferences({ preload: buildPaths.preload.internal })
    return {
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences },
      createWindow: (popupOptions) => {
        const guest = guestContentsOf(popupOptions)
        try {
          if (guest === undefined) {
            // Browser-side opens (e.g. modifier-clicks) come without a Chromium guest.
            const childId = this.openChild(opener.id, url, active)
            const tab = childId === null ? undefined : this.loadedTab(childId)
            if (tab === undefined) throw new Error('popup tab vanished')
            this.popupBudgetOf.set(tab.id, budget)
            return tab.contents
          }
          const tab = this.adopt(new WebContentsView({ webContents: guest, webPreferences }), {
            index: this.childIndex(opener.id),
            active,
            openerId: opener.id,
            isPopup: true,
          })
          this.popupBudgetOf.set(tab.id, budget)
          return tab.contents
        } catch (error) {
          // Don't leave a Chromium-created page running without a tab.
          this.options.log.error('failed to open popup as a tab', { tabId: opener.id, error })
          if (guest !== undefined && !guest.isDestroyed()) guest.close()
          throw error
        }
      },
    }
  }

  /** Opens `url` in a new tab placed as a child of `openerId`. */
  private openChild(openerId: TabId, url: string, active: boolean): TabId | null {
    return this.create({ url, active, index: this.childIndex(openerId), openerId })
  }

  private childIndex(openerId: TabId): number {
    return insertionIndexForChild(this.order, openerId, (id) => this.openers.get(id))
  }

  private updateWindowTitle(): void {
    if (this.options.window.isDestroyed()) return
    const active = this.activeId === null ? undefined : this.tabs.get(this.activeId)
    const title = active?.title ?? ''
    this.options.window.setTitle(
      title === '' ? this.options.appName : `${title} — ${this.options.appName}`,
    )
  }

  private schedulePublish(): void {
    if (this.disposed || this.publishTimer !== undefined) return
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined
      if (!this.disposed) this.options.publish(this.snapshot())
    }, this.coalesceMs)
  }
}

/**
 * Electron passes the Chromium-created popup webContents to `createWindow` in the options
 * object, but the typings omit it. Narrow it structurally and look it up by id.
 */
function guestContentsOf(options: BrowserWindowConstructorOptions): WebContents | undefined {
  const candidate: unknown = (options as { webContents?: unknown }).webContents
  if (typeof candidate !== 'object' || candidate === null || !('id' in candidate)) return undefined
  const { id } = candidate
  return typeof id === 'number' ? webContentsModule.fromId(id) : undefined
}
