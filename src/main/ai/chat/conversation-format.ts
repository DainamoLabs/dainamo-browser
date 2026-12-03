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
import { RESEARCH_LIMITS } from '@shared/research'
import { TAB_LIST_LIMITS } from '@shared/tab-list'
import { attachmentTitle } from '../page/page-text'
import type { AiMessageRow } from '../../storage/ai-conversation-repository'
import type { AttachmentRecord, MessageRecord, ResearchRecord } from './conversation-record'

/**
 * How a message is stored (P3-1, D-136): its own text in a column (searched), the rest as
 * versioned JSON validated with zod when read. Version 1 carries page and selection
 * attachments; version 2 (P3-2, D-144) adds tab lists; version 3 (P3-3, D-149) adds a research
 * answer's sources and citations, and is what is written. All three are read.
 */
export const MESSAGE_FORMAT_VERSION = 3

/** Tabs a stored tab list may say it left out (more is a damaged row). */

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

/** "My open tabs" (P3-2, version 2): titles and stripped addresses, never page text. */
const tabListSchema = z.strictObject({
  kind: z.literal('tab-list'),
  tabs: z
    .array(
      z.strictObject({
        title: z.string().max(TAB_LIST_LIMITS.maxTitleLength * 2),
        address: z.string().max(TAB_LIST_LIMITS.maxAddressLength * 2),
      }),
    )
    .max(TAB_LIST_LIMITS.maxTabs),
  leftOut: z.number().int().min(0).max(TAB_LIST_LIMITS.maxLeftOut),
})

const v1AttachmentSchema = z.discriminatedUnion('kind', [pageSchema, selectionSchema])
const v2AttachmentSchema = z.discriminatedUnion('kind', [
  pageSchema,
  selectionSchema,
  tabListSchema,
])

const messageFields = {
  status: z.enum(CHAT_MESSAGE_STATUSES),
  model: chatModelSchema.nullable(),
  truncated: z.boolean(),
  error: z
    .strictObject({
      code: z.enum(CHAT_FAILURES),
      detail: z.string().max(MAX_ERROR_DETAIL_LENGTH),
    })
    .nullable(),
}

const sourceNumber = z.number().int().min(1).max(RESEARCH_LIMITS.maxSources)

/** A research answer's sources and citations (P3-3, version 3). */
const researchSchema = z.strictObject({
  sources: z
    .array(
      z.strictObject({
        title: z.string().max(MAX_ATTACHMENT_TITLE_LENGTH),
        url: z.string().max(MAX_ATTACHMENT_URL_LENGTH),
        failed: z.boolean(),
        cut: z.boolean(),
      }),
    )
    .min(RESEARCH_LIMITS.minSources)
    .max(RESEARCH_LIMITS.maxSources),
  citations: z.array(sourceNumber).max(RESEARCH_LIMITS.maxSources),
  invalid: z.number().int().min(0).max(RESEARCH_LIMITS.maxInvalid),
  quotes: z
    .array(
      z.strictObject({
        numbers: z.array(sourceNumber).min(1).max(RESEARCH_LIMITS.maxNumbersPerMarker),
        text: z.string().max(RESEARCH_LIMITS.maxQuoteLength),
        found: z.boolean(),
      }),
    )
    .max(RESEARCH_LIMITS.maxQuotes),
  requests: z.number().int().min(1).max(RESEARCH_LIMITS.maxRequests),
  perPage: z.boolean(),
})

const messageDataSchema = z.discriminatedUnion('v', [
  z.strictObject({
    v: z.literal(1),
    ...messageFields,
    attachments: z.array(v1AttachmentSchema).max(CONVERSATION_LIMITS.maxAttachmentsPerMessage),
  }),
  z.strictObject({
    v: z.literal(2),
    ...messageFields,
    attachments: z.array(v2AttachmentSchema).max(CONVERSATION_LIMITS.maxAttachmentsPerMessage),
  }),
  z.strictObject({
    v: z.literal(MESSAGE_FORMAT_VERSION),
    ...messageFields,
    attachments: z.array(v2AttachmentSchema).max(CONVERSATION_LIMITS.maxAttachmentsPerMessage),
    research: researchSchema.nullable(),
  }),
])

/** A stored research record read back: its titles cleaned again, its numbers in range. */
/** An http(s) address that parses. */
function isWebAddress(raw: string): boolean {
  if (!/^https?:\/\//i.test(raw)) return false
  try {
    const { protocol } = new URL(raw)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function decodeResearch(research: z.output<typeof researchSchema>): ResearchRecord | null {
  const count = research.sources.length
  const inRange = (number: number) => number <= count
  if (!research.citations.every(inRange)) return null
  if (!research.quotes.every((quote) => quote.numbers.every(inRange))) return null
  // One request, or one per page and one to combine (D-146, D-147), as `perPage` says.
  if (research.requests !== (research.perPage ? count + 1 : 1)) return null
  // Sources are web pages (D-145): an address read back is http(s) or the row is refused.
  if (!research.sources.every((source) => isWebAddress(source.url))) return null
  return {
    sources: research.sources.map((source) => ({
      title: attachmentTitle(source.title, source.url),
      url: source.url,
      failed: source.failed,
      cut: source.cut,
    })),
    citations: [...research.citations],
    invalid: research.invalid,
    quotes: research.quotes.map((quote) => ({
      numbers: [...quote.numbers],
      text: quote.text,
      found: quote.found,
    })),
    requests: research.requests,
    perPage: research.perPage,
  }
}

/** A research record as stored. */
function encodeResearch(research: ResearchRecord): z.input<typeof researchSchema> {
  return {
    sources: research.sources.map((source) => ({
      title: source.title,
      url: source.url,
      failed: source.failed,
      cut: source.cut,
    })),
    citations: [...research.citations],
    invalid: research.invalid,
    quotes: research.quotes.map((quote) => ({
      numbers: [...quote.numbers],
      text: quote.text,
      found: quote.found,
    })),
    requests: research.requests,
    perPage: research.perPage,
  }
}

/** An attachment as stored (only the fields of its kind). */
function encodeAttachment(attachment: AttachmentRecord): z.input<typeof v2AttachmentSchema> {
  if (attachment.kind === 'tab-list') {
    return {
      kind: 'tab-list',
      tabs: attachment.tabs.map((tab) => ({ title: tab.title, address: tab.address })),
      leftOut: attachment.leftOut,
    }
  }
  return {
    kind: attachment.kind,
    title: attachment.title,
    url: attachment.url,
    text: attachment.text,
    truncated: attachment.truncated,
  }
}

/** A stored attachment read back: its names cleaned again, as when they arrived. */
function decodeAttachment(attachment: z.output<typeof v2AttachmentSchema>): AttachmentRecord {
  if (attachment.kind === 'tab-list') {
    return {
      kind: 'tab-list',
      tabs: attachment.tabs.map((tab) => ({
        title: cleanChatLabel(tab.title, TAB_LIST_LIMITS.maxTitleLength),
        address: cleanChatLabel(tab.address, TAB_LIST_LIMITS.maxAddressLength),
      })),
      leftOut: attachment.leftOut,
    }
  }
  return {
    kind: attachment.kind,
    // Shown in the conversation: cleaned again, like the names below.
    title: attachmentTitle(attachment.title, attachment.url),
    url: attachment.url,
    text: attachment.text,
    truncated: attachment.truncated,
  }
}

/** A message as a row (the store checked that it is within the chat's bounds). */
export function encodeMessage(message: MessageRecord): AiMessageRow {
  const data: z.input<typeof messageDataSchema> = {
    v: MESSAGE_FORMAT_VERSION,
    status: message.status,
    model: message.model,
    truncated: message.truncated,
    error: message.error,
    attachments: message.attachments.map(encodeAttachment),
    research: message.research === null ? null : encodeResearch(message.research),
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
  const stored = data.v === MESSAGE_FORMAT_VERSION ? data.research : null
  if (user && stored !== null) return { problem: 'inconsistent' }
  const research = stored === null ? null : decodeResearch(stored)
  if (stored !== null && research === null) return { problem: 'inconsistent' }
  const attachments: AttachmentRecord[] = data.attachments.map(decodeAttachment)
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
    research,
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
