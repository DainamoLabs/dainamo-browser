import type { PageActionResult } from '@shared/ipc/contract'
import { quickActionPrompt, type QuickAction } from '@shared/page-context'
import type { Logger } from '../../logging'
import type { ChatSession } from '../chat/chat-session'
import { readPageText, type ReadableTab } from './page-reader'
import { attachmentTitle, pageSupportOf, selectionAttachmentText } from './page-text'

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
  readonly log: Logger
}

export interface PageActions {
  /** "Ask about this page": attaches the active tab's page. */
  attach(uiId: number, session: ChatSession): Promise<PageActionResult>
  /** "Summarize this page": attaches the active tab's page and sends the fixed request. */
  summarize(uiId: number, session: ChatSession): Promise<PageActionResult>
  /** A page context menu item, chosen on the page of tab webContents `contentsId`. */
  fromMenu(uiId: number, contentsId: number, request: PageMenuRequest): Promise<void>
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
    const read = await readPageText(tab, log)
    if (read.kind === 'unsupported') return { outcome: 'unsupported', reason: read.reason }
    return session.attach(read.attachment)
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
  }
}
