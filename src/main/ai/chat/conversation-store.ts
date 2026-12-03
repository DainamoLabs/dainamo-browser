import {
  CHAT_LIMITS,
  cleanConversationTitle,
  conversationTitleFrom,
  CONVERSATION_LIMITS,
} from '@shared/chat'
import type { ConversationCursor, ConversationSummary } from '@shared/ipc/contract'
import type { Logger } from '../../logging'
import type { AiConversationRepository } from '../../storage/ai-conversation-repository'
import { attachmentContext } from './chat-session'
import { decodeMessage, encodeMessage, MAX_STORED_DATA_LENGTH } from './conversation-format'
import type { ConversationRecord, MessageRecord, RestoredConversation } from './conversation-record'

/** How long changes wait before they are written together (D-136). */
export const CONVERSATION_FLUSH_MS = 1000

export interface ConversationStoreDeps {
  readonly repository: AiConversationRepository
  readonly log: Logger
  /** Conversations open in windows: never evicted by the cap. */
  readonly openIds: () => ReadonlySet<string>
  /** Something was written or deleted: the sidebar's lists read again. */
  readonly onChange?: () => void
  readonly now?: () => number
  readonly flushDelayMs?: number
  readonly maxConversations?: number
}

/** A page of the list (titles cleaned), and where the next one starts. */
export interface ConversationPage {
  readonly rows: readonly Omit<ConversationSummary, 'current' | 'openElsewhere'>[]
  readonly next: ConversationCursor | null
}

/**
 * Saved conversations (P3-1, D-135, D-136): writes what the chat sessions hand it, batched
 * and as differences, and reads conversations back, validated and within the chat's bounds.
 * It knows nothing of windows, private or not: the chat service decides what is saved.
 */
export interface ConversationStore {
  /**
   * `source` (window `key`'s conversation) changed: it is written within the flush delay,
   * as it is then. Never called for a streamed delta (the session reports none).
   */
  schedule(key: number, source: () => ConversationRecord): void
  /** Drops what `key` scheduled (its window closed, or saving was turned off). */
  unschedule(key: number): void
  /** Drops everything scheduled. */
  unscheduleAll(): void
  /** Writes `record` now (a conversation being replaced or closed). */
  write(record: ConversationRecord): void
  /** Writes everything scheduled now. */
  flush(): void
  /** A saved conversation, or null if it is not stored. */
  load(id: string): Promise<RestoredConversation | null>
  list(query: string | undefined, after: ConversationCursor | undefined): Promise<ConversationPage>
  /** False if it is not stored. */
  rename(id: string, title: string): Promise<boolean>
  /**
   * Deletes the stored ones of `ids` for good: from now on nothing writes them again, even a
   * window that still shows one. An id that is not stored is left alone (a window may still
   * save it). Resolves with the ids deleted.
   */
  remove(ids: readonly string[]): Promise<string[]>
  /** Deletes every stored conversation and message, the same way; resolves with the ids. */
  removeAll(): Promise<string[]>
  /** Conversations that changed at or after `start` (all of them for 0). */
  idsUpdatedSince(start: number): Promise<string[]>
  count(): Promise<number>
  dispose(): void
}

/** What was last written of a conversation, to write only what changed. */
interface Written {
  readonly title: string
  /** Message id to `fingerprint`. */
  readonly messages: ReadonlyMap<number, string>
}

/**
 * What tells a saved message from a changed one: once an answer ends, it no longer changes;
 * while it streams only its marker is saved.
 */
function fingerprint(message: MessageRecord): string {
  return JSON.stringify([
    message.role,
    message.status,
    message.text.length,
    message.truncated,
    message.error?.code ?? null,
    message.attachments.length,
    message.model?.providerId ?? null,
    message.model?.modelId ?? null,
    // A research answer's citations are resolved when it ends (P3-3).
    message.research?.citations.length ?? null,
    message.research?.quotes.length ?? null,
  ])
}

/** A stored time as the list sends it (the contract's range; a damaged row sorts first). */
function clampTime(time: number): number {
  return Number.isSafeInteger(time) ? Math.max(0, time) : 0
}

/** The conversation's size as the session counts it: messages and the page text they carry. */
function sizeOf(message: MessageRecord): number {
  return (
    message.text.length +
    message.attachments.reduce((sum, page) => sum + attachmentContext(page).text.length, 0)
  )
}

export function createConversationStore(deps: ConversationStoreDeps): ConversationStore {
  const { repository, log } = deps
  const now = deps.now ?? (() => Date.now())
  const delay = deps.flushDelayMs ?? CONVERSATION_FLUSH_MS
  const max = deps.maxConversations ?? CONVERSATION_LIMITS.maxSaved
  const pending = new Map<number, () => ConversationRecord>()
  const written = new Map<string, Written>()
  /** Deleted conversations: a window still showing one never writes it back. */
  const deleted = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null

  /** Never written again (deleted), nor waited for. */
  const forget = (ids: readonly string[]) => {
    for (const id of ids) {
      deleted.add(id)
      written.delete(id)
    }
  }

  const changed = () => {
    try {
      deps.onChange?.()
    } catch (error) {
      log.error('a conversation listener failed', { error })
    }
  }

  const write = (record: ConversationRecord) => {
    if (deleted.has(record.id) || record.messages.length === 0) return
    const before = written.get(record.id)
    const firstQuestion = record.messages.find((message) => message.role === 'user')
    const title = record.title ?? conversationTitleFrom(firstQuestion?.text ?? '')
    const messages = new Map<number, string>()
    const upserts = []
    for (const message of record.messages) {
      const print = fingerprint(message)
      messages.set(message.id, print)
      if (before?.messages.get(message.id) !== print) upserts.push(encodeMessage(message))
    }
    // Something stored is gone (an answer Regenerate replaced, rows a load skipped).
    const dropped =
      before !== undefined && [...before.messages.keys()].some((id) => !messages.has(id))
    if (before !== undefined && upserts.length === 0 && !dropped && before.title === title) {
      return
    }
    written.set(record.id, { title, messages })
    repository
      .save(
        { id: record.id, title, at: now(), upserts, keep: [...messages.keys()] },
        { max, keep: deps.openIds() },
      )
      .then(
        ({ evicted }) => {
          for (const id of evicted) {
            written.delete(id)
            deleted.add(id)
          }
          if (evicted.length > 0)
            log.info('dropped the oldest conversations', { count: evicted.length })
          changed()
        },
        (error: unknown) => {
          // Written again in full at the next change.
          written.delete(record.id)
          log.error('could not save a conversation', { error })
        },
      )
  }

  const flush = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    const sources = [...pending.values()]
    pending.clear()
    for (const source of sources) write(source())
  }

  return {
    schedule(key, source) {
      pending.set(key, source)
      timer ??= setTimeout(flush, delay)
    },
    unschedule(key) {
      pending.delete(key)
    },
    unscheduleAll() {
      pending.clear()
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
    write,
    flush,

    async load(id) {
      if (deleted.has(id)) return null
      const stored = await repository.load(id, CHAT_LIMITS.maxMessages)
      if (stored === null) return null
      const messages: MessageRecord[] = []
      const prints = new Map<number, string>()
      let size = 0
      let data = 0
      let skipped = 0
      let full = false
      // Rows not loaded (skipped, past the bounds, or past the rows read) are marked so the
      // next write deletes them: they never come back in a later load.
      if (stored.maxSeq > (stored.messages.at(-1)?.seq ?? 0)) prints.set(stored.maxSeq, '')
      for (const row of stored.messages) {
        prints.set(row.seq, '')
        if (full) continue
        data += row.data.length
        const decoded = decodeMessage(row)
        if ('problem' in decoded) {
          skipped += 1
          log.warn('skipped a saved message that is not valid', { problem: decoded.problem })
          continue
        }
        size += sizeOf(decoded.message)
        if (size > CHAT_LIMITS.maxConversationLength || data > MAX_STORED_DATA_LENGTH) {
          log.warn('a saved conversation is larger than allowed; the rest is not loaded')
          full = true
          continue
        }
        messages.push(decoded.message)
        prints.set(decoded.message.id, fingerprint(decoded.message))
      }
      if (skipped > 0) log.warn('a saved conversation had messages that are not valid', { skipped })
      const firstQuestion = messages.find((message) => message.role === 'user')
      const title =
        cleanConversationTitle(stored.title) || conversationTitleFrom(firstQuestion?.text ?? '')
      written.set(id, { title, messages: prints })
      return { id, title, messages, nextId: stored.maxSeq + 1 }
    },

    async list(query, after) {
      const rows = await repository.list({
        ...(query !== undefined && { query }),
        ...(after !== undefined && { after }),
        limit: CONVERSATION_LIMITS.pageSize + 1,
      })
      const page = rows.slice(0, CONVERSATION_LIMITS.pageSize)
      const last = page.at(-1)
      return {
        rows: page.map((row) => ({
          id: row.id,
          title: cleanConversationTitle(row.title),
          updatedAt: clampTime(row.updatedAt),
          messageCount: Math.min(Math.max(0, row.messageCount), CHAT_LIMITS.maxMessages),
        })),
        next:
          rows.length > page.length && last !== undefined
            ? { updatedAt: clampTime(last.updatedAt), id: last.id }
            : null,
      }
    },

    async rename(id, title) {
      if (deleted.has(id)) return false
      const renamed = await repository.rename(id, title)
      if (!renamed) return false
      const before = written.get(id)
      if (before !== undefined) written.set(id, { ...before, title })
      changed()
      return true
    },

    async remove(ids) {
      // Only stored ones are tombstoned: an unsaved id stays writable (D-139).
      const stored = await repository.existing(ids)
      if (stored.length === 0) return []
      forget(stored)
      await repository.remove(stored)
      changed()
      return stored
    },

    async removeAll() {
      const stored = await repository.allIds()
      forget(stored)
      // Every row, whatever its time (no lower bound).
      await repository.removeAll()
      changed()
      return stored
    },

    idsUpdatedSince: (start) => repository.idsUpdatedSince(start),
    count: () => repository.count(),

    dispose() {
      flush()
    },
  }
}
