import { describe, expect, it } from 'vitest'
import {
  chromeTimeToMs,
  firefoxTimeToMs,
  msToChromeTime,
  msToFirefoxTime,
  msToSafariTime,
  safariTimeToMs,
} from './time'

// 2026-12-01T12:00:00.123Z
const MS = Date.UTC(2026, 11, 1, 12, 0, 0, 123)

describe('browser visit times (D-073)', () => {
  it("reads Chrome's microseconds since 1601", () => {
    // Chrome's own epoch is 1601-01-01; the Unix epoch is 11,644,473,600 s later.
    expect(chromeTimeToMs(11_644_473_600_000_000n)).toBe(0)
    const chrome = msToChromeTime(MS)
    expect(chrome).toBe((BigInt(MS) + 11_644_473_600_000n) * 1000n)
    // Larger than 2^53: only exact as a bigint.
    expect(chrome > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true)
    expect(chromeTimeToMs(chrome + 999n)).toBe(MS)
  })

  it("reads Firefox's microseconds since 1970", () => {
    expect(firefoxTimeToMs(msToFirefoxTime(MS) + 456n)).toBe(MS)
    expect(firefoxTimeToMs(0n)).toBe(0)
  })

  it("reads Safari's seconds since 2001", () => {
    expect(safariTimeToMs(0)).toBe(Date.UTC(2001, 0, 1))
    expect(safariTimeToMs(msToSafariTime(MS))).toBe(MS)
    expect(safariTimeToMs(1.9999)).toBe(Date.UTC(2001, 0, 1) + 1999)
  })
})
