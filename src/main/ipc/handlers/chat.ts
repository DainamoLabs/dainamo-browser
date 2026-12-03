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
export function registerChatHandlers(router: IpcRouter, deps: ChatHandlerDeps): void {
  const { service } = deps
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
    ({ conversationId, confirmationId, remember }, { senderId }) => ({
      outcome: owned(senderId, conversationId).confirm(confirmationId, remember),
    }),
  )
  router.handle('chat:cancel-send', ({ conversationId, confirmationId }, { senderId }) => {
    owned(senderId, conversationId).cancelConfirmation(confirmationId)
  })
  router.handle('chat:stop', ({ conversationId }, { senderId }) => {
    owned(senderId, conversationId).stop()
  })
  router.handle('chat:regenerate', ({ conversationId }, { senderId }) => ({
    outcome: owned(senderId, conversationId).regenerate(),
  }))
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
