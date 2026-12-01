/**
 * Text from pages (a selection, a misspelled word) and from settings (a custom search
 * engine's name) shown in native menus. Menus render plain text, but a label can still
 * mislead: bidi controls reorder it, control and zero-width characters hide parts of it,
 * and `&` marks a mnemonic in Electron labels on every platform.
 */

/** Characters dropped from labels and from queries built from page text. */
const INVISIBLE =
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g

/** Line breaks, tabs and every other whitespace run become one space. */
const WHITESPACE = /[\s\u2028\u2029]+/g

/** Longest selection sent to a search engine from the context menu. */
export const MAX_SELECTION_QUERY_LENGTH = 1000

/** The part of a selection (UTF-16 code units) the menus look at at all. */
export const MAX_SELECTION_INPUT_LENGTH = 4 * MAX_SELECTION_QUERY_LENGTH

/**
 * The first `max` UTF-16 code units of `text`, never ending in half a surrogate pair. Page
 * text can be megabytes long (a page may select its whole body), so everything here works
 * on a bounded prefix and never scans the rest.
 */
export function prefix(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

/** Removes invisible and reordering characters and collapses whitespace. */
export function cleanText(text: string): string {
  return text.replace(INVISIBLE, '').replace(WHITESPACE, ' ').trim()
}

/**
 * Cuts `text` to `max` characters (code points), ending with an ellipsis if cut (or if
 * `cut` says the text was already shortened).
 */
function truncate(text: string, max: number, cut: boolean): string {
  const chars = Array.from(text)
  if (chars.length <= max && !cut) return text
  if (chars.length < max) return `${text.trimEnd()}…`
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}…`
}

/**
 * Untrusted text shown as one line of plain text (a menu label, a server's auth realm):
 * cleaned and at most `max` characters, ending with an ellipsis if cut.
 */
export function untrustedLine(text: string, max: number): string {
  // At most 4 code units per shown character are looked at (cleaning drops invisible ones).
  const bounded = prefix(text, max * 4)
  return truncate(cleanText(bounded), max, bounded.length < text.length)
}

/**
 * Untrusted text as part of a menu label: `untrustedLine`, with `&` doubled so it shows as
 * itself instead of marking a mnemonic.
 */
export function menuLabelText(text: string, max: number): string {
  return untrustedLine(text, max).replace(/&/g, '&&')
}

/** A selection as a search query: cleaned and bounded. */
export function selectionQuery(text: string): string {
  return Array.from(cleanText(prefix(text, MAX_SELECTION_INPUT_LENGTH)))
    .slice(0, MAX_SELECTION_QUERY_LENGTH)
    .join('')
    .trim()
}
