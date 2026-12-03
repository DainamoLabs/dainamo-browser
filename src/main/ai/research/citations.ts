import { parseMarkdown } from '@shared/markdown/parse'
import { citationMarkers, RESEARCH_LIMITS } from '@shared/research'

/**
 * Citations of a research answer (P3-3, D-148), resolved in main: which markers name a source
 * that was sent, and whether each quote occurs in the text that was sent for its source. The
 * answer is model output: nothing in it becomes a link except a number main checked here.
 */

/** A source as the check sees it: its number, and the text sent for it (null: not sent). */
export interface CheckedSource {
  /** 1-based, in the order the sources were attached. */
  readonly number: number
  /** The text that went to the model for it; null if it failed and was not sent. */
  readonly text: string | null
}

/** A quote in the answer and whether its source holds it. */
export interface QuoteCheck {
  /** The source numbers of the marker it stands before (all valid). */
  readonly numbers: readonly number[]
  /** The quote exactly as the answer wrote it (bounded by `maxQuoteLength`). */
  readonly text: string
  /** It occurs (normalized) in the text sent for one of those sources. */
  readonly found: boolean
}

export interface ResolvedCitations {
  /**
   * Source numbers of valid markers (every number a sent source), ascending, each once. A
   * number only in an invalid marker such as `[1, 9]` is not cited.
   */
  readonly citations: readonly number[]
  /** Markers naming any number that was not a sent source (shown as plain text). */
  readonly invalid: number
  /**
   * Quotes before valid markers that were checked, in order: at most `maxQuotes`, within the
   * scan budget. A quote that could not be checked is left out (shown without a mark).
   */
  readonly quotes: readonly QuoteCheck[]
}

const QUOTE_MARKS = /[\u2018\u2019\u201a\u201b\u2032`\u00b4]/g
const DOUBLE_MARKS = /[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g
const DASHES = /[\u2010-\u2015\u2212]/g
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/**
 * Text as quotes are compared (D-149): NFKC, lower case, curly quotes and dashes made plain,
 * invisible characters removed, any run of whitespace one space. Linear in its input, whose
 * NFKC form can be up to 18 times longer (callers bound that growth).
 */
export function normalizeForQuote(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(QUOTE_MARKS, "'")
    .replace(DOUBLE_MARKS, '"')
    .replace(DASHES, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** KMP's failure table of `pattern`: linear in its length. */
function failureTable(pattern: string): Int32Array {
  const table = new Int32Array(pattern.length)
  let k = 0
  for (let index = 1; index < pattern.length; index += 1) {
    while (k > 0 && pattern[index] !== pattern[k]) k = table[k - 1] ?? 0
    if (pattern[index] === pattern[k]) k += 1
    table[index] = k
  }
  return table
}

/**
 * Whether `pattern` occurs in `text`, in time linear in both (Knuth–Morris–Pratt), whatever
 * the input: a hostile quote cannot make the check quadratic.
 */
export function occursIn(text: string, pattern: string): boolean {
  if (pattern === '') return true
  if (pattern.length > text.length) return false
  const table = failureTable(pattern)
  let k = 0
  // Code units, not code points: both strings are compared the same way.
  for (let index = 0; index < text.length; index += 1) {
    const c = text.charCodeAt(index)
    while (k > 0 && c !== pattern.charCodeAt(k)) k = table[k - 1] ?? 0
    if (c === pattern.charCodeAt(k)) k += 1
    if (k === pattern.length) return true
  }
  return false
}

/**
 * Resolves the markers of `answer` against the sources that were sent. A marker with any
 * number that is not a sent source (out of range, or a page that failed) counts as invalid
 * and stays plain text in the browser UI; it never points anywhere else. Quotes before valid
 * markers are checked against those sources' sent text: at most `maxQuotes` quotes of at most
 * `maxQuoteLength`, scanning at most `maxQuoteScan` characters of normalized source text in
 * all, and never a source whose normalized text grew past `maxNormalizedGrowth` times its
 * length. A quote those bounds leave unchecked is not reported (never marked "not found").
 */
export function resolveCitations(
  answer: string,
  sources: readonly CheckedSource[],
): ResolvedCitations {
  const sent = new Map<number, string>()
  for (const source of sources) if (source.text !== null) sent.set(source.number, source.text)
  const cited = new Set<number>()
  let invalid = 0
  const quotes: QuoteCheck[] = []
  /** Each source's text normalized once, when a quote first needs it (null: too grown). */
  const normalized = new Map<number, string | null>()
  const normalizedText = (number: number): string | null => {
    let text = normalized.get(number)
    if (text === undefined) {
      const raw = sent.get(number) ?? ''
      const form = normalizeForQuote(raw)
      text = form.length > raw.length * RESEARCH_LIMITS.maxNormalizedGrowth ? null : form
      normalized.set(number, text)
    }
    return text
  }
  /** Characters of source text scanned so far (`maxQuoteScan`). */
  let scanned = 0
  for (const marker of citationMarkers(parseMarkdown(answer))) {
    if (!marker.numbers.every((number) => sent.has(number))) {
      invalid = Math.min(invalid + 1, RESEARCH_LIMITS.maxInvalid)
      continue
    }
    for (const number of marker.numbers) cited.add(number)
    if (
      marker.quote === null ||
      quotes.length >= RESEARCH_LIMITS.maxQuotes ||
      marker.quote.length > RESEARCH_LIMITS.maxQuoteLength ||
      scanned >= RESEARCH_LIMITS.maxQuoteScan
    ) {
      continue
    }
    const wanted = normalizeForQuote(marker.quote)
    if (wanted === '') continue
    // Found in any of its sources; unchecked if one could not be scanned and none held it.
    let found = false
    let unchecked = false
    for (const number of marker.numbers) {
      const text = normalizedText(number)
      if (text === null || scanned + text.length > RESEARCH_LIMITS.maxQuoteScan) {
        unchecked = true
        continue
      }
      scanned += text.length
      if (occursIn(text, wanted)) {
        found = true
        break
      }
    }
    if (found || !unchecked)
      quotes.push({ numbers: [...marker.numbers], text: marker.quote, found })
  }
  return { citations: [...cited].sort((a, b) => a - b), invalid, quotes }
}
