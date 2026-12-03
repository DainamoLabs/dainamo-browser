import { safeChatLinkUrl } from '@shared/chat'
import { isOpenableUrl } from '@shared/security/openable-url'
import type { ChatService } from '../../ai/chat/chat-service'
import type { ChatSession } from '../../ai/chat/chat-session'
import type { PageActions } from '../../ai/page/page-actions'
import { IpcRejection, type IpcRouter } from '../router'

export interface ChatHandlerDeps {
  readonly service: ChatService
  /** Opens `url` (already checked) in a new foreground tab of the window; false if none. */
  readonly openLink: (uiId: number, url: string) => boolean
  /** Opens Settings → AI from the window. */
  readonly openSettings: (uiId: number) => void
  readonly copyText: (text: string) => Promise<void> | void
  /** Makes tab `tabId` of the window the active one (a citation, P3-3); false if it is gone. */
  readonly switchTab: (uiId: number, tabId: number) => boolean
  readonly now?: () => number
  /** Page awareness (P2-3): reads the sender window's active tab on these intents only. */
  readonly pageActions: Pick<
    PageActions,
    'attach' | 'summarize' | 'listTabs' | 'attachTabs' | 'attachTabList'
  >
}

/**
 * The AI sidebar's chat (P2-2, D-115 to D-118). Every channel is the browser UI's only, and
 * acts on the sender's own window: its conversation is found by the sender, and a
 * conversation id that is not that window's current one (another window's, or one a new chat
 * replaced) is refused.
 */
/** Least time between two research starts, or two source openings, of one window (P3-3). */
export const CHAT_RESEARCH_INTERVAL_MS = 1000

export function registerChatHandlers(router: IpcRouter, deps: ChatHandlerDeps): void {
  const { service } = deps
  const now = deps.now ?? Date.now
  /**
   * When each window last started a research run, and last opened a source (pruned as they
   * expire). Only a run that started, or a tab that opened, counts.
   */
  const last = new Map<string, number>()
  type Limited = 'research' | 'open-source'
  const keyOf = (uiId: number, intent: Limited) => `${String(uiId)}:${intent}`
  const tooSoon = (uiId: number, intent: Limited): boolean => {
    const at = now()
    for (const [id, time] of last) if (at - time >= CHAT_RESEARCH_INTERVAL_MS) last.delete(id)
    return last.has(keyOf(uiId, intent))
  }
  const happened = (uiId: number, intent: Limited) => {
    last.set(keyOf(uiId, intent), now())
  }
  /** A send, research or regenerate outcome; a research run that started counts (D-145). */
  const counted = <T extends string>(uiId: number, session: ChatSession, outcome: T): T => {
    if (outcome === 'sent' && session.lastIsResearch()) happened(uiId, 'research')
    return outcome
  }
  const sessionOf = (senderId: number): ChatSession => {
    const session = service.session(senderId)
    if (session === undefined) throw new IpcRejection('forbidden', 'not a browser window')
    return session
  }
  const owned = (senderId: number, conversationId: string): ChatSession => {
    const session = service.owned(senderId, conversationId)
    if (session === undefined) {
      throw new IpcRejection('forbidden', "not this window's current conversation")
    }
    return session
  }

  router.handle('chat:get-state', (_request, { senderId }) => sessionOf(senderId).snapshot())
  router.handle('chat:send', ({ conversationId, text, attachmentIds }, { senderId }) => {
    if (text.trim() === '') throw new IpcRejection('invalid-request', 'the message is empty')
    return {
      outcome: owned(senderId, conversationId).send(
        text,
        attachmentIds === undefined ? {} : { attachmentIds },
      ),
    }
  })
  // Research (P3-3, D-145 to D-149): the attachments must be two or more pages and nothing
  // else; a remote model asks first, once for all of the run's requests.
  router.handle('chat:research', ({ conversationId, text, attachmentIds }, { senderId }) => {
    if (text.trim() === '') throw new IpcRejection('invalid-request', 'the message is empty')
    const session = owned(senderId, conversationId)
    if (tooSoon(senderId, 'research')) return { outcome: 'too-soon' as const }
    try {
      return { outcome: counted(senderId, session, session.research(text, attachmentIds)) }
    } catch (error) {
      if (error instanceof RangeError) {
        throw new IpcRejection('invalid-request', 'research takes two or more attached pages')
      }
      throw error
    }
  })
  // A citation names the answer and the source number only (D-148): main finds the tab, and
  // switches to it only while it shows the page that was read.
  router.handle('chat:open-citation', ({ conversationId, messageId, source }, { senderId }) => {
    const target = owned(senderId, conversationId).citation(messageId, source)
    if (target === null) throw new IpcRejection('invalid-request', 'no such citation')
    if (target.tabId !== null && deps.switchTab(senderId, target.tabId)) {
      return { outcome: 'switched' as const }
    }
    return { outcome: 'moved-on' as const, title: target.title, host: target.host }
  })
  // "Open in a new tab": the address the user attached for the source, from main's record.
  router.handle('chat:open-source', ({ conversationId, messageId, source }, { senderId }) => {
    const url = owned(senderId, conversationId).sourceUrl(messageId, source)
    const href = url === null ? null : safeChatLinkUrl(url)
    if (href === null || !isOpenableUrl(href)) {
      throw new IpcRejection('invalid-request', 'no such source')
    }
    if (tooSoon(senderId, 'open-source')) return { outcome: 'too-soon' as const }
    if (!deps.openLink(senderId, href)) {
      throw new IpcRejection('forbidden', 'not a browser window')
    }
    happened(senderId, 'open-source')
    return { outcome: 'opened' as const }
  })
  // Several tabs (P3-2, D-140): the sender window's own tabs only; main reads each page
  // itself, and a tab id of another window is never found.
  router.handle('chat:list-tabs', ({ conversationId }, { senderId }) => ({
    tabs: deps.pageActions.listTabs(senderId, owned(senderId, conversationId)),
  }))
  router.handle('chat:attach-tabs', async ({ conversationId, tabIds, load }, { senderId }) => ({
    results: await deps.pageActions.attachTabs(
      senderId,
      owned(senderId, conversationId),
      tabIds,
      load,
    ),
  }))
  router.handle('chat:attach-tab-list', ({ conversationId }, { senderId }) => ({
    outcome: deps.pageActions.attachTabList(senderId, owned(senderId, conversationId)),
  }))
  // Page awareness (P2-3, D-120 to D-122): main reads the page of the sender window's active
  // tab itself; the browser UI sends no page data, only the intent.
  router.handle('chat:attach-page', ({ conversationId }, { senderId }) =>
    deps.pageActions.attach(senderId, owned(senderId, conversationId)),
  )
  router.handle('chat:summarize-page', ({ conversationId }, { senderId }) =>
    deps.pageActions.summarize(senderId, owned(senderId, conversationId)),
  )
  router.handle('chat:remove-attachment', ({ conversationId, attachmentId }, { senderId }) => {
    owned(senderId, conversationId).removeAttachment(attachmentId)
  })
  router.handle(
    'chat:confirm-send',
    ({ conversationId, confirmationId, remember }, { senderId }) => {
      const session = owned(senderId, conversationId)
      return { outcome: counted(senderId, session, session.confirm(confirmationId, remember)) }
    },
  )
  router.handle('chat:cancel-send', ({ conversationId, confirmationId }, { senderId }) => {
    owned(senderId, conversationId).cancelConfirmation(confirmationId)
  })
  router.handle('chat:stop', ({ conversationId }, { senderId }) => {
    owned(senderId, conversationId).stop()
  })
  // Regenerating a research answer runs research again: the same once-a-second limit.
  router.handle('chat:regenerate', ({ conversationId }, { senderId }) => {
    const session = owned(senderId, conversationId)
    if (session.lastIsResearch() && tooSoon(senderId, 'research')) {
      return { outcome: 'too-soon' as const }
    }
    return { outcome: counted(senderId, session, session.regenerate()) }
  })
  router.handle('chat:new', (_request, { senderId }) => {
    const session = sessionOf(senderId)
    session.reset()
    return session.snapshot()
  })
  router.handle('chat:list-models', (_request, { senderId }) => {
    sessionOf(senderId)
    return service.listModels()
  })
  router.handle('chat:select-model', ({ conversationId, providerId, modelId }, { senderId }) => {
    const session = owned(senderId, conversationId)
    if (!service.isChoosable({ providerId, modelId })) {
      throw new IpcRejection('invalid-request', 'that model is not available')
    }
    session.selectModel({ providerId, modelId })
    return session.snapshot()
  })
  router.handle('chat:open-link', ({ url }, { senderId }) => {
    // Checked again here: whatever the browser UI sends, only http(s) pages open (D-117).
    const href = safeChatLinkUrl(url)
    if (href === null || !isOpenableUrl(href)) {
      throw new IpcRejection('invalid-request', 'only http(s) links can be opened')
    }
    sessionOf(senderId)
    if (!deps.openLink(senderId, href)) {
      throw new IpcRejection('forbidden', 'not a browser window')
    }
  })
  router.handle('chat:open-settings', (_request, { senderId }) => {
    sessionOf(senderId)
    deps.openSettings(senderId)
  })
  router.handle('chat:copy-text', async ({ text }) => {
    await deps.copyText(text)
  })
}
