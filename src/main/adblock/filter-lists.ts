// The filter lists Dainamo blocks with (D-095, D-096). Pure and free of local imports: the
// build plugin (scripts/vite/filter-engine.ts) and the repository's list update script
// (scripts/update-filter-lists.ts) load this file directly with Node's type stripping.

/** A bundled and updatable filter list. */
export interface FilterListSource {
  readonly id: FilterListId
  /** The list's `! Title:` header, checked on every download. */
  readonly title: string
  /** The canonical download URL, published by the list's authors. Always https. */
  readonly url: string
  /** The bundled copy, under `resources/filter-lists/`. */
  readonly file: string
}

export const FILTER_LIST_IDS = ['easylist', 'easyprivacy'] as const

export type FilterListId = (typeof FILTER_LIST_IDS)[number]

/**
 * EasyList (ads) and EasyPrivacy (trackers), by The EasyList authors (https://easylist.to/),
 * dual licensed GPLv3 / CC BY-SA 3.0; Dainamo uses them under CC BY-SA 3.0 (D-096).
 */
export const FILTER_LISTS: readonly FilterListSource[] = [
  {
    id: 'easylist',
    title: 'EasyList',
    url: 'https://easylist.to/easylist/easylist.txt',
    file: 'easylist.txt',
  },
  {
    id: 'easyprivacy',
    title: 'EasyPrivacy',
    url: 'https://easylist.to/easylist/easyprivacy.txt',
    file: 'easyprivacy.txt',
  },
]

/** A downloaded list larger than this is refused (EasyList is about 2 MB in 2026). */
export const MAX_LIST_BYTES = 8 * 1024 * 1024

/** A list with fewer rules than this is refused as truncated or not a list at all. */
export const MIN_LIST_RULES = 1000

/** Rules at most in one list (EasyList has about 60,000). */
export const MAX_LIST_RULES = 500_000

/** What a list says about itself in its header. */
export interface FilterListHeader {
  readonly title: string
  /** `! Version:` (EasyList uses a 12-digit UTC timestamp, e.g. `202612020203`). */
  readonly version: string
}

/** The header lines read: EasyList's are in the first 20 lines. */
const HEADER_LINES = 40

const VERSION_PATTERN = /^[0-9A-Za-z._-]{1,40}$/

/** Reads the `[Adblock Plus …]` marker, `! Title:` and `! Version:` header lines. */
export function parseListHeader(text: string): FilterListHeader | null {
  const lines = text.slice(0, 8192).split(/\r?\n/, HEADER_LINES)
  if (!/^\[Adblock Plus(?: \d+(?:\.\d+)*)?\]$/.test(lines[0]?.trim() ?? '')) return null
  let title: string | undefined
  let version: string | undefined
  for (const line of lines.slice(1)) {
    const header = /^!\s*([A-Za-z ]+):\s*(.*)$/.exec(line.trim())
    if (header === null) continue
    const name = header[1]?.trim().toLowerCase()
    const value = header[2]?.trim() ?? ''
    if (name === 'title' && title === undefined) title = value
    else if (name === 'version' && version === undefined) version = value
  }
  if (title === undefined || version === undefined || !VERSION_PATTERN.test(version)) return null
  return { title, version }
}

/** Lines that hold a rule: not empty, not a comment (`!`), not the `[Adblock Plus]` marker. */
export function countRules(text: string): number {
  let rules = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('!') || trimmed.startsWith('[')) continue
    rules += 1
  }
  return rules
}

export type ListCheck =
  | { readonly ok: true; readonly version: string; readonly rules: number }
  | {
      readonly ok: false
      readonly reason: 'too-large' | 'not-a-list' | 'wrong-list' | 'rule-count' | 'binary'
    }

/**
 * Whether `text` is a plausible copy of `source`: within the size bound, plain text, an
 * Adblock Plus list with the expected title and a version, and enough rules. The engine
 * parses anything; this keeps an error page, a captive portal's HTML or a truncated download
 * from replacing a working list.
 */
export function checkList(
  source: Pick<FilterListSource, 'title'>,
  text: string,
  minRules = MIN_LIST_RULES,
): ListCheck {
  if (text.length > MAX_LIST_BYTES) return { ok: false, reason: 'too-large' }
  if (text.includes('\u0000')) return { ok: false, reason: 'binary' }
  const header = parseListHeader(text)
  if (header === null) return { ok: false, reason: 'not-a-list' }
  if (header.title !== source.title) return { ok: false, reason: 'wrong-list' }
  const rules = countRules(text)
  if (rules < minRules || rules > MAX_LIST_RULES) return { ok: false, reason: 'rule-count' }
  return { ok: true, version: header.version, rules }
}
