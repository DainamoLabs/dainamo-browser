/**
 * Normalised forms of web page URLs for what the browser stores about them (history,
 * bookmarks, favicons). Only http(s) pages are stored. Credentials are always dropped, so a
 * `https://user:password@host/` address never reaches the profile database.
 */

function parseWebUrl(url: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (parsed.hostname === '') return null
  parsed.username = ''
  parsed.password = ''
  return parsed
}

/**
 * The key a page is remembered under in history and the favicon store: an http(s) URL
 * without credentials or fragment (query strings are kept, as in Chrome). Null for every
 * other URL (internal pages, about:, data:, file:, …), which are never recorded.
 */
export function historyUrlOf(url: string): string | null {
  const parsed = parseWebUrl(url)
  if (parsed === null) return null
  parsed.hash = ''
  return parsed.href
}

/** A bookmarkable URL: http(s) without credentials. The fragment is kept. Null otherwise. */
export function bookmarkUrlOf(url: string): string | null {
  return parseWebUrl(url)?.href ?? null
}

/**
 * The title a page has when it commits, or '' if Chromium only has the URL to show. For a
 * fresh navigation `getTitle()` is the formatted URL (no `http://`, no credentials, maybe no
 * trailing slash); after back, forward or reload it is the page's title, and a reload sends
 * no title update, so a real title must be kept from here.
 */
export function committedTitle(title: string, url: string): string {
  const trimmed = title.trim()
  if (trimmed === '') return ''
  const comparable = (text: string) => {
    const value = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/$/, '')
    return decodedUri(value).toLowerCase()
  }
  const web = parseWebUrl(url)
  const candidates = [url, web?.href ?? url].map(comparable)
  return candidates.includes(comparable(trimmed)) ? '' : title
}

/** `decodeURI(text)`, or `text` itself when it is not consistently percent-encoded. */
function decodedUri(text: string): string {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

/**
 * A title for a document that has none of its own, such as a PDF shown in the built-in
 * viewer: its file name (the URL's last path segment, decoded), else its host. '' for URLs
 * that are not web pages.
 */
export function fileNameTitle(url: string): string {
  const parsed = parseWebUrl(url)
  if (parsed === null) return ''
  const segments = parsed.pathname.split('/').filter((part) => part !== '')
  const name = decodedComponent(segments.at(-1) ?? '').trim()
  return name === '' ? parsed.host : name
}

/** `decodeURIComponent(text)`, or `text` itself when it is not consistently percent-encoded. */
function decodedComponent(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
