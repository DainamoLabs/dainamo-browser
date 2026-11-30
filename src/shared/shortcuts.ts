import { isOpenableUrl } from './security/openable-url'
import { classifyInput } from './url/classify-input'

/** Most shortcuts the new-tab page holds (D-023). */
export const MAX_SHORTCUTS = 24

/** Longest shortcut name; tiles show a few words at most. */
export const MAX_SHORTCUT_TITLE_LENGTH = 64

/** Longest shortcut URL (the IPC URL limit). */
export const MAX_SHORTCUT_URL_LENGTH = 8192

/** Any valid template: classification only needs one to tell URLs from searches. */
const PROBE_TEMPLATE = 'https://search.invalid/?q=%s'

/**
 * The URL a shortcut stores for what the user typed, or null if it is not a web page.
 * `github.com` becomes `https://github.com/` (as in the address bar); only http(s) URLs are
 * accepted, credentials are dropped, and the fragment is kept.
 */
export function shortcutUrlOf(input: string): string | null {
  const classified = classifyInput(input, PROBE_TEMPLATE)
  if (classified?.kind !== 'url') return null
  let parsed: URL
  try {
    parsed = new URL(classified.url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  parsed.username = ''
  parsed.password = ''
  const url = parsed.href
  if (url.length > MAX_SHORTCUT_URL_LENGTH || !isOpenableUrl(url)) return null
  return url
}

/**
 * A shortcut name as stored: trimmed, and cut to MAX_SHORTCUT_TITLE_LENGTH UTF-16 units (the
 * IPC limit) without splitting a character or emoji.
 */
export function shortcutTitleOf(title: string): string {
  const trimmed = title.trim()
  if (trimmed.length <= MAX_SHORTCUT_TITLE_LENGTH) return trimmed
  let result = ''
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
    trimmed,
  )) {
    if (result.length + segment.length > MAX_SHORTCUT_TITLE_LENGTH) break
    result += segment
  }
  return result.trim()
}

/** What a tile is labelled: its name, or the host without `www.` if it has none. */
export function shortcutLabelOf(shortcut: { readonly url: string; readonly title: string }) {
  if (shortcut.title !== '') return shortcut.title
  try {
    return new URL(shortcut.url).hostname.replace(/^www\./, '')
  } catch {
    return shortcut.url
  }
}
