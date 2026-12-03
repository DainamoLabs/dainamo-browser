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
 * Why a page cannot be attached: a `dainamo://` page (`internal`), the PDF viewer (`pdf`), an
 * error or crash panel (`error`), anything not an http(s) page (`unsupported`: `about:`,
 * `data:`, `file:`, a new-tab page), a page that did not answer in time or navigated while it
 * was read (`unavailable`), or an empty page (`empty`).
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
