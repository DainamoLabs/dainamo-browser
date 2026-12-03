import {
  attachmentUrl,
  cleanPageText,
  cutAt,
  MAX_ATTACHMENT_TITLE_LENGTH,
  MAX_PAGE_TEXT_LENGTH,
  MAX_SELECTION_TEXT_LENGTH,
  type AttachmentKind,
  type PageUnsupportedReason,
} from '@shared/page-context'
import { cleanChatLabel } from '@shared/chat'

/**
 * Page text in main (P2-3, D-120, D-121): which pages can be read, what the page-text
 * script's answer must look like, and the bounded, cleaned text that may be attached. Pure,
 * so it is unit tested; nothing here touches Electron.
 */

/** The page a piece of text came from: the tab, the document it showed, its address. */
export interface PageSource {
  readonly tabId: number
  /** The tab's webContents when it was read (a discarded and reloaded tab has another). */
  readonly contentsId: number
  /** The tab's document generation (cross-document commits) when it was read. */
  readonly document: number
  /** The committed URL when it was read. */
  readonly url: string
}

/** What the chat attaches to a message: untrusted text and where it came from. */
export interface PageAttachmentInput extends PageSource {
  readonly kind: AttachmentKind
  /** Cleaned, one line, bounded. */
  readonly title: string
  /** Cleaned and bounded (`MAX_PAGE_TEXT_LENGTH` or `MAX_SELECTION_TEXT_LENGTH`). */
  readonly text: string
  /** The text was cut at its bound. */
  readonly truncated: boolean
}

/**
 * Whether a page can be read, by its committed URL: http(s) pages only (D-121). Dainamo's own
 * pages are never read (they show history, settings, passwords); `file:` pages never load in
 * tabs; `about:`, `data:`, `blob:` and other schemes have nothing a user would ask about.
 * Error and crash panels hide the page. PDFs are recognised by the script.
 */
export function pageSupportOf(page: {
  readonly url: string
  readonly failed: boolean
}): PageUnsupportedReason | null {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(page.url)?.[1]?.toLowerCase()
  if (scheme === 'dainamo') return 'internal'
  if (page.failed) return 'error'
  if (scheme !== 'http' && scheme !== 'https') return 'unsupported'
  return null
}

/** The script's answer, checked: `pdf`, or text with the URL it read; null if malformed. */
export type PageTextAnswer =
  | { readonly kind: 'pdf' }
  | { readonly kind: 'editable' }
  | {
      readonly kind: 'text'
      readonly text: string
      readonly truncated: boolean
      readonly url: string
    }

/** Longest URL an answer may carry (Chromium's own limit). */
const MAX_ANSWER_URL_LENGTH = 2 * 1024 * 1024

/**
 * Checks the page-text script's answer (`page-text-script.ts`). The script runs in its own
 * world, but its answer is still treated as untrusted input: anything but the expected shape
 * is refused, and text longer than the script's limit is cut.
 */
export function parsePageTextAnswer(answer: unknown): PageTextAnswer | null {
  if (typeof answer !== 'object' || answer === null) return null
  const { kind, text, truncated, url } = answer as Record<string, unknown>
  if (kind === 'pdf') return { kind: 'pdf' }
  if (kind === 'editable') return { kind: 'editable' }
  if (kind !== 'text') return null
  if (typeof text !== 'string' || typeof truncated !== 'boolean' || typeof url !== 'string') {
    return null
  }
  if (url.length > MAX_ANSWER_URL_LENGTH) return null
  const limit = MAX_PAGE_TEXT_LENGTH + 1
  return text.length > limit
    ? { kind: 'text', text: cutAt(text, limit), truncated: true, url }
    : { kind: 'text', text, truncated, url }
}

/** `text` cleaned and cut to `max`; `cut` if it was already cut before. */
function bounded(
  text: string,
  max: number,
  cut: boolean,
): { readonly text: string; readonly truncated: boolean } {
  // Cleaning only removes characters, so a prefix of twice the bound is enough to fill it
  // unless the page is mostly invisible characters; the rest is never scanned.
  const scanned = cutAt(text, max * 2)
  const cleaned = cleanPageText(scanned)
  const kept = cutAt(cleaned, max)
  return {
    text: kept.trimEnd(),
    truncated: cut || scanned.length < text.length || kept.length < cleaned.length,
  }
}

/** A page's text as attached: cleaned and at most `MAX_PAGE_TEXT_LENGTH` characters. */
export function pageAttachmentText(
  raw: string,
  truncated: boolean,
): { readonly text: string; readonly truncated: boolean } {
  return bounded(raw, MAX_PAGE_TEXT_LENGTH, truncated)
}

/**
 * A selection as attached (D-123): from the context menu's parameters (main's copy of what
 * the user selected, not asked of the page), cleaned and at most
 * `MAX_SELECTION_TEXT_LENGTH` characters.
 */
export function selectionAttachmentText(raw: string): {
  readonly text: string
  readonly truncated: boolean
} {
  return bounded(raw, MAX_SELECTION_TEXT_LENGTH, false)
}

/**
 * A page title as shown in the chip and sent: one line, no invisible characters, at most
 * `MAX_ATTACHMENT_TITLE_LENGTH` UTF-16 code units (the contract's unit), never splitting a
 * surrogate pair. The address stands in for an empty title.
 */
export function attachmentTitle(title: string, url: string): string {
  const label = (text: string) =>
    cutAt(
      cleanChatLabel(cutAt(text, MAX_ATTACHMENT_TITLE_LENGTH * 4), MAX_ATTACHMENT_TITLE_LENGTH),
      MAX_ATTACHMENT_TITLE_LENGTH,
    ).trimEnd()
  const cleaned = label(title)
  return cleaned === '' ? label(attachmentUrl(url)) : cleaned
}

/** `url` without its fragment (a fragment change keeps the same page). */
function withoutFragment(url: string): string {
  const hash = url.indexOf('#')
  return hash === -1 ? url : url.slice(0, hash)
}

/** Whether two committed URLs show the same page (they differ at most in the fragment). */
export function samePageUrl(a: string, b: string): boolean {
  return withoutFragment(a) === withoutFragment(b)
}

/** Whether `current` still shows what `source` was read from: same tab contents, document and page. */
export function isSamePage(
  source: PageSource,
  current: Pick<PageSource, 'contentsId' | 'document' | 'url'> | undefined,
): boolean {
  return (
    current?.contentsId === source.contentsId &&
    current.document === source.document &&
    samePageUrl(current.url, source.url)
  )
}
