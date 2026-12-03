import { randomUUID } from 'node:crypto'
import { CHAT_LIMITS } from '@shared/chat'
import type { ChatDelta, ChatModelListing, ChatSnapshot } from '@shared/ipc/contract'
import { privateLogger, type Logger } from '../../logging'
import type { ModelListing } from '../model-listing'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import type { PageSource } from '../page/page-text'
import {
  createChatSession,
  type ChatLimits,
  type ChatSession,
  type ChatTimeouts,
  type PageAccess,
  type StreamGate,
} from './chat-session'
import { createDeltaCoalescer, DELTA_INTERVAL_MS, type DeltaCoalescer } from './delta-coalescer'
import { createModelCatalog } from './model-catalog'

export interface ChatServiceDeps {
  readonly registry: ModelRegistry
  /** P2-1's listing of the enabled providers' models (its cache is the only one, D-110). */
  readonly listing: Pick<ModelListing, 'available'>
  /** Whether `uiId` is a browser window's UI (sessions exist only for those). */
  readonly isWindow: (uiId: number) => boolean
  readonly isPrivate: (uiId: number) => boolean
  readonly emitState: (uiId: number, snapshot: ChatSnapshot) => void
  readonly emitDelta: (uiId: number, delta: ChatDelta) => void
  readonly log: Logger
  readonly limits?: Partial<ChatLimits>
  readonly timeouts?: Partial<ChatTimeouts>
  readonly maxConcurrentStreams?: number
  readonly deltaIntervalMs?: number
  /**
   * Subscribes to a model's place changing (an LLM Hub config's host, D-130): sessions then
   * re-describe their model, so labels and the page text confirmation follow at once.
   */
  readonly onModelPlacesChanged?: (listener: () => void) => () => void
  /** Page awareness (P2-3): whether attached pages are current, and "Don't ask again". */
  readonly page?: {
    /** Whether window `uiId`'s tab still shows the page `source` was read from. */
    isCurrent(uiId: number, source: PageSource): boolean
  } & Omit<PageAccess, 'isCurrent'>
}

export interface ChatService {
  /** The window's conversation, created on first use; undefined for anything but a window. */
  session(uiId: number): ChatSession | undefined
  /** The window's conversation if `conversationId` is its current one, else undefined. */
  owned(uiId: number, conversationId: string): ChatSession | undefined
  listModels(): Promise<ChatModelListing>
  /** Whether the picker may choose `selection` (listed, or the default). */
  isChoosable(selection: ModelSelection): boolean
  /** Streams running now, all windows together. */
  readonly streaming: () => number
  /** Whether an answer is streaming from `selection` in some window (LLM Hub's Stop, P2-5). */
  isStreamingFrom(selection: ModelSelection): boolean
  /** The window's tabs changed: an attached page may have gone stale. */
  pagesChanged(uiId: number): void
  /** The window closed (or its UI is gone): its conversation ends. */
  windowClosed(uiId: number): void
  dispose(): void
}

interface WindowChat {
  readonly session: ChatSession
  readonly deltas: DeltaCoalescer
}

/**
 * The AI sidebar's chats (D-115): one conversation per browser window, in memory only, a
 * shared cap on streaming answers, and the window's snapshot and coalesced deltas sent to
 * its own browser UI only. Private windows log through the private logger.
 */
export function createChatService(deps: ChatServiceDeps): ChatService {
  const { registry, log } = deps
  const chats = new Map<number, WindowChat>()
  const catalog = createModelCatalog({ registry, listing: deps.listing })
  const maxStreams = deps.maxConcurrentStreams ?? CHAT_LIMITS.maxConcurrentStreams
  let streams = 0
  const gate: StreamGate = {
    acquire() {
      if (streams >= maxStreams) return null
      streams += 1
      let released = false
      return () => {
        if (released) return
        released = true
        streams -= 1
      }
    },
  }

  const create = (uiId: number): WindowChat => {
    const isPrivate = deps.isPrivate(uiId)
    const deltas = createDeltaCoalescer((delta) => {
      deps.emitDelta(uiId, delta)
    }, deps.deltaIntervalMs ?? DELTA_INTERVAL_MS)
    const session: ChatSession = createChatSession({
      registry,
      describe: (selection) => catalog.describe(selection),
      isPrivate,
      gate,
      onChange: () => {
        // The snapshot carries every pending delta's text.
        deltas.discard()
        deps.emitState(uiId, session.snapshot())
      },
      onDelta: (delta) => {
        deltas.push(delta)
      },
      newConversationId: randomUUID,
      log: isPrivate ? privateLogger(log) : log,
      ...(deps.page !== undefined && {
        page: {
          isCurrent: (source) => deps.page?.isCurrent(uiId, source) ?? false,
          originOf: (providerId) => deps.page?.originOf(providerId) ?? null,
          consented: (providerId, origin) => deps.page?.consented(providerId, origin) ?? false,
          remember: (providerId, origin) => {
            deps.page?.remember(providerId, origin)
          },
        },
      }),
      ...(deps.limits !== undefined && { limits: deps.limits }),
      ...(deps.timeouts !== undefined && { timeouts: deps.timeouts }),
    })
    return { session, deltas }
  }

  // Connections, enabled providers or the default changed (not a rename, D-110): sessions
  // re-check their model. Nothing is listed again until the user opens the picker.
  const stopListening = registry.onChange(() => {
    catalog.clear()
    for (const chat of chats.values()) chat.session.modelsChanged()
  })
  // A model now goes elsewhere (LLM Hub, D-130): the same re-check, without forgetting names.
  const stopPlaces = deps.onModelPlacesChanged?.(() => {
    for (const chat of chats.values()) chat.session.modelsChanged()
  })

  const session = (uiId: number) => {
    if (!deps.isWindow(uiId)) return undefined
    let chat = chats.get(uiId)
    if (chat === undefined) {
      chat = create(uiId)
      chats.set(uiId, chat)
    }
    return chat.session
  }

  return {
    session,
    owned(uiId, conversationId) {
      const found = chats.get(uiId)?.session
      return found?.conversationId === conversationId ? found : undefined
    },
    listModels: () => catalog.list(),
    isChoosable: (selection) => catalog.isChoosable(selection),
    streaming: () => streams,
    isStreamingFrom(selection) {
      for (const chat of chats.values()) {
        const snapshot = chat.session.snapshot()
        if (!snapshot.streaming) continue
        const model = snapshot.messages.at(-1)?.model
        if (model?.providerId === selection.providerId && model.modelId === selection.modelId) {
          return true
        }
      }
      return false
    },
    pagesChanged(uiId) {
      chats.get(uiId)?.session.pagesChanged()
    },
    windowClosed(uiId) {
      const chat = chats.get(uiId)
      if (chat === undefined) return
      chats.delete(uiId)
      chat.session.dispose()
      chat.deltas.dispose()
    },
    dispose() {
      stopListening()
      stopPlaces?.()
      for (const chat of chats.values()) {
        chat.session.dispose()
        chat.deltas.dispose()
      }
      chats.clear()
    },
  }
}
