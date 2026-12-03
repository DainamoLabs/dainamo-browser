import type { ChatSendOutcome } from '@shared/chat'
import type { NewTabAiStatus, NewTabAskOutcome } from '@shared/ipc/contract'
import type { ChatService } from '../../ai/chat/chat-service'
import type { ChatSession } from '../../ai/chat/chat-session'
import { privateLogger, type Logger } from '../../logging'
import { IpcRejection, type IpcRouter } from '../router'

/** Where a tab is, as main sees it. */
export interface TabPlace {
  /** The browser UI webContents id of the tab's window. */
  readonly uiId: number
  /** The tab is its window's active tab. */
  readonly active: boolean
  /** The tab's window has the focus (the user is in it). */
  readonly windowFocused: boolean
  /** The tab shows (or is loading) dainamo://newtab, by main's own record of its URL. */
  readonly isNewTab: boolean
}

/** How `showChat` should reveal the window's chat. */
export interface ShowChatOptions {
  /** A question that could not be sent, to wait in the chat's input. */
  readonly draft?: string
  /** A private window: open the sidebar there without saving the setting (D-128). */
  readonly isPrivate: boolean
}

export interface NewTabAiHandlerDeps {
  readonly service: Pick<ChatService, 'session'>
  /** The tab whose webContents is `contentsId`, or undefined if it is not a tab. */
  readonly placeOfTab: (contentsId: number) => TabPlace | undefined
  /** Opens the AI sidebar and gives the window's chat input the focus. */
  readonly showChat: (uiId: number, options: ShowChatOptions) => Promise<void>
  readonly log: Logger
  readonly now?: () => number
  /** Least time between two questions from one window (D-129). */
  readonly minIntervalMs?: number
}

/** At most one question per window per second (D-129). */
export const NEW_TAB_ASK_INTERVAL_MS = 1000

const statusOf = (session: ChatSession): NewTabAiStatus => {
  const { model, hasProviders } = session.snapshot()
  return { model, hasProviders }
}

/**
 * The page's view of a send. A question held by the sidebar's confirmation, because the chat
 * holds page text (P2-3, D-122), is in the chat as a sent one is: it is not put in the input
 * too, and the page clears its own, saying to confirm it in the sidebar (D-134). The page
 * never attaches a page, so `page-changed` cannot happen; it would mean nothing was sent.
 */
function newTabOutcome(outcome: ChatSendOutcome): NewTabAskOutcome {
  if (outcome === 'page-changed') return 'nothing'
  return outcome
}

/** Whether the chat has the question (sent, or held in the confirmation card). */
const inChat = (outcome: NewTabAskOutcome) => outcome === 'sent' || outcome === 'needs-confirmation'

/**
 * Ask AI on dainamo://newtab (P2-4, D-125, D-126, D-129). The contract allows these channels
 * to that page only; here main also checks, from its own state, that the sender is a tab
 * showing the new-tab page, and finds the chat of that tab's window. A question is sent only
 * from the active tab of the focused window, only to the model the page showed, and at most
 * once a second per window. Web pages have no bridge at all, and a question goes only to the
 * sender's own window.
 */
export function registerNewTabAiHandlers(router: IpcRouter, deps: NewTabAiHandlerDeps): void {
  const now = deps.now ?? Date.now
  const minInterval = deps.minIntervalMs ?? NEW_TAB_ASK_INTERVAL_MS
  /** When each window last sent a question (pruned as entries expire). */
  const lastAsked = new Map<number, number>()

  const windowChat = (senderId: number): { uiId: number; session: ChatSession } | null => {
    const place = deps.placeOfTab(senderId)
    if (place?.isNewTab !== true) return null
    const session = deps.service.session(place.uiId)
    return session === undefined ? null : { uiId: place.uiId, session }
  }

  const tooSoon = (uiId: number): boolean => {
    const at = now()
    for (const [id, last] of lastAsked) if (at - last >= minInterval) lastAsked.delete(id)
    if (lastAsked.has(uiId)) return true
    lastAsked.set(uiId, at)
    return false
  }

  router.handle('newtab:ask-ai', async ({ text, expected }, { senderId }) => {
    if (text.trim() === '') throw new IpcRejection('invalid-request', 'the question is empty')
    // Only the page the user is looking at can ask: Enter in a background tab or an
    // unfocused window is impossible.
    const place = deps.placeOfTab(senderId)
    if (place?.active !== true || !place.windowFocused) {
      throw new IpcRejection('forbidden', 'not the active new-tab page of the focused window')
    }
    const chat = windowChat(senderId)
    if (chat === null) throw new IpcRejection('forbidden', 'not a new-tab page in a window')
    const { session, uiId } = chat
    // The destination the page showed is the one the question goes to (D-129).
    const current = statusOf(session).model
    const same =
      expected === null
        ? current === null
        : current?.providerId === expected.providerId && current.modelId === expected.modelId
    if (!same) return { outcome: 'model-changed' as const, status: statusOf(session) }
    if (tooSoon(uiId)) return { outcome: 'too-soon' as const, status: statusOf(session) }

    const { isPrivate } = session.snapshot()
    const outcome = newTabOutcome(session.send(text))
    try {
      // Not sent: the question waits in the sidebar's input rather than being lost.
      await deps.showChat(uiId, inChat(outcome) ? { isPrivate } : { draft: text, isPrivate })
    } catch (error) {
      // Nothing was sent: the page keeps the question and may try again.
      if (!inChat(outcome)) throw error
      // It was sent: report that, or the page would offer to send it again (D-125).
      const log = isPrivate ? privateLogger(deps.log) : deps.log
      log.warn('could not show the chat after a new-tab question', { error })
    }
    return { outcome, status: statusOf(session) }
  })

  router.handle('newtab:get-ai-status', (_request, { senderId }) => {
    const chat = windowChat(senderId)
    if (chat === null) throw new IpcRejection('forbidden', 'not a new-tab page in a window')
    return statusOf(chat.session)
  })
}
