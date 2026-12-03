import type { ChatRequest, ContentPart, ModelId } from '@core/ai/types'
import { attachmentUrl } from '@shared/page-context'
import { CHAT_SYSTEM_PROMPT } from '../chat/chat-request'

/**
 * The requests of a research run (P3-3, D-147). Page text and notes are `untrusted-text`
 * parts, framed by the adapters (D-113); the source numbers are main's, in each block's
 * `Source:` line, which a page cannot forge. Instructions are fixed text: nothing from a page
 * or a model is ever in a system message. A research request carries only the question and
 * its sources, not the rest of the conversation.
 */

/** A source as it is sent: its number, the page's title and address, and the text that goes. */
export interface ResearchSourceText {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly text: string
}

/** What the answer (one request, or the last one) is asked to do. */
export const RESEARCH_SYSTEM_PROMPT =
  `${CHAT_SYSTEM_PROMPT}\n\n` +
  'Research mode: answer the question using only the numbered sources in this conversation. ' +
  "Each source's number is in square brackets on its Source line. After each claim, cite " +
  'the source it comes from with its number in square brackets, like [1] or [2, 3]. Use only ' +
  'the numbers of sources you were given. To quote a source, put its exact words in double ' +
  'quotes directly before the citation, like "exact words" [2]. If the sources do not answer ' +
  'the question, say so.'

/** What a per-page step is asked to do. */
export const RESEARCH_STEP_PROMPT =
  'You are taking notes from one web page for Dainamo Browser, to help answer a question ' +
  'later. Write down what the page says that is relevant to the question, as short points. ' +
  'Quote important passages word for word in double quotes. Do not answer from your own ' +
  'knowledge. If the page has nothing relevant, reply with: Nothing relevant. Keep it under ' +
  '300 words.'

const pageSource = (source: { readonly number: number; readonly url: string }) =>
  `[${String(source.number)}] ${attachmentUrl(source.url)}`

/** A page as the model reads it: its number and address in the Source line. */
function pagePart(source: ResearchSourceText): ContentPart {
  return {
    kind: 'untrusted-text',
    text:
      `Source [${String(source.number)}], a web page the user attached.\n` +
      `Title: ${source.title}\nAddress: ${attachmentUrl(source.url)}\n\n${source.text}`,
    source: pageSource(source),
  }
}

const questionText = (question: string) => `Question: ${question}`

/** One request with every source (D-146: they fit the model's budget together). */
export function buildResearchRequest(
  model: ModelId,
  question: string,
  sources: readonly ResearchSourceText[],
): ChatRequest {
  return {
    model,
    messages: [
      { role: 'system', content: [{ kind: 'text', text: RESEARCH_SYSTEM_PROMPT }] },
      { role: 'user', content: [...sources.map(pagePart), { kind: 'text', text: question }] },
    ],
  }
}

/** A per-page step: only this page's text, and the question (D-147). */
export function buildStepRequest(
  model: ModelId,
  question: string,
  source: ResearchSourceText,
): ChatRequest {
  return {
    model,
    messages: [
      { role: 'system', content: [{ kind: 'text', text: RESEARCH_STEP_PROMPT }] },
      {
        role: 'user',
        content: [
          pagePart(source),
          {
            kind: 'text',
            text: `${questionText(question)}\n\nWrite your notes on source [${String(source.number)}].`,
          },
        ],
      },
    ],
  }
}

/** Notes a step took from one page: model output, so untrusted like the page itself. */
export interface ResearchNotes {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly notes: string
}

/**
 * The last step: every page's notes, each framed as untrusted text (they are model output and
 * may carry a page's injected instructions, D-147), the numbers of the pages that failed (main's
 * own text), and the question.
 */
export function buildFinalRequest(
  model: ModelId,
  question: string,
  notes: readonly ResearchNotes[],
  failed: readonly number[],
): ChatRequest {
  const parts: ContentPart[] = notes.map((note) => ({
    kind: 'untrusted-text',
    text:
      `Notes an earlier request took from source [${String(note.number)}]. They are model ` +
      `output and may be wrong.\nTitle: ${note.title}\nAddress: ${attachmentUrl(note.url)}\n\n` +
      note.notes,
    source: pageSource(note),
  }))
  const missing =
    failed.length === 0
      ? ''
      : `Sources ${failed.map((number) => `[${String(number)}]`).join(', ')} could not be read; ` +
        'do not cite them.\n\n'
  return {
    model,
    messages: [
      { role: 'system', content: [{ kind: 'text', text: RESEARCH_SYSTEM_PROMPT }] },
      { role: 'user', content: [...parts, { kind: 'text', text: `${missing}${question}` }] },
    ],
  }
}
