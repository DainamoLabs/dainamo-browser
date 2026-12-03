import type { ChatFailure, ChatMessageStatus } from '@shared/chat'
import type { ChatModel } from '@shared/ipc/contract'
import type { AttachmentKind } from '@shared/page-context'

/**
 * A conversation as it is saved and restored (P3-1, D-135, D-136): what the chat session
 * hands the conversation store, and what the store gives back. Electron-free.
 */

/**
 * Page text or a selection a message carried (P2-3, D-124), with the text exactly as it was
 * attached: a restored conversation sends it again, framed the same way, with follow-ups.
 */
export interface PageRecord {
  readonly kind: AttachmentKind
  /** Cleaned, one line, bounded (the page's title). */
  readonly title: string
  /** Without its fragment, bounded. */
  readonly url: string
  readonly text: string
  readonly truncated: boolean
}

export interface MessageRecord {
  /** The message's id in its conversation (its order). */
  readonly id: number
  readonly role: 'user' | 'assistant'
  /** The question, or the answer; empty while an answer streams (only a marker is saved). */
  readonly text: string
  readonly status: ChatMessageStatus
  /** The model that wrote an answer, with its names as they were then (null for questions). */
  readonly model: ChatModel | null
  readonly truncated: boolean
  readonly error: { readonly code: ChatFailure; readonly detail: string } | null
  /** What the message carried (P2-3 writes one page at most; P3-2 attaches several tabs). */
  readonly attachments: readonly PageRecord[]
  /** When it was added (ms since epoch). */
  readonly at: number
}

export interface ConversationRecord {
  readonly id: string
  /** Null until the first question is sent. */
  readonly title: string | null
  readonly messages: readonly MessageRecord[]
}

/** A saved conversation read back: no answer streams, and new messages take ids from `nextId`. */
export interface RestoredConversation {
  readonly id: string
  readonly title: string
  readonly messages: readonly MessageRecord[]
  readonly nextId: number
}
