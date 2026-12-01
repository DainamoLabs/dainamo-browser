import { MAX_BOOKMARK_URL_LENGTH } from '@shared/bookmarks'

/**
 * Pure helpers for the bookmarks bar (D-075, D-077): where a drop lands, the bar's keyboard
 * keys and dropped links. DOM-free so they can be unit tested; main validates every drop
 * again.
 */

/** A bar item as drawn (client CSS px). */
export interface BarItemBox {
  readonly id: number
  readonly kind: 'folder' | 'url'
  readonly left: number
  readonly width: number
}

/**
 * Where a drop on the bar lands: in the gap `slot` of the bar (0: before the first item,
 * counted before the move), with the insertion marker at `markerX`; or into a folder (at its
 * end), which the bar highlights. Folders do not open while dragging: native menus cannot
 * take drops (D-075).
 */
export type BarDropTarget =
  | { readonly kind: 'slot'; readonly slot: number; readonly markerX: number }
  | { readonly kind: 'into'; readonly folderId: number }

/** Half the gap between bar items: the marker sits in the middle of the gap. */
const HALF_GAP = 1

/**
 * The drop target for a pointer at `x` over the bar's shown items (in order). `start` is where
 * the list begins (the marker's place on an empty bar). A folder takes the middle half of its
 * width (into it) unless it is what is being dragged; other items split at their middle.
 */
export function barDropAt(
  items: readonly BarItemBox[],
  x: number,
  start: number,
  draggedId: number | null = null,
): BarDropTarget {
  for (const [index, item] of items.entries()) {
    const right = item.left + item.width
    if (x >= right) continue
    const inner = x - item.left
    if (
      item.kind === 'folder' &&
      item.id !== draggedId &&
      inner >= item.width / 4 &&
      inner <= (item.width * 3) / 4
    ) {
      return { kind: 'into', folderId: item.id }
    }
    return inner < item.width / 2
      ? { kind: 'slot', slot: index, markerX: item.left - HALF_GAP }
      : { kind: 'slot', slot: index + 1, markerX: right + HALF_GAP }
  }
  const last = items.at(-1)
  return {
    kind: 'slot',
    slot: items.length,
    markerX: last === undefined ? start : last.left + last.width + HALF_GAP,
  }
}

/** Whether dropping item `fromIndex` of the bar into `slot` would leave it where it is. */
export function isNoOpSlot(fromIndex: number | null, slot: number): boolean {
  return fromIndex !== null && (slot === fromIndex || slot === fromIndex + 1)
}

/** What a key pressed on a bar item does (the bar is an ARIA toolbar with a roving focus). */
export type BarKeyAction =
  | { readonly kind: 'focus'; readonly index: number }
  /** The folder's menu, or the "»" menu. */
  | { readonly kind: 'menu' }
  | { readonly kind: 'context-menu' }
  | null

/** A focus stop of the bar: a bookmark, a folder, or the "»" button. */
export type BarStop = 'url' | 'folder' | 'overflow'

/**
 * The action for `key` on stop `index` of `count` (the shown items, then "»"): Left/Right move
 * (without wrapping), Home/End go to the ends, Down on a folder or "»" opens its menu,
 * Shift+F10 and the context-menu key open an item's context menu. Enter and Space are the
 * buttons' own (a click).
 */
export function barKeyAction(
  event: {
    readonly key: string
    readonly shiftKey: boolean
    readonly altKey: boolean
    readonly ctrlKey: boolean
    readonly metaKey: boolean
  },
  index: number,
  count: number,
  stop: BarStop,
): BarKeyAction {
  if (count === 0) return null
  const modified = event.altKey || event.ctrlKey || event.metaKey
  if (!modified && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
    return stop === 'overflow' ? null : { kind: 'context-menu' }
  }
  if (modified || event.shiftKey) return null
  switch (event.key) {
    case 'ArrowRight':
      return { kind: 'focus', index: Math.min(index + 1, count - 1) }
    case 'ArrowLeft':
      return { kind: 'focus', index: Math.max(index - 1, 0) }
    case 'Home':
      return { kind: 'focus', index: 0 }
    case 'End':
      return { kind: 'focus', index: count - 1 }
    case 'ArrowDown':
      return stop === 'url' ? null : { kind: 'menu' }
    default:
      return null
  }
}

/**
 * The link of a drop from a web page or another app: the first URL of a `text/uri-list`
 * (comment lines skipped), if it is an http(s) URL of a bookmarkable length. Main checks it
 * again; this only decides whether the bar offers the drop.
 */
export function droppedLinkUrl(uriList: string): string | null {
  // Bounded: the list may come from any page.
  for (const raw of uriList.slice(0, MAX_BOOKMARK_URL_LENGTH * 2).split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (line.length > MAX_BOOKMARK_URL_LENGTH || !/^https?:\/\//i.test(line)) return null
    return line
  }
  return null
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** `<a href="url">title</a>` with both escaped: what a dragged link carries as `text/html`. */
export function linkHtml(url: string, title: string): string {
  const escape = (text: string) => text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
  return `<a href="${escape(url)}">${escape(title)}</a>`
}

/** Largest `text/html` of a dropped link the bar reads its text from. */
export const MAX_DROPPED_HTML_LENGTH = 64 * 1024

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Decodes the common named entities and numeric references; others stay as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const hex = name[1] === 'x' || name[1] === 'X'
      const code = hex ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      // Controls and surrogates are not text (main cleans titles again, D-058).
      const text = code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      return text ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  })
}

/**
 * The text of the first link in the `text/html` a link drag carries (Chromium writes
 * `<a href="…">text</a>`), as plain text: tags dropped, common entities decoded. No HTML
 * parser runs on it: the browser UI's CSP requires Trusted Types, and the text only becomes a
 * title, which main cleans again (D-058). Too large or without a link: ''.
 */
export function droppedLinkText(html: string): string {
  if (html === '' || html.length > MAX_DROPPED_HTML_LENGTH) return ''
  const open = /<a\b[^>]*>/i.exec(html)
  if (open === null) return ''
  const start = open.index + open[0].length
  const close = html.slice(start).search(/<\/a\s*>/i)
  const inner = close === -1 ? html.slice(start) : html.slice(start, start + close)
  return decodeEntities(inner.replace(/<[^>]*>?/g, ''))
}

/** Longest dropped title the bar sends (main cleans and cuts it again, D-058). */
export const MAX_DROPPED_TITLE_LENGTH = 1024

/**
 * A dropped link's text, sent as plain text only: whitespace collapsed, cut to
 * `MAX_DROPPED_TITLE_LENGTH` UTF-16 code units without leaving half a surrogate pair.
 */
export function droppedLinkTitle(text: string): string {
  const collapsed = text
    .slice(0, MAX_DROPPED_TITLE_LENGTH * 4)
    .replace(/\s+/g, ' ')
    .trim()
  if (collapsed.length <= MAX_DROPPED_TITLE_LENGTH) return collapsed
  const cut = collapsed.slice(0, MAX_DROPPED_TITLE_LENGTH)
  const last = cut.charCodeAt(cut.length - 1)
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).trimEnd()
}
