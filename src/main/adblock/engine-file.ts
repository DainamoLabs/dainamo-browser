// The filter engine as Dainamo builds and stores it (D-095). Free of local imports: the build
// plugin (scripts/vite/filter-engine.ts) loads this file directly with Node's type stripping,
// so the engine shipped in the app and the one an update writes come from the same code.
import {
  Config,
  ENGINE_VERSION,
  FiltersEngine,
  parseFilters,
  type CosmeticFilter,
  type NetworkFilter,
} from '@ghostery/adblocker'

/**
 * How lists are parsed. Network and cosmetic (element hiding) rules only: no scriptlets or
 * other list-supplied JavaScript is ever run (D-098), so extended (procedural) selectors,
 * HTML filtering and `$csp` rules, which would need script injection or header rewriting,
 * are not loaded. Uncompressed: matching is faster, the file larger (about 5 MB).
 */
export const ENGINE_OPTIONS = {
  enableCompression: false,
  enableHtmlFiltering: false,
  loadCosmeticFilters: true,
  loadGenericCosmeticsFilters: true,
  loadNetworkFilters: true,
  loadExceptionFilters: true,
  loadExtendedSelectors: false,
  loadCSPFilters: false,
  loadPreprocessors: false,
  integrityCheck: true,
} as const

// What a list may put into an engine (D-098). Lists are third-party data: a rule may block
// requests and hide elements, never style pages, run code or stall main.

/** Longest element hiding selector kept. */
export const MAX_SELECTOR_LENGTH = 2048

/** Longest `/…/` regular expression network rule kept. */
export const MAX_REGEX_LENGTH = 256

/** Most `/…/` regular expression network rules kept (EasyList and EasyPrivacy have ~100). */
export const MAX_REGEX_FILTERS = 1000

/** The only declaration Dainamo's element hiding CSS ever holds. */
export const HIDING_DECLARATION = '{ display: none !important; }'

/**
 * Whether `selector` can go into `<selector> { display: none !important; }` without changing
 * what the stylesheet means: no `{`, `}`, `;`, `@`, `<`, `/` (comments) outside quoted
 * strings, no backslash or control character anywhere, balanced brackets and parentheses,
 * closed quotes. The engine copies selectors as written (its CSS check needs a DOM), so a
 * selector such as `a{} input[value^=b]{background:url(…)} b` would otherwise add rules of
 * its own to every page.
 */
export function isSafeSelector(selector: string): boolean {
  if (selector.length === 0 || selector.length > MAX_SELECTOR_LENGTH) return false
  if (selector.includes('-->')) return false
  const closers: string[] = []
  let quote: string | null = null
  for (let i = 0; i < selector.length; i += 1) {
    const char = selector.charAt(i)
    const code = selector.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || char === '\\') return false
    if (quote !== null) {
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if ('{};@</'.includes(char)) return false
    else if (char === '(') closers.push(')')
    else if (char === '[') closers.push(']')
    else if ((char === ')' || char === ']') && closers.pop() !== char) return false
  }
  return quote === null && closers.length === 0
}

/**
 * Whether a list's `/…/` regular expression can be run on main for every request: short,
 * no backreferences, and no quantified group that itself repeats or alternates (`(a+)+`,
 * `(a|aa)*`, the shapes of catastrophic backtracking).
 */
export function isSafeRegexSource(source: string): boolean {
  if (source.length === 0 || source.length > MAX_REGEX_LENGTH) return false
  if (/\\[1-9]|\\k</.test(source)) return false
  // Per open group: whether it holds a quantifier or an alternation.
  const groups: boolean[] = []
  let inClass = false
  for (let i = 0; i < source.length; i += 1) {
    const char = source.charAt(i)
    if (char === '\\') {
      i += 1
      continue
    }
    if (inClass) {
      if (char === ']') inClass = false
      continue
    }
    if (char === '[') inClass = true
    else if (char === '(') groups.push(false)
    else if (char === ')') {
      const repeats = groups.pop()
      if (repeats === undefined) return false
      const next = source.charAt(i + 1)
      const quantified = next === '*' || next === '+' || next === '?' || next === '{'
      if (repeats && quantified && next !== '?') return false
      if (groups.length > 0 && (repeats || quantified)) groups[groups.length - 1] = true
    } else if (
      char === '*' ||
      char === '+' ||
      char === '{' ||
      char === '|' ||
      (char === '?' && source.charAt(i - 1) !== '(')
    ) {
      if (groups.length > 0) groups[groups.length - 1] = true
    }
  }
  return groups.length === 0 && !inClass
}

/** Whether a network rule may be kept: any rule but an unsafe `/…/` regular expression. */
export function isSafeNetworkFilter(filter: NetworkFilter): boolean {
  return !filter.isFullRegex() || isSafeRegexSource(filter.getFilter())
}

/**
 * Whether a cosmetic rule may be kept: plain element hiding (or its exception) with a safe
 * selector. Custom styles (`:style(…)`, `:remove()`), scriptlets, procedural selectors and
 * HTML filtering are dropped.
 */
export function isSafeCosmeticFilter(filter: CosmeticFilter): boolean {
  return (
    !filter.hasCustomStyle() &&
    !filter.isScriptInject() &&
    // Covers `:remove()`, which Ghostery parses as an extended selector.
    !filter.isExtended() &&
    !filter.isHtmlFiltering() &&
    isSafeSelector(filter.getSelector())
  )
}

/** Splits parsed rules into the ones kept and how many of each kind were dropped. */
export function keepSafeFilters(parsed: {
  readonly networkFilters: readonly NetworkFilter[]
  readonly cosmeticFilters: readonly CosmeticFilter[]
}): {
  networkFilters: NetworkFilter[]
  cosmeticFilters: CosmeticFilter[]
  dropped: { network: number; cosmetic: number }
} {
  let regexes = 0
  const networkFilters = parsed.networkFilters.filter((filter) => {
    if (!isSafeNetworkFilter(filter)) return false
    if (!filter.isFullRegex()) return true
    regexes += 1
    return regexes <= MAX_REGEX_FILTERS
  })
  const cosmeticFilters = parsed.cosmeticFilters.filter(isSafeCosmeticFilter)
  return {
    networkFilters,
    cosmeticFilters,
    dropped: {
      network: parsed.networkFilters.length - networkFilters.length,
      cosmetic: parsed.cosmeticFilters.length - cosmeticFilters.length,
    },
  }
}

/**
 * Whether a deserialized engine holds only rules `keepSafeFilters` keeps (main's check of
 * an engine the parser process built: what that process computed proves nothing).
 */
export function engineIsSafe(engine: FiltersEngine): boolean {
  const { networkFilters, cosmeticFilters } = engine.getFilters()
  return (
    keepSafeFilters({ networkFilters, cosmeticFilters }).dropped.network === 0 &&
    cosmeticFilters.every(isSafeCosmeticFilter)
  )
}

/**
 * Parses filter list texts into one engine, keeping only safe rules (D-098). Runs at build
 * time and in the list parser's process; CPU-heavy for real lists (about 150-250 ms).
 */
export function buildEngine(lists: readonly string[]): FiltersEngine {
  const config = new Config(ENGINE_OPTIONS)
  const { networkFilters, cosmeticFilters } = keepSafeFilters(
    parseFilters(lists.join('\n'), config),
  )
  return new FiltersEngine({ networkFilters, cosmeticFilters, config })
}

/** Where an engine's lists came from. */
export type EngineSource = 'bundled' | 'downloaded' | 'test'

/** What an engine file says about the engine it holds. */
export interface EngineMeta {
  readonly format: 1
  /** The adblocker library's serialization version; another version cannot be loaded. */
  readonly engineVersion: number
  readonly source: EngineSource
  /** Each list's id and `! Version:`. */
  readonly lists: readonly { readonly id: string; readonly version: string }[]
  /** When the lists were fetched (bundled: when the repository's copies were), ms. */
  readonly listsFetchedAt: number
}

const MAGIC = new TextEncoder().encode('DNMFLTR1')

/** Most bytes of an engine file's metadata. */
const MAX_META_BYTES = 16 * 1024

/** Most bytes of an engine file (EasyList + EasyPrivacy make about 5.3 MB). */
export const MAX_ENGINE_FILE_BYTES = 64 * 1024 * 1024

export function currentEngineVersion(): number {
  return ENGINE_VERSION
}

/** `magic | uint32 LE meta length | meta JSON | serialized engine`. */
export function encodeEngineFile(meta: EngineMeta, engine: Uint8Array): Uint8Array {
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta))
  if (metaBytes.length > MAX_META_BYTES) throw new Error('engine metadata is too large')
  const file = new Uint8Array(MAGIC.length + 4 + metaBytes.length + engine.length)
  file.set(MAGIC, 0)
  new DataView(file.buffer).setUint32(MAGIC.length, metaBytes.length, true)
  file.set(metaBytes, MAGIC.length + 4)
  file.set(engine, MAGIC.length + 4 + metaBytes.length)
  return file
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseMeta(value: unknown): EngineMeta | null {
  if (!isRecord(value)) return null
  const { format, engineVersion, source, lists, listsFetchedAt } = value
  if (format !== 1 || typeof engineVersion !== 'number' || !Number.isInteger(engineVersion))
    return null
  if (source !== 'bundled' && source !== 'downloaded' && source !== 'test') return null
  if (typeof listsFetchedAt !== 'number' || !Number.isFinite(listsFetchedAt)) return null
  if (!Array.isArray(lists) || lists.length > 16) return null
  const parsedLists: { id: string; version: string }[] = []
  for (const list of lists) {
    if (!isRecord(list)) return null
    const { id, version } = list
    if (typeof id !== 'string' || typeof version !== 'string') return null
    if (id.length > 40 || version.length > 40) return null
    parsedLists.push({ id, version })
  }
  return { format, engineVersion, source, lists: parsedLists, listsFetchedAt }
}

/**
 * Splits an engine file into its metadata and (a copy of) its serialized engine; null if it
 * is not one, or was written by another library version. The engine itself carries a checksum that
 * `FiltersEngine.deserialize` verifies.
 */
export function decodeEngineFile(
  file: Uint8Array,
): { readonly meta: EngineMeta; readonly engine: Uint8Array } | null {
  if (file.length < MAGIC.length + 4 || file.length > MAX_ENGINE_FILE_BYTES) return null
  for (let i = 0; i < MAGIC.length; i += 1) if (file[i] !== MAGIC[i]) return null
  const metaLength = new DataView(file.buffer, file.byteOffset, file.byteLength).getUint32(
    MAGIC.length,
    true,
  )
  const start = MAGIC.length + 4
  if (metaLength > MAX_META_BYTES || start + metaLength >= file.length) return null
  let meta: EngineMeta | null
  try {
    meta = parseMeta(JSON.parse(new TextDecoder().decode(file.subarray(start, start + metaLength))))
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  if (meta?.engineVersion !== ENGINE_VERSION) return null
  // A copy at offset 0 (not `slice`, which a Node Buffer does not copy): the engine reads
  // its tables as 32-bit views, which need 4-byte alignment, and keeps views into it.
  return { meta, engine: new Uint8Array(file.subarray(start + metaLength)) }
}
