/**
 * Page awareness (P2-3, D-120 to D-124): what the AI sidebar may attach from a page, shared by
 * main, the IPC contract and the browser UI. Page text and selections are untrusted data: they
 * reach a model only as `untrusted-text` parts, only on the user's action.
 */

/**
 * Most page text attached, in UTF-16 code units (D-120): about 15,000 tokens, which holds a
 * long article whole and fits the context of current cloud models and of local models set up
 * with a context of 16K tokens or more. Longer pages are cut there and marked truncated.
 */
export const MAX_PAGE_TEXT_LENGTH = 60_000

/** Most selected text sent (D-123); a longer selection is cut there and marked truncated. */
export const MAX_SELECTION_TEXT_LENGTH = 10_000

/** An attachment's title as shown and sent (cleaned, one line). */
export const MAX_ATTACHMENT_TITLE_LENGTH = 300

/** An attachment's address as shown and sent. Longer addresses are cut (with an ellipsis). */
export const MAX_ATTACHMENT_URL_LENGTH = 2048

export const ATTACHMENT_KINDS = ['page', 'selection'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/**
 * Most pages (tabs) one message carries (P3-2, D-140): enough to compare a handful of
 * sources, few enough that the chips, the confirmation card and the reads stay small.
 */
export const MAX_PAGES_PER_MESSAGE = 8

/**
 * All page and selection text one message carries together (P3-2, D-141), in UTF-16 code
 * units: about 25,000 tokens. One page keeps D-120's own bound (it is below this); several
 * share this budget (`shareBudget`), so a message with many tabs stays within half of the
 * conversation's bound and within the context of 32K-token local models.
 */
export const MAX_MESSAGE_PAGE_TEXT = 100_000

/**
 * Attachments the composer holds at most: the pages, one selection and one tab list.
 */
export const MAX_COMPOSER_ATTACHMENTS = MAX_PAGES_PER_MESSAGE + 2

/**
 * How much of each text fits a shared budget (P3-2, D-141): the shorter texts are kept whole
 * and what they leave is split evenly among the longer ones ("water filling"), so a short page
 * is never cut to make room it does not need. Returns each text's allowed length, in input
 * order; the sum never exceeds `budget`.
 */
export function shareBudget(lengths: readonly number[], budget: number): number[] {
  const order = lengths.map((length, index) => ({ length: Math.max(0, length), index }))
  order.sort((a, b) => a.length - b.length || a.index - b.index)
  const caps = new Array<number>(lengths.length).fill(0)
  let left = Math.max(0, Math.floor(budget))
  order.forEach(({ length, index }, position) => {
    const share = Math.floor(left / (order.length - position))
    const cap = Math.min(length, share)
    caps[index] = cap
    left -= cap
  })
  return caps
}

/**
 * Why a page cannot be attached: a `dainamo://` page (`internal`), the PDF viewer (`pdf`), an
 * error or crash panel (`error`), anything not an http(s) page (`unsupported`: `about:`,
 * `data:`, `file:`, a new-tab page), a page that did not answer in time or navigated while it
 * was read (`unavailable`), an empty page (`empty`), or a message that already carries
 * `MAX_PAGES_PER_MESSAGE` pages (`limit`, P3-2).
 */
export const PAGE_UNSUPPORTED_REASONS = [
  'internal',
  'pdf',
  'error',
  'unsupported',
  'unavailable',
  'empty',
  'excluded',
  'editable',
  'limit',
] as const
export type PageUnsupportedReason = (typeof PAGE_UNSUPPORTED_REASONS)[number]

/**
 * One-click actions with a fixed instruction (D-122, D-123). `summarize` sends the page; the
 * others send the selection.
 */
export const QUICK_ACTIONS = ['summarize', 'explain', 'translate', 'rewrite'] as const
export type QuickAction = (typeof QUICK_ACTIONS)[number]

/** Longest language name in "Translate to …". */
export const MAX_LANGUAGE_NAME_LENGTH = 60

/**
 * The fixed instruction of a quick action: the user's message, shown as sent. It never
 * contains page text (that goes in its own untrusted part).
 */
export function quickActionPrompt(action: QuickAction, language: string): string {
  switch (action) {
    case 'summarize':
      return 'Summarize this page. Give its main points in a few short paragraphs or a list.'
    case 'explain':
      return 'Explain the selected text in plain language.'
    case 'translate':
      return `Translate the selected text into ${language}. Reply with the translation only.`
    case 'rewrite':
      return (
        'Rewrite the selected text so it is clearer and easier to read, keeping its meaning. ' +
        'Reply with the rewritten text only.'
      )
  }
}

/** Control characters but tab and line feed, and invisible format characters. */
const UNSAFE_TEXT =
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/**
 * Untrusted text (page text or a selection) as it is shown and sent: line breaks unified,
 * control, bidi and zero-width characters removed, spaces at line ends removed (indentation
 * is kept, for code), at most one empty line in a row, trimmed. Linear in the input.
 */
export function cleanPageText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
    .replace(UNSAFE_TEXT, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** `text` cut to at most `max` UTF-16 code units, never splitting a surrogate pair. */
export function cutAt(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

/** An address's host (with any port), as the tab picker and confirmation show it; '' if none. */
export function attachmentHost(url: string): string {
  try {
    return new URL(url).host
  } catch (error: unknown) {
    if (error instanceof TypeError) return ''
    throw error
  }
}

/**
 * An address for display and attribution: without its fragment, at most
 * `MAX_ATTACHMENT_URL_LENGTH` characters.
 */
export function attachmentUrl(url: string): string {
  const hash = url.indexOf('#')
  const bare = hash === -1 ? url : url.slice(0, hash)
  return bare.length <= MAX_ATTACHMENT_URL_LENGTH
    ? bare
    : `${cutAt(bare, MAX_ATTACHMENT_URL_LENGTH - 1)}…`
}
