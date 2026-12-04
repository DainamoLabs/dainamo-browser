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
import type { AuthCredentials, AuthRequest } from '@shared/ipc/contract'
import { NEW_TAB_URL, parseInternalUrl, type InternalHost } from '@shared/internal-url'
import type {
  ContentInsets,
  OpenDisposition,
  TabGroupId,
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
import { muteOriginOf, type MutedSites } from '../services/muted-sites'
import type { FaviconLoader } from './favicon-loader'
import { computeViewBounds } from './layout'
import { createPopupLimiter, WINDOW_POPUP_LIMITS } from './popup-limiter'
import { PrintGuard } from './print-guard'
import { NavigationRefused } from './errors'
import type { SavedTab, SavedTabGroup, SavedWindow } from '../storage/session-repository'
import { currentEntry, type HistoryRemoval } from './session-entries'
import { StripModel, type TabGroupInfo, type TabGroupVisual } from './strip-model'
import { Tab, type DiscardedPage, type ExternalApps, type TabHooks } from './tab'
import type { InputCheck, UnloadResult } from './tab-discarder'
import type { LeaveAction } from './unload-policy'

/**
 * How long a closing page may take to answer its `beforeunload` (D-081). Chromium itself
 * ends a hung handler after about 1 s (not while a debugger is attached).
 */
const CLOSE_TIMEOUT_MS = 5_000
import { insertionIndexForChild, successorOf } from './tab-order'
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
  /** Muted sites (D-067): their pages are muted in this window's tabs. */
  readonly mutedSites?: Pick<MutedSites, 'isMuted'>
  /**
   * Asks the user "Leave site?" about the active tab's page (D-081); true for Leave. Without
   * it, pages that object are left as they are (nothing is repeated).
   */
  readonly confirmLeave?: () => Promise<boolean>
  /** The clock for "least recently used" (tab discarding, D-066). */
  readonly now?: () => number
  readonly coalesceMs?: number
}

/**
 * A tab taken out of its window to be adopted by another one (D-048). It stays pinned
 * (D-055) and muted: a loaded tab's webContents keeps its mute state itself.
 */
export type MovedTab =
  | { readonly kind: 'loaded'; readonly tab: Tab; readonly pinned: boolean }
  /**
   * A restored or discarded tab without a page: only its saved state (pinned flag included)
   * moves.
   */
  | {
      readonly kind: 'unloaded'
      readonly saved: SavedTab
      readonly muted: boolean
      readonly favicon: string | null
      readonly discarded: boolean
    }

/**
 * Tabs moving to another window together (D-048, D-065): one tab, or a whole group, which
 * keeps its name, colour and collapsed state.
 */
export interface MovedTabs {
  readonly tabs: readonly MovedTab[]
  readonly group?: TabGroupVisual
  /** Which of `tabs` was active in the window it left, if one was. */
  readonly activeIndex?: number
}

/** Where moved tabs land in the adopting window's strip (a drop); the end by default. */
export interface MovePlacement {
  readonly index: number
  /** The group a single moved tab joins (null: none). Ignored for a moved group. */
  readonly groupId?: TabGroupId | null
}

/** A closed tab, as "reopen closed tab" brings it back. */
export interface ClosedTab extends SavedTab {
  /** Its position in the strip when it closed (`index` is its current history entry). */
  readonly position: number
  /** The group it was in (D-064): rejoined if it still exists, else made again. */
  readonly closedGroup?: { readonly id: TabGroupId } & TabGroupVisual
}

/**
 * Why a tab is kept from discarding (D-081, D-082): its page had unsaved form input,
 * refused to unload (`beforeunload`), or did not answer the input check. `at`: when, by the
 * discarder's clock.
 */
export interface DiscardHold {
  readonly reason: 'unsaved' | 'beforeunload' | 'unanswered'
  readonly at: number
}

/** What the discard policy (D-066) needs to know about a tab. */
export interface DiscardCandidate {
  readonly id: TabId
  /** Has a page (not restored-unloaded or already discarded). */
  readonly loaded: boolean
  readonly active: boolean
  readonly pinned: boolean
  readonly audible: boolean
  readonly loading: boolean
  /** A permission, sign-in or external-app prompt is waiting for the user. */
  readonly hasPrompt: boolean
  readonly crashed: boolean
  /** Its page was granted the camera, microphone or screen capture: maybe a call. */
  readonly capturing: boolean
  /** The user typed into its page (form input that discarding would lose). */
  readonly typed: boolean
  /** Its page is being unloaded for discarding (D-081). */
  readonly unloading: boolean
  /** What keeps it from discarding, if anything (D-081, D-082). */
  readonly hold: DiscardHold | null
  /** The tab the user was on before the active one (likely to come back to). */
  readonly justLeft: boolean
  /** When the tab was last active (or opened), by the manager's clock. */
  readonly lastActive: number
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
  /**
   * The group it joins (D-064): an id, null for none, or undefined to join the opener's
   * group, or a group `index` lands inside.
   */
  readonly groupId?: TabGroupId | null
}

/** Key of the whole-window popup budget in `windowPopups`. */
const WINDOW_BUDGET = 0

/** Process-wide, so ids stay unique across windows (tabs will later move between them). */
let nextTabId = 1
/**
 * Process-wide like tab ids, so ids never clash between windows. A group moved to another
 * window is made again there, with a new id (and the same name, colour and state).
 */
let nextGroupId = 1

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
  /** Order, pinned tabs (D-055) and groups (D-064); it keeps their invariants. */
  private readonly strip = new StripModel(() => nextGroupId++)
  /** When each tab was last active (or opened), for discarding (D-066). */
  private readonly lastActive = new Map<TabId, number>()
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
  private readonly now: () => number
  /**
   * Groups made again by reopening a closed tab, by the closed group's id: the group's
   * other reopened tabs join the same group instead of one each (D-064).
   */
  private readonly reopenedGroups = new Map<TabGroupId, TabGroupId>()
  /**
   * Tabs a group close or move is taking away: never activated on the way (activating
   * would load an unloaded one for nothing, D-064).
   */
  private leaving: ReadonlySet<TabId> = new Set()
  /** "Leave site?" prompts, one at a time (D-081). */
  private leavePrompts: Promise<void> = Promise.resolve()
  /** The window is closing: pages it unloads are not loaded again meanwhile (D-081). */
  private closingWindow = false
  /** Pages agreed to the window closing (D-081); forgotten by `closeCancelled`. */
  private leaveAgreed = new WeakSet<Tab>()
  /** The running `confirmClose`, shared by the window's close and the app's quit. */
  private confirming: Promise<boolean> | null = null
  /** The tab that was active before the active one (never discarded, D-066). */
  private leftId: TabId | null = null

  private readonly onResize = () => {
    this.layout()
  }

  constructor(private readonly options: TabManagerOptions) {
    this.coalesceMs = options.coalesceMs ?? 16
    this.now = options.now ?? Date.now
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
      tabs: this.strip.tabs.flatMap((id) => {
        const tab = this.tabs.get(id)
        if (tab === undefined) return []
        const placement = { isPinned: this.strip.isPinned(id), groupId: this.strip.groupOf(id) }
        return [{ ...tab.snapshot(), ...placement }]
      }),
      activeTabId: this.activeId,
      groups: this.strip.groupList().map(({ id, name, color, collapsed }) => ({
        id,
        name,
        color,
        collapsed,
      })),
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
    groupId,
  }: CreateTabOptions = {}): TabId | null {
    if (!isOpenableUrl(url)) throw new Error(`refusing to open ${urlForLog(url)}`)
    if (this.openedElsewhere(url)) return null
    // A tab opened from a grouped tab joins its group, as in Chrome.
    const openerGroup =
      openerId !== undefined && this.tabs.has(openerId) ? this.strip.groupOf(openerId) : null
    const tab = this.adopt(this.newTabView(), {
      index: index ?? this.strip.size,
      active,
      openerId,
      url,
      groupId: groupId !== undefined ? groupId : (openerGroup ?? undefined),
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
      const id = this.addUnloaded(savedTab, {
        index: this.strip.size,
        pinned: savedTab.pinned === true,
        groupId: null,
      })
      this.lookUpIcon(this.tabs.get(id))
      return id
    })
    for (const group of saved.groups ?? []) {
      const members = ids.filter((_, index) => saved.tabs[index]?.groupKey === group.key)
      this.strip.createGroup(members, group)
    }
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
    const group = closed.closedGroup
    // The group is still here, or an earlier reopened tab of it made it again.
    const live =
      group === undefined
        ? undefined
        : [group.id, this.reopenedGroups.get(group.id)].find(
            (id) => id !== undefined && this.strip.group(id) !== undefined,
          )
    const tab = this.adopt(this.newTabView(), {
      index: Math.min(closed.position, this.strip.size),
      active: true,
      openerId: undefined,
      url: currentEntry(closed).url,
      title: closed.title,
      pinned: closed.pinned === true,
      groupId: live ?? null,
    })
    // Its group closed with it (or moved away): it comes back in a group like it.
    if (group !== undefined && live === undefined && closed.pinned !== true) {
      const made = this.strip.createGroup([tab.id], { ...group, collapsed: false })
      if (made !== null) this.reopenedGroups.set(group.id, made)
      this.schedulePublish()
    }
    tab.restore(closed)
    return tab.id
  }

  /** This window's tabs as a session keeps them, or null if none has anything to keep. */
  sessionWindow(): SavedWindow | null {
    const tabs: SavedTab[] = []
    const groups: SavedTabGroup[] = []
    const keys = new Map<TabGroupId, number>()
    let activeIndex = 0
    for (const id of this.strip.tabs) {
      const tab = this.tabs.get(id)
      const session = tab?.sessionTab() ?? null
      if (tab === undefined || session === null) continue
      if (id === this.activeId) activeIndex = tabs.length
      const groupId = this.strip.groupOf(id)
      const group = groupId === null ? undefined : this.strip.group(groupId)
      let groupKey: number | undefined
      if (group !== undefined) {
        groupKey = keys.get(group.id)
        if (groupKey === undefined) {
          groupKey = groups.length
          keys.set(group.id, groupKey)
          const { name, color, collapsed } = group
          groups.push({ key: groupKey, name, color, collapsed })
        }
      }
      tabs.push({
        ...session,
        title: tab.title,
        ...(this.strip.isPinned(id) && { pinned: true }),
        ...(groupKey !== undefined && { groupKey }),
      })
    }
    if (tabs.length === 0) return null
    return groups.length === 0 ? { tabs, activeIndex } : { tabs, activeIndex, groups }
  }

  activate(id: TabId): void {
    if (!this.tabs.has(id) || this.activeId === id) return
    this.returnTo = undefined
    this.setActive(id)
  }

  /**
   * Closes tab `id` as the user asked (D-081): a page the user acted on is asked through
   * its `beforeunload` first and the tab closes when the page is gone; if it objects, the
   * user is asked "Leave site?". Other tabs close at once.
   */
  close(id: TabId): void {
    const tab = this.tabs.get(id)
    if (!(tab instanceof Tab) || !tab.mayObjectToLeaving || tab.discardState.unloading) {
      this.closeNow(id)
      return
    }
    tab.closeWithBeforeUnload(CLOSE_TIMEOUT_MS, () => {
      if (this.tabs.get(id) === tab) this.closeNow(id)
    })
  }

  /** Closes tab `id` now, without asking its page. */
  private closeNow(id: TabId): void {
    const tab = this.tabs.get(id)
    if (tab === undefined) return

    if (this.activeId === id) {
      const next = this.successor(id)
      this.returnTo = undefined
      if (next !== null) this.setActive(next)
      else this.activeId = null
    }
    if (this.attachedId === id) this.detach()

    const position = this.strip.indexOf(id)
    this.rememberClosed(tab, position)
    this.strip.remove(id)
    this.lastActive.delete(id)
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
  /** The sign-in prompt tab `id` shows (D-046), if any. */
  authRequestOf(id: TabId): AuthRequest | null {
    return this.tabs.get(id)?.snapshot().authRequest ?? null
  }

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
    return this.strip.indexOf(id)
  }

  /** The tabs in strip order. */
  get tabIds(): readonly TabId[] {
    return this.strip.tabs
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
      index: this.strip.indexOf(id) + 1,
      active: true,
      openerId: id,
      url: currentEntry(session).url,
      title: tab.title,
      pinned: this.strip.isPinned(id),
      groupId: this.strip.groupOf(id),
    })
    copy.restore(session)
    return true
  }

  /** The tabs "Close other tabs" closes for `id`: every unpinned tab but it (D-055). */
  othersOf(id: TabId): TabId[] {
    return this.strip.tabs.filter((other) => other !== id && !this.strip.isPinned(other))
  }

  /** The tabs "Close tabs to the right" closes for `id`: unpinned ones after it (D-055). */
  rightOf(id: TabId): TabId[] {
    const index = this.strip.indexOf(id)
    if (index === -1) return []
    return this.strip.tabs.slice(index + 1).filter((other) => !this.strip.isPinned(other))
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
    return this.strip.isPinned(id)
  }

  /**
   * Pins or unpins a tab (the tab menu). A pinned tab moves to the end of the pinned tabs
   * (leaving its group), an unpinned one to the start of the others, as in Chrome.
   */
  setPinned(id: TabId, pinned: boolean): void {
    if (!this.tabs.has(id) || this.strip.isPinned(id) === pinned) return
    this.strip.setPinned(id, pinned)
    this.schedulePublish()
  }

  /** The tab's group (D-064), or null. */
  groupOf(id: TabId): TabGroupId | null {
    return this.strip.groupOf(id)
  }

  /** The window's groups in strip order. */
  groups(): TabGroupInfo[] {
    return this.strip.groupList()
  }

  group(groupId: TabGroupId): TabGroupInfo | undefined {
    return this.strip.group(groupId)
  }

  /** A group's tabs in strip order. */
  groupMembers(groupId: TabGroupId): TabId[] {
    return this.strip.members(groupId)
  }

  /** Puts tabs in a new group (the tab menu's "Add tab to new group"); its id, or null. */
  createGroup(ids: readonly TabId[], visual?: Partial<TabGroupVisual>): TabGroupId | null {
    const groupId = this.strip.createGroup(
      ids.filter((id) => this.tabs.has(id)),
      visual,
    )
    this.ensureActiveVisible()
    this.schedulePublish()
    return groupId
  }

  addToGroup(id: TabId, groupId: TabGroupId): void {
    if (!this.tabs.has(id)) return
    this.strip.addToGroup(id, groupId)
    this.ensureActiveVisible()
    this.schedulePublish()
  }

  removeFromGroup(id: TabId): void {
    this.strip.removeFromGroup(id)
    this.schedulePublish()
  }

  /**
   * Renames, recolours, collapses or expands a group. Collapsing the group of the active tab
   * activates the nearest tab outside it (a new tab after it if there is none): the active
   * tab is never hidden.
   */
  updateGroup(groupId: TabGroupId, changes: Partial<TabGroupVisual>): void {
    const group = this.strip.group(groupId)
    if (group === undefined) return
    const active = this.activeId
    if (
      changes.collapsed === true &&
      !group.collapsed &&
      active !== null &&
      this.strip.groupOf(active) === groupId
    ) {
      const members = this.strip.members(groupId)
      const outside = this.strip.tabs.filter((id) => !members.includes(id))
      const next = this.successorAmong(active, outside)
      this.strip.updateGroup(groupId, changes)
      if (next !== null && next !== active && !this.strip.isHidden(next)) {
        this.activate(next)
      } else {
        const after = this.strip.indexOf(members.at(-1) ?? active) + 1
        this.create({ index: after, groupId: null })
      }
      this.schedulePublish()
      return
    }
    this.strip.updateGroup(groupId, changes)
    this.ensureActiveVisible()
    this.schedulePublish()
  }

  /** Dissolves a group; its tabs stay. */
  ungroup(groupId: TabGroupId): void {
    this.strip.ungroup(groupId)
    this.schedulePublish()
  }

  /** Closes every tab of a group (the window closes if they were all its tabs). */
  closeGroup(groupId: TabGroupId): void {
    const members = this.strip.members(groupId)
    if (members.length === 0) return
    this.whileLeaving(members, () => {
      for (const id of members) this.close(id)
    })
  }

  /**
   * Runs `remove` (closing or releasing `ids`) so that a tab of `ids` is never activated on
   * the way: the active tab's successor comes from the other tabs, or there is none.
   */
  private whileLeaving<T>(ids: readonly TabId[], remove: () => T): T {
    const outer = this.leaving
    this.leaving = new Set([...outer, ...ids])
    try {
      return remove()
    } finally {
      this.leaving = outer
    }
  }

  /** Moves a group by its chip within the strip (D-064). */
  moveGroup(groupId: TabGroupId, toIndex: number): void {
    this.strip.moveGroup(groupId, toIndex)
    // Publish even for a no-op so the UI drops its optimistic drag preview.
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

  /**
   * Activates the tab `delta` places from the active one, wrapping around (Ctrl+Tab). Tabs
   * hidden in collapsed groups are skipped, as in Chrome.
   */
  activateRelative(delta: number): void {
    const active = this.activeId
    if (active === null) return
    const order = this.visibleTabs()
    if (order.length < 2) return
    const index = order.indexOf(active)
    const length = order.length
    const target = order[(((index + delta) % length) + length) % length]
    if (target !== undefined) this.activate(target)
  }

  /**
   * Activates the tab at position `index` of the strip as shown (Cmd/Ctrl+1–8; tabs in
   * collapsed groups are not counted); nothing if there is none.
   */
  activateAt(index: number): void {
    const target = this.visibleTabs()[index]
    if (target !== undefined) this.activate(target)
  }

  /** Activates the last tab in the strip as shown (Cmd/Ctrl+9). */
  activateLast(): void {
    const target = this.visibleTabs().at(-1)
    if (target !== undefined) this.activate(target)
  }

  /** The committed page of a tab, or undefined if the tab does not exist. */
  /** Pages were deleted from browsing history: every tab's back/forward list drops them. */
  forgetHistory(removed: HistoryRemoval): void {
    for (const tab of this.tabs.values()) tab.forgetHistory(removed)
    this.schedulePublish()
  }

  /** The webContents id of tab `id`; undefined if it has none (discarded, or not here). */
  contentsIdOf(id: TabId): number | undefined {
    return this.loadedTab(id)?.contentsId
  }

  /**
   * Loads tab `id`, restored or discarded and without a page, in the background: it gets its
   * webContents and its saved back/forward list, but stays where it is and is not activated.
   * Only for a user's explicit request (the AI sidebar's "Load and attach", P3-2, D-140). The
   * new page, or undefined if the tab is not here or already has one.
   */
  loadInBackground(id: TabId): Tab | undefined {
    const tab = this.tabs.get(id)
    if (!(tab instanceof UnloadedTab)) return undefined
    const loaded = this.load(tab)
    this.schedulePublish()
    return loaded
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
    const id = this.strip.tabs.find(shows)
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

  /**
   * The strip's drag (D-064): the tab goes to `toIndex`; across the pinned tabs' edge it is
   * pinned or unpinned, and it joins `groupId` (or, if undefined, the group around it).
   */
  move(id: TabId, toIndex: number, groupId?: TabGroupId | null): void {
    this.strip.move(id, toIndex, groupId)
    this.ensureActiveVisible()
    // Publish even for a no-op so the UI drops its optimistic drag preview.
    this.schedulePublish()
  }

  setInsets(insets: ContentInsets): void {
    this.insets = insets
    this.layout()
  }

  /**
   * Takes tab `id` out of this window without closing it, for another window to adopt
   * (D-048): its page keeps running. Undefined if there is no such tab, or it is the
   * window's only one (moving it would just close the window) unless `allowLast` (a drag to
   * another window, D-065: the caller then closes this window with `closeIfEmpty`).
   */
  release(id: TabId, allowLast = false): MovedTab | undefined {
    const tab = this.tabs.get(id)
    if (tab === undefined || (this.tabs.size < 2 && !allowLast)) return undefined
    if (this.activeId === id) {
      const next = this.successor(id)
      this.returnTo = undefined
      if (next !== null) this.setActive(next)
      else this.activeId = null
    }
    if (this.attachedId === id) this.detach()
    const pinned = this.strip.isPinned(id)
    this.strip.remove(id)
    this.lastActive.delete(id)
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
        favicon: tab.favicon,
        discarded: tab.discarded,
      }
    }
    tabsByContents.delete(tab.contentsId)
    managersByContents.delete(tab.contentsId)
    return { kind: 'loaded', tab, pinned }
  }

  /**
   * Takes a whole group out of this window (D-064, D-065), for another window to adopt.
   * Undefined if there is no such group, or it holds every tab and `allowLast` is false.
   */
  releaseGroup(groupId: TabGroupId, allowLast = false): MovedTabs | undefined {
    const group = this.strip.group(groupId)
    const members = this.strip.members(groupId)
    if (group === undefined || members.length === 0) return undefined
    if (members.length >= this.size && !allowLast) return undefined
    const active = this.activeId
    const activeIndex = active === null ? -1 : members.indexOf(active)
    const tabs = this.whileLeaving(members, () =>
      members.flatMap((id) => this.release(id, true) ?? []),
    )
    const { name, color, collapsed } = group
    return {
      tabs,
      group: { name, color, collapsed },
      ...(activeIndex !== -1 && { activeIndex }),
    }
  }

  /** Closes the window if a drag took its last tab (D-065). */
  closeIfEmpty(): void {
    if (this.tabs.size === 0 && !this.disposed) this.options.onEmpty()
  }

  /**
   * Adopts tabs another window released (D-048, D-065) at `placement` (by default the end
   * of the strip), a moved group made again here. A single tab, or the group's tab that was
   * active (else its first), becomes active. A loaded tab keeps its page, back/forward list
   * and state; a restored or discarded one loads when activated.
   */
  adoptMoved(moved: MovedTabs | MovedTab, placement?: MovePlacement): void {
    const bundle: MovedTabs = 'tabs' in moved ? moved : { tabs: [moved] }
    const grouped = bundle.group !== undefined
    let index = placement?.index ?? this.strip.size
    const ids: TabId[] = []
    for (const item of bundle.tabs) {
      // Dropped at a place (a drag, D-065): pinned by the place, as in a drag within a strip.
      const pinned =
        placement === undefined
          ? this.movedPinned(item)
          : this.strip.pinnedAt(index, this.movedPinned(item))
      const at = {
        index,
        pinned: !grouped && pinned,
        groupId: grouped ? null : (placement?.groupId ?? null),
      }
      let id: TabId
      if (item.kind === 'unloaded') {
        id = this.addUnloaded(
          item.saved,
          at,
          item.discarded ? { favicon: item.favicon, muted: item.muted } : undefined,
        )
        const unloaded = this.tabs.get(id)
        if (unloaded instanceof UnloadedTab && !item.discarded) {
          if (item.muted) unloaded.setMuted(true)
          if (item.favicon === null) this.lookUpIcon(unloaded)
          else unloaded.setFavicon(item.favicon)
        }
      } else {
        id = item.tab.id
        item.tab.setHooks(this.hooksFor(id))
        this.register(item.tab)
        this.strip.insert(id, at)
        this.lastActive.set(id, this.now())
      }
      ids.push(id)
      index = this.strip.indexOf(id) + 1
    }
    if (bundle.group !== undefined) this.strip.createGroup(ids, bundle.group)
    const active = ids[bundle.activeIndex ?? 0] ?? ids[0]
    if (active !== undefined) this.setActive(active)
    this.schedulePublish()
  }

  /** What the discard policy needs about every tab (D-066). */
  discardCandidates(): DiscardCandidate[] {
    return this.strip.tabs.flatMap((id) => {
      const tab = this.tabs.get(id)
      if (tab === undefined) return []
      const state = tab.snapshot()
      const held = tab instanceof Tab ? tab.holdsUserState : { capture: false, typed: false }
      const discard = tab instanceof Tab ? tab.discardState : { hold: null, unloading: false }
      return [
        {
          id,
          loaded: tab instanceof Tab,
          active: id === this.activeId,
          pinned: this.strip.isPinned(id),
          audible: state.isAudible,
          loading: state.isLoading,
          hasPrompt:
            state.permissionRequest !== null ||
            state.authRequest !== null ||
            state.externalRequest !== null,
          crashed: state.isCrashed,
          capturing: held.capture,
          typed: held.typed,
          unloading: discard.unloading,
          hold: discard.hold,
          justLeft: id === this.leftId && id !== this.activeId,
          lastActive: this.lastActive.get(id) ?? 0,
        },
      ]
    })
  }

  /**
   * Asks background tab `id`'s page whether it has unsaved form input (D-082). `gone` for
   * the active tab, a tab without a page or one this window does not have.
   */
  checkUnsavedInput(id: TabId, timeoutMs: number): Promise<InputCheck> {
    const tab = this.tabs.get(id)
    if (!(tab instanceof Tab) || id === this.activeId) return Promise.resolve('gone')
    return tab.checkUnsavedInput(timeoutMs)
  }

  /**
   * Discards background tab `id` to free memory (D-066) if its page lets it unload: its
   * `beforeunload` handlers run first and may refuse (D-081). Once the page is gone, the tab
   * becomes an UnloadedTab (see `replaceDiscarded`).
   */
  unload(id: TabId, timeoutMs: number): Promise<UnloadResult> {
    const tab = this.tabs.get(id)
    if (!(tab instanceof Tab) || id === this.activeId) return Promise.resolve('skipped')
    return tab.unloadForDiscard(timeoutMs)
  }

  /** Keeps tab `id` from discarding (D-081, D-082) until it navigates or is activated. */
  hold(id: TabId, reason: DiscardHold['reason'], at: number): void {
    const tab = this.tabs.get(id)
    if (tab instanceof Tab) tab.holdFromDiscard({ reason, at })
  }

  /** A site was muted or unmuted (D-067): this window's tabs showing it follow. */
  applySiteMute(origin: string, muted: boolean): void {
    for (const tab of this.tabs.values()) {
      if (tab instanceof Tab) {
        if (muteOriginOf(tab.committedUrl) === origin) tab.applySiteMute(muted)
      } else if (muteOriginOf(tab.url) === origin) {
        tab.setSiteMuted(muted)
      }
    }
  }

  /** The mute origin of a tab's page (D-067), or null (not a web page). */
  siteOf(id: TabId): string | null {
    const page = this.pageOf(id)
    return page === undefined ? null : muteOriginOf(page.url)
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
    this.strip.clear()
    this.lastActive.clear()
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
      groupId,
    }: {
      index: number
      active: boolean
      openerId: TabId | undefined
      url?: string
      title?: string
      isPopup?: boolean
      pinned?: boolean
      groupId?: TabGroupId | null | undefined
    },
  ): Tab {
    const id = nextTabId++
    const tab = this.makeTab(id, view, { url, title, isPopup })
    this.strip.insert(id, { index, pinned, ...(groupId !== undefined && { groupId }) })
    this.lastActive.set(id, this.now())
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
      isSiteMuted: (url) => this.isSiteMuted(url),
      onLeaveRefused: (refused, action) => {
        this.askToLeave(refused, action)
      },
      isShown: (shown) => this.attachedId === shown.id,
    }
  }

  /**
   * A page the user acted on objected to `action` (D-081): shows its tab and asks "Leave
   * site?"; on Leave, the page's next objection is ignored and the action runs again.
   * Prompts run one at a time; a tab that went away meanwhile is not asked about.
   */
  private askToLeave(tab: Tab, action: LeaveAction): void {
    const confirm = this.options.confirmLeave
    if (confirm === undefined) return
    this.queuePrompt(async () => {
      if (!this.isOwnLiveTab(tab)) return
      if (!(await this.confirmLeaveOf(tab, confirm))) return
      // Chromium ends the cancelled unload when the page's answer arrives; an unload
      // started before that would be dropped or cancelled.
      await tab.settleUnload()
      if (!this.isOwnLiveTab(tab)) return
      tab.allowNextUnload()
      switch (action.kind) {
        case 'load':
          tab.load(action.url, action.typed)
          break
        case 'reload':
          tab.reload(action.bypassCache)
          break
        case 'back':
          tab.goBack()
          break
        case 'forward':
          tab.goForward()
          break
        case 'close':
          this.close(tab.id)
          break
      }
    }).catch((error: unknown) => {
      this.options.log.error('the Leave site? prompt failed', { tabId: tab.id, error })
    })
  }

  /**
   * Runs `task` after every earlier "Leave site?" of this window (D-081): one dialog at a
   * time, whether a tab close, a navigation, the window closing or the app quitting asked.
   */
  private queuePrompt<T>(task: () => Promise<T>): Promise<T> {
    const result = this.leavePrompts.then(task)
    this.leavePrompts = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  /**
   * Shows `tab` right before its dialog (the prompt is about the page on screen) and asks;
   * true for Leave. Meanwhile the page may not go fullscreen or open popups.
   */
  private async confirmLeaveOf(tab: Tab, confirm: () => Promise<boolean>): Promise<boolean> {
    if (this.activeId !== tab.id) this.activate(tab.id)
    tab.setLeavePromptShowing(true)
    try {
      return await confirm()
    } finally {
      tab.setLeavePromptShowing(false)
    }
  }

  private isOwnLiveTab(tab: Tab): boolean {
    return !this.disposed && this.tabs.get(tab.id) === tab && !tab.contents.isDestroyed()
  }

  /**
   * Whether closing the window must ask pages first (D-081): a tab's page the user acted
   * on may object through its `beforeunload`.
   */
  get needsLeaveConfirmation(): boolean {
    return [...this.tabs.values()].some((tab) => this.mayAskToLeave(tab))
  }

  /**
   * A live tab whose page the user acted on, not already agreed to leave for this close
   * (a page the user acts on afterwards is asked again) and not being closed (its own
   * close asks it, D-081).
   */
  private mayAskToLeave(tab: Tab | UnloadedTab | undefined): tab is Tab {
    return (
      tab instanceof Tab && tab.mayObjectToLeaving && !tab.closing && !this.leaveAgreed.has(tab)
    )
  }

  /**
   * Before the window closes or the app quits (D-081): unloads, one at a time, every page
   * the user acted on, through its `beforeunload`. A page that lets go becomes an unloaded
   * tab (the session keeps it); one that objects is shown and the user asked "Leave site?":
   * Stay ends here with false (the window stays; unloaded tabs load when activated), Leave
   * unloads it anyway. A page that does not answer within the timeout is passed over.
   */
  confirmClose(): Promise<boolean> {
    this.confirming ??= this.askPagesToLeave().finally(() => {
      this.confirming = null
    })
    return this.confirming
  }

  private async askPagesToLeave(): Promise<boolean> {
    const confirm = this.options.confirmLeave
    this.closingWindow = true
    for (const id of [...this.strip.tabs]) {
      const tab = this.tabs.get(id)
      if (!this.mayAskToLeave(tab)) continue
      const result = await tab.unloadForLeave(CLOSE_TIMEOUT_MS)
      this.leaveAgreed.add(tab)
      if (result !== 'refused') continue
      if (confirm === undefined || !this.isOwnLiveTab(tab)) continue
      const leave = await this.queuePrompt(() =>
        this.isOwnLiveTab(tab) ? this.confirmLeaveOf(tab, confirm) : Promise.resolve(true),
      )
      if (!leave) {
        this.closeCancelled()
        return false
      }
      await tab.settleUnload()
      if (!this.isOwnLiveTab(tab)) continue
      tab.allowNextUnload()
      await tab.unloadForLeave(CLOSE_TIMEOUT_MS)
    }
    return true
  }

  /**
   * The window stays after `confirmClose` (Stay here, or in another window while quitting):
   * its shown tab loads again if it was unloaded.
   */
  closeCancelled(): void {
    this.closingWindow = false
    this.leaveAgreed = new WeakSet()
    if (this.activeId !== null && this.tabs.get(this.activeId) instanceof UnloadedTab) {
      this.setActive(this.activeId)
    }
  }

  /** Makes `tab` one of this window's tabs (not placed in the strip). */
  private register(tab: Tab): void {
    const id = tab.id
    const detach = this.options.onTabContents?.(tab.contents)
    // The tab can be destroyed from outside (e.g. window.close() in the page), or by an
    // unload for discarding that its page let happen (D-081).
    const onDestroyed = () => {
      if (this.tabs.get(id) !== tab || this.disposed) return
      const discarded = tab.discarded
      if (discarded === null) this.closeNow(id)
      else this.replaceDiscarded(id, tab, discarded)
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

  /**
   * Tab `id`'s page was unloaded for discarding (D-066, D-081): the tab becomes an
   * UnloadedTab with its back/forward list, title, icon, pinned flag, group and mute, and
   * loads again when activated (like a restored tab, M8). If the user activated it while its
   * page was being asked, it loads again now.
   */
  private replaceDiscarded(id: TabId, tab: Tab, page: DiscardedPage): void {
    if (this.attachedId === id) this.detach()
    this.printGuard.end(id)
    this.detachContents(id)
    tabsByContents.delete(tab.contentsId)
    managersByContents.delete(tab.contentsId)
    const unloaded = new UnloadedTab({
      id,
      saved: page.session,
      title: page.title,
      ...(this.options.isBookmarked !== undefined && { isBookmarked: this.options.isBookmarked }),
      // The user's mute only: a muted site mutes the page again when it loads (D-067).
      discarded: { favicon: page.favicon, muted: page.muted },
      siteMuted: this.isSiteMuted(currentEntry(page.session).url),
      onChange: (changed) => {
        this.onTabChanged(changed)
      },
    })
    this.tabs.set(id, unloaded)
    tab.unloadFinished()
    tab.dispose()
    // Unless its window is closing (D-081), the shown tab loads again.
    if (this.activeId === id && !this.closingWindow) this.setActive(id)
    this.schedulePublish()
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
    const groupId = this.strip.groupOf(tab.id)
    const group = groupId === null ? undefined : this.strip.group(groupId)
    this.options.onTabClosed({
      ...session,
      title: tab.title,
      position,
      ...(this.strip.isPinned(tab.id) && { pinned: true }),
      ...(group !== undefined && {
        closedGroup: { id: group.id, name: group.name, color: group.color, collapsed: false },
      }),
    })
  }

  /** Whether `url`'s site is muted (D-067). */
  private isSiteMuted(url: string): boolean {
    const origin = muteOriginOf(url)
    return origin !== null && this.options.mutedSites?.isMuted(origin) === true
  }

  /** A tab without a page in the strip (session restore, a moved unloaded tab). */
  private addUnloaded(
    saved: SavedTab,
    placement: { index: number; pinned: boolean; groupId: TabGroupId | null },
    discarded?: { favicon: string | null; muted: boolean },
  ): TabId {
    const id = nextTabId++
    const unloaded = new UnloadedTab({
      id,
      saved,
      title: saved.title,
      ...(this.options.isBookmarked !== undefined && { isBookmarked: this.options.isBookmarked }),
      ...(discarded !== undefined && { discarded }),
      siteMuted: this.isSiteMuted(currentEntry(saved).url),
      onChange: (changed) => {
        this.onTabChanged(changed)
      },
    })
    this.tabs.set(id, unloaded)
    this.strip.insert(id, placement)
    this.lastActive.set(id, this.now())
    return id
  }

  /** Whether a moved tab keeps its pinned flag here. */
  private movedPinned(item: MovedTab): boolean {
    return item.kind === 'loaded' ? item.pinned : item.saved.pinned === true
  }

  /** Looks up a page-less tab's stored icon (it arrives later). */
  private lookUpIcon(tab: AnyTab | undefined): void {
    if (!(tab instanceof UnloadedTab)) return
    this.options.favicons
      .storedIcon(tab.url)
      .then((icon) => {
        tab.setFavicon(icon)
      })
      .catch((error: unknown) => {
        this.options.log.warn('could not read a restored tab icon', { tabId: tab.id, error })
      })
  }

  /** The tabs the strip shows (those of collapsed groups hidden), the active one included. */
  private visibleTabs(): TabId[] {
    return this.strip.tabs.filter((id) => id === this.activeId || !this.strip.isHidden(id))
  }

  /** The tab to activate when the active tab `id` goes: a shown one if there is one. */
  private successor(id: TabId): TabId | null {
    return this.successorAmong(
      id,
      this.strip.tabs.filter((other) => !this.leaving.has(other) && !this.isClosing(other)),
    )
  }

  /** Tab `id` is waiting on its page to close (D-081): it is about to go. */
  private isClosing(id: TabId): boolean {
    const tab = this.tabs.get(id)
    return tab instanceof Tab && tab.closing
  }

  /** The successor of `id` among `candidates`, preferring tabs the strip shows. */
  private successorAmong(id: TabId, candidates: readonly TabId[]): TabId | null {
    const among = this.strip.tabs.filter((other) => other === id || candidates.includes(other))
    const shown = among.filter((other) => other === id || !this.strip.isHidden(other))
    const returnTo =
      this.returnTo !== undefined && shown.includes(this.returnTo) ? this.returnTo : undefined
    return successorOf(shown, id, returnTo) ?? successorOf(among, id, undefined)
  }

  /** The active tab is never hidden in a collapsed group: its group expands (D-064). */
  private ensureActiveVisible(): void {
    if (this.activeId === null || !this.strip.isHidden(this.activeId)) return
    const groupId = this.strip.groupOf(this.activeId)
    if (groupId !== null) this.strip.updateGroup(groupId, { collapsed: false })
  }

  private setActive(id: TabId): void {
    const target = this.tabs.get(id)
    if (target instanceof UnloadedTab) this.load(target)
    else if (target !== undefined) {
      // The user is back: unsaved input may have been sent, a refusal may not hold, and
      // a discard still waiting on the page no longer decides for it (D-081).
      target.releaseDiscardHold()
      if (target instanceof Tab) target.abandonDiscard()
    }
    const previous = this.activeId
    if (previous !== null && previous !== id) {
      this.lastActive.set(previous, this.now())
      this.leftId = previous
    }
    this.lastActive.set(id, this.now())
    this.activeId = id
    this.ensureActiveVisible()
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
        wanted.noteViewAttached()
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
    // Its beforeunload just ran (it has user activation) and the user is being asked
    // whether to leave it: no popups meanwhile (D-081).
    if (!opener.mayOpenPopups) {
      this.options.log.info('blocked a popup during Leave site?', { tabId: opener.id })
      return { action: 'deny' }
    }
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
    return insertionIndexForChild(this.strip.tabs, openerId, (id) => this.openers.get(id))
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
