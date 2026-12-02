import { create } from 'zustand'
import type { ChatSendOutcome } from '@shared/chat'
import type { ChatModel, ChatSnapshot } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { applyDelta } from './chat-deltas'

export type ModelListState =
  | { readonly status: 'idle' | 'loading' | 'failed' }
  | {
      readonly status: 'ready'
      readonly models: readonly ChatModel[]
      readonly failed: readonly string[]
    }

interface ChatStore {
  /** Main's latest snapshot of this window's chat, with deltas appended. */
  readonly snapshot: ChatSnapshot | null
  readonly models: ModelListState
  /** Bumped when the input should take the focus (the sidebar shortcut). */
  readonly focusRequest: number
  /** The link under the pointer or focus in an answer: its URL is shown (D-117). */
  readonly linkPreview: string | null
  /** What the user is typing (kept while the sidebar is closed). */
  readonly draft: string
}

/** Mirror of main's chat for this window (D-115): main owns it, the sidebar renders it. */
export const useChat = create<ChatStore>(() => ({
  snapshot: null,
  models: { status: 'idle' },
  focusRequest: 0,
  linkPreview: null,
  draft: '',
}))

const log = (what: string, error: unknown) => {
  console.error(`[chat] ${what}`, error)
}

let refreshing: Promise<void> | null = null

/** Replaces the mirror with main's snapshot (after a gap in the deltas, or at start). */
function refresh(): Promise<void> {
  refreshing ??= bridge.chat
    .getState()
    .then((snapshot) => {
      useChat.setState({ snapshot })
    })
    .catch((error: unknown) => {
      log('could not read the chat', error)
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

/** Keeps the mirror in step with main. Returns a cleanup function. */
export function syncChat(): () => void {
  const stops = [
    bridge.chat.onStateChanged((snapshot) => {
      useChat.setState({ snapshot })
    }),
    bridge.chat.onDelta((delta) => {
      const next = applyDelta(useChat.getState().snapshot, delta)
      if (next === null) void refresh()
      else useChat.setState({ snapshot: next })
    }),
    bridge.chat.onFocusInput(() => {
      requestInputFocus()
    }),
    // Providers or the default changed (P2-1, D-110): the list shown is out of date. It is
    // not listed again until the user opens the picker (listing contacts the providers).
    bridge.ai.onModelsChanged(() => {
      useChat.setState({ models: { status: 'idle' } })
    }),
  ]
  void refresh()
  return () => {
    for (const stop of stops) stop()
  }
}

export function requestInputFocus(): void {
  useChat.setState((state) => ({ focusRequest: state.focusRequest + 1 }))
}

const conversationId = () => useChat.getState().snapshot?.conversationId

/** Sends a message; the outcome says why not if it was not sent. */
export async function sendMessage(text: string): Promise<ChatSendOutcome | 'failed'> {
  const id = conversationId()
  if (id === undefined) return 'failed'
  try {
    const { outcome } = await bridge.chat.send(id, text)
    return outcome
  } catch (error) {
    log('could not send a message', error)
    // The conversation may have been replaced (a new chat): re-read it.
    void refresh()
    return 'failed'
  }
}

export function stopAnswer(): void {
  const id = conversationId()
  if (id === undefined) return
  bridge.chat.stop(id).catch((error: unknown) => {
    log('could not stop the answer', error)
    void refresh()
  })
}

export function regenerateAnswer(): void {
  const id = conversationId()
  if (id === undefined) return
  bridge.chat.regenerate(id).catch((error: unknown) => {
    log('could not regenerate the answer', error)
    void refresh()
  })
}

export function newChat(): void {
  bridge.chat
    .newChat()
    .then((snapshot) => {
      useChat.setState({ snapshot })
      requestInputFocus()
    })
    .catch((error: unknown) => {
      log('could not start a new chat', error)
    })
}

/** Lists the models (opening the picker is the user's request to ask the providers). */
export function loadModels(): void {
  useChat.setState({ models: { status: 'loading' } })
  bridge.chat
    .listModels()
    .then(({ models, failed }) => {
      useChat.setState({ models: { status: 'ready', models, failed } })
    })
    .catch((error: unknown) => {
      log('could not list the models', error)
      useChat.setState({ models: { status: 'failed' } })
    })
}

export function selectModel(model: ChatModel): void {
  const id = conversationId()
  if (id === undefined) return
  bridge.chat
    .selectModel(id, model.providerId, model.modelId)
    .then((snapshot) => {
      useChat.setState({ snapshot })
    })
    .catch((error: unknown) => {
      log('could not choose the model', error)
    })
}

export function openChatLink(url: string): void {
  bridge.chat.openLink(url).catch((error: unknown) => {
    log('could not open a link', error)
  })
}

export function openModelSettings(): void {
  bridge.chat.openSettings().catch((error: unknown) => {
    log('could not open the settings', error)
  })
}

export function copyChatText(text: string): Promise<boolean> {
  return bridge.chat.copyText(text).then(
    () => true,
    (error: unknown) => {
      log('could not copy', error)
      return false
    },
  )
}

export function setLinkPreview(url: string | null): void {
  if (useChat.getState().linkPreview !== url) useChat.setState({ linkPreview: url })
}

export function setDraft(draft: string): void {
  useChat.setState({ draft })
}
