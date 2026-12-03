import type { ChatFailure, ChatMessageStatus } from '@shared/chat'
import type { ChatModel } from '@shared/ipc/contract'
import type { AttachmentKind } from '@shared/page-context'
import type { TabListEntry } from '@shared/tab-list'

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

/**
 * "My open tabs" a message carried (P3-2, D-142): the titles and stripped addresses exactly as
 * they were sent, never page text.
 */
export interface TabListRecord {
  readonly kind: 'tab-list'
  readonly tabs: readonly TabListEntry[]
  /** Listable tabs past the cap, not sent. */
  readonly leftOut: number
}

/** Anything a message carries for the model to read (untrusted, framed when sent). */
export type AttachmentRecord = PageRecord | TabListRecord

/**
 * A research answer's sources and citations as saved (P3-3, D-149): what the answer showed,
 * without the tabs (a reopened answer's citations offer the addresses) and without the
 * intermediate notes or the text that was checked.
 */
export interface ResearchRecord {
  readonly sources: readonly {
    readonly title: string
    /** The address the user attached (without its fragment). */
    readonly url: string
    readonly failed: boolean
    readonly cut: boolean
  }[]
  readonly citations: readonly number[]
  readonly invalid: number
  readonly quotes: readonly {
    readonly numbers: readonly number[]
    readonly text: string
    readonly found: boolean
  }[]
  readonly requests: number
  readonly perPage: boolean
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
  /** What the message carried: pages, a selection, a tab list (P2-3, P3-2). */
  readonly attachments: readonly AttachmentRecord[]
  /** A research answer's sources and citations (P3-3); null otherwise (and for questions). */
  readonly research: ResearchRecord | null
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
