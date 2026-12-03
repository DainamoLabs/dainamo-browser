import { z } from 'zod'
import {
  CHAT_FAILURES,
  CHAT_LIMITS,
  CHAT_MESSAGE_STATUSES,
  cleanChatLabel,
  CONVERSATION_LIMITS,
  MAX_ERROR_DETAIL_LENGTH,
  MAX_MODEL_NAME_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
} from '@shared/chat'
import { chatModelSchema } from '@shared/ipc/contract'
import {
  MAX_ATTACHMENT_TITLE_LENGTH,
  MAX_ATTACHMENT_URL_LENGTH,
  MAX_PAGE_TEXT_LENGTH,
  MAX_SELECTION_TEXT_LENGTH,
} from '@shared/page-context'
import { attachmentTitle } from '../page/page-text'
import type { AiMessageRow } from '../../storage/ai-conversation-repository'
import type { MessageRecord, PageRecord } from './conversation-record'

/**
 * How a message is stored (P3-1, D-136): its own text in a column (searched), the rest as
 * versioned JSON validated with zod when read. Version 1 carries page and selection
 * attachments; later versions add kinds (P3-2's tabs, P3-3's sources) and read version 1 too.
 */
export const MESSAGE_FORMAT_VERSION = 1

/** Longest message text stored (the longer of a question's and an answer's limits). */
export const MAX_STORED_MESSAGE_TEXT = Math.max(
  CHAT_LIMITS.maxInputLength,
  CHAT_LIMITS.maxAnswerLength,
)

/**
 * Longest `data` read, for one message and for a whole conversation: its page text cannot be
 * more than the conversation's bound, which JSON may grow sixfold at most (`\u0001` for one
 * character), with room for the rest. Checked before parsing, so a damaged or hostile
 * profile cannot make the parser work on more.
 */
export const MAX_STORED_DATA_LENGTH = CHAT_LIMITS.maxConversationLength * 6 + 16_384

const pageSchema = z.strictObject({
  kind: z.literal('page'),
  title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
  url: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
  text: z.string().max(MAX_PAGE_TEXT_LENGTH),
  truncated: z.boolean(),
})

const selectionSchema = pageSchema.extend({
  kind: z.literal('selection'),
  text: z.string().max(MAX_SELECTION_TEXT_LENGTH),
})

const attachmentSchema = z.discriminatedUnion('kind', [pageSchema, selectionSchema])

const messageDataSchema = z.strictObject({
  v: z.literal(MESSAGE_FORMAT_VERSION),
  status: z.enum(CHAT_MESSAGE_STATUSES),
  model: chatModelSchema.nullable(),
  truncated: z.boolean(),
  error: z
    .strictObject({
      code: z.enum(CHAT_FAILURES),
      detail: z.string().max(MAX_ERROR_DETAIL_LENGTH),
    })
    .nullable(),
  attachments: z.array(attachmentSchema).max(CONVERSATION_LIMITS.maxAttachmentsPerMessage),
})

/** A message as a row (the store checked that it is within the chat's bounds). */
export function encodeMessage(message: MessageRecord): AiMessageRow {
  const data: z.input<typeof messageDataSchema> = {
    v: MESSAGE_FORMAT_VERSION,
    status: message.status,
    model: message.model,
    truncated: message.truncated,
    error: message.error,
    attachments: message.attachments.map((page) => ({
      kind: page.kind,
      title: page.title,
      url: page.url,
      text: page.text,
      truncated: page.truncated,
    })),
  }
  return {
    seq: message.id,
    role: message.role,
    text: message.text,
    data: JSON.stringify(data),
    createdAt: message.at,
  }
}

/** Why a stored row was skipped (logged without its content). */
export type DecodeProblem = 'role' | 'id' | 'text' | 'size' | 'json' | 'shape' | 'inconsistent'

/**
 * A stored row as a message, or why it cannot be one. Stored text stays untrusted: names are
 * cleaned again (as when they arrived), and the browser UI shows everything as text. An answer
 * saved while it streamed (Dainamo stopped without closing its window) comes back as
 * `not-finished`, without text.
 */
export function decodeMessage(
  row: AiMessageRow,
): { readonly message: MessageRecord } | { readonly problem: DecodeProblem } {
  if (row.role !== 'user' && row.role !== 'assistant') return { problem: 'role' }
  if (!Number.isSafeInteger(row.seq) || row.seq < 1) return { problem: 'id' }
  if (row.text.length > MAX_STORED_MESSAGE_TEXT) return { problem: 'text' }
  if (row.data.length > MAX_STORED_DATA_LENGTH) return { problem: 'size' }
  let json: unknown
  try {
    json = JSON.parse(row.data)
  } catch {
    // Reported to the caller, which logs it; the row is skipped.
    return { problem: 'json' }
  }
  const parsed = messageDataSchema.safeParse(json)
  if (!parsed.success) return { problem: 'shape' }
  const data = parsed.data
  const user = row.role === 'user'
  if (
    user &&
    (data.status !== 'complete' || data.model !== null || data.error !== null || data.truncated)
  ) {
    return { problem: 'inconsistent' }
  }
  if (!user && data.attachments.length > 0) return { problem: 'inconsistent' }
  const attachments: PageRecord[] = data.attachments.map((page) => ({
    kind: page.kind,
    // Shown in the conversation: cleaned again, like the names below.
    title: attachmentTitle(page.title, page.url),
    url: page.url,
    text: page.text,
    truncated: page.truncated,
  }))
  const model =
    data.model === null
      ? null
      : {
          ...data.model,
          providerName: cleanChatLabel(data.model.providerName, MAX_PROVIDER_NAME_LENGTH),
          modelName: cleanChatLabel(data.model.modelName, MAX_MODEL_NAME_LENGTH),
        }
  const base = {
    id: row.seq,
    role: row.role,
    model,
    attachments,
    at: Number.isSafeInteger(row.createdAt) && row.createdAt >= 0 ? row.createdAt : 0,
  } as const
  if (data.status === 'streaming') {
    return {
      message: {
        ...base,
        text: '',
        status: 'error',
        truncated: false,
        error: { code: 'not-finished', detail: '' },
      },
    }
  }
  return {
    message: {
      ...base,
      text: row.text,
      status: data.status,
      truncated: data.truncated,
      error:
        data.error === null
          ? null
          : {
              code: data.error.code,
              detail: cleanChatLabel(data.error.detail, MAX_ERROR_DETAIL_LENGTH),
            },
    },
  }
}
