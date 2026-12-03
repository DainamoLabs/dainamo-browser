import type { ChatMessage, ChatRequest, ContentPart, ModelId } from '@core/ai/types'

/** Page text or a selection attached to a message (P2-3, D-124), sent framed as untrusted. */
export type UntrustedTextPart = Extract<ContentPart, { readonly kind: 'untrusted-text' }>

/** One message of a conversation as the request sees it. */
export interface ChatTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
  /** Untrusted material sent before the user's text (always empty in P2-2). */
  readonly context: readonly UntrustedTextPart[]
}

/**
 * What every conversation starts with (D-116): the answer is shown as limited Markdown, so
 * the model is asked for that. It carries no page content and nothing about the user.
 */
export const CHAT_SYSTEM_PROMPT =
  'You are the assistant in Dainamo Browser. Answer helpfully and concisely. Format answers ' +
  'in Markdown (paragraphs, lists, code blocks, tables, links). Do not use HTML or images: ' +
  'they are shown as plain text.'

/**
 * The provider request for a conversation: the system prompt, then the turns in order.
 * Consecutive turns of the same role (a question whose answer failed, then another) are
 * merged into one message, since several providers require alternating roles. Untrusted
 * context parts stay `untrusted-text` parts, never instructions.
 */
export function buildChatRequest(model: ModelId, turns: readonly ChatTurn[]): ChatRequest {
  const merged: { role: 'user' | 'assistant'; content: ContentPart[] }[] = []
  for (const turn of turns) {
    if (turn.text === '' && turn.context.length === 0) continue
    const parts: ContentPart[] = [...turn.context, { kind: 'text', text: turn.text }]
    const last = merged.at(-1)
    if (last?.role === turn.role) last.content.push({ kind: 'text', text: '\n\n' }, ...parts)
    else merged.push({ role: turn.role, content: parts })
  }
  const messages: ChatMessage[] = [
    { role: 'system', content: [{ kind: 'text', text: CHAT_SYSTEM_PROMPT }] },
    ...merged.map(({ role, content }) => ({ role, content })),
  ]
  return { model, messages }
}
