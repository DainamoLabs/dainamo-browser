import { randomUUID } from 'node:crypto'
import { CHAT_LIMITS } from '@shared/chat'
import type {
  ChatDelta,
  ChatModelListing,
  ChatSnapshot,
  ConversationCursor,
  ConversationList,
  ConversationOpenOutcome,
} from '@shared/ipc/contract'
import { cleanConversationTitle } from '@shared/chat'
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
import type { ConversationStore } from './conversation-store'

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
  /** Research's page text per request (P3-3): the e2e override only (D-149). */
  readonly researchBudget?: number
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
  /**
   * Saved conversations (P3-1, D-135): regular windows' chats are written to `store` while
   * `saving()` (the "Save AI conversations" setting) is on. Without it nothing is saved.
   */
  readonly history?: {
    readonly store: ConversationStore
    readonly saving: () => boolean
  }
  /** The saved conversations changed: regular windows' lists read again. */
  readonly emitConversationsChanged?: (uiId: number) => void
}

/** Why a window cannot use the saved conversations. */
export type HistoryRefusal = 'not-a-window' | 'private' | 'not-saving'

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
  /**
   * Whether window `uiId` may list, open and rename saved conversations: a regular window,
   * with saving on (`mustSave`). Null if it may.
   */
  historyRefusal(uiId: number, mustSave: boolean): HistoryRefusal | null
  /** A page of window `uiId`'s list (the caller checked `historyRefusal`). */
  conversations(
    uiId: number,
    query: string | undefined,
    after: ConversationCursor | undefined,
  ): Promise<ConversationList>
  /**
   * Opens saved conversation `id` in window `uiId` (the caller checked `historyRefusal`). One
   * open in another regular window moves here, unless an answer streams there (`busy`, D-138).
   * `missing`: not stored (unknown, or deleted meanwhile).
   */
  open(uiId: number, id: string): Promise<ConversationOpenOutcome | 'missing'>
  /** Renames a saved conversation (the title is cleaned; false if empty or not stored). */
  rename(id: string, title: string): Promise<boolean>
  /**
   * Deletes saved conversations: those with activity at or after `since` (all for null), or
   * the one `id`. Windows showing one get a new, empty chat. Resolves with how many were
   * stored.
   */
  remove(which: { readonly id: string } | { readonly since: number | null }): Promise<number>
  count(): Promise<number>
  /** The conversations regular windows show now (the cap never deletes them). */
  openConversationIds(): ReadonlySet<string>
  /** "Save AI conversations" was turned on or off. */
  savingChanged(): void
  dispose(): void
}

interface WindowChat {
  readonly session: ChatSession
  readonly deltas: DeltaCoalescer
  /** Decided when the chat is created: a window never changes kind (D-139). */
  readonly isPrivate: boolean
  readonly saving: SavingState
}

/**
 * What saving knows of one regular window's chat (D-135). A conversation that gains a message
 * while saving is off is `held`: the sidebar said it is not kept, so it is never saved, even
 * when saving is turned on again. New chat or opening another one ends that.
 */
interface SavingState {
  /** The conversation that is not kept, or null. */
  held: string | null
  /** When saving was turned off: the conversation and its last message id then. */
  offAt: { readonly id: string; readonly lastMessageId: number } | null
}

/**
 * Saving is off and `snapshot` changed: if its conversation gained a message since saving was
 * turned off (or it is another conversation), it is held: not kept, ever (D-135).
 */
function hold(saving: SavingState, snapshot: ChatSnapshot): void {
  const last = snapshot.messages.at(-1)?.id
  if (last === undefined || saving.held === snapshot.conversationId) return
  const off = saving.offAt
  if (off?.id !== snapshot.conversationId || off.lastMessageId !== last) {
    saving.held = snapshot.conversationId
  }
}

/**
 * The AI sidebar's chats (D-115): one conversation per browser window, a shared cap on
 * streaming answers, and the window's snapshot and coalesced deltas sent to its own browser
 * UI only. Regular windows' conversations are saved while "Save AI conversations" is on
 * (P3-1, D-135); private windows' are never saved, listed or given a saved one (D-139), and
 * log through the private logger.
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

  /** Regular windows' chats (the only ones ever saved or given a saved conversation). */
  const regularChats = () => [...chats.entries()].filter(([, chat]) => !chat.isPrivate)

  const create = (uiId: number): WindowChat => {
    const isPrivate = deps.isPrivate(uiId)
    // A private window's chat never reaches the store (D-139): not written, not listed.
    const history = isPrivate ? undefined : deps.history
    const saving: SavingState = { held: null, offAt: null }
    /** Whether the window's conversation is saved now. */
    const kept = () =>
      history !== undefined && history.saving() && saving.held !== session.conversationId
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
        const snapshot = session.snapshot()
        if (history !== undefined && !history.saving()) hold(saving, snapshot)
        deps.emitState(uiId, snapshot)
        // Saved in batches, never per delta (deltas do not call this, D-136).
        if (kept()) history?.store.schedule(uiId, () => session.record())
      },
      onDelta: (delta) => {
        deltas.push(delta)
      },
      ...(history !== undefined && {
        saved: kept,
        onReplace: (previous) => {
          if (history.saving() && saving.held !== previous.id) history.store.write(previous)
        },
      }),
      newConversationId: randomUUID,
      log: isPrivate ? privateLogger(log) : log,
      ...(deps.page !== undefined && {
        page: {
          isCurrent: (source) => deps.page?.isCurrent(uiId, source) ?? false,
          originOf: (providerId) => deps.page?.originOf(providerId) ?? null,
          consented: (providerId, origin, kind) =>
            deps.page?.consented(providerId, origin, kind) ?? false,
          remember: (providerId, origin, kind) => {
            deps.page?.remember(providerId, origin, kind)
          },
        },
      }),
      ...(deps.limits !== undefined && { limits: deps.limits }),
      ...(deps.timeouts !== undefined && { timeouts: deps.timeouts }),
      ...(deps.researchBudget !== undefined && { researchBudget: deps.researchBudget }),
    })
    // Created while saving is off: whatever it gains is not kept.
    if (history !== undefined && !history.saving()) {
      saving.offAt = { id: session.conversationId, lastMessageId: 0 }
    }
    return { session, deltas, isPrivate, saving }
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

  /** Tells every regular window's list that the saved conversations changed. */
  const conversationsChanged = () => {
    if (deps.emitConversationsChanged === undefined) return
    for (const [uiId] of regularChats()) deps.emitConversationsChanged(uiId)
  }

  /** The regular window showing conversation `id`, if any. */
  const showing = (id: string) =>
    regularChats().find(([, chat]) => chat.session.conversationId === id)

  const store = () => {
    const history = deps.history
    if (history === undefined) throw new Error('saved conversations are not set up')
    return history.store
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
      // Disposing writes the conversation's final state (a streaming answer as stopped).
      chat.session.dispose()
      deps.history?.store.unschedule(uiId)
      chat.deltas.dispose()
    },

    historyRefusal(uiId, mustSave) {
      if (!deps.isWindow(uiId) || deps.history === undefined) return 'not-a-window'
      if (chats.get(uiId)?.isPrivate ?? deps.isPrivate(uiId)) return 'private'
      if (mustSave && !deps.history.saving()) return 'not-saving'
      return null
    },

    async conversations(uiId, query, after) {
      const history = deps.history
      if (history?.saving() !== true) {
        return { saving: false, conversations: [], next: null }
      }
      // What windows changed in the last second is listed too.
      history.store.flush()
      const page = await history.store.list(query === '' ? undefined : query, after)
      const current = chats.get(uiId)?.session.conversationId
      const elsewhere = new Set(
        regularChats()
          .filter(([other]) => other !== uiId)
          .map(([, chat]) => chat.session.conversationId),
      )
      return {
        saving: true,
        conversations: page.rows.map((row) => ({
          ...row,
          current: row.id === current,
          openElsewhere: elsewhere.has(row.id),
        })),
        next: page.next,
      }
    },

    async open(uiId, id) {
      const target = session(uiId)
      if (target === undefined) return 'missing'
      if (target.conversationId === id) return 'opened'
      // One conversation is never open in two windows (D-138): it moves here, unless the
      // other window is answering in it.
      const other = showing(id)
      if (other !== undefined) {
        if (other[1].session.snapshot().streaming) return 'busy'
        // Replacing it there writes its last state first.
        other[1].session.reset()
      }
      store().flush()
      const restored = await store().load(id)
      if (restored === null) return 'missing'
      // Another window may have opened it while it was read.
      if (showing(id) !== undefined) return 'busy'
      target.restore(restored)
      return 'opened'
    },

    async rename(id, title) {
      const cleaned = cleanConversationTitle(title)
      if (cleaned === '') return false
      store().flush()
      if (!(await store().rename(id, cleaned))) return false
      showing(id)?.[1].session.rename(cleaned)
      return true
    },

    async remove(which) {
      const history = store()
      history.flush()
      const removed =
        'id' in which
          ? await history.remove([which.id])
          : which.since === null
            ? await history.removeAll()
            : await history.remove(await history.idsUpdatedSince(which.since))
      if (removed.length === 0) return 0
      // Windows showing one start a new chat; the store no longer writes deleted ones.
      const gone = new Set(removed)
      for (const [, chat] of regularChats()) {
        if (gone.has(chat.session.conversationId)) chat.session.reset()
      }
      return removed.length
    },

    count() {
      // What windows changed in the last second counts too.
      store().flush()
      return store().count()
    },

    openConversationIds: () =>
      new Set(regularChats().map(([, chat]) => chat.session.conversationId)),

    savingChanged() {
      const history = deps.history
      if (history === undefined) return
      const on = history.saving()
      if (!on) history.store.unscheduleAll()
      for (const [uiId, chat] of regularChats()) {
        const { session: current, saving } = chat
        if (on) {
          saving.offAt = null
          // Turned on: what the windows show now is saved, but never a chat held while off.
          if (saving.held !== current.conversationId) {
            history.store.schedule(uiId, () => current.record())
          }
        } else if (saving.offAt === null) {
          const snapshot = current.snapshot()
          saving.offAt = {
            id: current.conversationId,
            lastMessageId: snapshot.messages.at(-1)?.id ?? 0,
          }
          // Its state now, an answer still streaming as stopped: no marker is left behind.
          if (saving.held !== current.conversationId) history.store.write(current.record(true))
        }
        deps.emitState(uiId, current.snapshot())
      }
      conversationsChanged()
    },

    dispose() {
      stopListening()
      stopPlaces?.()
      for (const chat of chats.values()) {
        // Writes each conversation's final state before storage closes.
        chat.session.dispose()
        chat.deltas.dispose()
      }
      chats.clear()
      deps.history?.store.dispose()
    },
  }
}
