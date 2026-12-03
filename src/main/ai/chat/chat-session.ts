import type { ChatErrorCode, ChatRequest, ModelProvider } from '@core/ai/types'
import {
  CHAT_LIMITS,
  CHAT_TIMEOUTS,
  cleanChatLabel,
  cleanConversationTitle,
  CONSENT_KINDS,
  conversationTitleFrom,
  MAX_ERROR_DETAIL_LENGTH,
  type ChatFailure,
  type ChatMessageStatus,
  type ChatSendOutcome,
  type ConsentKind,
  type PageConfirmationContent,
} from '@shared/chat'
import type {
  ChatAttachment,
  ChatConfirmation,
  ChatDelta,
  ChatMessageAttachment,
  ChatModel,
  ChatResearch,
  ChatSnapshot,
} from '@shared/ipc/contract'
import {
  attachmentHost,
  attachmentUrl,
  cutAt,
  MAX_MESSAGE_PAGE_TEXT,
  MAX_PAGES_PER_MESSAGE,
  shareBudget,
} from '@shared/page-context'
import { RESEARCH_LIMITS, RESEARCH_TIMEOUTS } from '@shared/research'
import { TAB_LIST_SOURCE, tabListText, type TabListEntry } from '@shared/tab-list'
import type { Logger } from '../../logging'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import { needsPageConfirmation } from '../page/page-consent'
import type { PageAttachmentInput, PageSource } from '../page/page-text'
import { resolveCitations, type QuoteCheck } from '../research/citations'
import { planResearch, type ResearchPlan } from '../research/research-plan'
import {
  buildFinalRequest,
  buildResearchRequest,
  buildStepRequest,
  type ResearchNotes,
} from '../research/research-request'
import { runResearchSteps, type StepOutcome } from '../research/research-steps'
import { buildChatRequest, type ChatTurn, type UntrustedTextPart } from './chat-request'
import { failureOfThrown } from './chat-failures'
import type {
  AttachmentRecord,
  ConversationRecord,
  MessageRecord,
  PageRecord,
  ResearchRecord,
  RestoredConversation,
  TabListRecord,
} from './conversation-record'

export interface ChatLimits {
  readonly maxInputLength: number
  readonly maxAnswerLength: number
  readonly maxConversationLength: number
  readonly maxMessages: number
}

export interface ChatTimeouts {
  readonly firstEventMs: number
  readonly idleMs: number
  readonly totalMs: number
}

export { failureOfThrown }

/** How long research's requests may wait (P3-3, D-147). */
export type ResearchTimeouts = { readonly [K in keyof typeof RESEARCH_TIMEOUTS]: number }

/**
 * What the session needs to send page content (P2-3, D-121, D-122). Without it, nothing
 * attached is ever current and no provider has the user's "Don't ask again".
 */
export interface PageAccess {
  /** Whether the attachment's tab still shows the page it was read from. */
  isCurrent(source: PageSource): boolean
  /** The provider's endpoint origin now (null when unknown, e.g. a test provider). */
  originOf(providerId: string): string | null
  /**
   * Whether the user chose "Don't ask again" for the provider at this origin, for page text
   * (D-122) or for tab lists (P3-2, D-143): two separate choices.
   */
  consented(providerId: string, origin: string | null, kind: ConsentKind): boolean
  /**
   * Stores "Don't ask again" of `kind` for the provider at the origin the user confirmed (the
   * session never calls it when private).
   */
  remember(providerId: string, origin: string, kind: ConsentKind): void
}

const NO_PAGE_ACCESS: PageAccess = {
  isCurrent: () => false,
  originOf: () => null,
  consented: () => false,
  remember: () => undefined,
}

/**
 * Where a request goes, for page content (D-122): the provider, its endpoint origin, whether
 * it is on this device, and where the provider forwards the model (an LLM Hub config's host,
 * D-130; null for other providers). Re-pointing a provider (same id), or a hub config, is
 * another destination.
 */
interface Destination {
  readonly providerId: string
  readonly origin: string | null
  readonly location: 'local' | 'remote'
  readonly upstream: string | null
  /** `providerId`, `origin`, `location` and `upstream` as one comparable string. */
  readonly key: string
}

/** The app-wide cap on streaming answers (D-116): a slot, or null when all are taken. */
export interface StreamGate {
  acquire(): (() => void) | null
}

export interface ChatSessionDeps {
  readonly registry: Pick<ModelRegistry, 'provider' | 'providers' | 'defaultModel'>
  /** A selection's names and location, or null if its provider is gone. */
  readonly describe: (selection: ModelSelection) => ChatModel | null
  readonly isPrivate: boolean
  readonly gate: StreamGate
  /** The conversation changed (a message, an answer's end, the model): send a snapshot. */
  readonly onChange: () => void
  /** Text was appended to the streaming answer. */
  readonly onDelta: (delta: ChatDelta) => void
  readonly newConversationId: () => string
  readonly log: Logger
  readonly limits?: Partial<ChatLimits>
  readonly timeouts?: Partial<ChatTimeouts>
  /** Page awareness (P2-3); see `PageAccess`. */
  readonly page?: PageAccess
  /**
   * Whether the conversation is being saved (P3-1, D-135), for the snapshot; false when
   * absent (private windows, or saving turned off).
   */
  readonly saved?: () => boolean
  /**
   * The conversation is about to be replaced (New chat, opening a saved one) or the session
   * ends: its final state, with a streaming answer already stopped (P3-1).
   */
  readonly onReplace?: (previous: ConversationRecord) => void
  readonly now?: () => number
  /**
   * Research (P3-3): page text per request, replacing the budget of the model's location
   * (`RESEARCH_BUDGETS`). Only the e2e override sets it (D-149).
   */
  readonly researchBudget?: number
  readonly researchTimeouts?: Partial<ResearchTimeouts>
}

export interface SendOptions {
  /**
   * The attachment the user saw with the message (P2-3, D-121): sent only if it is still the
   * session's attachment and its tab still shows that page; otherwise `page-changed`.
   */
  readonly attachmentId?: number
  /**
   * The attachments the user saw with the message (P3-2): each must still be attached and
   * current, or nothing is sent (`page-changed`). Joined with `attachmentId`.
   */
  readonly attachmentIds?: readonly number[]
}

export interface ChatSession {
  readonly conversationId: string
  snapshot(): ChatSnapshot
  send(text: string, options?: SendOptions): ChatSendOutcome
  /** Stops the streaming answer, keeping what arrived. */
  stop(): void
  regenerate(): ChatSendOutcome
  /**
   * Research (P3-3, D-145 to D-149): answers `text` over the attachments `attachmentIds`, which
   * must be two or more pages and nothing else (throws a `RangeError` otherwise), each still
   * attached and current (`page-changed` otherwise). One request, or one per page and one to
   * combine; a remote model asks first, once for all of them.
   */
  research(text: string, attachmentIds: readonly number[]): ChatSendOutcome
  /**
   * Whether the last message is a research answer: `regenerate` would run research again,
   * and after a send that went, the run it started is research.
   */
  lastIsResearch(): boolean
  /**
   * Where research answer `messageId`'s source `source` (1-based) is (D-148): its tab, if that
   * tab still shows the page that was read, else what the user attached. Null if there is no
   * such research answer or source.
   */
  citation(messageId: number, source: number): CitationTarget | null
  /** The address the user attached for that source (never model output); null if none. */
  sourceUrl(messageId: number, source: number): string | null
  /**
   * Attaches page text or a selection to the next message (P2-3; several pages, P3-2): a page
   * replaces the chip of the same tab, a selection replaces the selection. Any pending
   * confirmation is dropped. Returns the attachment's id. Throws past
   * `MAX_PAGES_PER_MESSAGE` pages (callers check `canAttachPage`).
   */
  attach(input: PageAttachmentInput): number
  /** Whether a page of tab `tabId` can be attached (a free place, or its own chip to replace). */
  canAttachPage(tabId: number): boolean
  /** Attaches "My open tabs" (P3-2, D-142), replacing an earlier one. Returns its id. */
  attachTabList(list: { readonly tabs: readonly TabListEntry[]; readonly leftOut: number }): number
  /** The tabs whose page a current chip holds (the picker marks them). */
  attachedTabs(): ReadonlySet<number>
  /** Removes the attachment if `id` is one; false otherwise. */
  removeAttachment(id: number): boolean
  /**
   * The user's answer to the pending confirmation (D-122): sends what waited, after checking
   * again that the page and the provider are still the ones confirmed. `remember` stores
   * "Don't ask again" for the provider (never in a private window).
   */
  confirm(id: number, remember: boolean): ChatSendOutcome
  /** The user declined: nothing is sent; the attachment stays. False if `id` is not pending. */
  cancelConfirmation(id: number): boolean
  /** A tab changed: the attachment may have gone stale, which the snapshot shows. */
  pagesChanged(): void
  /** A new, empty conversation (with a new id); any answer stops. */
  reset(): void
  /**
   * Replaces the conversation with a saved one (P3-1): any answer stops; the attachment and a
   * pending confirmation are dropped. Nothing records where its page content was sent, so a
   * remote provider asks again before it is re-sent (D-122, D-138).
   */
  restore(conversation: RestoredConversation): void
  /** Renames the conversation (cleaned; the caller checked it is not empty). */
  rename(title: string): void
  /**
   * The conversation as it is saved: a streaming answer is a marker without its text, or,
   * `settled`, what arrived of it as `stopped` (saving is turned off while it streams).
   */
  record(settled?: boolean): ConversationRecord
  /** The model for the next messages (the caller checked it is listed). */
  selectModel(selection: ModelSelection): void
  /** Providers or the default changed: drop a selection whose provider is gone. */
  modelsChanged(): void
  dispose(): void
}

/** Where a citation leads (D-148). */
export interface CitationTarget {
  /** `tab`: its tab still shows the page that was read; `moved-on`: it does not. */
  readonly kind: 'tab' | 'moved-on'
  readonly tabId: number | null
  /** What the user attached, to say which page moved on. */
  readonly title: string
  readonly host: string
}

/** A research answer's source, as the session keeps it while the conversation is open. */
interface ResearchSource {
  /** 1-based, in the order attached. */
  readonly number: number
  readonly title: string
  /** The address the user attached (without its fragment). */
  readonly url: string
  /** The tab and document it was read from; null once the conversation was saved and reopened. */
  readonly binding: PageSource | null
  /** The text that was sent for it (quote checks); null if it was not sent or not kept. */
  sent: string | null
  failed: boolean
  cut: boolean
}

/** A research answer's state (P3-3). */
interface ResearchState {
  readonly sources: readonly ResearchSource[]
  citations: readonly number[]
  invalid: number
  quotes: readonly QuoteCheck[]
  readonly requests: number
  readonly perPage: boolean
  progress: {
    readonly phase: 'reading' | 'answering'
    done: number
    failed: number
    readonly total: number
  } | null
}

/** What a research run is given: the question, its sources' text and bindings, the plan. */
interface ResearchInput {
  readonly question: string
  readonly sources: readonly {
    readonly number: number
    readonly title: string
    readonly url: string
    readonly text: string
    readonly binding: PageSource | null
  }[]
  readonly plan: ResearchPlan
}

interface Entry {
  readonly id: number
  readonly role: 'user' | 'assistant'
  text: string
  status: ChatMessageStatus
  readonly model: ChatModel | null
  truncated: boolean
  error: { readonly code: ChatFailure; readonly detail: string } | null
  /** What the message carried, with its text (saved with it, P3-1). */
  readonly pages: readonly AttachmentRecord[]
  /** `pages` as the model receives them. */
  readonly context: readonly UntrustedTextPart[]
  /** What the message carried, as the conversation shows it. */
  readonly attachments: readonly ChatMessageAttachment[]
  /** When it was added (ms since epoch). */
  readonly at: number
  /**
   * The remote destinations (`Destination.key`) its page content has been sent to (asked for,
   * or allowed without asking). Local sends are not recorded: they never vouch for a remote.
   */
  readonly sentTo: Set<string>
  /** A research answer's sources and citations (P3-3); null otherwise. */
  readonly research: ResearchState | null
}

interface PageAttachment extends PageAttachmentInput {
  readonly id: number
}

interface TabListAttachment {
  readonly id: number
  readonly kind: 'tab-list'
  readonly tabs: readonly TabListEntry[]
  readonly leftOut: number
}

type Attachment = PageAttachment | TabListAttachment

const isPage = (attachment: Attachment): attachment is PageAttachment =>
  attachment.kind !== 'tab-list'

/** What waits for the user's confirmation: a message, or answering the last one again. */
type PendingAction =
  | {
      readonly kind: 'send' | 'research'
      readonly text: string
      readonly attachmentIds: readonly number[]
    }
  | { readonly kind: 'regenerate' }

interface Confirmation {
  readonly id: number
  /** The destination the card named: answering it sends only there (D-122). */
  readonly destination: Destination
  /** What the card shows: the provider, what goes, the choices "Don't ask again" stores. */
  readonly card: Omit<ChatConfirmation, 'id' | 'canRemember'>
  readonly action: PendingAction
}

/**
 * An attachment as the model receives it: one `untrusted-text` part whose text carries the
 * page's title and address with its text (all of it from the page, so all of it untrusted;
 * D-113 frames it). A tab list (P3-2, D-142) is its numbered titles and stripped addresses.
 */
export function attachmentContext(
  attachment: Pick<PageRecord, 'kind' | 'title' | 'url' | 'text'> | TabListRecord,
): UntrustedTextPart {
  if (attachment.kind === 'tab-list') {
    const more =
      attachment.leftOut > 0 ? `\n(${String(attachment.leftOut)} more tabs are not listed.)` : ''
    return {
      kind: 'untrusted-text',
      text:
        "The user's open browser tabs: titles and addresses only, no page text.\n\n" +
        `${tabListText(attachment.tabs)}${more}`,
      source: TAB_LIST_SOURCE,
    }
  }
  const url = attachmentUrl(attachment.url)
  const heading =
    attachment.kind === 'page'
      ? 'A web page the user is viewing.'
      : 'Text the user selected on a web page.'
  return {
    kind: 'untrusted-text',
    text: `${heading}\nTitle: ${attachment.title}\nAddress: ${url}\n\n${attachment.text}`,
    source: url,
  }
}

function attachmentInfo(attachment: AttachmentRecord): ChatMessageAttachment {
  if (attachment.kind === 'tab-list') {
    return { kind: 'tab-list', tabs: [...attachment.tabs], leftOut: attachment.leftOut }
  }
  return {
    kind: attachment.kind,
    title: attachment.title,
    url: attachmentUrl(attachment.url),
    chars: attachment.text.length,
    truncated: attachment.truncated,
    quote: attachment.kind === 'selection' ? attachment.text : null,
  }
}

/**
 * What an attachment is sent and saved as: no tab, webContents or document, only what was
 * sent. A page's text is cut to `cap`, its share of the message's budget (D-141).
 */
function recordOf(attachment: Attachment, cap: number): AttachmentRecord {
  if (attachment.kind === 'tab-list') {
    return { kind: 'tab-list', tabs: [...attachment.tabs], leftOut: attachment.leftOut }
  }
  const cut = attachment.text.length > cap
  return {
    kind: attachment.kind,
    title: attachment.title,
    url: attachmentUrl(attachment.url),
    text: cut ? cutAt(attachment.text, cap).trimEnd() : attachment.text,
    truncated: attachment.truncated || cut,
  }
}

/**
 * Each page's and selection's allowed text length, by attachment id: together the
 * attachments of one message share its budget (D-141). A send is computed over exactly the
 * attachments it carries; the chips over all of them, which is what the composer sends, so a
 * chip's preview is what goes, and a quick action's page (Summarize, a menu action) is never
 * cut to make room for chips it does not carry.
 */
function capsOf(list: readonly Attachment[]): ReadonlyMap<number, number> {
  const pages = list.filter(isPage)
  const caps = shareBudget(
    pages.map((page) => page.text.length),
    MAX_MESSAGE_PAGE_TEXT,
  )
  return new Map(pages.map((page, index) => [page.id, caps[index] ?? 0]))
}

/** The stored choices (D-143) these records need: page text, tab lists, or both. */
function kindsOf(records: readonly AttachmentRecord[]): ConsentKind[] {
  const kinds = new Set(
    records.map((record) => (record.kind === 'tab-list' ? 'tab-list' : 'page-text')),
  )
  // A fixed order, so the card and what is remembered do not depend on attach order.
  return CONSENT_KINDS.filter((kind) => kinds.has(kind))
}

/** What a confirmation is about: the new message's records, or earlier content only. */
function confirmationContent(
  records: readonly AttachmentRecord[],
  earlier: boolean,
): PageConfirmationContent {
  const [only] = records
  if (only === undefined) return 'conversation'
  // Earlier content going too is listed with the new message's (D-143): the card names all of
  // what goes, never only the new attachment.
  if (records.length > 1 || earlier) return 'several'
  return only.kind
}

/** A saved research record as the session keeps it: no tabs, no checked text (D-149). */
function researchStateOf(record: ResearchRecord): ResearchState {
  return {
    sources: record.sources.map((source, index) => ({
      number: index + 1,
      title: source.title,
      url: source.url,
      binding: null,
      sent: null,
      failed: source.failed,
      cut: source.cut,
    })),
    citations: [...record.citations],
    invalid: record.invalid,
    quotes: record.quotes.map((quote) => ({ ...quote, numbers: [...quote.numbers] })),
    requests: record.requests,
    perPage: record.perPage,
    progress: null,
  }
}

/** A research answer as it is saved: what it showed, without tabs, checked text or notes. */
function researchRecordOf(state: ResearchState): ResearchRecord {
  return {
    sources: state.sources.map((source) => ({
      title: source.title,
      url: source.url,
      failed: source.failed,
      cut: source.cut,
    })),
    citations: [...state.citations],
    invalid: state.invalid,
    quotes: state.quotes.map((quote) => ({ ...quote, numbers: [...quote.numbers] })),
    requests: state.requests,
    perPage: state.perPage,
  }
}

/** A research answer as the sidebar shows it. */
function researchView(state: ResearchState): ChatResearch {
  return {
    sources: state.sources.map((source) => ({
      number: source.number,
      title: source.title,
      host: attachmentHost(source.url),
      failed: source.failed,
      cut: source.cut,
    })),
    citations: [...state.citations],
    invalid: state.invalid,
    quotes: state.quotes.map((quote) => ({
      numbers: [...quote.numbers],
      text: quote.text,
      found: quote.found,
    })),
    requests: state.requests,
    perPage: state.perPage,
    progress: state.progress === null ? null : { ...state.progress },
  }
}

/** A saved message as the session keeps it (`sentTo` empty: consents are not saved, D-138). */
function entryOf(message: MessageRecord): Entry {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    status: message.status,
    model: message.model,
    truncated: message.truncated,
    error: message.error,
    pages: message.attachments,
    context: message.attachments.map(attachmentContext),
    attachments: message.attachments.map(attachmentInfo),
    at: message.at,
    sentTo: new Set(),
    research: message.research === null ? null : researchStateOf(message.research),
  }
}

interface Run {
  readonly entry: Entry
  readonly providerId: string
  /** The model it answers with, and where that went when it started (D-122). */
  readonly selection: ModelSelection
  readonly destinationKey: string
  readonly controller: AbortController
  readonly release: () => void
  ended: boolean
  timers: ReturnType<typeof setTimeout>[]
  idle: ReturnType<typeof setTimeout> | null
}

type Ending =
  | { readonly status: 'complete'; readonly truncated?: boolean }
  | { readonly status: 'stopped' }
  | { readonly status: 'error'; readonly code: ChatFailure; readonly detail?: string }

function failureOfCode(code: Exclude<ChatErrorCode, 'cancelled'>): ChatFailure {
  return code
}

/** Read through a call: the run may have ended while the stream was awaited. */
function hasEnded(run: Run): boolean {
  return run.ended
}

/** `text` cut to at most `max` code units, never splitting a surrogate pair. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

/**
 * One window's conversation (D-115): its messages, the streaming answer and its bounds.
 * Electron-free; the chat service wires it to IPC and, for regular windows, to the
 * conversation store (P3-1), which saves `record()` as it changes.
 *
 * At most one answer streams at a time. `send` adds the user's message and an empty answer,
 * then streams the provider's deltas into it. Every way an answer ends (done, a provider
 * error, a thrown error, Stop, a timeout, the length limit, a new chat, disposal) goes
 * through `finish`, which runs once per answer: it releases the stream slot, aborts the
 * provider unless it finished on its own, and reports the change. Events a provider sends
 * after that are ignored, so Stop takes effect at once even if a provider is slow to notice.
 */
export function createChatSession(deps: ChatSessionDeps): ChatSession {
  const limits: ChatLimits = { ...CHAT_LIMITS, ...deps.limits }
  const timeouts: ChatTimeouts = { ...CHAT_TIMEOUTS, ...deps.timeouts }
  const researchTimeouts: ResearchTimeouts = { ...RESEARCH_TIMEOUTS, ...deps.researchTimeouts }
  const { log } = deps
  let conversationId = deps.newConversationId()
  let entries: Entry[] = []
  let nextId = 1
  /** The first question, shortened, or the user's name for it (D-137); null before. */
  let title: string | null = null
  const now = deps.now ?? (() => Date.now())
  let selected: ModelSelection | null = null
  let run: Run | null = null
  let disposed = false
  const page = deps.page ?? NO_PAGE_ACCESS
  /**
   * What the next message carries, in the order attached (P2-3; P3-2: several pages, one
   * selection, one tab list), until sent or removed.
   */
  let attachments: Attachment[] = []
  /** A send waiting for the user to confirm page text going to a remote provider. */
  let confirmation: Confirmation | null = null
  let nextAttachmentId = 1
  let nextConfirmationId = 1
  /** The stale attachments the last snapshot showed (to tell the UI when one goes stale). */
  let shownStale = ''

  const changed = () => {
    if (!disposed) deps.onChange()
  }

  /** The conversation's size: its messages and the page content they carry (re-sent each time). */
  const totalLength = () =>
    entries.reduce(
      (sum, entry) =>
        sum + entry.text.length + entry.context.reduce((size, part) => size + part.text.length, 0),
      0,
    )

  const isFull = () =>
    entries.length + 2 > limits.maxMessages || totalLength() >= limits.maxConversationLength

  /** The model to use and its provider: the selection, else the default; null if none. */
  const target = (): {
    selection: ModelSelection
    provider: ModelProvider
    model: ChatModel
  } | null => {
    for (const candidate of [selected, deps.registry.defaultModel()]) {
      if (candidate === null) continue
      const provider = deps.registry.provider(candidate.providerId)
      const model = provider === null ? null : deps.describe(candidate)
      if (provider !== null && model !== null) return { selection: candidate, provider, model }
    }
    return null
  }

  const finish = (current: Run, ending: Ending) => {
    if (current.ended) return
    current.ended = true
    for (const timer of current.timers) clearTimeout(timer)
    if (current.idle !== null) clearTimeout(current.idle)
    current.release()
    if (run === current) run = null
    const { entry } = current
    entry.status = ending.status
    const { research } = entry
    if (research !== null) {
      // The answer's markers, checked against the sources that were sent (D-148): only
      // numbers resolved here become citations.
      const resolved = resolveCitations(
        entry.text,
        research.sources.map((source) => ({ number: source.number, text: source.sent })),
      )
      research.citations = resolved.citations
      research.invalid = resolved.invalid
      research.quotes = resolved.quotes
      research.progress = null
      // Checked: the sent text is not needed any more (D-149 stores the results only).
      for (const source of research.sources) source.sent = null
    }
    if (ending.status === 'complete') {
      entry.truncated = ending.truncated === true
    } else {
      // The provider may still be working: tell it to stop.
      current.controller.abort()
      if (ending.status === 'error') {
        entry.error = {
          code: ending.code,
          detail: cleanChatLabel(ending.detail ?? '', MAX_ERROR_DETAIL_LENGTH),
        }
      }
    }
    changed()
  }

  const append = (current: Run, text: string) => {
    if (text === '') return
    const { entry } = current
    const room = Math.min(
      limits.maxAnswerLength - entry.text.length,
      limits.maxConversationLength - totalLength(),
    )
    const piece = cutText(text, Math.max(room, 0))
    if (piece !== '') {
      const offset = entry.text.length
      entry.text += piece
      deps.onDelta({ conversationId, messageId: entry.id, offset, text: piece })
    }
    if (piece.length < text.length) {
      // The answer reached its limit: keep it, marked as cut, and stop the provider.
      current.controller.abort()
      finish(current, { status: 'complete', truncated: true })
    }
  }

  const armIdle = (current: Run) => {
    if (current.idle !== null) clearTimeout(current.idle)
    current.idle = setTimeout(() => {
      finish(current, { status: 'error', code: 'timeout' })
    }, timeouts.idleMs)
  }

  /** The conversation as a request: every message before `answer` that did not fail. */
  const conversationRequest = (answer: Entry, model: string): ChatRequest => {
    const turns: ChatTurn[] = entries
      .filter((entry) => entry !== answer && entry.status !== 'error')
      .map((entry) => ({ role: entry.role, text: entry.text, context: entry.context }))
    return buildChatRequest(model, turns)
  }

  /** Streams `request`'s answer into the run's entry, within the chat's timeouts. */
  const stream = async (current: Run, provider: ModelProvider, request: ChatRequest) => {
    current.timers.push(
      setTimeout(() => {
        finish(current, { status: 'error', code: 'timeout' })
      }, timeouts.totalMs),
    )
    // Until the first event, the longer first-event timeout applies instead of the idle one.
    current.idle = setTimeout(() => {
      finish(current, { status: 'error', code: 'timeout' })
    }, timeouts.firstEventMs)
    try {
      for await (const event of provider.chat(request, { signal: current.controller.signal })) {
        if (hasEnded(current)) break
        armIdle(current)
        switch (event.kind) {
          case 'text-delta':
            append(current, event.text)
            break
          case 'done':
            finish(current, { status: 'complete', truncated: event.reason === 'length' })
            break
          case 'error':
            // A stop from here ended the answer before the provider could report it, so a
            // cancellation that arrives is the provider's own: an error, not "Stopped".
            finish(current, {
              status: 'error',
              code: event.code === 'cancelled' ? 'interrupted' : failureOfCode(event.code),
              detail: event.message,
            })
            break
          case 'tool-call':
            // No tools are offered in P2-2, so a model asking for one is ignored.
            log.warn('ignored a tool call in a chat answer', { provider: provider.id })
            break
          case 'usage':
            break
        }
        if (hasEnded(current)) break
      }
      // A stream that just ends (no done or error) keeps what it sent.
      finish(current, { status: 'complete' })
    } catch (error) {
      if (hasEnded(current)) return
      log.warn('a chat answer failed', { provider: provider.id, error })
      finish(current, { status: 'error', code: failureOfThrown(error) })
    }
  }

  /** Whether the run's model still goes where it went when the run started (D-122, D-148). */
  const sameDestination = (current: Run): boolean => {
    const provider = deps.registry.provider(current.providerId)
    const model = provider === null ? null : deps.describe(current.selection)
    if (provider === null || model === null) return false
    const now = destinationOf({ provider, selection: current.selection, model })
    return now.key === current.destinationKey
  }

  /**
   * A research run (P3-3, D-146 to D-148): one request with every page, or one per page (at
   * most `maxInFlight` at once, each with only its page) and a last one combining their notes.
   * The last request streams into the answer like any other. Stop, a timeout or the
   * destination changing ends the run through `finish`, which aborts every request in flight.
   */
  const runResearch = async (
    current: Run,
    provider: ModelProvider,
    modelId: string,
    input: ResearchInput,
  ) => {
    const research = current.entry.research
    if (research === null) throw new Error('a research run without its state')
    const { plan, question } = input
    const sourceOf = (number: number) => research.sources[number - 1]
    const total = input.sources.length
    try {
      if (!plan.perPage) {
        for (const source of input.sources) {
          const kept = sourceOf(source.number)
          if (kept !== undefined) kept.sent = source.text
        }
        research.progress = { phase: 'answering', done: 0, failed: 0, total }
        changed()
        await stream(current, provider, buildResearchRequest(modelId, question, input.sources))
        return
      }
      const progress = { phase: 'reading' as const, done: 0, failed: 0, total }
      research.progress = progress
      changed()
      const sent = new Map<number, string>()
      const steps = input.sources.map((source) => {
        const cut = source.text.length > plan.stepTextCap
        const text = cut ? cutAt(source.text, plan.stepTextCap).trimEnd() : source.text
        sent.set(source.number, text)
        const kept = sourceOf(source.number)
        if (kept !== undefined) kept.cut = cut
        return {
          number: source.number,
          request: buildStepRequest(modelId, question, { ...source, text }),
        }
      })
      const outcomes = await runResearchSteps({
        provider,
        steps,
        signal: current.controller.signal,
        maxInFlight: RESEARCH_LIMITS.maxInFlight,
        timeouts: {
          firstEventMs: researchTimeouts.stepFirstEventMs,
          idleMs: researchTimeouts.stepIdleMs,
          totalMs: researchTimeouts.stepTotalMs,
        },
        maxChars: plan.noteCap,
        // Each request goes only where the user confirmed (D-148).
        mayStart: () => !hasEnded(current) && sameDestination(current),
        onStart: (number) => {
          const kept = sourceOf(number)
          if (kept !== undefined) kept.sent = sent.get(number) ?? null
        },
        onSettled: (number, outcome) => {
          if (hasEnded(current)) return
          if (outcome.kind === 'failed') {
            progress.failed += 1
            const kept = sourceOf(number)
            if (kept !== undefined) {
              kept.failed = true
              // Not part of the answer's request: no quote can come from it.
              kept.sent = null
            }
          } else {
            progress.done += 1
          }
          changed()
        },
        log,
      })
      if (hasEnded(current)) return
      if (outcomes.size < steps.length || !sameDestination(current)) {
        finish(current, { status: 'error', code: 'destination-changed' })
        return
      }
      const notes: ResearchNotes[] = []
      const failed: number[] = []
      let firstFailure: Extract<StepOutcome, { kind: 'failed' }> | null = null
      for (const source of input.sources) {
        const outcome = outcomes.get(source.number)
        if (outcome?.kind === 'ok') {
          notes.push({
            number: source.number,
            title: source.title,
            url: source.url,
            notes: outcome.text,
          })
        } else {
          failed.push(source.number)
          if (outcome !== undefined) firstFailure ??= outcome
        }
      }
      if (notes.length === 0) {
        finish(current, {
          status: 'error',
          code: 'research-failed',
          detail: firstFailure?.detail ?? '',
        })
        return
      }
      research.progress = { ...progress, phase: 'answering' }
      changed()
      await stream(current, provider, buildFinalRequest(modelId, question, notes, failed))
    } catch (error) {
      if (hasEnded(current)) return
      log.warn('a research run failed', { provider: provider.id, error })
      finish(current, { status: 'error', code: failureOfThrown(error) })
    }
  }

  const start = (
    chosen: { provider: ModelProvider; selection: ModelSelection; model: ChatModel },
    destination: Destination,
    release: () => void,
    research: ResearchInput | null,
  ) => {
    const entry: Entry = {
      id: nextId++,
      role: 'assistant',
      text: '',
      status: 'streaming',
      model: chosen.model,
      truncated: false,
      error: null,
      pages: [],
      context: [],
      attachments: [],
      at: now(),
      sentTo: new Set(),
      research:
        research === null
          ? null
          : {
              sources: research.sources.map((source) => ({
                number: source.number,
                title: source.title,
                url: source.url,
                binding: source.binding,
                sent: null,
                failed: false,
                cut: false,
              })),
              citations: [],
              invalid: 0,
              quotes: [],
              requests: research.plan.requests,
              perPage: research.plan.perPage,
              progress: null,
            },
    }
    entries.push(entry)
    const current: Run = {
      entry,
      providerId: chosen.provider.id,
      selection: chosen.selection,
      destinationKey: destination.key,
      controller: new AbortController(),
      release,
      ended: false,
      timers: [],
      idle: null,
    }
    run = current
    changed()
    if (research === null) {
      void stream(current, chosen.provider, conversationRequest(entry, chosen.selection.modelId))
      return
    }
    // The whole run, every request together (each has its own timeouts too).
    current.timers.push(
      setTimeout(() => {
        finish(current, { status: 'error', code: 'timeout' })
      }, researchTimeouts.runMs),
    )
    void runResearch(current, chosen.provider, chosen.selection.modelId, research)
  }

  const destinationOf = (chosen: {
    readonly selection: ModelSelection
    readonly provider: ModelProvider
    readonly model: ChatModel
  }): Destination => {
    const providerId = chosen.provider.id
    const origin = page.originOf(providerId)
    // The model's own location (`ModelCatalog.describe`: per model for LLM Hub, D-130).
    const { location } = chosen.model
    const upstream = chosen.provider.modelPlace?.(chosen.selection.modelId).upstream ?? null
    return {
      providerId,
      origin,
      location,
      upstream,
      key: JSON.stringify([providerId, origin, location, upstream]),
    }
  }

  /** Whether a page attachment's tab still shows its page (a tab list is never stale). */
  const isCurrent = (current: Attachment) => !isPage(current) || page.isCurrent(current)

  /** The ids of the attachments that are stale now, as one comparable string. */
  const staleKey = () =>
    attachments
      .filter((current) => !isCurrent(current))
      .map((current) => String(current.id))
      .join(',')

  /** The research plan for pages of these lengths sent to `location` (D-146). */
  const researchPlan = (lengths: readonly number[], location: 'local' | 'remote') =>
    deps.researchBudget === undefined
      ? planResearch(lengths, location)
      : planResearch(lengths, location, deps.researchBudget)

  /**
   * What answering the last question again would research (P3-3): its question and pages, with
   * the tabs the previous answer's sources were bound to (none after a reopen). Null when the
   * last answer is not a research answer.
   */
  const researchAgain = (): Omit<ResearchInput, 'plan'> | null => {
    const answer = entries.at(-1)
    const question = entries.at(-2)
    if (answer === undefined || answer.research === null || question?.role !== 'user') {
      return null
    }
    const pages = question.pages.flatMap((record) => (record.kind === 'page' ? [record] : []))
    if (pages.length < RESEARCH_LIMITS.minSources || pages.length !== question.pages.length) {
      return null
    }
    const previous = answer.research.sources
    return {
      question: question.text,
      sources: pages.map((record, index) => ({
        number: index + 1,
        title: record.title,
        url: record.url,
        text: record.text,
        binding: previous[index]?.binding ?? null,
      })),
    }
  }

  /**
   * Sends a message, researches one (P3-3), or answers the last one again (D-121, D-122;
   * several attachments, P3-2). The attachments must be the ones the user saw and all still
   * current. If the request would carry page content or a tab list to a remote provider that
   * has not received it in this conversation, and the user has not chosen "Don't ask again"
   * for that kind of content (or the window is private), it waits for a confirmation instead;
   * `confirmedFor` is the destination (`Destination.key`) the user just confirmed. A research
   * run's one confirmation covers all of its requests (D-148).
   */
  const dispatch = (action: PendingAction, confirmedFor: string | null): ChatSendOutcome => {
    if (run !== null) return 'busy'
    let records: AttachmentRecord[] = []
    let sentIds: ReadonlySet<number> = new Set()
    let attachedPages: PageAttachment[] = []
    if (action.kind === 'send' || action.kind === 'research') {
      const ids = new Set(action.attachmentIds)
      const attached = attachments.filter((current) => ids.has(current.id))
      // Every attachment the user saw must still be here, and every page still current.
      if (attached.length !== ids.size) return 'page-changed'
      // Research (D-145): two or more pages and nothing else attached, not even a chip it
      // leaves out (the composer offers it only then, and sends all of its chips).
      if (
        action.kind === 'research' &&
        (attached.length < RESEARCH_LIMITS.minSources ||
          attachments.some((current) => current.kind !== 'page'))
      ) {
        throw new RangeError('research takes two or more attached pages and nothing else')
      }
      // A page chip added since the browser UI sent this: what it saw is not what is here.
      if (action.kind === 'research' && attached.length !== attachments.length) {
        return 'page-changed'
      }
      if (!attached.every(isCurrent)) {
        confirmation = null
        changed()
        return 'page-changed'
      }
      // Cut to each page's share of the budget over exactly what this send carries (D-141).
      const caps = capsOf(attached)
      records = attached.map((current) => recordOf(current, caps.get(current.id) ?? 0))
      attachedPages = attached.filter(isPage)
      sentIds = ids
      const context = records.reduce(
        (size, record) => size + attachmentContext(record).text.length,
        0,
      )
      if (
        isFull() ||
        totalLength() + action.text.length + context >= limits.maxConversationLength
      ) {
        return 'full'
      }
    } else if (entries.at(-1)?.role !== 'assistant') {
      return 'nothing'
    }
    const chosen = target()
    if (chosen === null) return 'no-model'
    const destination = destinationOf(chosen)
    // Research: the question and its pages, nothing else of the conversation (D-147).
    const again = action.kind === 'regenerate' ? researchAgain() : null
    const researchBase: Omit<ResearchInput, 'plan'> | null =
      action.kind === 'research'
        ? {
            question: action.text,
            sources: records.flatMap((record, index) => {
              const attached = attachedPages[index]
              if (record.kind !== 'page' || attached === undefined) return []
              return [
                {
                  number: index + 1,
                  title: record.title,
                  url: record.url,
                  text: record.text,
                  binding: {
                    tabId: attached.tabId,
                    contentsId: attached.contentsId,
                    document: attached.document,
                    url: attached.url,
                  },
                },
              ]
            }),
          }
        : again
    const research: ResearchInput | null =
      researchBase === null
        ? null
        : {
            ...researchBase,
            plan: researchPlan(
              researchBase.sources.map((source) => source.text.length),
              chosen.model.location,
            ),
          }
    // The messages whose content this request carries: research takes only its own question
    // (a new one, or the one answered again); anything else takes the whole conversation.
    const carried =
      action.kind === 'research' ? [] : again !== null ? entries.slice(-2, -1) : entries
    // Content earlier messages carry that this destination has not received yet.
    const unsent = carried
      .filter((entry) => entry.pages.length > 0 && !entry.sentTo.has(destination.key))
      .flatMap((entry) => entry.pages)
    // Page text and tab lists are separate stored choices (D-143): each kind going asks
    // unless the user chose "Don't ask again" for that kind.
    const asks = kindsOf([...records, ...unsent]).filter((kind) =>
      needsPageConfirmation({
        location: destination.location,
        isPrivate: deps.isPrivate,
        consented: page.consented(destination.providerId, destination.origin, kind),
      }),
    )
    if (asks.length > 0 && confirmedFor !== destination.key) {
      const tabList = records.find((record) => record.kind === 'tab-list')
      confirmation = {
        id: nextConfirmationId++,
        destination,
        card: {
          providerName: chosen.model.providerName,
          content: confirmationContent(records, unsent.length > 0),
          pages: records.flatMap((record) =>
            record.kind === 'tab-list'
              ? []
              : [{ kind: record.kind, title: record.title, host: attachmentHost(record.url) }],
          ),
          tabs: tabList === undefined ? null : tabList.tabs.length,
          earlier: kindsOf(unsent),
          asks,
          research:
            research === null
              ? null
              : { requests: research.plan.requests, perPage: research.plan.perPage },
        },
        action,
      }
      changed()
      return 'needs-confirmation'
    }
    const release = deps.gate.acquire()
    if (release === null) return 'busy'
    confirmation = null
    if (action.kind === 'send' || action.kind === 'research') {
      entries.push({
        id: nextId++,
        role: 'user',
        text: action.text,
        status: 'complete',
        model: null,
        truncated: false,
        error: null,
        pages: records,
        context: records.map(attachmentContext),
        attachments: records.map(attachmentInfo),
        at: now(),
        sentTo: new Set(),
        research: null,
      })
      // The first question names the conversation (D-137); never a model call.
      title ??= conversationTitleFrom(action.text)
      // Attaching is per message.
      attachments = attachments.filter((current) => !sentIds.has(current.id))
    } else {
      entries.pop()
    }
    if (destination.location === 'remote') {
      // Research sends only its own question's pages; other requests the whole conversation.
      const went = research === null ? entries : entries.slice(-1)
      for (const entry of went) {
        if (entry.context.length > 0) entry.sentTo.add(destination.key)
      }
    }
    start(chosen, destination, release, research)
    return 'sent'
  }

  /** Drops a pending confirmation that no longer names where a send would go. */
  const recheckConfirmation = () => {
    if (confirmation === null) return
    const chosen = target()
    if (chosen === null || destinationOf(chosen).key !== confirmation.destination.key) {
      confirmation = null
    }
  }

  const stopQuietly = () => {
    if (run === null) return
    const current = run
    const wasDisposed = disposed
    disposed = true
    finish(current, { status: 'stopped' })
    disposed = wasDisposed
  }

  const record = (settled = false): ConversationRecord => ({
    id: conversationId,
    title,
    messages: entries.map((entry) => ({
      id: entry.id,
      role: entry.role,
      // A streaming answer is saved as a marker only; its text is saved when it ends (D-136).
      text: entry.status === 'streaming' && !settled ? '' : entry.text,
      status: entry.status === 'streaming' && settled ? 'stopped' : entry.status,
      model: entry.model,
      truncated: entry.truncated,
      error: entry.error,
      attachments: entry.pages,
      research: entry.research === null ? null : researchRecordOf(entry.research),
      at: entry.at,
    })),
  })

  /** Research answer `messageId`'s source `number`, or undefined. */
  const researchSource = (messageId: number, number: number) => {
    const entry = entries.find((candidate) => candidate.id === messageId)
    if (entry?.role !== 'assistant' || entry.research === null) return undefined
    if (!Number.isSafeInteger(number) || number < 1) return undefined
    return entry.research.sources[number - 1]
  }

  /** Ends the conversation: stops its answer and hands over its final state. */
  const leave = () => {
    stopQuietly()
    deps.onReplace?.(record())
  }

  return {
    get conversationId() {
      return conversationId
    },

    snapshot(): ChatSnapshot {
      const chosen = target()
      const last = entries.at(-1)
      shownStale = staleKey()
      // What the composer sends: all of its chips. While a card waits, the send it holds.
      const pending =
        confirmation !== null && confirmation.action.kind !== 'regenerate'
          ? new Set(confirmation.action.attachmentIds)
          : null
      const caps = capsOf(
        pending === null ? attachments : attachments.filter((current) => pending.has(current.id)),
      )
      // Research over the chips (P3-3): offered with two or more pages; its requests (D-146).
      // Over every chip, as the composer would send them, even while a card holds a send.
      const pages = attachments.filter((current) => current.kind === 'page')
      const composerCaps = pending === null ? caps : capsOf(attachments)
      const plan =
        chosen === null || pages.length < RESEARCH_LIMITS.minSources
          ? null
          : researchPlan(
              pages.map((current) => composerCaps.get(current.id) ?? 0),
              chosen.model.location,
            )
      return {
        conversationId,
        isPrivate: deps.isPrivate,
        saved: !deps.isPrivate && deps.saved?.() === true,
        title,
        messages: entries.map((entry) => ({
          id: entry.id,
          role: entry.role,
          text: entry.text,
          status: entry.status,
          model: entry.model,
          truncated: entry.truncated,
          error: entry.error,
          attachments: [...entry.attachments],
          research: entry.research === null ? null : researchView(entry.research),
        })),
        streaming: run !== null,
        model: chosen?.model ?? null,
        hasProviders: deps.registry.providers().length > 0,
        canRegenerate: run === null && last?.role === 'assistant',
        full: isFull(),
        attachments: attachments.map((current): ChatAttachment => {
          if (!isPage(current)) {
            return {
              kind: 'tab-list',
              id: current.id,
              tabs: [...current.tabs],
              leftOut: current.leftOut,
            }
          }
          // Exactly what a send carries: the text cut to its share (D-141).
          const sent = recordOf(current, caps.get(current.id) ?? 0)
          if (sent.kind === 'tab-list') throw new Error('a page attachment became a tab list')
          return {
            kind: current.kind,
            title: current.title,
            url: sent.url,
            chars: sent.text.length,
            truncated: sent.truncated,
            id: current.id,
            text: sent.text,
            stale: !isCurrent(current),
            shared: sent.text.length < current.text.length,
            tabId: current.tabId,
          }
        }),
        confirmation:
          confirmation === null
            ? null
            : { id: confirmation.id, ...confirmation.card, canRemember: !deps.isPrivate },
        research:
          plan === null
            ? null
            : {
                pages: pages.length,
                requests: plan.requests,
                perPage: plan.perPage,
                blocked: pages.length !== attachments.length,
              },
      }
    },

    send(text, options = {}) {
      const normalized = text.replace(/\r\n?/g, '\n')
      if (normalized.trim() === '' || normalized.length > limits.maxInputLength) {
        throw new RangeError('a chat message must be non-empty and within the input limit')
      }
      const ids = [
        ...(options.attachmentId === undefined ? [] : [options.attachmentId]),
        ...(options.attachmentIds ?? []),
      ]
      return dispatch({ kind: 'send', text: normalized, attachmentIds: ids }, null)
    },

    stop() {
      if (run !== null) finish(run, { status: 'stopped' })
    },

    regenerate() {
      return dispatch({ kind: 'regenerate' }, null)
    },

    research(text, attachmentIds) {
      const normalized = text.replace(/\r\n?/g, '\n')
      if (normalized.trim() === '' || normalized.length > limits.maxInputLength) {
        throw new RangeError('a chat message must be non-empty and within the input limit')
      }
      return dispatch(
        { kind: 'research', text: normalized, attachmentIds: [...attachmentIds] },
        null,
      )
    },

    lastIsResearch() {
      const last = entries.at(-1)
      return last?.role === 'assistant' && last.research !== null
    },

    citation(messageId, number) {
      const source = researchSource(messageId, number)
      if (source === undefined) return null
      const shown = { title: source.title, host: attachmentHost(source.url) }
      // Its tab, only while it shows the very page that was read (D-121).
      if (source.binding !== null && page.isCurrent(source.binding)) {
        return { kind: 'tab', tabId: source.binding.tabId, ...shown }
      }
      return { kind: 'moved-on', tabId: null, ...shown }
    },

    sourceUrl(messageId, number) {
      return researchSource(messageId, number)?.url ?? null
    },

    attach(input) {
      // A page replaces its own tab's chip; a selection replaces the selection.
      const replaces = (current: Attachment) =>
        isPage(current) &&
        current.kind === input.kind &&
        (input.kind === 'selection' || current.tabId === input.tabId)
      const kept = attachments.filter((current) => !replaces(current))
      if (
        input.kind === 'page' &&
        kept.filter((current) => current.kind === 'page').length >= MAX_PAGES_PER_MESSAGE
      ) {
        throw new RangeError('a message carries at most MAX_PAGES_PER_MESSAGE pages')
      }
      const id = nextAttachmentId++
      attachments = [...kept, { ...input, id }]
      confirmation = null
      changed()
      return id
    },

    canAttachPage(tabId) {
      const pages = attachments.filter((current) => current.kind === 'page')
      return (
        pages.length < MAX_PAGES_PER_MESSAGE ||
        pages.some((current) => isPage(current) && current.tabId === tabId)
      )
    },

    attachTabList(list) {
      const id = nextAttachmentId++
      attachments = [
        ...attachments.filter((current) => current.kind !== 'tab-list'),
        { kind: 'tab-list', id, tabs: list.tabs, leftOut: list.leftOut },
      ]
      confirmation = null
      changed()
      return id
    },

    attachedTabs() {
      return new Set(
        attachments
          .filter(isPage)
          .filter((current) => current.kind === 'page' && isCurrent(current))
          .map((current) => current.tabId),
      )
    },

    removeAttachment(id) {
      if (!attachments.some((current) => current.id === id)) return false
      attachments = attachments.filter((current) => current.id !== id)
      // A confirmation of a message with attachments no longer names what would go: this one
      // is gone, or the others' shares of the budget changed (D-141).
      if (confirmation?.action.kind === 'send' && confirmation.action.attachmentIds.length > 0) {
        confirmation = null
      }
      changed()
      return true
    },

    confirm(id, remember) {
      const pending = confirmation
      if (pending?.id !== id) return 'nothing'
      confirmation = null
      // The destination must still be the one the card named (the provider may have been
      // changed or re-pointed meanwhile): if not, nothing is sent, and a new card asks for
      // the new one (or the send goes ahead if it needs no confirmation, e.g. a local model).
      const chosen = target()
      const { destination } = pending
      if (chosen !== null && destinationOf(chosen).key !== destination.key) {
        const outcome = dispatch(pending.action, null)
        if (outcome !== 'sent') changed()
        return outcome
      }
      const outcome = dispatch(pending.action, destination.key)
      // The choice is stored with the send it was made for; a private window never stores it.
      if (
        outcome === 'sent' &&
        remember &&
        !deps.isPrivate &&
        destination.location === 'remote' &&
        destination.origin !== null
      ) {
        // Only the choices the card asked about (D-143): page text, tab lists, or both.
        for (const kind of pending.card.asks) {
          page.remember(destination.providerId, destination.origin, kind)
        }
      }
      if (outcome !== 'sent') changed()
      return outcome
    },

    cancelConfirmation(id) {
      if (confirmation?.id !== id) return false
      confirmation = null
      changed()
      return true
    },

    pagesChanged() {
      if (attachments.length === 0 && shownStale === '') return
      if (staleKey() !== shownStale) changed()
    },

    reset() {
      leave()
      conversationId = deps.newConversationId()
      entries = []
      title = null
      attachments = []
      confirmation = null
      changed()
    },

    restore(conversation) {
      leave()
      conversationId = conversation.id
      entries = conversation.messages.map(entryOf)
      nextId = Math.max(conversation.nextId, ...entries.map((entry) => entry.id + 1), 1)
      title = conversation.title
      attachments = []
      confirmation = null
      changed()
    },

    rename(name) {
      title = cleanConversationTitle(name)
      changed()
    },

    record,

    selectModel(selection) {
      selected = { providerId: selection.providerId, modelId: selection.modelId }
      recheckConfirmation()
      changed()
    },

    modelsChanged() {
      if (selected !== null && deps.registry.provider(selected.providerId) === null) {
        selected = null
      }
      recheckConfirmation()
      // An answer from a provider that was just removed stops, and says why (its key may
      // have been deleted, or its endpoint changed).
      if (run !== null && deps.registry.provider(run.providerId) === null) {
        finish(run, { status: 'error', code: 'provider-removed' })
        return
      }
      // A research run sends several requests: once its model goes elsewhere (another
      // endpoint, off this device), it stops at once, in flight too (D-148).
      const researching = run?.entry.research
      if (run !== null && researching !== null && !sameDestination(run)) {
        finish(run, { status: 'error', code: 'destination-changed' })
        return
      }
      changed()
    },

    dispose() {
      if (disposed) return
      leave()
      disposed = true
    },
  }
}
