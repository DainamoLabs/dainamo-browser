import { create } from 'zustand'
import { CHAT_LIMITS, type ChatSendOutcome } from '@shared/chat'
import type {
  ChatModel,
  ChatSnapshot,
  ChatTabChoice,
  ConversationCursor,
  ConversationSummary,
  PageActionResult,
  TabAttachResult,
} from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { pageActionNotice, sendNotice, tabAttachNotice } from '../components/chat/chat-copy'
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
  /** The "Add tabs" picker (P3-2), while it is open. */
  readonly picker: TabPickerState | null
  /** What the sidebar shows: the chat, or the list of saved chats (P3-1). */
  readonly view: 'chat' | 'history'
  readonly history: HistoryState
  /**
   * "Research" is on (P3-3): the next send researches the attached pages with citations.
   * Main offers it only with two or more pages attached (`snapshot.research`).
   */
  readonly researchMode: boolean
  /**
   * A citation whose tab moved on from the page that was read (P3-3, D-148): the answer
   * offers to open what the user attached in a new tab. Main's words, shown as text only.
   */
  readonly citationNotice: CitationNotice | null
}

/** A citation that could not switch to its tab: which answer and source, and what it was. */
export interface CitationNotice {
  readonly messageId: number
  readonly source: number
  readonly title: string
  readonly host: string
}

/** The "Add tabs" picker (P3-2, D-140): this window's tabs as main listed them. */
export interface TabPickerState {
  readonly status: 'loading' | 'ready' | 'failed'
  readonly tabs: readonly ChatTabChoice[]
  /** What the last attach said about a tab (refused, unloaded, …), by tab id. */
  readonly results: Readonly<Record<number, TabAttachResult>>
  /** Main is reading (or loading) tabs. */
  readonly busy: boolean
}

/** The list of saved chats (P3-1, D-138): pages main read, newest first. */
export interface HistoryState {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed'
  /** The search text (the list shows only matching chats). */
  readonly query: string
  /** "Save AI conversations" is on (otherwise nothing is listed). */
  readonly saving: boolean
  readonly items: readonly ConversationSummary[]
  readonly next: ConversationCursor | null
  readonly loadingMore: boolean
  /** Why the last list action failed, shown above the list. */
  readonly error: string | null
}

const EMPTY_HISTORY: HistoryState = {
  status: 'idle',
  query: '',
  saving: true,
  items: [],
  next: null,
  loadingMore: false,
  error: null,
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
  picker: null,
  view: 'chat',
  history: EMPTY_HISTORY,
  researchMode: false,
  citationNotice: null,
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
    // Saved conversations (P3-1): a list on screen reads again.
    bridge.chat.onConversationsChanged(() => {
      if (useChat.getState().view === 'history') void loadHistory()
    }),
  ]
  void refresh()
  return () => {
    for (const stop of stops) stop()
  }
}

/** Shows the chat (not the saved chats' list) and gives its input the focus. */
export function requestInputFocus(): void {
  useChat.setState((state) => ({ focusRequest: state.focusRequest + 1, view: 'chat' }))
}

const conversationId = () => useChat.getState().snapshot?.conversationId

/**
 * Sends a message, with the attachments shown in the composer (main sends them only if they
 * are all still attached and current); the outcome says why not if it was not sent.
 */
export async function sendMessage(text: string): Promise<ChatSendOutcome | 'too-soon' | 'failed'> {
  const { snapshot, researchMode } = useChat.getState()
  const id = snapshot?.conversationId
  if (id === undefined) return 'failed'
  try {
    const attached = snapshot?.attachments.map((attachment) => attachment.id) ?? []
    // Research (P3-3) only when main offers it for exactly these attachments.
    const plan = snapshot?.research ?? null
    const research = researchMode && plan !== null && !plan.blocked
    const { outcome } = research
      ? await bridge.chat.research(id, text, attached)
      : await bridge.chat.send(id, text, attached)
    if (outcome === 'sent') useChat.setState({ researchMode: false })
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

const setPicker = (changes: Partial<TabPickerState>) => {
  useChat.setState((state) =>
    state.picker === null ? {} : { picker: { ...state.picker, ...changes } },
  )
}

/** Lists this window's tabs for the open picker (main reads no page for this). */
async function listPickerTabs(): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  try {
    const { tabs } = await bridge.chat.listTabs(id)
    setPicker({ status: 'ready', tabs })
  } catch (error) {
    log('could not list the tabs', error)
    setPicker({ status: 'failed' })
  }
}

/** Opens "Add tabs" (P3-2): this window's tabs with checkboxes. */
export function openTabPicker(): void {
  setNotice(null)
  useChat.setState({ picker: { status: 'loading', tabs: [], results: {}, busy: false } })
  void listPickerTabs()
}

export function closeTabPicker(): void {
  useChat.setState({ picker: null })
}

/**
 * Attaches tabs of this window (P3-2): main reads each page (loading an unloaded one first
 * only with `load`, the user's "Load and attach"). The picker closes once every tab was
 * attached; otherwise it stays open and says why for the others.
 */
export async function attachTabs(tabIds: readonly number[], load: boolean): Promise<void> {
  const id = conversationId()
  const { picker } = useChat.getState()
  if (id === undefined || tabIds.length === 0 || picker?.busy === true) return
  setPicker({ busy: true })
  try {
    const { results } = await bridge.chat.attachTabs(id, tabIds, load)
    const failed = results.filter((result) => result.outcome !== 'attached')
    if (failed.length === 0 && useChat.getState().picker !== null) {
      closeTabPicker()
      requestInputFocus()
      return
    }
    useChat.setState((state) =>
      state.picker === null
        ? {}
        : {
            picker: {
              ...state.picker,
              busy: false,
              results: {
                ...state.picker.results,
                ...Object.fromEntries(results.map((result) => [result.tabId, result])),
              },
            },
          },
    )
    void listPickerTabs()
  } catch (error) {
    log('could not attach the tabs', error)
    setPicker({ busy: false })
    setNotice(pageActionNotice('failed'))
    void refresh()
  }
}

/** "Attach again" on a stale tab chip: reads that tab's page again (P3-2). */
export async function reattachTab(tabId: number): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  setNotice(null)
  try {
    const { results } = await bridge.chat.attachTabs(id, [tabId], false)
    const [result] = results
    if (result !== undefined && result.outcome !== 'attached') setNotice(tabAttachNotice(result))
  } catch (error) {
    log('could not attach the tab again', error)
    setNotice(pageActionNotice('failed'))
    void refresh()
  }
}

/** "My open tabs" (P3-2): attaches this window's tab titles and stripped addresses. */
export async function attachTabList(): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  setNotice(null)
  try {
    const { outcome } = await bridge.chat.attachTabList(id)
    if (outcome === 'empty') setNotice('This window has no web pages to list.')
    else requestInputFocus()
  } catch (error) {
    log('could not attach the tab list', error)
    setNotice('Could not list the tabs. Try again.')
    void refresh()
  }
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
    if (outcome === 'sent') useChat.setState({ researchMode: false })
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
  bridge.chat
    .regenerate(id)
    .then(({ outcome }) => {
      if (outcome === 'too-soon') setNotice(sendNotice('too-soon'))
    })
    .catch((error: unknown) => {
      log('could not regenerate the answer', error)
      void refresh()
    })
}

/** Turns "Research" on or off for the next send (P3-3). */
export function setResearchMode(on: boolean): void {
  useChat.setState({ researchMode: on })
}

/**
 * A citation or a source in an answer's list, clicked (P3-3, D-148): main switches to its tab
 * if it still shows the page that was read; otherwise the answer offers to open what the user
 * attached. Only the answer's id and the source's number are sent.
 */
export async function openCitation(messageId: number, source: number): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  try {
    const result = await bridge.chat.openCitation(id, messageId, source)
    useChat.setState({
      citationNotice:
        result.outcome === 'switched'
          ? null
          : { messageId, source, title: result.title, host: result.host },
    })
  } catch (error) {
    log('could not open a citation', error)
    void refresh()
  }
}

/** "Open in a new tab" for a citation whose tab moved on: main opens the attached address. */
export async function openCitationSource(messageId: number, source: number): Promise<void> {
  const id = conversationId()
  if (id === undefined) return
  try {
    const { outcome } = await bridge.chat.openSource(id, messageId, source)
    if (outcome === 'opened') useChat.setState({ citationNotice: null })
    else setNotice('Wait a moment before opening another source.')
  } catch (error) {
    log('could not open a source', error)
  }
}

export function dismissCitationNotice(): void {
  useChat.setState({ citationNotice: null })
}

export function newChat(): void {
  bridge.chat
    .newChat()
    .then((snapshot) => {
      useChat.setState({
        snapshot,
        view: 'chat',
        picker: null,
        citationNotice: null,
        researchMode: false,
      })
      requestInputFocus()
    })
    .catch((error: unknown) => {
      log('could not start a new chat', error)
    })
}

const setHistory = (changes: Partial<HistoryState>) => {
  useChat.setState((state) => ({ history: { ...state.history, ...changes } }))
}

/** Each read of the list gets a number: only the latest one's answer is shown. */
let historyRequest = 0

/** Reads the first page of the saved chats (matching the search text). */
export async function loadHistory(): Promise<void> {
  const request = (historyRequest += 1)
  const { query, status } = useChat.getState().history
  // Keep what is shown while it is read again; say "Loading" only the first time.
  if (status !== 'ready') setHistory({ status: 'loading' })
  try {
    const page = await bridge.chat.listConversations(query.trim() === '' ? undefined : query)
    if (request !== historyRequest) return
    setHistory({
      status: 'ready',
      saving: page.saving,
      items: page.conversations,
      next: page.next,
      loadingMore: false,
      error: null,
    })
  } catch (error) {
    if (request !== historyRequest) return
    log('could not list the saved chats', error)
    setHistory({ status: 'failed', loadingMore: false })
  }
}

/** Reads the next page of the list. */
export async function loadMoreHistory(): Promise<void> {
  const { history } = useChat.getState()
  if (history.next === null || history.loadingMore) return
  const request = historyRequest
  setHistory({ loadingMore: true })
  try {
    const page = await bridge.chat.listConversations(
      history.query.trim() === '' ? undefined : history.query,
      history.next,
    )
    if (request !== historyRequest) return
    const seen = new Set(history.items.map((item) => item.id))
    setHistory({
      items: [...history.items, ...page.conversations.filter((item) => !seen.has(item.id))],
      next: page.next,
      loadingMore: false,
    })
  } catch (error) {
    log('could not list more saved chats', error)
    setHistory({ loadingMore: false, error: 'More chats could not be loaded.' })
  }
}

let searchTimer: ReturnType<typeof setTimeout> | null = null

/** The search text changed: the list is read again shortly (not on every key). */
export function setHistoryQuery(query: string): void {
  setHistory({ query })
  if (searchTimer !== null) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    void loadHistory()
  }, 150)
}

/** Shows the list of saved chats, or the chat again. */
export function showHistory(show: boolean): void {
  useChat.setState({ view: show ? 'history' : 'chat' })
  if (show) {
    setHistory({ error: null })
    void loadHistory()
  } else {
    requestInputFocus()
  }
}

/** Opens a saved chat here; one open in another window moves here (D-138). */
export async function openConversation(id: string): Promise<void> {
  try {
    const { outcome, snapshot } = await bridge.chat.openConversation(id)
    if (outcome === 'busy') {
      setHistory({
        error: 'That chat is answering in another window. Try again when the answer ends.',
      })
      return
    }
    useChat.setState({
      snapshot,
      view: 'chat',
      notice: null,
      citationNotice: null,
      researchMode: false,
    })
    requestInputFocus()
  } catch (error) {
    log('could not open a saved chat', error)
    setHistory({ error: 'That chat could not be opened. It may have been deleted.' })
    void loadHistory()
  }
}

export async function renameConversation(id: string, title: string): Promise<boolean> {
  try {
    await bridge.chat.renameConversation(id, title)
    setHistory({
      items: useChat
        .getState()
        .history.items.map((item) => (item.id === id ? { ...item, title: title.trim() } : item)),
    })
    void loadHistory()
    return true
  } catch (error) {
    log('could not rename a saved chat', error)
    setHistory({ error: 'The chat could not be renamed.' })
    return false
  }
}

export async function deleteConversation(id: string): Promise<boolean> {
  try {
    await bridge.chat.deleteConversation(id)
    setHistory({ items: useChat.getState().history.items.filter((item) => item.id !== id) })
    void loadHistory()
    return true
  } catch (error) {
    log('could not delete a saved chat', error)
    setHistory({ error: 'The chat could not be deleted.' })
    void loadHistory()
    return false
  }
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
