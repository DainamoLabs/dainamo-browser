import { create } from 'zustand'
import { CHAT_LIMITS, type ChatSendOutcome } from '@shared/chat'
import type { ChatModel, ChatSnapshot, PageActionResult } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { pageActionNotice, sendNotice } from '../components/chat/chat-copy'
import { applyDelta } from './chat-deltas'
import { applyHubChange, forgetHubStates } from './hub'
import { openSidebarHere } from './sidebar'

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
  /** Why a new-tab question is not in the input (it did not fit beside the draft). */
  readonly draftNotice: string | null
  /** Why the last action did nothing, under the input (`id` changes with each notice). */
  readonly notice: { readonly text: string; readonly id: number } | null
  /** The draft a confirmation is holding back (P2-3): cleared once it is sent. */
  readonly heldDraft: string | null
  /** A page is being read for "Ask about this page" or "Summarize". */
  readonly readingPage: boolean
}

/** Mirror of main's chat for this window (D-115): main owns it, the sidebar renders it. */
export const useChat = create<ChatStore>(() => ({
  snapshot: null,
  models: { status: 'idle' },
  focusRequest: 0,
  linkPreview: null,
  draft: '',
  draftNotice: null,
  notice: null,
  heldDraft: null,
  readingPage: false,
}))

/**
 * A new-tab question that could not be sent (D-125): it becomes the input's text when the
 * input is empty, else it goes on a new line after what the user typed. If both do not fit
 * the input's limit, the draft stays as it is and the input says the question was not added.
 * Text is never replaced.
 */
export function queueDraft(question: string): void {
  const { draft } = useChat.getState()
  if (draft.trim() === '') {
    useChat.setState({ draft: question, draftNotice: null })
    return
  }
  const joined = `${draft}\n${question}`
  if (joined.length <= CHAT_LIMITS.maxInputLength) {
    useChat.setState({ draft: joined, draftNotice: null })
  } else {
    useChat.setState({
      notice: null,
      draftNotice:
        'Your question from the new tab did not fit after the text here. Send or shorten this message, then ask again.',
    })
  }
}

let noticeId = 0

/** Shows `text` under the input (null clears it). */
export function setNotice(text: string | null): void {
  noticeId += 1
  useChat.setState({ notice: text === null ? null : { text, id: noticeId } })
}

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
    bridge.chat.onFocusInput(({ draft, open }) => {
      // Ask AI from a private window's new tab opens the sidebar here only (D-128).
      if (open === true) openSidebarHere()
      // A new-tab question that could not be sent waits here (D-125).
      if (draft !== undefined) queueDraft(draft)
      requestInputFocus()
    }),
    // A context menu action ended without a message or a confirmation to show (P2-3).
    bridge.chat.onNotice((result) => {
      setNotice(pageActionNotice(result))
    }),
    // Providers or the default changed (P2-1, D-110): the list shown is out of date. It is
    // not listed again until the user opens the picker (listing contacts the providers).
    bridge.ai.onModelsChanged(() => {
      useChat.setState({ models: { status: 'idle' } })
      forgetHubStates()
    }),
    // LLM Hub (P2-5): a start, stop or restart, or the wait after a start, changed a state.
    bridge.ai.onHubChanged(applyHubChange),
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

/**
 * Sends a message, with the attachment shown in the composer if there is one (main sends it
 * only if it is still current); the outcome says why not if it was not sent.
 */
export async function sendMessage(text: string): Promise<ChatSendOutcome | 'failed'> {
  const snapshot = useChat.getState().snapshot
  const id = snapshot?.conversationId
  if (id === undefined) return 'failed'
  try {
    const { outcome } = await bridge.chat.send(id, text, snapshot?.attachment?.id)
    // A confirmation holds the message back: the draft stays until it is sent.
    useChat.setState({ heldDraft: outcome === 'needs-confirmation' ? text : null })
    return outcome
  } catch (error) {
    log('could not send a message', error)
    // The conversation may have been replaced (a new chat): re-read it.
    void refresh()
    return 'failed'
  }
}

/** Runs a page action (attach, summarize), showing what happened. */
async function pageAction(
  run: (conversationId: string) => Promise<PageActionResult>,
): Promise<void> {
  const id = conversationId()
  if (id === undefined || useChat.getState().readingPage) return
  useChat.setState({ readingPage: true })
  setNotice(null)
  try {
    setNotice(pageActionNotice(await run(id)))
  } catch (error) {
    log('could not read the page', error)
    setNotice(pageActionNotice('failed'))
    void refresh()
  } finally {
    useChat.setState({ readingPage: false })
  }
}

/** "Ask about this page": main reads the active tab's page and attaches it (P2-3). */
export function attachPage(): Promise<void> {
  return pageAction(async (id) => {
    const result = await bridge.chat.attachPage(id)
    if (result.outcome === 'attached') requestInputFocus()
    return result
  })
}

/** "Summarize this page": attaches the active tab's page and sends a fixed request. */
export function summarizePage(): Promise<void> {
  return pageAction((id) => bridge.chat.summarizePage(id))
}

export function removeAttachment(attachmentId: number): void {
  const id = conversationId()
  if (id === undefined) return
  bridge.chat.removeAttachment(id, attachmentId).catch((error: unknown) => {
    log('could not remove the attachment', error)
    void refresh()
  })
}

/** The user's answer to "Send this page's text to …?" (D-122). */
export async function confirmSend(confirmationId: number, remember: boolean): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  try {
    const { outcome } = await bridge.chat.confirmSend(id, confirmationId, remember)
    const { heldDraft, draft } = useChat.getState()
    if (outcome === 'sent' && heldDraft !== null && draft === heldDraft) setDraft('')
    if (outcome !== 'needs-confirmation') useChat.setState({ heldDraft: null })
    setNotice(sendNotice(outcome))
  } catch (error) {
    log('could not send after the confirmation', error)
    setNotice(sendNotice('failed'))
    void refresh()
  }
}

export function cancelSend(confirmationId: number): void {
  const id = conversationId()
  if (id === undefined) return
  useChat.setState({ heldDraft: null })
  requestInputFocus()
  bridge.chat.cancelSend(id, confirmationId).catch((error: unknown) => {
    log('could not cancel the send', error)
    void refresh()
  })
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
  useChat.setState({ draft, draftNotice: null })
}
