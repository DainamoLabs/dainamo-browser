import { cleanChatLabel } from './chat'
import { committedTitle } from './url/web-page-url'

/**
 * Tab titles and addresses as they may go to a model (P3-2, D-142): "My open tabs" in the AI
 * sidebar, and P3-4's tab organizer (D-151): both send the same stripped form of a tab, from
 * here. Never page text.
 */
export const TAB_LIST_LIMITS = {
  /** Tabs listed at most (the first ones in strip order). */
  maxTabs: 100,
  /** A tab's title as sent and shown, in code points. */
  maxTitleLength: 120,
  /** A tab's stripped address as sent and shown, in code points. */
  maxAddressLength: 160,
  /** Tabs counted as left out at most (a window holds far fewer). */
  maxLeftOut: 100_000,
} as const

/** One tab of a tab list: what is sent and shown, nothing else. */
export interface TabListEntry {
  /** Cleaned and bounded; '' when the title would show the address (shown as "(no title)"). */
  readonly title: string
  /** Host and path only (`tabListAddress`); `dainamo://<page>` for Dainamo's own pages. */
  readonly address: string
}

function parsedUrl(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch (error: unknown) {
    if (error instanceof TypeError) return null
    throw error
  }
}

const isWeb = (url: URL) => url.protocol === 'http:' || url.protocol === 'https:'
const isInternal = (url: URL) => url.protocol === 'dainamo:' && /^[a-z-]{1,32}$/.test(url.hostname)

/**
 * Whether a tab may be listed at all: web pages and Dainamo's own pages. Any other scheme
 * (`about:`, `data:`, `file:`, `blob:`, …) is left out: its title can carry a document's
 * content or a file name, and with no title or address it says nothing.
 */
export function isListableUrl(raw: string): boolean {
  const url = parsedUrl(raw)
  return url !== null && (isWeb(url) || isInternal(url))
}

/** `decodeURIComponent(text)`, or `text` itself when it is not validly percent-encoded. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '))
  } catch (error: unknown) {
    if (error instanceof URIError) return text
    throw error
  }
}

/**
 * Whether a title shows (part of) its tab's address beyond the host and path. A page without
 * a `<title>` gets Chromium's formatted URL as its title, query and fragment included, and a
 * page may also put them in its title itself. Such a title is never sent:
 * - it reads as the URL: it is the host, or starts with the host followed by `/`, `?` or `#`
 *   (also without `www.`), with or without a scheme, which catches a cut display title;
 * - or it contains the URL's whole query string or fragment, raw or decoded.
 */
function showsAddress(title: string, url: URL): boolean {
  const lower = title.trim().toLowerCase()
  const withoutWww = (text: string) => text.replace(/^www\./, '')
  const bare = withoutWww(lower.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''))
  const host = withoutWww(url.host.toLowerCase())
  if (bare === host || ['/', '?', '#'].some((next) => bare.startsWith(`${host}${next}`))) {
    return true
  }
  const pieces = [url.search.slice(1), url.hash.slice(1)].filter((piece) => piece !== '')
  return pieces.some((piece) =>
    [piece, decoded(piece)].some((form) => lower.includes(form.toLowerCase())),
  )
}

/**
 * A title as sent and shown: one line, no control, bidi or zero-width characters, bounded;
 * '' (shown as "(no title)") when it is only the URL or shows the query string or fragment,
 * and for any scheme but http(s) and `dainamo:`.
 */
export function tabListTitle(title: string, raw: string): string {
  const url = parsedUrl(raw)
  if (url === null) return ''
  if (isWeb(url)) {
    if (committedTitle(title, raw) === '' || showsAddress(title, url)) return ''
  } else if (!isInternal(url)) {
    return ''
  }
  return cleanChatLabel(title, TAB_LIST_LIMITS.maxTitleLength)
}

/**
 * A path segment as sent: without `;` parameters (`;jsessionid=…`), and `…` in place of a
 * segment that looks like a token: at least 24 characters of `A-Z a-z 0-9 _ -` with both
 * letters and digits (capability links, reset and invitation tokens, ids). Words and slugs
 * (`how-to-bake-bread`) have no digits; short ids (`12345`, `v2`) are kept.
 */
function pathSegment(segment: string): string {
  const plain = segment.split(';')[0] ?? ''
  const tokenLike =
    /^[A-Za-z0-9_-]{24,}$/.test(plain) && /[0-9]/.test(plain) && /[A-Za-z]/.test(plain)
  return tokenLike ? '…' : plain
}

function cut(text: string, max: number): string {
  const points = Array.from(text)
  return points.length <= max ? text : points.slice(0, max).join('')
}

/**
 * A tab's address as sent: for http(s) pages the host (with any port) and path only, so no
 * scheme, credentials, query string or fragment, and each path segment without `;`
 * parameters and with token-like segments replaced; `dainamo://<page>` for Dainamo's own
 * pages; nothing for any other scheme. Query strings, fragments and path tokens are where
 * session tokens, search terms, e-mail addresses and OAuth codes live.
 */
export function tabListAddress(raw: string): string {
  const url = parsedUrl(raw)
  if (url === null) return ''
  const max = TAB_LIST_LIMITS.maxAddressLength
  if (isWeb(url)) {
    if (url.host === '') return ''
    const path = url.pathname.split('/').map(pathSegment).join('/').replace(/\/+$/, '')
    return cleanChatLabel(cut(`${url.host}${path}`, max), max)
  }
  if (isInternal(url)) return `dainamo://${url.hostname}`
  return ''
}

/**
 * A window's tab list (P3-2, D-142): its listable tabs in strip order, at most `maxTabs`,
 * each as its cleaned title and stripped address. `leftOut` counts the listable tabs past the
 * cap.
 */
export function buildTabList(tabs: readonly { readonly title: string; readonly url: string }[]): {
  readonly tabs: readonly TabListEntry[]
  readonly leftOut: number
} {
  const listable = tabs.filter((tab) => isListableUrl(tab.url))
  const listed = listable.slice(0, TAB_LIST_LIMITS.maxTabs).map((tab) => ({
    title: tabListTitle(tab.title, tab.url),
    address: tabListAddress(tab.url),
  }))
  const leftOut = Math.min(listable.length - listed.length, TAB_LIST_LIMITS.maxLeftOut)
  return { tabs: listed, leftOut }
}

/** Where a tab list says it comes from (the framed block's `Source:` line, D-142, D-151). */
export const TAB_LIST_SOURCE = 'Titles and addresses of open browser tabs'

/** One tab as the model reads it: `<n>. <title> — <address>`, "(no title)" for none. */
export function tabListLine(number: number, tab: TabListEntry): string {
  const title = tab.title === '' ? '(no title)' : tab.title
  const head = `${String(number)}. ${title}`
  return tab.address === '' ? head : `${head} — ${tab.address}`
}

/** One line per tab, numbered from 1, as the model reads it and the chip shows it. */
export function tabListText(tabs: readonly TabListEntry[]): string {
  return tabs.map((tab, index) => tabListLine(index + 1, tab)).join('\n')
}
