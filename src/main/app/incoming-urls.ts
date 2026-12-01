import { isOpenableUrl } from '@shared/security/openable-url'
import type { Logger } from '../logging'

/** At most this many URLs open from one event (a launch, `open-url`, a second instance). */
export const MAX_INCOMING_URLS = 20

/** Longer URLs are refused (the same bound as URLs the browser UI may open). */
export const MAX_INCOMING_URL_LENGTH = 8192

/** Why an incoming URL was refused: logged at debug level, never with the URL itself. */
export type IncomingRefusal = 'too-long' | 'unparseable' | 'scheme' | 'credentials' | 'policy'

/**
 * Checks a URL another app asked Dainamo to open (D-052): only http and https pages, without
 * credentials, within the length bound, that a tab may load. Returns the normalised URL, or
 * the reason it is refused (javascript:, file:, dainamo:, data:, … never open this way).
 */
export function checkIncomingUrl(raw: string): { url: string } | { refused: IncomingRefusal } {
  const text = raw.trim()
  if (text.length > MAX_INCOMING_URL_LENGTH) return { refused: 'too-long' }
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return { refused: 'unparseable' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { refused: 'scheme' }
  if (parsed.username !== '' || parsed.password !== '') return { refused: 'credentials' }
  const url = parsed.href
  if (url.length > MAX_INCOMING_URL_LENGTH || !isOpenableUrl(url)) return { refused: 'policy' }
  return { url }
}

/** The acceptable URLs among `raw`, in order, at most MAX_INCOMING_URLS; refusals are logged. */
export function acceptIncomingUrls(raw: readonly string[], log: Logger): string[] {
  const accepted: string[] = []
  for (const candidate of raw) {
    if (accepted.length >= MAX_INCOMING_URLS) {
      log.info('ignored further URLs from another app', { limit: MAX_INCOMING_URLS })
      break
    }
    const checked = checkIncomingUrl(candidate)
    if ('url' in checked) accepted.push(checked.url)
    else log.debug('refused a URL from another app', { reason: checked.refused })
  }
  return accepted
}

/**
 * The page URLs in a command line (Windows and Linux pass a clicked link as an argument, at
 * startup or to the running instance through `second-instance`). Only arguments that are
 * http(s) URLs count: Chromium switches (`--flag=…`), the executable, the app path and any
 * other argument are never mistaken for one, and other schemes are ignored.
 */
export function urlsFromArgv(argv: readonly string[]): string[] {
  return argv.filter((argument) => /^https?:\/\//i.test(argument.trim()))
}

export interface IncomingUrlQueue {
  /**
   * URLs from another app; held until `start()` if the browser is not ready yet. Returns
   * how many were accepted.
   */
  push(raw: readonly string[]): number
  /** The browser can open pages now: queued URLs go first, later ones straight through. */
  start(open: (urls: readonly string[]) => void): void
}

/**
 * Holds URLs that arrive before the browser can show them (macOS sends `open-url` before
 * `ready` when a link launches the app), bounded like a single event.
 */
export function createIncomingUrlQueue(log: Logger): IncomingUrlQueue {
  let open: ((urls: readonly string[]) => void) | null = null
  const pending: string[] = []
  return {
    push(raw) {
      const urls = acceptIncomingUrls(raw, log)
      if (urls.length === 0) return 0
      if (open !== null) {
        open(urls)
        return urls.length
      }
      pending.push(...urls)
      if (pending.length > MAX_INCOMING_URLS) {
        log.info('ignored further URLs from another app', { limit: MAX_INCOMING_URLS })
        pending.splice(MAX_INCOMING_URLS)
      }
      return urls.length
    },
    start(deliver) {
      open = deliver
      if (pending.length > 0) deliver(pending.splice(0))
    },
  }
}
