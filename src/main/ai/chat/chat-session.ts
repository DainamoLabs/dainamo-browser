import type { ChatErrorCode, ModelProvider } from '@core/ai/types'
import {
  CHAT_LIMITS,
  CHAT_TIMEOUTS,
  cleanChatLabel,
  MAX_ERROR_DETAIL_LENGTH,
  type ChatFailure,
  type ChatMessageStatus,
  type ChatSendOutcome,
} from '@shared/chat'
import type { ChatDelta, ChatModel, ChatSnapshot } from '@shared/ipc/contract'
import type { Logger } from '../../logging'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import { buildChatRequest, type ChatTurn, type UntrustedTextPart } from './chat-request'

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
}

/** P2-3's hook: untrusted material sent along with a message (never from IPC in P2-2). */
export interface SendOptions {
  readonly context?: readonly UntrustedTextPart[]
}

export interface ChatSession {
  readonly conversationId: string
  snapshot(): ChatSnapshot
  send(text: string, options?: SendOptions): ChatSendOutcome
  /** Stops the streaming answer, keeping what arrived. */
  stop(): void
  regenerate(): ChatSendOutcome
  /** A new, empty conversation (with a new id); any answer stops. */
  reset(): void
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
  readonly context: readonly UntrustedTextPart[]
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
 * One window's conversation (D-115): its messages, the streaming answer and its bounds, kept
 * in memory only. Electron-free; the chat service wires it to IPC.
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
  let selected: ModelSelection | null = null
  let run: Run | null = null
  let disposed = false

  const changed = () => {
    if (!disposed) deps.onChange()
  }

  const totalLength = () => entries.reduce((sum, entry) => sum + entry.text.length, 0)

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
      context: [],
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

  /** Checks shared by send and regenerate: the model and a stream slot. */
  const prepare = ():
    | { readonly outcome: ChatSendOutcome }
    | { readonly chosen: NonNullable<ReturnType<typeof target>>; readonly release: () => void } => {
    if (run !== null) return { outcome: 'busy' }
    const chosen = target()
    if (chosen === null) return { outcome: 'no-model' }
    const release = deps.gate.acquire()
    if (release === null) return { outcome: 'busy' }
    return { chosen, release }
  }

  const stopQuietly = () => {
    if (run === null) return
    const current = run
    const wasDisposed = disposed
    disposed = true
    finish(current, { status: 'stopped' })
    disposed = wasDisposed
  }

  return {
    get conversationId() {
      return conversationId
    },

    snapshot(): ChatSnapshot {
      const chosen = target()
      const last = entries.at(-1)
      return {
        conversationId,
        isPrivate: deps.isPrivate,
        messages: entries.map((entry) => ({
          id: entry.id,
          role: entry.role,
          text: entry.text,
          status: entry.status,
          model: entry.model,
          truncated: entry.truncated,
          error: entry.error,
        })),
        streaming: run !== null,
        model: chosen?.model ?? null,
        hasProviders: deps.registry.providers().length > 0,
        canRegenerate: run === null && last?.role === 'assistant',
        full: isFull(),
      }
    },

    send(text, options = {}) {
      const normalized = text.replace(/\r\n?/g, '\n')
      if (normalized.trim() === '' || normalized.length > limits.maxInputLength) {
        throw new RangeError('a chat message must be non-empty and within the input limit')
      }
      if (isFull() || totalLength() + normalized.length >= limits.maxConversationLength) {
        return 'full'
      }
      const prepared = prepare()
      if ('outcome' in prepared) return prepared.outcome
      entries.push({
        id: nextId++,
        role: 'user',
        text: normalized,
        status: 'complete',
        model: null,
        truncated: false,
        error: null,
        context: options.context ?? [],
      })
      start(prepared.chosen, prepared.release)
      return 'sent'
    },

    stop() {
      if (run !== null) finish(run, { status: 'stopped' })
    },

    regenerate() {
      if (run !== null) return 'busy'
      if (entries.at(-1)?.role !== 'assistant') return 'nothing'
      const prepared = prepare()
      if ('outcome' in prepared) return prepared.outcome
      entries.pop()
      start(prepared.chosen, prepared.release)
      return 'sent'
    },

    reset() {
      stopQuietly()
      conversationId = deps.newConversationId()
      entries = []
      changed()
    },

    selectModel(selection) {
      selected = { providerId: selection.providerId, modelId: selection.modelId }
      changed()
    },

    modelsChanged() {
      if (selected !== null && deps.registry.provider(selected.providerId) === null) {
        selected = null
      }
      // An answer from a provider that was just removed stops, and says why (its key may
      // have been deleted, or its endpoint changed).
      if (run !== null && deps.registry.provider(run.providerId) === null) {
        finish(run, { status: 'error', code: 'provider-removed' })
        return
      }
      changed()
    },

    dispose() {
      stopQuietly()
      disposed = true
    },
  }
}
