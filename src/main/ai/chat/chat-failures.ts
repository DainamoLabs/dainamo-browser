import type { ChatFailure } from '@shared/chat'

/** Network failures of `fetch` and Node sockets: the provider could not be reached. */
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
])

/** How `fetch` reports a request that never got a response ("fetch failed" in Node). */
const FETCH_FAILURE = /fetch failed|failed to fetch|network ?error/i

/**
 * What a provider's thrown error means for the user: unreachable (a network error, by its
 * code or `fetch`'s message), or unknown. Any other `TypeError` is a bug, not the network.
 */
export function failureOfThrown(error: unknown): ChatFailure {
  if (error instanceof TypeError && FETCH_FAILURE.test(error.message)) return 'unavailable'
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    const cause = (error as { cause?: { code?: unknown } }).cause?.code
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return 'unavailable'
    if (typeof cause === 'string' && NETWORK_ERROR_CODES.has(cause)) return 'unavailable'
  }
  return 'unknown'
}
