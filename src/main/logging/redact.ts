/**
 * Secret redaction for log entries (docs/security.md, "Secrets").
 *
 * `redact` turns any value into a JSON-safe copy with key-like values removed. It is pure,
 * synchronous and Electron-free so it can run on every log call and in plain Node tests.
 */

export const REDACTED = '[REDACTED]'
export const MAX_DEPTH = 6
export const MAX_STRING_LENGTH = 4000

/**
 * Strings longer than this are cut before scrubbing so a huge payload can't stall the main
 * process. Everything past it is dropped by truncation anyway.
 */
const MAX_SCAN_LENGTH = 256 * 1024

/** Whole words (after splitting camelCase, snake_case, kebab-case) that mark a key secret. */
const SENSITIVE_KEY_WORDS = new Set(['pass', 'pwd', 'auth', 'jwt'])

/** Substrings of the joined, lower-cased key words that mark a key secret. */
const SENSITIVE_KEY_PARTS = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'sessionid',
  'credential',
  // HTTP auth user names (D-046): personal data, half of a login
  'username',
  'authorization',
  'cookie',
]

/** Extra words that mark a query or form parameter secret (`?key=…`, `&sig=…`). */
const SENSITIVE_PARAM_WORDS = new Set([
  'key',
  'sig',
  'signature',
  // OAuth authorization codes, session ids, one-time passwords, SSO tickets
  'code',
  'sid',
  'session',
  'otp',
  'ticket',
])

function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '')
}

function matchesKeyWords(words: string[]): boolean {
  if (words.some((word) => SENSITIVE_KEY_WORDS.has(word))) return true
  const joined = words.join('')
  return SENSITIVE_KEY_PARTS.some((part) => joined.includes(part))
}

/** True when an object key names a secret (`apiKey`, `x-api-key`, `refresh_token`, …). */
export function isSensitiveKey(key: string): boolean {
  return matchesKeyWords(keyWords(key))
}

function isSensitiveParam(name: string): boolean {
  const words = keyWords(decodeParamName(name))
  return words.some((word) => SENSITIVE_PARAM_WORDS.has(word)) || matchesKeyWords(words)
}

/** Percent-decodes a parameter name (`api%5Fkey`), leaving malformed input as-is. */
function decodeParamName(name: string): string {
  if (!name.includes('%')) return name
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

/** Token shapes that are secret wherever they appear. Order matters: most specific first. */
const SECRET_PATTERNS: readonly [RegExp, string][] = [
  // URL userinfo: scheme://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi, `$1${REDACTED}@`],
  // HTTP auth schemes
  [/\b(Bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi, `$1 ${REDACTED}`],
  [/\b(Basic)\s+[A-Za-z0-9+/]{6,}={0,2}(?![A-Za-z0-9+/=])/gi, `$1 ${REDACTED}`],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, REDACTED],
  // OpenAI / Anthropic style keys: sk-…, sk-ant-…, sk-proj-…
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  // Google API keys
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  // AWS access key ids (long-term and temporary)
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  // GitHub tokens
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  // Slack tokens and incoming-webhook URLs
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/(hooks\.slack\.com\/services\/)[A-Za-z0-9/]+/g, `$1${REDACTED}`],
]

/**
 * `name=value` pairs in query strings, URL fragments (OAuth implicit flow puts tokens in
 * `#access_token=…`), form bodies and free text.
 */
const PARAM_PATTERN = /(^|[?#&;\s])([A-Za-z0-9_.%[\]-]+)=([^&#\s]*)/g

/** `"name": "value"` pairs inside serialized JSON. */
const JSON_PAIR_PATTERN = /"([^"\\]{1,100})"(\s*:\s*)"(?:[^"\\]|\\.)*"/g

/**
 * A URL inside free text (an error message, a stack, a value): `scheme://` up to the next
 * space, quote or bracket. Its query and fragment are dropped (`QUERY_IN_URL`), so the
 * personal data they often carry never reaches a log file, whoever logged the string
 * (Electron's load errors quote the full URL in their message, D-051).
 */
const QUERY_IN_URL = /\b([a-z][a-z0-9+.-]*:\/\/[^\s?#'"`<>()[\]{}]*)[?#][^\s'"`<>()[\]{}]*/gi

function scrub(text: string): string {
  let result = text
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement)
  }
  result = result.replace(QUERY_IN_URL, '$1')
  result = result.replace(
    PARAM_PATTERN,
    (match: string, lead: string, name: string, value: string) =>
      value !== '' && isSensitiveParam(name) ? `${lead}${name}=${REDACTED}` : match,
  )
  result = result.replace(JSON_PAIR_PATTERN, (match: string, name: string, colon: string) =>
    isSensitiveKey(name) ? `"${name}"${colon}"${REDACTED}"` : match,
  )
  return result
}

/** Scrubs secrets out of a string and truncates it to `MAX_STRING_LENGTH` characters. */
export function redactString(text: string): string {
  const scanned = text.length > MAX_SCAN_LENGTH ? text.slice(0, MAX_SCAN_LENGTH) : text
  const scrubbed = scrub(scanned)
  if (scrubbed.length <= MAX_STRING_LENGTH && scanned.length === text.length) return scrubbed
  const dropped = Math.max(text.length - MAX_STRING_LENGTH, 1)
  return `${scrubbed.slice(0, MAX_STRING_LENGTH)}…[truncated ${dropped} chars]`
}

type Json = null | boolean | number | string | Json[] | JsonObject
interface JsonObject {
  [key: string]: Json
}

/** Marker for values dropped from objects (functions, symbols, undefined). */
const OMIT = Symbol('omit')

interface Walk {
  /** Containers currently being walked, for cycle detection. */
  readonly ancestors: WeakSet<object>
}

function walkPrimitive(value: unknown): Json | typeof OMIT | undefined {
  switch (typeof value) {
    case 'string':
      return redactString(value)
    case 'number':
      return Number.isFinite(value) ? value : String(value)
    case 'boolean':
      return value
    case 'bigint':
      return value.toString()
    case 'undefined':
      return OMIT
    case 'function':
      return '[Function]'
    case 'symbol':
      return '[Symbol]'
    default:
      return undefined
  }
}

function walk(value: unknown, depth: number, state: Walk): Json | typeof OMIT {
  if (value === null) return null
  const primitive = walkPrimitive(value)
  if (primitive !== undefined) return primitive
  // Only objects remain.
  const object = value as object

  if (object instanceof Date) {
    return Number.isNaN(object.getTime()) ? 'Invalid Date' : object.toISOString()
  }
  if (object instanceof RegExp) return redactString(object.toString())
  if (object instanceof URL) return redactString(object.href)
  if (ArrayBuffer.isView(object)) {
    return `[${object.constructor.name} ${object.byteLength} bytes]`
  }
  if (object instanceof ArrayBuffer) return `[ArrayBuffer ${object.byteLength} bytes]`

  if (state.ancestors.has(object)) return '[Circular]'
  if (depth >= MAX_DEPTH) return '[MaxDepth]'

  state.ancestors.add(object)
  try {
    return walkContainer(object, depth + 1, state)
  } finally {
    state.ancestors.delete(object)
  }
}

function walkEntry(key: string, value: unknown, depth: number, state: Walk): Json | typeof OMIT {
  if (isSensitiveKey(key)) return value === undefined ? OMIT : REDACTED
  const result = walk(value, depth, state)
  // Functions and symbols are dropped from objects, like JSON.stringify does.
  return typeof value === 'function' || typeof value === 'symbol' ? OMIT : result
}

function walkArray(items: Iterable<unknown>, depth: number, state: Walk): Json[] {
  const result: Json[] = []
  for (const item of items) {
    const walked = walk(item, depth, state)
    result.push(walked === OMIT ? null : walked)
  }
  return result
}

function walkError(error: Error, depth: number, state: Walk): JsonObject {
  const result: JsonObject = {
    name: redactString(error.name),
    message: redactString(error.message),
  }
  if (typeof error.stack === 'string') result.stack = redactString(error.stack)
  for (const [key, item] of Object.entries(error)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') continue
    const walked = walkEntry(key, item, depth, state)
    if (walked !== OMIT) result[key] = walked
  }
  if ('cause' in error && error.cause !== undefined) {
    const cause = walk(error.cause, depth, state)
    if (cause !== OMIT) result.cause = cause
  }
  return result
}

function walkContainer(object: object, depth: number, state: Walk): Json {
  if (Array.isArray(object)) return walkArray(object, depth, state)
  if (object instanceof Set) return walkArray(object, depth, state)
  if (object instanceof Error) return walkError(object, depth, state)

  const result: JsonObject = {}
  if (object instanceof Map) {
    const entries = [...(object as Map<unknown, unknown>).entries()]
    if (!entries.every(([key]) => typeof key === 'string')) {
      // Non-string keys can't be object keys: fall back to an array of [key, value] pairs.
      return entries.map(([key, item]): Json => {
        const walkedKey = walk(key, depth, state)
        const walkedValue =
          typeof key === 'string' ? walkEntry(key, item, depth, state) : walk(item, depth, state)
        return [walkedKey === OMIT ? null : walkedKey, walkedValue === OMIT ? null : walkedValue]
      })
    }
    for (const [key, item] of entries) {
      const walked = walkEntry(key as string, item, depth, state)
      if (walked !== OMIT) result[key as string] = walked
    }
    return result
  }

  for (const [key, item] of Object.entries(object)) {
    const walked = walkEntry(key, item, depth, state)
    if (walked !== OMIT) result[key] = walked
  }
  return result
}

/**
 * Returns a deep, JSON-safe copy of `value` with secrets removed:
 * - values under secret-looking keys become `'[REDACTED]'`;
 * - secret-looking substrings (bearer tokens, API keys, JWTs, URL credentials, sensitive
 *   query parameters, …) are replaced inside every string, and URLs in strings lose their
 *   query and fragment;
 * - Errors become `{ name, message, stack, …ownProps, cause? }`;
 * - cycles become `'[Circular]'`, nesting deeper than `MAX_DEPTH` becomes `'[MaxDepth]'`,
 *   and strings are truncated to `MAX_STRING_LENGTH` characters.
 *
 * Returns `undefined` only when `value` itself is `undefined`.
 */
export function redact(value: unknown): unknown {
  const result = walk(value, 0, { ancestors: new WeakSet() })
  return result === OMIT ? undefined : result
}

/**
 * A URL reduced to what logs need: origin and path, without query, fragment or credentials,
 * so tokens and personal data in URLs never reach log files. Non-hierarchical URLs (data:,
 * about:, javascript:) are reduced to their scheme.
 */
export function urlForLog(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return '[unparseable URL]'
  }
  if (parsed.host === '') return `${parsed.protocol}…`
  const path = parsed.pathname.length > 200 ? `${parsed.pathname.slice(0, 200)}…` : parsed.pathname
  return `${parsed.protocol}//${parsed.host}${path}`
}
