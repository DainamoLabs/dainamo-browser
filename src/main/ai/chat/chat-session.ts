import type { ChatErrorCode, ModelProvider } from '@core/ai/types'
import {
  CHAT_LIMITS,
  CHAT_TIMEOUTS,
  cleanChatLabel,
  cleanConversationTitle,
  conversationTitleFrom,
  MAX_ERROR_DETAIL_LENGTH,
  type ChatFailure,
  type ChatMessageStatus,
  type ChatSendOutcome,
} from '@shared/chat'
import type {
  ChatDelta,
  ChatMessageAttachment,
  ChatModel,
  ChatSnapshot,
} from '@shared/ipc/contract'
import { attachmentUrl } from '@shared/page-context'
import type { PageConfirmationContent } from '@shared/chat'
import type { Logger } from '../../logging'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import { needsPageConfirmation } from '../page/page-consent'
import type { PageAttachmentInput, PageSource } from '../page/page-text'
import { buildChatRequest, type ChatTurn, type UntrustedTextPart } from './chat-request'
import type {
  ConversationRecord,
  MessageRecord,
  PageRecord,
  RestoredConversation,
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

/**
 * What the session needs to send page content (P2-3, D-121, D-122). Without it, nothing
 * attached is ever current and no provider has the user's "Don't ask again".
 */
export interface PageAccess {
  /** Whether the attachment's tab still shows the page it was read from. */
  isCurrent(source: PageSource): boolean
  /** The provider's endpoint origin now (null when unknown, e.g. a test provider). */
  originOf(providerId: string): string | null
  /** Whether the user chose "Don't ask again" for the provider at this origin. */
  consented(providerId: string, origin: string | null): boolean
  /**
   * Stores "Don't ask again" for the provider at the origin the user confirmed (the session
   * never calls it when private).
   */
  remember(providerId: string, origin: string): void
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
}

export interface SendOptions {
  /**
   * The attachment the user saw with the message (P2-3, D-121): sent only if it is still the
   * session's attachment and its tab still shows that page; otherwise `page-changed`.
   */
  readonly attachmentId?: number
}

export interface ChatSession {
  readonly conversationId: string
  snapshot(): ChatSnapshot
  send(text: string, options?: SendOptions): ChatSendOutcome
  /** Stops the streaming answer, keeping what arrived. */
  stop(): void
  regenerate(): ChatSendOutcome
  /**
   * Attaches page text or a selection to the next message, replacing any attachment (and
   * any pending confirmation). Returns the attachment's id.
   */
  attach(input: PageAttachmentInput): number
  /** Removes the attachment if `id` is it; false otherwise. */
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

interface Entry {
  readonly id: number
  readonly role: 'user' | 'assistant'
  text: string
  status: ChatMessageStatus
  readonly model: ChatModel | null
  truncated: boolean
  error: { readonly code: ChatFailure; readonly detail: string } | null
  /** What the message carried, with its text (saved with it, P3-1). */
  readonly pages: readonly PageRecord[]
  /** `pages` as the model receives them. */
  readonly context: readonly UntrustedTextPart[]
  /** What the message carried from a page, as the conversation shows it. */
  readonly attachment: ChatMessageAttachment | null
  /** When it was added (ms since epoch). */
  readonly at: number
  /**
   * The remote destinations (`Destination.key`) its page content has been sent to (asked for,
   * or allowed without asking). Local sends are not recorded: they never vouch for a remote.
   */
  readonly sentTo: Set<string>
}

interface Attachment extends PageAttachmentInput {
  readonly id: number
}

/** What waits for the user's confirmation: a message, or answering the last one again. */
type PendingAction =
  | { readonly kind: 'send'; readonly text: string; readonly attachmentId: number | null }
  | { readonly kind: 'regenerate' }

interface Confirmation {
  readonly id: number
  /** The destination the card named: answering it sends only there (D-122). */
  readonly destination: Destination
  readonly providerName: string
  readonly content: PageConfirmationContent
  readonly action: PendingAction
}

/**
 * An attachment as the model receives it: one `untrusted-text` part whose text carries the
 * page's title and address with its text (all of it from the page, so all of it untrusted;
 * D-113 frames it).
 */
export function attachmentContext(
  attachment: Pick<PageRecord, 'kind' | 'title' | 'url' | 'text'>,
): UntrustedTextPart {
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

function attachmentInfo(attachment: PageRecord): ChatMessageAttachment {
  return {
    kind: attachment.kind,
    title: attachment.title,
    url: attachmentUrl(attachment.url),
    chars: attachment.text.length,
    truncated: attachment.truncated,
    quote: attachment.kind === 'selection' ? attachment.text : null,
  }
}

/** What an attachment is saved as: no tab, webContents or document, only what was sent. */
function pageRecordOf(attachment: PageAttachmentInput): PageRecord {
  return {
    kind: attachment.kind,
    title: attachment.title,
    url: attachmentUrl(attachment.url),
    text: attachment.text,
    truncated: attachment.truncated,
  }
}

/** A saved message as the session keeps it (`sentTo` empty: consents are not saved, D-138). */
function entryOf(message: MessageRecord): Entry {
  const first = message.attachments[0]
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
    // The conversation shows a message's first attachment (P3-1 writes one at most).
    attachment: first === undefined ? null : attachmentInfo(first),
    at: message.at,
    sentTo: new Set(),
  }
}

interface Run {
  readonly entry: Entry
  readonly providerId: string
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

/** Network failures of `fetch` and Node sockets: the provider could not be reached. */
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
])

/** How `fetch` reports a request that never got a response ("fetch failed" in Node). */
const FETCH_FAILURE = /fetch failed|failed to fetch|network ?error/i

/**
 * What a provider's thrown error means for the user: unreachable (a network error, by its
 * code or `fetch`'s message), or unknown. Any other `TypeError` is a bug, not the network.
 */
export function failureOfThrown(error: unknown): ChatFailure {
  if (error instanceof TypeError && FETCH_FAILURE.test(error.message)) return 'unavailable'
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    const cause = (error as { cause?: { code?: unknown } }).cause?.code
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return 'unavailable'
    if (typeof cause === 'string' && NETWORK_ERROR_CODES.has(cause)) return 'unavailable'
  }
  return 'unknown'
}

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
  /** Page text or a selection for the next message (P2-3), until sent or removed. */
  let attachment: Attachment | null = null
  /** A send waiting for the user to confirm page text going to a remote provider. */
  let confirmation: Confirmation | null = null
  let nextAttachmentId = 1
  let nextConfirmationId = 1
  /** Whether the last snapshot showed the attachment stale (to tell the UI when it goes). */
  let shownStale = false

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

  const stream = async (current: Run, provider: ModelProvider, model: string) => {
    const turns: ChatTurn[] = entries
      .filter((entry) => entry !== current.entry && entry.status !== 'error')
      .map((entry) => ({ role: entry.role, text: entry.text, context: entry.context }))
    const request = buildChatRequest(model, turns)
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

  const start = (
    chosen: { provider: ModelProvider; selection: ModelSelection; model: ChatModel },
    release: () => void,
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
      attachment: null,
      at: now(),
      sentTo: new Set(),
    }
    entries.push(entry)
    const current: Run = {
      entry,
      providerId: chosen.provider.id,
      controller: new AbortController(),
      release,
      ended: false,
      timers: [],
      idle: null,
    }
    run = current
    changed()
    void stream(current, chosen.provider, chosen.selection.modelId)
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

  /** Whether the attachment's tab still shows its page (false without one). */
  const isCurrent = (current: Attachment) => page.isCurrent(current)

  /**
   * Sends a message or answers the last one again (D-121, D-122). The attachment must be the
   * one the user saw and still current. If the request would carry page content to a remote
   * provider that has not received it in this conversation, and the user has not chosen
   * "Don't ask again" for it (or the window is private), it waits for a confirmation instead;
   * `confirmedFor` is the destination (`Destination.key`) the user just confirmed.
   */
  const dispatch = (action: PendingAction, confirmedFor: string | null): ChatSendOutcome => {
    if (run !== null) return 'busy'
    let attached: Attachment | null = null
    if (action.kind === 'send') {
      if (action.attachmentId !== null) {
        if (attachment?.id !== action.attachmentId) return 'page-changed'
        attached = attachment
        if (!isCurrent(attached)) {
          confirmation = null
          changed()
          return 'page-changed'
        }
      }
      const context = attached === null ? 0 : attachmentContext(attached).text.length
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
    // Page content the request carries that this destination has not received yet.
    const unsent = entries.some(
      (entry) => entry.context.length > 0 && !entry.sentTo.has(destination.key),
    )
    if (
      (attached !== null || unsent) &&
      confirmedFor !== destination.key &&
      needsPageConfirmation({
        location: destination.location,
        isPrivate: deps.isPrivate,
        consented: page.consented(destination.providerId, destination.origin),
      })
    ) {
      confirmation = {
        id: nextConfirmationId++,
        destination,
        providerName: chosen.model.providerName,
        content: attached?.kind ?? 'conversation',
        action,
      }
      changed()
      return 'needs-confirmation'
    }
    const release = deps.gate.acquire()
    if (release === null) return 'busy'
    confirmation = null
    if (action.kind === 'send') {
      const pages = attached === null ? [] : [pageRecordOf(attached)]
      entries.push({
        id: nextId++,
        role: 'user',
        text: action.text,
        status: 'complete',
        model: null,
        truncated: false,
        error: null,
        pages,
        context: pages.map(attachmentContext),
        attachment: pages[0] === undefined ? null : attachmentInfo(pages[0]),
        at: now(),
        sentTo: new Set(),
      })
      // The first question names the conversation (D-137); never a model call.
      title ??= conversationTitleFrom(action.text)
      // Attaching is per message.
      if (attached !== null) attachment = null
    } else {
      entries.pop()
    }
    if (destination.location === 'remote') {
      for (const entry of entries) {
        if (entry.context.length > 0) entry.sentTo.add(destination.key)
      }
    }
    start(chosen, release)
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
      at: entry.at,
    })),
  })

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
      const stale = attachment !== null && !isCurrent(attachment)
      shownStale = stale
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
          attachment: entry.attachment,
        })),
        streaming: run !== null,
        model: chosen?.model ?? null,
        hasProviders: deps.registry.providers().length > 0,
        canRegenerate: run === null && last?.role === 'assistant',
        full: isFull(),
        attachment:
          attachment === null
            ? null
            : {
                kind: attachment.kind,
                title: attachment.title,
                url: attachmentUrl(attachment.url),
                chars: attachment.text.length,
                truncated: attachment.truncated,
                id: attachment.id,
                text: attachment.text,
                stale,
              },
        confirmation:
          confirmation === null
            ? null
            : {
                id: confirmation.id,
                providerName: confirmation.providerName,
                content: confirmation.content,
                canRemember: !deps.isPrivate,
              },
      }
    },

    send(text, options = {}) {
      const normalized = text.replace(/\r\n?/g, '\n')
      if (normalized.trim() === '' || normalized.length > limits.maxInputLength) {
        throw new RangeError('a chat message must be non-empty and within the input limit')
      }
      return dispatch(
        { kind: 'send', text: normalized, attachmentId: options.attachmentId ?? null },
        null,
      )
    },

    stop() {
      if (run !== null) finish(run, { status: 'stopped' })
    },

    regenerate() {
      return dispatch({ kind: 'regenerate' }, null)
    },

    attach(input) {
      const id = nextAttachmentId++
      attachment = { ...input, id }
      confirmation = null
      changed()
      return id
    },

    removeAttachment(id) {
      if (attachment?.id !== id) return false
      attachment = null
      // A confirmation of a message with this attachment has nothing left to send.
      if (confirmation?.action.kind === 'send' && confirmation.action.attachmentId === id) {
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
        page.remember(destination.providerId, destination.origin)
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
      if (attachment === null) return
      if (!isCurrent(attachment) !== shownStale) changed()
    },

    reset() {
      leave()
      conversationId = deps.newConversationId()
      entries = []
      title = null
      attachment = null
      confirmation = null
      changed()
    },

    restore(conversation) {
      leave()
      conversationId = conversation.id
      entries = conversation.messages.map(entryOf)
      nextId = Math.max(conversation.nextId, ...entries.map((entry) => entry.id + 1), 1)
      title = conversation.title
      attachment = null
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
      changed()
    },

    dispose() {
      if (disposed) return
      leave()
      disposed = true
    },
  }
}
