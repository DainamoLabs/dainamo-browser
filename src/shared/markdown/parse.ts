import { safeChatLinkUrl } from '../chat'

/**
 * A small, bounded Markdown parser for model output (D-117). It produces a tree that the
 * browser UI renders as React elements, never as HTML:
 *
 * - paragraphs, ATX headings, fenced code blocks, block quotes, bullet and ordered lists,
 *   GitHub-style tables, thematic breaks;
 * - inline code, emphasis, strong, strikethrough, links (`[text](url)`, `<url>` and bare
 *   http(s) URLs), hard line breaks;
 * - images are kept as their alt text and URL, as text: nothing in model output fetches
 *   anything;
 * - raw HTML is not a construct at all: `<b>` stays the four characters `<b>`;
 * - a link exists only for an http(s) URL that `safeChatLinkUrl` accepts; any other link
 *   keeps its text and loses its target.
 *
 * Every loop is linear or bounded: the input length, nesting depths and node count are
 * capped (`MARKDOWN_LIMITS`), and delimiter, bracket and backtick matching use precomputed
 * indexes, so hostile input (huge, deeply nested, unbalanced) costs time proportional to its
 * length. Past a limit the rest is plain text.
 */

export type MarkdownInline =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'code'; readonly text: string }
  | {
      readonly type: 'emphasis' | 'strong' | 'strike'
      readonly children: readonly MarkdownInline[]
    }
  | {
      readonly type: 'link'
      /** Always an http(s) URL accepted by `safeChatLinkUrl`. */
      readonly href: string
      readonly children: readonly MarkdownInline[]
    }
  /** Never loaded: shown as text. `src` is whatever the model wrote. */
  | { readonly type: 'image'; readonly alt: string; readonly src: string }
  | { readonly type: 'break' }

export type TableAlignment = 'left' | 'center' | 'right' | null

export type MarkdownBlock =
  | { readonly type: 'paragraph'; readonly children: readonly MarkdownInline[] }
  | {
      readonly type: 'heading'
      readonly level: 1 | 2 | 3 | 4 | 5 | 6
      readonly children: readonly MarkdownInline[]
    }
  | { readonly type: 'code'; readonly language: string; readonly text: string }
  | { readonly type: 'quote'; readonly children: readonly MarkdownBlock[] }
  | {
      readonly type: 'list'
      readonly ordered: boolean
      readonly start: number
      readonly items: readonly (readonly MarkdownBlock[])[]
    }
  | {
      readonly type: 'table'
      readonly align: readonly TableAlignment[]
      readonly head: readonly (readonly MarkdownInline[])[]
      readonly rows: readonly (readonly (readonly MarkdownInline[])[])[]
    }
  | { readonly type: 'rule' }

export const MARKDOWN_LIMITS = {
  /** Longer input is cut (the chat's answers are shorter, D-116). */
  maxLength: 100_000,
  /** Quotes and lists inside each other. */
  maxBlockDepth: 8,
  /** Emphasis and links inside each other. */
  maxInlineDepth: 10,
  /** Blocks and inline tokens together; the rest becomes one plain paragraph. */
  maxNodes: 20_000,
  maxTableColumns: 24,
  maxTableRows: 500,
  /** Longest link destination or title scanned. */
  maxDestinationLength: 2048,
  /** Parentheses nested in a destination (CommonMark's limit). */
  maxDestinationParens: 32,
  /**
   * Characters scanned for link destinations per text, as a multiple of its length (plus one
   * destination): past it, the rest of the text's links stay text. Real text uses a fraction;
   * it keeps hostile input (many `](` that never close) linear.
   */
  destinationScanFactor: 2,
  /** Longest fence info string kept as the code block's language label. */
  maxLanguageLength: 32,
} as const

interface Budget {
  nodes: number
}

/** Parses Markdown into blocks. Never throws for any input string. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const text = cleanSource(source.slice(0, MARKDOWN_LIMITS.maxLength))
  const budget: Budget = { nodes: 0 }
  return parseBlocks(text.split('\n'), 0, budget)
}

// ---------------------------------------------------------------------------------------
// Characters

/** C0 and C1 controls except tab and line feed: dropped everywhere (`\r` was normalised). */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const STRAY_CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g
/** Bidi marks, embeddings, overrides and isolates: they can make text read as something else. */
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

function cleanSource(source: string): string {
  return source.replace(/\r\n?/g, '\n').replace(STRAY_CONTROLS, '')
}

/** Prose: bidi controls removed, so a link's text cannot reorder what follows it. */
function prose(text: string): string {
  return text.replace(BIDI_CONTROLS, '')
}

/** Code: bidi controls shown as visible escapes (`<U+202E>`) rather than applied. */
function codeText(text: string): string {
  return text.replace(
    BIDI_CONTROLS,
    (char) => `<U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`,
  )
}

const ASCII_PUNCTUATION = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'

function isPunctuation(char: string): boolean {
  if (char === '') return false
  return ASCII_PUNCTUATION.includes(char) || /\p{P}|\p{S}/u.test(char)
}

function isWhitespace(char: string): boolean {
  return char === '' || /\s/u.test(char)
}

function isAlphanumeric(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char)
}

// ---------------------------------------------------------------------------------------
// Blocks

/** The line's indentation in columns (a tab advances to the next multiple of 4). */
function indentOf(line: string): number {
  let columns = 0
  for (const char of line) {
    if (char === ' ') columns += 1
    else if (char === '\t') columns += 4 - (columns % 4)
    else break
  }
  return columns
}

/** The line without its first `columns` columns of indentation. */
function stripIndent(line: string, columns: number): string {
  let used = 0
  let index = 0
  while (index < line.length && used < columns) {
    const char = line[index]
    if (char === ' ') used += 1
    else if (char === '\t') used += 4 - (used % 4)
    else break
    index += 1
  }
  return line.slice(index)
}

function isBlank(line: string): boolean {
  return line.trim() === ''
}

interface Fence {
  readonly char: '`' | '~'
  readonly length: number
  readonly indent: number
  readonly language: string
}

function fenceOpening(line: string): Fence | null {
  const indent = indentOf(line)
  if (indent > 3) return null
  const rest = line.trimStart()
  const char = rest[0]
  if (char !== '`' && char !== '~') return null
  let length = 0
  while (rest[length] === char) length += 1
  if (length < 3) return null
  const info = rest.slice(length).trim()
  // A backtick fence's info string may not contain backticks (it would be inline code).
  if (char === '`' && info.includes('`')) return null
  const language = (info.split(/\s/u, 1)[0] ?? '')
    .replace(/[^\w+#.-]/g, '')
    .slice(0, MARKDOWN_LIMITS.maxLanguageLength)
  return { char, length, indent, language }
}

function closesFence(line: string, fence: Fence): boolean {
  if (indentOf(line) > 3) return false
  const rest = line.trim()
  if (rest.length < fence.length) return false
  for (const char of rest) if (char !== fence.char) return false
  return true
}

function headingOf(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  if (indentOf(line) > 3) return null
  const rest = line.trimStart()
  let level = 0
  while (rest[level] === '#') level += 1
  if (level < 1 || level > 6) return null
  const after = rest[level]
  if (after !== undefined && after !== ' ' && after !== '\t') return null
  let text = rest.slice(level).trim()
  // An optional closing sequence of #s, preceded by a space.
  let end = text.length
  while (end > 0 && text[end - 1] === '#') end -= 1
  if (end === 0) text = ''
  else if (end < text.length && (text[end - 1] === ' ' || text[end - 1] === '\t')) {
    text = text.slice(0, end).trimEnd()
  }
  return { level: level as 1 | 2 | 3 | 4 | 5 | 6, text }
}

function isRule(line: string): boolean {
  if (indentOf(line) > 3) return false
  const rest = line.trim()
  const char = rest[0]
  if (char !== '-' && char !== '*' && char !== '_') return false
  let count = 0
  for (const each of rest) {
    if (each === char) count += 1
    else if (each !== ' ' && each !== '\t') return false
  }
  return count >= 3
}

function isQuoteLine(line: string): boolean {
  return indentOf(line) <= 3 && line.trimStart().startsWith('>')
}

function stripQuoteMarker(line: string): string {
  const rest = line.trimStart().slice(1)
  return rest.startsWith(' ') || rest.startsWith('\t') ? rest.slice(1) : rest
}

interface ListMarker {
  readonly ordered: boolean
  /** The bullet character, or the ordered list's delimiter (`.` or `)`). */
  readonly kind: string
  readonly start: number
  readonly indent: number
  /** Where the item's content starts, in columns: continuation lines indent this far. */
  readonly contentIndent: number
  readonly rest: string
}

function listMarkerOf(line: string): ListMarker | null {
  const indent = indentOf(line)
  const body = stripIndent(line, indent)
  let markerLength: number
  let ordered = false
  let kind: string
  let start = 1
  const first = body[0]
  if (first === '-' || first === '*' || first === '+') {
    markerLength = 1
    kind = first
  } else {
    let digits = 0
    while (digits < 9 && body[digits] !== undefined && /[0-9]/.test(body[digits] ?? '')) {
      digits += 1
    }
    const delimiter = body[digits]
    if (digits === 0 || (delimiter !== '.' && delimiter !== ')')) return null
    ordered = true
    kind = delimiter
    start = Number(body.slice(0, digits))
    markerLength = digits + 1
  }
  const after = body.slice(markerLength)
  if (after !== '' && !after.startsWith(' ') && !after.startsWith('\t')) return null
  const spaces = Math.min(indentOf(after), 4)
  // An empty item, or one whose content is indented code: the content starts one column on.
  const gap = after.trim() === '' || indentOf(after) > 4 ? 1 : Math.max(spaces, 1)
  const rest = after.trim() === '' ? '' : stripIndent(after, gap)
  return { ordered, kind, start, indent, contentIndent: indent + markerLength + gap, rest }
}

interface TableCells {
  readonly cells: string[]
}

/** A table row's cells: split on unescaped pipes, outer pipes optional. */
function splitRow(line: string): TableCells {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && text[index + 1] === '|') {
      current += '|'
      index += 1
    } else if (char === '|') {
      cells.push(current.trim())
      current = ''
      if (cells.length > MARKDOWN_LIMITS.maxTableColumns) break
    } else {
      current += char ?? ''
    }
  }
  cells.push(current.trim())
  return { cells }
}

function delimiterRowOf(line: string): TableAlignment[] | null {
  if (!line.includes('|') || !line.includes('-')) return null
  const { cells } = splitRow(line)
  const align: TableAlignment[] = []
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    align.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null)
  }
  return align
}

function startsTable(lines: readonly string[], index: number): TableAlignment[] | null {
  const line = lines[index]
  const next = lines[index + 1]
  if (line === undefined || next === undefined || !line.includes('|')) return null
  const align = delimiterRowOf(next)
  if (align === null) return null
  const header = splitRow(line).cells
  if (header.length !== align.length || header.length > MARKDOWN_LIMITS.maxTableColumns) {
    return null
  }
  return align
}

/** Whether `line` starts a block that ends a paragraph. */
function interruptsParagraph(lines: readonly string[], index: number, nested: boolean): boolean {
  const line = lines[index] ?? ''
  if (isBlank(line)) return true
  if (fenceOpening(line) !== null || headingOf(line) !== null || isRule(line)) return true
  if (!nested) return false
  return isQuoteLine(line) || listMarkerOf(line) !== null || startsTable(lines, index) !== null
}

function parseBlocks(lines: readonly string[], depth: number, budget: Budget): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  // At the depth limit, quotes, lists and tables are not recognised: their lines are text.
  const nested = depth < MARKDOWN_LIMITS.maxBlockDepth
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (isBlank(line)) {
      index += 1
      continue
    }
    if (budget.nodes >= MARKDOWN_LIMITS.maxNodes) {
      const rest = lines.slice(index).join('\n')
      blocks.push({ type: 'paragraph', children: [{ type: 'text', text: prose(rest) }] })
      break
    }
    budget.nodes += 1

    const fence = fenceOpening(line)
    if (fence !== null) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !closesFence(lines[index] ?? '', fence)) {
        body.push(stripIndent(lines[index] ?? '', fence.indent))
        index += 1
      }
      index += 1 // the closing fence (or past the end: the block runs to the end)
      blocks.push({ type: 'code', language: fence.language, text: codeText(body.join('\n')) })
      continue
    }

    const heading = headingOf(line)
    if (heading !== null) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        children: inlineOf(heading.text, budget),
      })
      index += 1
      continue
    }

    if (isRule(line)) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }

    if (nested && isQuoteLine(line)) {
      const body: string[] = []
      while (index < lines.length) {
        const current = lines[index] ?? ''
        if (isQuoteLine(current)) {
          body.push(stripQuoteMarker(current))
        } else if (
          // A lazy continuation of the quote's paragraph.
          !isBlank(current) &&
          !isBlank(body.at(-1) ?? '') &&
          !interruptsParagraph(lines, index, true)
        ) {
          body.push(current)
        } else {
          break
        }
        index += 1
      }
      blocks.push({ type: 'quote', children: parseBlocks(body, depth + 1, budget) })
      continue
    }

    const marker = nested ? listMarkerOf(line) : null
    if (marker !== null) {
      const parsed = parseList(lines, index, marker, depth, budget)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }

    const align = nested ? startsTable(lines, index) : null
    if (align !== null) {
      const parsed = parseTable(lines, index, align, budget)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }

    // A paragraph: this line and the following ones until a blank line or another block.
    const body = [line.trim()]
    index += 1
    while (index < lines.length && !interruptsParagraph(lines, index, nested)) {
      body.push((lines[index] ?? '').trim())
      index += 1
    }
    blocks.push({ type: 'paragraph', children: inlineOf(body.join('\n'), budget) })
  }
  return blocks
}

function sameList(marker: ListMarker, first: ListMarker): boolean {
  return marker.ordered === first.ordered && marker.kind === first.kind
}

function parseList(
  lines: readonly string[],
  startIndex: number,
  first: ListMarker,
  depth: number,
  budget: Budget,
): { block: MarkdownBlock; next: number } {
  const items: MarkdownBlock[][] = []
  let index = startIndex
  let marker: ListMarker | null = first
  while (marker !== null) {
    const body = [marker.rest]
    const contentIndent = marker.contentIndent
    index += 1
    while (index < lines.length) {
      const line = lines[index] ?? ''
      if (isBlank(line)) {
        // A run of blank lines stays in the item only if indented content follows it.
        let next = index
        while (next < lines.length && isBlank(lines[next] ?? '')) next += 1
        const following = lines[next]
        if (following === undefined || indentOf(following) < contentIndent) break
        for (; index < next; index += 1) body.push('')
        continue
      }
      if (indentOf(line) >= contentIndent) {
        body.push(stripIndent(line, contentIndent))
      } else if (
        listMarkerOf(line) === null &&
        !isBlank(body.at(-1) ?? '') &&
        !interruptsParagraph(lines, index, true)
      ) {
        // A lazy continuation line of the item's paragraph.
        body.push(line.trim())
      } else {
        break
      }
      index += 1
    }
    items.push(parseBlocks(body, depth + 1, budget))
    // The next item of the same list, possibly after blank lines.
    let next = index
    while (next < lines.length && isBlank(lines[next] ?? '')) next += 1
    const candidate = next < lines.length ? listMarkerOf(lines[next] ?? '') : null
    if (
      candidate !== null &&
      sameList(candidate, first) &&
      candidate.indent < first.contentIndent &&
      !isRule(lines[next] ?? '')
    ) {
      index = next
      marker = candidate
    } else {
      marker = null
    }
  }
  return {
    block: { type: 'list', ordered: first.ordered, start: first.start, items },
    next: index,
  }
}

function parseTable(
  lines: readonly string[],
  startIndex: number,
  align: TableAlignment[],
  budget: Budget,
): { block: MarkdownBlock; next: number } {
  const columns = align.length
  const cellsOf = (line: string) => {
    const { cells } = splitRow(line)
    const row: MarkdownInline[][] = []
    for (let column = 0; column < columns; column += 1) {
      row.push(inlineOf(cells[column] ?? '', budget))
    }
    return row
  }
  const head = cellsOf(lines[startIndex] ?? '')
  const rows: MarkdownInline[][][] = []
  let index = startIndex + 2
  while (
    index < lines.length &&
    rows.length < MARKDOWN_LIMITS.maxTableRows &&
    budget.nodes < MARKDOWN_LIMITS.maxNodes
  ) {
    const line = lines[index] ?? ''
    if (isBlank(line) || !line.includes('|') || interruptsParagraph(lines, index, false)) break
    budget.nodes += 1
    rows.push(cellsOf(line))
    index += 1
  }
  return { block: { type: 'table', align, head, rows }, next: index }
}

// ---------------------------------------------------------------------------------------
// Inline

type DelimiterChar = '*' | '_' | '~'

interface Delimiter {
  readonly kind: 'delimiter'
  readonly char: DelimiterChar
  count: number
  readonly canOpen: boolean
  readonly canClose: boolean
}

type Token = MarkdownInline | Delimiter

/** Parses inline content (a paragraph's text, a heading, a table cell) on its own. */
export function parseInline(text: string): MarkdownInline[] {
  return inlineOf(cleanSource(text.slice(0, MARKDOWN_LIMITS.maxLength)), { nodes: 0 })
}

function inlineOf(text: string, budget: Budget): MarkdownInline[] {
  return parseInlineAt(text, 0, false, budget)
}

function parseInlineAt(
  text: string,
  depth: number,
  inLink: boolean,
  budget: Budget,
): MarkdownInline[] {
  return resolveEmphasis(tokenize(text, depth, inLink, budget), depth)
}

/**
 * Positions of backtick runs by length, for finding a code span's closing run in amortised
 * constant time (a run closes only a span opened by a run of the same length).
 */
function backtickRuns(text: string): Map<number, number[]> {
  const runs = new Map<number, number[]>()
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char !== '`') {
      index += 1
      continue
    }
    let end = index
    while (text[end] === '`') end += 1
    const length = end - index
    const list = runs.get(length) ?? []
    list.push(index)
    runs.set(length, list)
    index = end
  }
  return runs
}

/**
 * Code spans (start → end, exclusive, of the closing run), found left to right as
 * CommonMark does: a run that finds no closing run of its length is literal backticks.
 */
function codeSpans(text: string): Map<number, number> {
  const runs = backtickRuns(text)
  const pointers = new Map<number, number>()
  const spans = new Map<number, number>()
  const starts: [number, number][] = []
  for (const [length, positions] of runs) {
    for (const position of positions) starts.push([position, length])
  }
  starts.sort((a, b) => a[0] - b[0])
  let consumedUntil = 0
  for (const [position, length] of starts) {
    if (position < consumedUntil) continue
    const positions = runs.get(length) ?? []
    let pointer = pointers.get(length) ?? 0
    while (pointer < positions.length && (positions[pointer] ?? 0) <= position) pointer += 1
    pointers.set(length, pointer)
    const closing = positions[pointer]
    if (closing === undefined) continue
    spans.set(position, closing + length)
    pointers.set(length, pointer + 1)
    consumedUntil = closing + length
  }
  return spans
}

/** Matching `]` for each `[` (outside code spans, not escaped), by one stack pass. */
function bracketPairs(text: string, spans: ReadonlyMap<number, number>): Map<number, number> {
  const pairs = new Map<number, number>()
  const stack: number[] = []
  let index = 0
  while (index < text.length) {
    const span = spans.get(index)
    if (span !== undefined) {
      index = span
      continue
    }
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '[') stack.push(index)
    else if (char === ']') {
      const open = stack.pop()
      if (open !== undefined) pairs.set(open, index)
    }
    index += 1
  }
  return pairs
}

interface Destination {
  readonly url: string
  /** Index just past the closing parenthesis. */
  readonly end: number
}

interface DestinationScan {
  readonly destination: Destination | null
  /** Characters looked at. */
  readonly scanned: number
}

/** The first `char` in `text` from `from` up to (not including) `limit`, or -1. */
function indexBefore(text: string, char: string, from: number, limit: number): number {
  for (let index = from; index < limit; index += 1) if (text[index] === char) return index
  return -1
}

/** `(url "title")` starting at `start` (an opening parenthesis), bounded in length. */
function destinationAt(text: string, start: number): DestinationScan {
  const limit = Math.min(text.length, start + 1 + MARKDOWN_LIMITS.maxDestinationLength)
  let index = start + 1
  const fail = (at: number): DestinationScan => ({ destination: null, scanned: at - start })
  const skipSpaces = () => {
    while (index < limit && (text[index] === ' ' || text[index] === '\t' || text[index] === '\n')) {
      index += 1
    }
  }
  skipSpaces()
  let url: string
  if (text[index] === '<') {
    const close = indexBefore(text, '>', index + 1, limit)
    if (close === -1) return fail(limit)
    url = text.slice(index + 1, close)
    if (url.includes('\n') || url.includes('<')) return fail(close)
    index = close + 1
  } else {
    let parens = 0
    const from = index
    while (index < limit) {
      const char = text[index] ?? ''
      if (char === '\\' && index + 1 < limit) {
        index += 2
        continue
      }
      if (char === '(') {
        parens += 1
        if (parens > MARKDOWN_LIMITS.maxDestinationParens) return fail(index)
      } else if (char === ')') {
        if (parens === 0) break
        parens -= 1
      } else if (isWhitespace(char)) break
      index += 1
    }
    url = text.slice(from, index)
  }
  skipSpaces()
  const quote = text[index]
  if (quote === '"' || quote === "'" || quote === '(') {
    const closing = quote === '(' ? ')' : quote
    const close = indexBefore(text, closing, index + 1, limit)
    if (close === -1) return fail(limit)
    index = close + 1
    skipSpaces()
  }
  if (text[index] !== ')') return fail(index)
  return {
    destination: { url: url.replace(/\\(.)/g, '$1'), end: index + 1 },
    scanned: index + 1 - start,
  }
}

/** A bare http(s) URL at `start` (its end, exclusive), GitHub style; trailing punctuation stays text. */
function bareUrlEnd(text: string, start: number, runEnd: (from: number) => number): number {
  const head = text.slice(start, start + 8).toLowerCase()
  if (!head.startsWith('http://') && !head.startsWith('https://')) return -1
  let end = runEnd(start)
  // Longer than a link may be: none of it is a link.
  if (end - start > MARKDOWN_LIMITS.maxDestinationLength) return -1
  // Trailing punctuation belongs to the sentence; a ")" only if unbalanced. The parentheses
  // are counted once, then kept in step while trimming (linear, not a count per ")").
  let opens = 0
  let closes = 0
  for (let index = start; index < end; index += 1) {
    if (text[index] === '(') opens += 1
    else if (text[index] === ')') closes += 1
  }
  for (;;) {
    const last = text[end - 1] ?? ''
    if ('.,:;!?\'"*_~'.includes(last)) {
      end -= 1
      continue
    }
    if (last === ')' && closes > opens) {
      end -= 1
      closes -= 1
      continue
    }
    break
  }
  return end
}

function flanking(text: string, start: number, end: number) {
  const before = start > 0 ? (text[start - 1] ?? '') : ''
  const after = text[end] ?? ''
  const left =
    !isWhitespace(after) && (!isPunctuation(after) || isWhitespace(before) || isPunctuation(before))
  const right =
    !isWhitespace(before) && (!isPunctuation(before) || isWhitespace(after) || isPunctuation(after))
  return { left, right, before, after }
}

function tokenize(text: string, depth: number, inLink: boolean, budget: Budget): Token[] {
  const tokens: Token[] = []
  const spans = codeSpans(text)
  const pairs = bracketPairs(text, spans)
  // The next ')' at or after each position (built on first use): a destination with no ')'
  // in reach is not scanned, or `[a](` repeated would cost the destination limit each time.
  // Every scan is charged to a budget proportional to the text, so many `](` whose
  // destinations run long before failing cannot add up to quadratic work.
  let parenAfter: Int32Array | null = null
  // Where the run of characters a bare URL may contain (up to whitespace or `<`) ends. Every
  // `http` inside one long run shares it, so it is found once per run, not per start.
  let runFrom = -1
  let runTo = -1
  const urlRunEnd = (from: number): number => {
    if (from >= runFrom && from < runTo) return runTo
    let end = from
    while (end < text.length && !isWhitespace(text[end] ?? '') && text[end] !== '<') end += 1
    runFrom = from
    runTo = end
    return end
  }
  let scanBudget =
    text.length * MARKDOWN_LIMITS.destinationScanFactor + MARKDOWN_LIMITS.maxDestinationLength
  const destinationFrom = (open: number): Destination | null => {
    if (scanBudget <= 0) return null
    if (parenAfter === null) {
      parenAfter = new Int32Array(text.length + 1).fill(-1)
      for (let at = text.length - 1; at >= 0; at -= 1) {
        parenAfter[at] = text[at] === ')' ? at : (parenAfter[at + 1] ?? -1)
      }
    }
    const next = parenAfter[open] ?? -1
    if (next === -1 || next > open + 1 + MARKDOWN_LIMITS.maxDestinationLength) return null
    const { destination, scanned } = destinationAt(text, open)
    scanBudget -= Math.max(scanned, 1)
    return destination
  }
  let buffer = ''
  const flush = () => {
    if (buffer === '') return
    budget.nodes += 1
    tokens.push({ type: 'text', text: prose(buffer) })
    buffer = ''
  }
  const push = (token: Token) => {
    flush()
    budget.nodes += 1
    tokens.push(token)
  }
  let index = 0
  while (index < text.length) {
    if (budget.nodes >= MARKDOWN_LIMITS.maxNodes) {
      buffer += text.slice(index)
      break
    }
    const char = text[index] ?? ''

    if (char === '\\') {
      const next = text[index + 1] ?? ''
      if (next === '\n') {
        push({ type: 'break' })
        index += 2
        continue
      }
      if (next !== '' && ASCII_PUNCTUATION.includes(next)) {
        buffer += next
        index += 2
        continue
      }
      buffer += char
      index += 1
      continue
    }

    if (char === '\n') {
      buffer = buffer.trimEnd()
      push({ type: 'break' })
      index += 1
      while (text[index] === ' ' || text[index] === '\t') index += 1
      continue
    }

    if (char === '`') {
      const end = spans.get(index)
      let run = 0
      while (text[index + run] === '`') run += 1
      if (end === undefined) {
        buffer += text.slice(index, index + run)
        index += run
        continue
      }
      let code = text.slice(index + run, end - run).replace(/\n/g, ' ')
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
        code = code.slice(1, -1)
      }
      push({ type: 'code', text: codeText(code) })
      index = end
      continue
    }

    if (char === '!' && text[index + 1] === '[') {
      const close = pairs.get(index + 1)
      const destination =
        close !== undefined && text[close + 1] === '(' ? destinationFrom(close + 1) : null
      if (close !== undefined && destination !== null) {
        const alt = text.slice(index + 2, close).replace(/[\\`*_~[\]]/g, '')
        push({
          type: 'image',
          alt: prose(alt).replace(/\s+/gu, ' ').trim(),
          src: prose(destination.url),
        })
        index = destination.end
        continue
      }
      buffer += char
      index += 1
      continue
    }

    if (char === '[') {
      const close = pairs.get(index)
      const destination =
        close !== undefined && text[close + 1] === '(' ? destinationFrom(close + 1) : null
      if (close !== undefined && destination !== null) {
        const label = text.slice(index + 1, close)
        const children =
          depth + 1 < MARKDOWN_LIMITS.maxInlineDepth
            ? parseInlineAt(label, depth + 1, true, budget)
            : [{ type: 'text' as const, text: prose(label) }]
        const href = inLink ? null : safeChatLinkUrl(destination.url)
        if (href !== null) {
          push({ type: 'link', href, children })
        } else {
          // Not a link we open: its text stays, its target goes.
          flush()
          tokens.push(...children)
        }
        index = destination.end
        continue
      }
      buffer += char
      index += 1
      continue
    }

    if (char === '<' && !inLink) {
      const limit = Math.min(text.length, index + MARKDOWN_LIMITS.maxDestinationLength + 2)
      let end = index + 1
      while (
        end < limit &&
        text[end] !== '>' &&
        text[end] !== '<' &&
        !isWhitespace(text[end] ?? '')
      ) {
        end += 1
      }
      if (text[end] === '>') {
        const href = safeChatLinkUrl(text.slice(index + 1, end))
        if (href !== null) {
          push({ type: 'link', href, children: [{ type: 'text', text: href }] })
          index = end + 1
          continue
        }
      }
      buffer += char
      index += 1
      continue
    }

    if ((char === 'h' || char === 'H') && !inLink && !isAlphanumeric(text[index - 1] ?? '')) {
      const end = bareUrlEnd(text, index, urlRunEnd)
      if (end > index) {
        const raw = text.slice(index, end)
        const href = safeChatLinkUrl(raw)
        if (href !== null) {
          push({ type: 'link', href, children: [{ type: 'text', text: prose(raw) }] })
          index = end
          continue
        }
      }
    }

    if (char === '*' || char === '_' || char === '~') {
      let end = index
      while (text[end] === char) end += 1
      const count = end - index
      const { left, right, before, after } = flanking(text, index, end)
      let canOpen = left
      let canClose = right
      if (char === '_') {
        canOpen = left && (!right || isPunctuation(before))
        canClose = right && (!left || isPunctuation(after))
      }
      if (char === '~' && count !== 2) {
        buffer += text.slice(index, end)
      } else if (canOpen || canClose) {
        push({ kind: 'delimiter', char, count, canOpen, canClose })
      } else {
        buffer += text.slice(index, end)
      }
      index = end
      continue
    }

    buffer += char
    index += 1
  }
  flush()
  return tokens
}

function isDelimiter(token: Token): token is Delimiter {
  return 'kind' in token
}

function nodeDepth(node: MarkdownInline): number {
  if (!('children' in node)) return 0
  let deepest = 0
  for (const child of node.children) deepest = Math.max(deepest, nodeDepth(child))
  return deepest + 1
}

/** Leftover delimiters become text; adjacent text merges. */
function settle(tokens: readonly Token[]): MarkdownInline[] {
  const out: MarkdownInline[] = []
  for (const token of tokens) {
    const node: MarkdownInline = isDelimiter(token)
      ? { type: 'text', text: token.char.repeat(token.count) }
      : token
    const last = out.at(-1)
    if (node.type === 'text' && last?.type === 'text') {
      out[out.length - 1] = { type: 'text', text: last.text + node.text }
    } else if (node.type !== 'text' || node.text !== '') {
      out.push(node)
    }
  }
  return out
}

/**
 * Pairs emphasis delimiters (CommonMark's delimiter stack, simplified: no "rule of three").
 * Each delimiter character has its own stack of open positions, so finding an opener is
 * constant time and every token is wrapped at most once per nesting level.
 */
function resolveEmphasis(tokens: readonly Token[], depth: number): MarkdownInline[] {
  const items: Token[] = []
  const openers: Record<DelimiterChar, number[]> = { '*': [], _: [], '~': [] }
  const dropOpenersAbove = (position: number) => {
    for (const stack of Object.values(openers)) {
      while ((stack.at(-1) ?? -1) > position) stack.pop()
    }
  }
  for (const token of tokens) {
    if (!isDelimiter(token)) {
      items.push(token)
      continue
    }
    const closer: Delimiter = { ...token }
    if (closer.canClose) {
      const stack = openers[closer.char]
      while (closer.count > 0) {
        const position = stack.at(-1)
        if (position === undefined) break
        const opener = items[position]
        if (opener === undefined || !isDelimiter(opener)) break
        const use = closer.char === '~' ? 2 : opener.count >= 2 && closer.count >= 2 ? 2 : 1
        const inner = settle(items.splice(position + 1))
        dropOpenersAbove(position)
        const node: MarkdownInline = {
          type: closer.char === '~' ? 'strike' : use === 2 ? 'strong' : 'emphasis',
          children: inner,
        }
        opener.count -= use
        closer.count -= use
        if (opener.count === 0) {
          items.pop()
          stack.pop()
        }
        if (depth + nodeDepth(node) > MARKDOWN_LIMITS.maxInlineDepth) {
          // Too deep: the content stays, unformatted.
          items.push(...inner)
        } else {
          items.push(node)
        }
      }
    }
    if (closer.count > 0) {
      if (closer.canOpen) openers[closer.char].push(items.length)
      items.push(closer)
    }
  }
  return settle(items)
}
