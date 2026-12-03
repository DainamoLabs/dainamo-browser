import type { PageUnsupportedReason } from '@shared/page-context'
import type { Logger } from '../../logging'
import { READ_PAGE_TEXT_SCRIPT } from './page-text-script'
import {
  attachmentTitle,
  isSamePage,
  pageAttachmentText,
  pageSupportOf,
  parsePageTextAnswer,
  samePageUrl,
  type PageAttachmentInput,
  type PageSource,
} from './page-text'

/** How long a page may take to answer the read. */
export const PAGE_READ_TIMEOUT_MS = 5000

/** A tab as the reader needs it (main wires it to the window's active tab). */
export interface ReadableTab extends PageSource {
  /** The tab's title as the tab strip shows it. */
  readonly title: string
  /** An error or crash panel shows instead of the page. */
  readonly failed: boolean
  /** Runs `code` in the page-text world of the tab's top frame (`PAGE_TEXT_WORLD_ID`). */
  run(code: string): Promise<unknown>
  /** The tab's contents, document and URL now (undefined once it closed). */
  current(): Pick<PageSource, 'contentsId' | 'document' | 'url'> | undefined
}

export type PageReadResult =
  | { readonly kind: 'read'; readonly attachment: PageAttachmentInput }
  | { readonly kind: 'unsupported'; readonly reason: PageUnsupportedReason }

/**
 * Reads the text of `tab`'s page for an attachment (D-120, D-121), on the user's action only.
 * Refuses pages that cannot be read (`pageSupportOf`), and a read that failed, timed out,
 * answered something malformed, or whose page changed while it ran (another document, or
 * another URL than the one it started on): main never attaches text from a page other than
 * the one the chip names.
 */
export async function readPageText(
  tab: ReadableTab,
  log: Logger,
  timeoutMs = PAGE_READ_TIMEOUT_MS,
): Promise<PageReadResult> {
  const unsupported = pageSupportOf(tab)
  if (unsupported !== null) return { kind: 'unsupported', reason: unsupported }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout')
    }, timeoutMs)
  })
  let raw: unknown
  try {
    raw = await Promise.race([tab.run(READ_PAGE_TEXT_SCRIPT), timeout])
  } catch (error) {
    log.warn('could not read the page text', { tabId: tab.tabId, error })
    return { kind: 'unsupported', reason: 'unavailable' }
  } finally {
    clearTimeout(timer)
  }
  if (raw === 'timeout') {
    log.info('the page did not answer the text read in time', { tabId: tab.tabId })
    return { kind: 'unsupported', reason: 'unavailable' }
  }
  const answer = parsePageTextAnswer(raw)
  if (answer === null) {
    log.warn('the page text read answered something unexpected', { tabId: tab.tabId })
    return { kind: 'unsupported', reason: 'unavailable' }
  }
  if (answer.kind === 'pdf') return { kind: 'unsupported', reason: 'pdf' }
  // A whole document in designMode is the user's own editing.
  if (answer.kind === 'editable') return { kind: 'unsupported', reason: 'editable' }
  // The page must not have changed while it was read: the same document, at the address it
  // had when the read started (a same-document navigation changes the URL only).
  if (!isSamePage(tab, tab.current()) || !samePageUrl(answer.url, tab.url)) {
    log.info('the page changed while its text was read', { tabId: tab.tabId })
    return { kind: 'unsupported', reason: 'unavailable' }
  }
  const { text, truncated } = pageAttachmentText(answer.text, answer.truncated)
  if (text === '') return { kind: 'unsupported', reason: 'empty' }
  return {
    kind: 'read',
    attachment: {
      kind: 'page',
      tabId: tab.tabId,
      contentsId: tab.contentsId,
      document: tab.document,
      url: tab.url,
      title: attachmentTitle(tab.title, tab.url),
      text,
      truncated,
    },
  }
}
