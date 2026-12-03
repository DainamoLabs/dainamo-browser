import type { ChatTabChoice, PageActionResult, TabAttachResult } from '@shared/ipc/contract'
import { MAX_LISTED_TABS } from '@shared/ipc/contract'
import { attachmentHost, quickActionPrompt, type QuickAction } from '@shared/page-context'
import { buildTabList } from '@shared/tab-list'
import type { Logger } from '../../logging'
import type { ChatSession } from '../chat/chat-session'
import { readPageText, type ReadableTab } from './page-reader'
import { attachmentTitle, pageSupportOf, selectionAttachmentText } from './page-text'

/** A tab of a window as the tab picker and the tab list see it (main's own state). */
export interface WindowTab {
  readonly tabId: number
  /** The title the strip shows. */
  readonly title: string
  /** Its committed URL ('' before the first commit). */
  readonly url: string
  /** An error or crash panel shows instead of the page. */
  readonly failed: boolean
  /** It has no page now: discarded, or not loaded since a restore. */
  readonly unloaded: boolean
  readonly active: boolean
}

/**
 * The page actions of the AI sidebar and the page context menu (P2-3, D-120 to D-123). Every
 * one starts from the user: a button in the browser UI (IPC, browser UI only) or a native
 * context menu item. A page has no way to start one: it has no IPC, and it cannot add or
 * click menu items.
 */

/** What the page context menu asks for (D-122, D-123). */
export type PageMenuRequest =
  | { readonly kind: 'summarize' }
  | {
      readonly kind: 'selection'
      readonly action: Exclude<QuickAction, 'summarize'> | 'ask'
      /** The selection from the menu's parameters (main's copy, not asked of the page). */
      readonly text: string
    }

export interface PageActionsDeps {
  /** The window's conversation (undefined for anything but a browser window). */
  readonly session: (uiId: number) => ChatSession | undefined
  /** The window's active tab, readable; undefined if there is none. */
  readonly activeTab: (uiId: number) => ReadableTab | undefined
  /** The tab with webContents `contentsId` in window `uiId`; undefined if it is not there. */
  readonly tabOf: (uiId: number, contentsId: number) => ReadableTab | undefined
  /** Opens the AI sidebar (every window shows it, D-033). */
  readonly openSidebar: () => void
  /** Gives the window's browser UI the keyboard focus (`input`: the chat's input too). */
  readonly focus: (uiId: number, input: boolean) => void
  /** Tells the window's sidebar how a menu action ended. */
  readonly notify: (uiId: number, result: PageActionResult) => void
  /** The language "Translate to …" uses (the UI language's English name). */
  readonly language: () => string
  /**
   * Site exceptions (a hook, D-121): false keeps a page's text and selections out of the
   * chat. Nothing sets it yet; every http(s) page is allowed.
   */
  readonly siteAllowed?: (url: string) => boolean
  /**
   * Window `uiId`'s own tabs in strip order (P3-2, D-140): never another window's, so a
   * private window sees only its tabs and a regular one never sees a private one's.
   */
  readonly windowTabs?: (uiId: number) => readonly WindowTab[]
  /** Tab `tabId` of window `uiId`, readable; undefined if it is not there or has no page. */
  readonly tabById?: (uiId: number, tabId: number) => ReadableTab | undefined
  /**
   * Loads unloaded tab `tabId` of window `uiId` in the background and waits (bounded) for it
   * to finish loading: only for the user's "Load and attach" (P3-2, D-140). False if it is
   * not an unloaded tab of that window.
   */
  readonly loadTab?: (uiId: number, tabId: number) => Promise<boolean>
  readonly log: Logger
}

export interface PageActions {
  /** "Ask about this page": attaches the active tab's page. */
  attach(uiId: number, session: ChatSession): Promise<PageActionResult>
  /** "Summarize this page": attaches the active tab's page and sends the fixed request. */
  summarize(uiId: number, session: ChatSession): Promise<PageActionResult>
  /** A page context menu item, chosen on the page of tab webContents `contentsId`. */
  fromMenu(uiId: number, contentsId: number, request: PageMenuRequest): Promise<void>
  /** The tab picker's list: window `uiId`'s tabs (P3-2). Reads no page. */
  listTabs(uiId: number, session: ChatSession): ChatTabChoice[]
  /**
   * "Add tabs" (P3-2, D-140): reads and attaches each of these tabs of window `uiId`; tabs of
   * any other window are `missing`. Unloaded tabs are loaded first only with `load`. One
   * call per window at a time (`busy`).
   */
  attachTabs(
    uiId: number,
    session: ChatSession,
    tabIds: readonly number[],
    load: boolean,
  ): Promise<TabAttachResult[]>
  /** "My open tabs" (P3-2, D-142): attaches the titles and stripped addresses of the window's tabs. */
  attachTabList(uiId: number, session: ChatSession): 'attached' | 'empty'
}

const result = (outcome: PageActionResult['outcome']): PageActionResult => ({
  outcome,
  reason: null,
})

export function createPageActions(deps: PageActionsDeps): PageActions {
  const { log } = deps

  /** Reads `tab`'s page and attaches it to `session`: the attachment's id, or why not. */
  const attachPage = async (
    tab: ReadableTab | undefined,
    session: ChatSession,
  ): Promise<number | PageActionResult> => {
    if (tab === undefined) return { outcome: 'unsupported', reason: 'unavailable' }
    if (deps.siteAllowed?.(tab.url) === false) return { outcome: 'unsupported', reason: 'excluded' }
    if (!session.canAttachPage(tab.tabId)) return { outcome: 'unsupported', reason: 'limit' }
    const read = await readPageText(tab, log)
    if (read.kind === 'unsupported') return { outcome: 'unsupported', reason: read.reason }
    // Another page may have taken the last place while this one was read.
    if (!session.canAttachPage(tab.tabId)) return { outcome: 'unsupported', reason: 'limit' }
    return session.attach(read.attachment)
  }

  /** Windows reading tabs for "Add tabs" now: one call per window at a time. */
  const reading = new Set<number>()

  /** Reads tab `tabId` of window `uiId` for "Add tabs" (loading it first only if `load`). */
  const readTab = async (
    uiId: number,
    info: WindowTab | undefined,
    load: boolean,
  ): Promise<
    | { readonly kind: 'read'; readonly read: Awaited<ReturnType<typeof readPageText>> }
    | { readonly kind: 'result'; readonly result: Omit<TabAttachResult, 'tabId'> }
  > => {
    const done = (
      outcome: TabAttachResult['outcome'],
      reason: TabAttachResult['reason'] = null,
    ) => ({ kind: 'result' as const, result: { outcome, reason } })
    // Only a tab of the window that asked: another window's tab id is not found here.
    if (info === undefined) return done('missing')
    const unsupported = pageSupportOf(info)
    if (unsupported !== null) return done('unsupported', unsupported)
    if (deps.siteAllowed?.(info.url) === false) return done('unsupported', 'excluded')
    if (info.unloaded) {
      // Never loaded without the user's "Load and attach" (D-140).
      if (!load) return done('unloaded')
      if ((await deps.loadTab?.(uiId, info.tabId)) !== true) {
        return done('unsupported', 'unavailable')
      }
    }
    const tab = deps.tabById?.(uiId, info.tabId)
    if (tab === undefined) return done('unsupported', 'unavailable')
    // Checked again on what the tab shows now: a load (or a redirect) may have moved it.
    if (deps.siteAllowed?.(tab.url) === false) return done('unsupported', 'excluded')
    return { kind: 'read', read: await readPageText(tab, log) }
  }

  const summarize = async (tab: ReadableTab | undefined, session: ChatSession) => {
    const attached = await attachPage(tab, session)
    if (typeof attached !== 'number') return attached
    return result(
      session.send(quickActionPrompt('summarize', deps.language()), { attachmentId: attached }),
    )
  }

  /** A selection action: attaches the selection, then sends its fixed request (or not, for `ask`). */
  const selection = (
    tab: ReadableTab,
    session: ChatSession,
    request: Extract<PageMenuRequest, { kind: 'selection' }>,
  ): PageActionResult => {
    const unsupported = pageSupportOf(tab)
    if (unsupported !== null) return { outcome: 'unsupported', reason: unsupported }
    if (deps.siteAllowed?.(tab.url) === false) return { outcome: 'unsupported', reason: 'excluded' }
    const { text, truncated } = selectionAttachmentText(request.text)
    if (text === '') return { outcome: 'unsupported', reason: 'empty' }
    const id = session.attach({
      kind: 'selection',
      tabId: tab.tabId,
      contentsId: tab.contentsId,
      document: tab.document,
      url: tab.url,
      title: attachmentTitle(tab.title, tab.url),
      text,
      truncated,
    })
    if (request.action === 'ask') return result('attached')
    return result(
      session.send(quickActionPrompt(request.action, deps.language()), { attachmentId: id }),
    )
  }

  return {
    async attach(uiId, session) {
      const attached = await attachPage(deps.activeTab(uiId), session)
      return typeof attached === 'number' ? result('attached') : attached
    },

    summarize: (uiId, session) => summarize(deps.activeTab(uiId), session),

    async fromMenu(uiId, contentsId, request) {
      const session = deps.session(uiId)
      const tab = deps.tabOf(uiId, contentsId)
      if (session === undefined || tab === undefined) return
      deps.openSidebar()
      const outcome =
        request.kind === 'summarize'
          ? await summarize(tab, session)
          : selection(tab, session, request)
      // The sidebar is where the user goes on: its input, or the confirmation's buttons.
      const wantsInput = request.kind === 'selection' && request.action === 'ask'
      if (wantsInput || outcome.outcome === 'needs-confirmation') deps.focus(uiId, wantsInput)
      // The sidebar shows the rest itself (the message, the card, the chip).
      if (!['sent', 'needs-confirmation', 'attached'].includes(outcome.outcome)) {
        deps.notify(uiId, outcome)
      }
    },

    listTabs(uiId, session) {
      const attached = session.attachedTabs()
      return (deps.windowTabs?.(uiId) ?? []).slice(0, MAX_LISTED_TABS).map((tab) => ({
        tabId: tab.tabId,
        title: attachmentTitle(tab.title, tab.url),
        host: attachmentHost(tab.url),
        reason: pageSupportOf(tab) ?? (deps.siteAllowed?.(tab.url) === false ? 'excluded' : null),
        unloaded: tab.unloaded,
        active: tab.active,
        attached: attached.has(tab.tabId),
      }))
    },

    async attachTabs(uiId, session, tabIds, load) {
      const ids = [...new Set(tabIds)]
      if (reading.has(uiId)) {
        return ids.map((tabId) => ({ tabId, outcome: 'busy' as const, reason: null }))
      }
      reading.add(uiId)
      try {
        const conversation = session.conversationId
        const own = new Map((deps.windowTabs?.(uiId) ?? []).map((tab) => [tab.tabId, tab]))
        // One "Load and attach" click loads one tab (the IPC schema refuses more, too).
        const mayLoad = load && ids.length === 1
        const reads = await Promise.all(ids.map((tabId) => readTab(uiId, own.get(tabId), mayLoad)))
        return ids.map((tabId, index): TabAttachResult => {
          const outcome = reads[index]
          if (outcome === undefined) return { tabId, outcome: 'missing', reason: null }
          if (outcome.kind === 'result') return { tabId, ...outcome.result }
          const { read } = outcome
          if (read.kind === 'unsupported') {
            return { tabId, outcome: 'unsupported', reason: read.reason }
          }
          // New chat or another conversation replaced the one the user picked tabs for.
          if (session.conversationId !== conversation) {
            return { tabId, outcome: 'unsupported', reason: 'unavailable' }
          }
          if (!session.canAttachPage(tabId)) return { tabId, outcome: 'limit', reason: null }
          session.attach(read.attachment)
          return { tabId, outcome: 'attached', reason: null }
        })
      } finally {
        reading.delete(uiId)
      }
    },

    attachTabList(uiId, session) {
      const list = buildTabList(
        (deps.windowTabs?.(uiId) ?? []).map((tab) => ({
          // An error panel's title is Dainamo's or the failed address, never the site's.
          title: tab.failed ? '' : tab.title,
          url: tab.url,
        })),
      )
      if (list.tabs.length === 0) return 'empty'
      session.attachTabList(list)
      return 'attached'
    },
  }
}
