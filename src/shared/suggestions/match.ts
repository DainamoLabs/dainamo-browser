/**
 * Matching typed address-bar text against pages (docs/architecture.md, "Address-bar
 * suggestions"). Pure and Electron-free: the main process ranks with it, and the history
 * repository stores `urlMatchKey` in an indexed column so prefix lookups seek.
 */

/** Longest text the address bar asks suggestions for (longer input gets none). */
export const MAX_SUGGESTION_QUERY_LENGTH = 1024

/** Most words of a query that are matched; further words are ignored. */
export const MAX_QUERY_TERMS = 8

/** A half-open span [start, end) of a displayed string to emphasise. */
export type MatchRange = readonly [start: number, end: number]

/** Most emphasised spans per string. */
export const MAX_MATCH_RANGES = 8

/**
 * How a page matches, best first:
 * - `host-prefix`: the typed text starts the page's host (scheme and `www.` ignored);
 * - `url-prefix`: it starts the URL and reaches into the path;
 * - `word`: every typed word starts a word of the URL or title;
 * - `substring`: every typed word appears somewhere in the URL or title.
 */
export const MATCH_TIERS = ['host-prefix', 'url-prefix', 'word', 'substring'] as const

export type MatchTier = (typeof MATCH_TIERS)[number]

export interface SuggestionQuery {
  /** The text as typed (not trimmed). */
  readonly raw: string
  /** Lowercased words, deduplicated, at most MAX_QUERY_TERMS. */
  readonly terms: readonly string[]
  /**
   * For one-word input, the forms the start of a URL key is matched against: the lowercased
   * text without scheme and `www.`, plus its ASCII (punycode) form when the host part is
   * non-ASCII. Empty for input with spaces.
   */
  readonly prefixes: readonly string[]
  /** The scheme the user typed (`https://git`), which then must match; null if none. */
  readonly scheme: 'http' | 'https' | null
  /** The user's own one-word text without scheme, lowercased ('' for input with spaces). */
  readonly typedHost: string
}

const SCHEME_PREFIX = /^(https?):\/\//i

/**
 * The history key of a URL: lowercased, without `http(s)://` and a leading `www.`. The
 * migration that added `history_urls.match_key` computes the same value in SQL.
 */
export function urlMatchKey(url: string): string {
  let key = url.toLowerCase()
  if (key.startsWith('https://')) key = key.slice('https://'.length)
  else if (key.startsWith('http://')) key = key.slice('http://'.length)
  if (key.startsWith('www.')) key = key.slice('www.'.length)
  return key
}

/** Where the host (with port) of a URL key ends: before the first `/`, `?` or `#`. */
export function hostEndOf(key: string): number {
  const end = key.search(/[/?#]/)
  return end === -1 ? key.length : end
}

/** Splits typed text into a query, or null when there is nothing to match. */
export function parseSuggestionQuery(raw: string): SuggestionQuery | null {
  const text = raw.trim()
  if (text === '' || text.length > MAX_SUGGESTION_QUERY_LENGTH) return null
  const lower = text.toLowerCase()
  const terms = [...new Set(lower.split(/\s+/).filter((term) => term !== ''))].slice(
    0,
    MAX_QUERY_TERMS,
  )
  if (/\s/.test(text)) return { raw, terms, prefixes: [], scheme: null, typedHost: '' }

  const schemeMatch = SCHEME_PREFIX.exec(lower)
  const scheme = schemeMatch?.[1] === 'http' || schemeMatch?.[1] === 'https' ? schemeMatch[1] : null
  const withoutScheme = schemeMatch === null ? lower : lower.slice(schemeMatch[0].length)
  const prefix = withoutScheme.startsWith('www.') ? withoutScheme.slice(4) : withoutScheme
  const prefixes = prefix === '' ? [] : [prefix]
  const ascii = asciiForm(prefix)
  if (ascii !== null && ascii !== prefix) prefixes.push(ascii)
  // A bare scheme ("https://") matches every URL: nothing to prefix-match yet.
  const words = prefix === '' ? [] : [prefix]
  return { raw, terms: words, prefixes, scheme, typedHost: withoutScheme }
}

/**
 * The punycode form of a key whose host part is non-ASCII ("bücher.example/x" →
 * "xn--bcher-kva.example/x"). Only whole labels convert, so a partly typed label does not
 * prefix-match its punycode form. Null if the host is ASCII or not a valid host.
 */
function asciiForm(key: string): string | null {
  const hostEnd = hostEndOf(key)
  const host = key.slice(0, hostEnd)
  // eslint-disable-next-line no-control-regex -- matching the ASCII range on purpose
  if (host === '' || /^[\x00-\x7f]*$/.test(host)) return null
  try {
    return new URL(`http://${host}/`).host + key.slice(hostEnd)
  } catch {
    return null
  }
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char)
}

/** Whether `term` occurs in `haystack` at the start of a word. */
function startsWord(haystack: string, term: string): boolean {
  let index = haystack.indexOf(term)
  while (index !== -1) {
    if (!isWordChar(haystack[index - 1])) return true
    index = haystack.indexOf(term, index + 1)
  }
  return false
}

/** How `url` (titled `title`) matches `query`, or null if it does not. */
export function classifyMatch(
  query: SuggestionQuery,
  url: string,
  title: string,
): MatchTier | null {
  if (query.terms.length === 0) return null
  if (query.scheme !== null && !url.toLowerCase().startsWith(`${query.scheme}://`)) return null
  const key = urlMatchKey(url)
  const hostEnd = hostEndOf(key)
  for (const prefix of query.prefixes) {
    if (key.startsWith(prefix)) return prefix.length <= hostEnd ? 'host-prefix' : 'url-prefix'
  }
  const haystacks = [key, title.toLowerCase()]
  let allWords = true
  for (const term of query.terms) {
    const found = haystacks.filter((haystack) => haystack.includes(term))
    if (found.length === 0) return null
    if (!found.some((haystack) => startsWord(haystack, term))) allWords = false
  }
  return allWords ? 'word' : 'substring'
}

/**
 * The spans of `text` to emphasise for `terms`: every case-insensitive occurrence, merged,
 * at most MAX_MATCH_RANGES. Offsets are UTF-16 indexes into `text`.
 */
export function matchRanges(text: string, terms: readonly string[]): MatchRange[] {
  const lower = text.toLowerCase()
  // Lowercasing can change lengths (e.g. 'İ'); emphasis is skipped rather than misplaced.
  if (lower.length !== text.length) return []
  const spans: [number, number][] = []
  for (const term of terms) {
    if (term === '') continue
    let index = lower.indexOf(term)
    while (index !== -1 && spans.length < 64) {
      spans.push([index, index + term.length])
      index = lower.indexOf(term, index + term.length)
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last !== undefined && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([span[0], span[1]])
  }
  return merged.slice(0, MAX_MATCH_RANGES)
}
