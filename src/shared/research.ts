import type { MarkdownBlock, MarkdownInline } from './markdown/parse'
import { MAX_PAGES_PER_MESSAGE } from './page-context'

/**
 * Research across pages (P3-3, D-145 to D-149): one question answered over the pages attached
 * to it, with numbered citations. Shared by main (which resolves and checks citations) and the
 * browser UI (which renders them): both find markers with the same code, in the same Markdown
 * tree, so they always agree on which text is a marker. Only main decides what a marker
 * points to; the browser UI renders the numbers main says are valid and sends the number back.
 */

export const RESEARCH_LIMITS = {
  /** A research question needs at least this many pages. */
  minSources: 2,
  /** Sources of one run: the pages one message carries (D-140). */
  maxSources: MAX_PAGES_PER_MESSAGE,
  /** Requests one run makes at most: one per page, then one to combine (D-147). */
  maxRequests: MAX_PAGES_PER_MESSAGE + 1,
  /** Requests of one run in flight at once (D-147). */
  maxInFlight: 2,
  /** A marker lists at most this many numbers (`[1, 2, 3]`). */
  maxNumbersPerMarker: MAX_PAGES_PER_MESSAGE,
  /** Digits of one number in a marker. */
  maxNumberDigits: 3,
  /** A quote longer than this (in UTF-16 code units) is not a quote of a source. */
  maxQuoteLength: 500,
  /** Quotes checked per answer; later ones are not checked (and not marked). */
  maxQuotes: 50,
  /**
   * Characters of normalized source text quote checks may scan per answer, in all; quotes
   * past it are left unchecked (not marked). Keeps the check in main to tens of milliseconds.
   */
  maxQuoteScan: 5_000_000,
  /**
   * A source whose normalized text (NFKC can expand a character up to 18 times) is longer
   * than this many times its sent text is not checked: its quotes are left unchecked.
   */
  maxNormalizedGrowth: 2,
  /** Markers with an unknown number counted at most (the count is shown). */
  maxInvalid: 10_000,
  /** Notes one per-page step keeps at most, before the share of the request budget (D-147). */
  maxNoteLength: 4_000,
  /** Notes one per-page step keeps at least, whatever the budget. */
  minNoteLength: 500,
} as const

/**
 * Page text one request may carry, by where the model runs (D-146), in UTF-16 code units.
 * Local servers often run small contexts and some (Ollama) cut a longer prompt silently, so a
 * local model gets about 6,000 tokens of page text per request. Remote models get the chat's
 * own page text budget (D-141), which pages attached to one message never exceed: a remote
 * model always answers in one request.
 */
export const RESEARCH_BUDGETS = { local: 24_000, remote: 100_000 } as const

/** How long each request of a run may wait (D-147), and the whole run. */
export const RESEARCH_TIMEOUTS = {
  /** A per-page step, until its first event (a local model may need to load). */
  stepFirstEventMs: 120_000,
  /** A per-page step, between two events. */
  stepIdleMs: 60_000,
  /** A per-page step, in all. */
  stepTotalMs: 300_000,
  /** The whole run: every step and the final answer. */
  runMs: 1_200_000,
} as const

/** One marker found in text: `[2]` or `[1, 3]`, with a quote written right before it. */
export interface CitationMarker {
  readonly type: 'citation'
  /** The marker as written (`[1, 3]`), shown as text where a number is not valid. */
  readonly raw: string
  /** Its numbers, in the order written (1 or more, each 0–999). */
  readonly numbers: readonly number[]
  /**
   * Text in double quotes ("…" or “…”) directly before the marker, in the same run of text:
   * the passage the answer says the source contains. Null when there is none.
   */
  readonly quote: string | null
}

/** A run of text split into plain text and citation markers. */
export type CitationSegment = { readonly type: 'text'; readonly text: string } | CitationMarker

/** Inline Markdown with markers split out of its text (never inside links or code). */
export type CitedInline =
  | Exclude<MarkdownInline, { readonly children: readonly MarkdownInline[] }>
  | {
      readonly type: 'emphasis' | 'strong' | 'strike'
      readonly children: readonly CitedInline[]
    }
  | Extract<MarkdownInline, { readonly type: 'link' }>
  | CitationMarker

/**
 * A marker: `[` one to eight numbers of at most three digits, separated by commas `]`, not
 * followed by `(` (that would be a link the parser refused). Bounded quantifiers only, so a
 * scan is linear in the text.
 */
const MARKER = /\[(\d{1,3}(?:[ \t]*,[ \t]*\d{1,3}){0,7})\](?!\()/g

const OPENING_QUOTE: Readonly<Record<string, string>> = { '"': '"', '\u201d': '\u201c' }

/**
 * The quote directly before a marker in `before` (the text since the previous marker): text
 * in straight or curly double quotes, followed only by spaces. Searched backwards over at most
 * `maxQuoteLength` characters, so the scan stays linear.
 */
function quoteBefore(before: string): { readonly quote: string; readonly start: number } | null {
  const end = before.trimEnd().length
  const closing = before[end - 1]
  if (closing === undefined) return null
  const opening = OPENING_QUOTE[closing]
  if (opening === undefined) return null
  const lowest = Math.max(0, end - 2 - RESEARCH_LIMITS.maxQuoteLength)
  for (let index = end - 2; index >= lowest; index -= 1) {
    if (before[index] === opening) {
      const quote = before.slice(index + 1, end - 1)
      return quote.trim() === '' ? null : { quote, start: index }
    }
  }
  return null
}

/**
 * Splits `text` into plain text and citation markers. Linear in its length: each marker's
 * quote is searched for only in the text since the previous marker.
 */
export function scanCitations(text: string): CitationSegment[] {
  const segments: CitationSegment[] = []
  let position = 0
  for (const match of text.matchAll(MARKER)) {
    const start = match.index
    const before = text.slice(position, start)
    const found = quoteBefore(before)
    if (before !== '') segments.push({ type: 'text', text: before })
    segments.push({
      type: 'citation',
      raw: match[0],
      numbers: (match[1] ?? '').split(',').map((part) => Number(part.trim())),
      quote: found === null ? null : found.quote,
    })
    position = start + match[0].length
  }
  const rest = text.slice(position)
  if (rest !== '') segments.push({ type: 'text', text: rest })
  return segments
}

/**
 * Inline nodes with citation markers split out of their text: adjacent text nodes are joined
 * first (the parser may split text at brackets), then scanned. Markers inside links and code
 * stay text: they are not citations.
 */
export function citationInlines(nodes: readonly MarkdownInline[]): CitedInline[] {
  const out: CitedInline[] = []
  let pending = ''
  const flush = () => {
    if (pending === '') return
    out.push(...scanCitations(pending))
    pending = ''
  }
  for (const node of nodes) {
    if (node.type === 'text') {
      pending += node.text
      continue
    }
    flush()
    if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'strike') {
      out.push({ type: node.type, children: citationInlines(node.children) })
    } else {
      out.push(node)
    }
  }
  flush()
  return out
}

function markersOfInlines(nodes: readonly CitedInline[], into: CitationMarker[]): void {
  for (const node of nodes) {
    if (node.type === 'citation') into.push(node)
    else if (node.type === 'emphasis' || node.type === 'strong' || node.type === 'strike') {
      markersOfInlines(node.children, into)
    }
  }
}

function markersOfBlocks(blocks: readonly MarkdownBlock[], into: CitationMarker[]): void {
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        markersOfInlines(citationInlines(block.children), into)
        break
      case 'quote':
        markersOfBlocks(block.children, into)
        break
      case 'list':
        for (const item of block.items) markersOfBlocks(item, into)
        break
      case 'table':
        for (const cell of block.head) markersOfInlines(citationInlines(cell), into)
        for (const row of block.rows) {
          for (const cell of row) markersOfInlines(citationInlines(cell), into)
        }
        break
      case 'code':
      case 'rule':
        break
    }
  }
}

/**
 * Every citation marker of a parsed answer, in document order, exactly as the browser UI
 * finds them when it renders the same tree: never in code blocks, inline code or links.
 */
export function citationMarkers(blocks: readonly MarkdownBlock[]): CitationMarker[] {
  const markers: CitationMarker[] = []
  markersOfBlocks(blocks, markers)
  return markers
}

/** The key of a checked quote: its source numbers and its text as found. */
export function quoteKey(numbers: readonly number[], quote: string): string {
  return `${numbers.join(',')}\u0000${quote}`
}
