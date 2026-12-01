import type { Logger } from './logger'
import { urlForLog } from './redact'

/** What a private window's log lines show instead of a page address. */
export const PRIVATE_URL = '[private]'

/** The part of a webContents that says whether it browses privately. */
export interface SessionOwner {
  readonly session: { isPersistent(): boolean }
}

/**
 * A URL for an app-wide handler's log line (certificate errors, sign-in requests, blocked
 * navigations): `urlForLog(url)`, or `[private]` when it comes from a private window, whose
 * session is the only in-memory one that loads web pages (D-051).
 */
export function urlForLogFrom(contents: SessionOwner | null | undefined, url: string): string {
  if (contents === null || contents === undefined) return urlForLog(url)
  return contents.session.isPersistent() ? urlForLog(url) : PRIVATE_URL
}

/** Keys whose values name a page or a file: replaced whole, at any depth. */
const PRIVATE_KEY = /url|frame|initiator|origin|host|referr|title|path|file|dest/i

/** A URL in free text (any `scheme://…`, `blob:`, `data:`), as page addresses appear. */
const URL_IN_TEXT = /\b(?:blob:)?[a-z][a-z0-9+.-]*:\/\/[^\s'"`<>()[\]{}]*|\bdata:[^\s'"`]*/gi

/** A quoted absolute file path in free text (file system errors quote the path). */
const QUOTED_PATH = /(['"`])(?:\/|[A-Za-z]:\\)[^'"`]*\1/g

/** Nesting beyond this is dropped, like the shared redaction's limit. */
const MAX_DEPTH = 6

function scrubText(text: string): string {
  return text.replace(URL_IN_TEXT, PRIVATE_URL).replace(QUOTED_PATH, `$1${PRIVATE_URL}$1`)
}

function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (typeof value !== 'object' || value === null) return value
  if (depth >= MAX_DEPTH) return '[MaxDepth]'
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1))
  if (value instanceof Error) {
    // Only what diagnoses the failure: no stack (it repeats the message), no extra fields
    // beyond the error codes (Electron's load errors carry the full `url`).
    const { code, errno } = value as Error & { code?: unknown; errno?: unknown }
    return {
      name: value.name,
      message: scrubText(value.message),
      ...(code !== undefined && { code: scrubValue(code, depth + 1) }),
      ...(errno !== undefined && { errno: scrubValue(errno, depth + 1) }),
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      PRIVATE_KEY.test(key) && item !== undefined && item !== null
        ? PRIVATE_URL
        : scrubValue(item, depth + 1),
    ]),
  )
}

/**
 * Hides every page address and file name a private window's code logs (D-051): the log
 * file is on disk, and private browsing must leave no trace of the pages visited. Values
 * under address-like keys (`url`, `frame`, `host`, `path`, …) at any depth, URLs and quoted
 * file paths inside any string (messages and error messages included) become `[private]`;
 * Errors keep only their name, scrubbed message and codes. Tab ids, error codes and the
 * like stay, so failures can still be diagnosed.
 */
export function privateLogger(base: Logger): Logger {
  const scrub = (context: unknown): unknown => scrubValue(context, 0)
  return {
    debug: (message, context) => {
      base.debug(scrubText(message), scrub(context))
    },
    info: (message, context) => {
      base.info(scrubText(message), scrub(context))
    },
    warn: (message, context) => {
      base.warn(scrubText(message), scrub(context))
    },
    error: (message, context) => {
      base.error(scrubText(message), scrub(context))
    },
  }
}
