import { cleanConversationTitle } from '@shared/chat'
import type { ChatService, HistoryRefusal } from '../../ai/chat/chat-service'
import { IpcRejection, type IpcRouter } from '../router'

export interface ConversationHandlerDeps {
  readonly service: Pick<
    ChatService,
    'session' | 'historyRefusal' | 'conversations' | 'open' | 'rename' | 'remove' | 'count'
  >
}

const REFUSALS: Readonly<Record<HistoryRefusal, string>> = {
  'not-a-window': 'not a browser window',
  private: 'private windows have no saved conversations',
  'not-saving': 'saving AI conversations is turned off',
}

/**
 * Saved conversations (P3-1, D-135 to D-139). The sidebar's list, open, rename and delete are
 * the browser UI's of regular windows only (a private window never sees the list); a
 * conversation id is a random UUID, and one that is not stored is refused. Settings → AI
 * counts and deletes them all.
 */
export function registerConversationHandlers(
  router: IpcRouter,
  deps: ConversationHandlerDeps,
): void {
  const { service } = deps
  const allowed = (senderId: number, mustSave: boolean) => {
    const refusal = service.historyRefusal(senderId, mustSave)
    if (refusal !== null) throw new IpcRejection('forbidden', REFUSALS[refusal])
  }
  const unknown = () => new IpcRejection('invalid-request', 'no such conversation')

  router.handle('chat:list-conversations', ({ query, after }, { senderId }) => {
    // With saving off the list says so (and is empty); a private window is refused.
    allowed(senderId, false)
    return service.conversations(senderId, query, after)
  })
  router.handle('chat:open-conversation', async ({ conversationId }, { senderId }) => {
    allowed(senderId, true)
    const outcome = await service.open(senderId, conversationId)
    if (outcome === 'missing') throw unknown()
    const session = service.session(senderId)
    if (session === undefined) throw new IpcRejection('forbidden', 'not a browser window')
    return { outcome, snapshot: session.snapshot() }
  })
  router.handle('chat:rename-conversation', async ({ conversationId, title }, { senderId }) => {
    allowed(senderId, true)
    if (cleanConversationTitle(title) === '') {
      throw new IpcRejection('invalid-request', 'the title is empty')
    }
    if (!(await service.rename(conversationId, title))) throw unknown()
  })
  router.handle('chat:delete-conversation', async ({ conversationId }, { senderId }) => {
    // Deleting stays possible with saving off (what was stored is still the user's to delete).
    allowed(senderId, false)
    if ((await service.remove({ id: conversationId })) === 0) throw unknown()
  })
  router.handle('ai:count-conversations', async () => ({ count: await service.count() }))
  router.handle('ai:delete-all-conversations', async () => ({
    deleted: await service.remove({ since: null }),
  }))
}
