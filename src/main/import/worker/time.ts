/**
 * Visit times as each browser stores them, to and from Dainamo's milliseconds since
 * 1970-01-01 UTC (D-073). Values come from SQLite as bigints (Chrome's exceed 2^53).
 */

/** Milliseconds from 1601-01-01 (Windows FILETIME, Chrome's epoch) to 1970-01-01. */
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000n

/** Seconds from 1970-01-01 to 2001-01-01 (Core Data's epoch, Safari's). */
const SAFARI_EPOCH_OFFSET_S = 978_307_200

/** Chrome: microseconds since 1601-01-01 UTC. */
export function chromeTimeToMs(microseconds: bigint): number {
  return Number(microseconds / 1000n - CHROME_EPOCH_OFFSET_MS)
}

export function msToChromeTime(ms: number): bigint {
  return (BigInt(Math.trunc(ms)) + CHROME_EPOCH_OFFSET_MS) * 1000n
}

/** Firefox: microseconds since 1970-01-01 UTC (PRTime). */
export function firefoxTimeToMs(microseconds: bigint): number {
  return Number(microseconds / 1000n)
}

export function msToFirefoxTime(ms: number): bigint {
  return BigInt(Math.trunc(ms)) * 1000n
}

/** Safari: seconds (fractional) since 2001-01-01 UTC. */
export function safariTimeToMs(seconds: number): number {
  return Math.floor((seconds + SAFARI_EPOCH_OFFSET_S) * 1000)
}

export function msToSafariTime(ms: number): number {
  return ms / 1000 - SAFARI_EPOCH_OFFSET_S
}
