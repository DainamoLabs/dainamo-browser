/**
 * The AI sidebar's chat (P2-2, D-115 to D-119): limits and vocabulary shared by main, the IPC
 * contract and the browser UI. Conversations live in main; regular windows' are saved to the
 * profile (P3-1, D-135), private windows' stay in memory only.
 */

/** Bounds of one window's conversation (D-116). */
export const CHAT_LIMITS = {
  /** Longest message the user may send, in UTF-16 code units. */
  maxInputLength: 16_000,
  /** Longest answer kept; a longer stream is cut there and marked truncated. */
  maxAnswerLength: 32_000,
  /** All messages of a conversation together; then only a new chat continues. */
  maxConversationLength: 200_000,
  /** User and assistant messages together. */
  maxMessages: 100,
  /** Answers streaming at once across all windows (each conversation streams one at most). */
  maxConcurrentStreams: 4,
} as const

/** How long a stream may wait for its model (D-116). */
export const CHAT_TIMEOUTS = {
  /** Until the first event: a local model may need a while to load. */
  firstEventMs: 120_000,
  /** Between two events. */
  idleMs: 60_000,
  /** The whole answer. */
  totalMs: 600_000,
} as const

// Provider names and model ids follow Settings → AI's bounds (P2-1).
export { MAX_MODEL_ID_LENGTH, MAX_PROVIDER_NAME_LENGTH } from './ai-providers'
/** Provider ids (main's are shorter; the bound also covers the e2e fakes, D-119). */
export const MAX_PROVIDER_ID_LENGTH = 128
export const MAX_MODEL_NAME_LENGTH = 120
/** Models listed in the picker, all providers together. */
export const MAX_CHAT_MODELS = 200
/** Providers whose listing failed, named in the picker. */
export const MAX_FAILED_PROVIDERS = 50
/** A provider's error text shown under the friendly message. */
export const MAX_ERROR_DETAIL_LENGTH = 300
/** Longest link a chat answer can open. */
export const MAX_CHAT_LINK_LENGTH = 2048

/** Where "Set up a model" leads: Settings → AI (P2-1's model settings). */
export const CHAT_SETTINGS_URL = 'dainamo://settings/ai'

export const CHAT_MESSAGE_ROLES = ['user', 'assistant'] as const
export type ChatMessageRole = (typeof CHAT_MESSAGE_ROLES)[number]

/**
 * An answer's state: `streaming` until it ends `complete`, `stopped` (the user stopped it,
 * keeping what had arrived) or `error`. User messages are always `complete`.
 */
export const CHAT_MESSAGE_STATUSES = ['streaming', 'complete', 'stopped', 'error'] as const
export type ChatMessageStatus = (typeof CHAT_MESSAGE_STATUSES)[number]

/**
 * Why an answer failed: the provider's `ChatErrorCode`s (but `cancelled`, which is a stop),
 * `timeout` (the model went quiet, D-116) and `unknown`. A provider that could not be reached
 * is `unavailable`.
 */
export const CHAT_FAILURES = [
  'unavailable',
  'unauthorized',
  'rate-limited',
  'context-too-long',
  'invalid-request',
  'timeout',
  /** The provider ended the answer as cancelled, though it was not stopped here. */
  'interrupted',
  /** The answer's provider was removed in Settings while it streamed. */
  'provider-removed',
  /**
   * A saved answer that was still streaming when Dainamo stopped without closing the window
   * (a crash): only a marker was saved, not its text (P3-1, D-136).
   */
  'not-finished',
  /**
   * Research (P3-3, D-148): where the run's requests go changed while it ran (another
   * endpoint, or the provider moved off this device), so it stopped sending.
   */
  'destination-changed',
  /** Research: no page could be read, so there was nothing to answer from. */
  'research-failed',
  'unknown',
] as const
export type ChatFailure = (typeof CHAT_FAILURES)[number]

/**
 * What `send` and `regenerate` did: `sent`, or why not. `busy`: an answer is streaming
 * (here, or the app's limit of streams elsewhere). `no-model`: nothing is set up. `full`:
 * the conversation reached its limits. `nothing`: no answer to regenerate. From P2-3:
 * `page-changed`: the attached page's tab no longer shows it (or the attachment was
 * replaced), so nothing was sent (D-121); `needs-confirmation`: page text would go to a
 * remote provider, and the sidebar asks first (D-122).
 */
export const CHAT_SEND_OUTCOMES = [
  'sent',
  'busy',
  'no-model',
  'full',
  'nothing',
  'page-changed',
  'needs-confirmation',
] as const
export type ChatSendOutcome = (typeof CHAT_SEND_OUTCOMES)[number]

/**
 * What a confirmation is about: an attached page, a selection, a tab list (P3-2), several of
 * these, or only a conversation already holding some.
 */
export const PAGE_CONFIRMATION_CONTENTS = [
  'page',
  'selection',
  'conversation',
  'tab-list',
  'several',
] as const
export type PageConfirmationContent = (typeof PAGE_CONFIRMATION_CONTENTS)[number]

/**
 * The stored "Don't ask again" choices a confirmation covers (P3-2, D-143): page text
 * (pages and selections, D-122) and tab lists (titles and addresses) are separate choices.
 */
export const CONSENT_KINDS = ['page-text', 'tab-list'] as const
export type ConsentKind = (typeof CONSENT_KINDS)[number]

/** Control, format (bidi, zero-width) and line-separator characters: never in a label. */
const UNSAFE_LABEL_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu

/**
 * A provider or model name, or a provider's error text, as the UI shows it: unsafe characters
 * dropped, whitespace collapsed, at most `max` code points. These come from configuration or
 * from a provider's server, so they are untrusted text.
 */
export function cleanChatLabel(text: string, max: number): string {
  const cleaned = text.replace(/\s+/gu, ' ').replace(UNSAFE_LABEL_CHARACTERS, '').trim()
  return Array.from(cleaned).slice(0, max).join('').trim()
}

/**
 * The http(s) URL a chat link may open, normalised (`URL.href`: an IDN host in punycode, so
 * it reads as what it is), or null: other schemes (`javascript:`, `data:`, `file:`,
 * `dainamo:`), relative links, credentials (`https://bank.example@evil.example`), whitespace
 * or control characters, and over-long URLs are refused (D-117). Main checks again before
 * opening a tab.
 */
export function safeChatLinkUrl(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_CHAT_LINK_LENGTH) return null
  if (/[\s\p{Cc}\p{Cf}]/u.test(raw)) return null
  if (!/^https?:\/\//i.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.hostname === '' || url.username !== '' || url.password !== '') return null
  return url.href.length > MAX_CHAT_LINK_LENGTH ? null : url.href
}

/**
 * Where messages to a model go, for the line under the chat input (D-118) and the new-tab
 * page's Ask AI hint (D-126): local models name their provider, remote ones say they are sent.
 */
export function destinationOf(model: {
  readonly location: 'local' | 'remote'
  readonly providerName: string
}): string {
  return model.location === 'local'
    ? `Local · ${model.providerName}`
    : `Sent to ${model.providerName}`
}

/** Saved conversations (P3-1, D-135 to D-139). */
export const CONVERSATION_LIMITS = {
  /** Conversations kept; past it the least recently used ones are deleted (D-136). */
  maxSaved: 500,
  /** A title as stored and shown, in code points. */
  maxTitleLength: 100,
  /** A title taken from the first question is cut shorter. */
  autoTitleLength: 60,
  /** Longest search text. */
  maxSearchLength: 64,
  /** Conversations per page of the list. */
  pageSize: 50,
  /** Attachments one stored message may carry (P3-2 attaches several tabs). */
  maxAttachmentsPerMessage: 16,
} as const

/**
 * A conversation's title from its first question (no model call writes titles, D-137):
 * unsafe characters dropped, whitespace collapsed, cut at a word boundary to at most
 * `CONVERSATION_LIMITS.autoTitleLength` code points with an ellipsis. Empty if nothing is left.
 */
export function conversationTitleFrom(question: string): string {
  const cleaned = cleanChatLabel(question, Number.MAX_SAFE_INTEGER)
  const points = Array.from(cleaned)
  const max = CONVERSATION_LIMITS.autoTitleLength
  if (points.length <= max) return cleaned
  const cut = points.slice(0, max - 1).join('')
  const space = cut.lastIndexOf(' ')
  // At the last word boundary, unless that drops most of the text.
  const kept = space >= max / 2 ? cut.slice(0, space) : cut
  return `${kept.trimEnd()}…`
}

/** A title the user typed (rename) or read back from storage, as stored and shown. */
export function cleanConversationTitle(title: string): string {
  return cleanChatLabel(title, CONVERSATION_LIMITS.maxTitleLength)
}
