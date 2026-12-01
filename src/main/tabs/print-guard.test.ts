import { describe, expect, it } from 'vitest'
import { isPrintablePage, PRINT_SLOT_TIMEOUT_MS, PrintGuard } from './print-guard'

describe('printing', () => {
  it('prints web, PDF and internal pages, but not the new-tab page', () => {
    expect(isPrintablePage('https://example.com/')).toBe(true)
    expect(isPrintablePage('http://127.0.0.1:8080/doc.pdf')).toBe(true)
    expect(isPrintablePage('dainamo://settings/')).toBe(true)
    expect(isPrintablePage('dainamo://history/')).toBe(true)
    expect(isPrintablePage('dainamo://newtab/')).toBe(false)
    expect(isPrintablePage('')).toBe(false)
  })

  it('allows one print dialog per window at a time', () => {
    const guard = new PrintGuard()
    expect(guard.begin(1)).toBe(true)
    expect(guard.busy).toBe(true)
    // Another press, from the same tab or another one, while the dialog is open.
    expect(guard.begin(1)).toBe(false)
    expect(guard.begin(2)).toBe(false)
    // Only the holder's dialog closing frees the slot.
    guard.end(2)
    expect(guard.begin(2)).toBe(false)
    guard.end(1)
    expect(guard.busy).toBe(false)
    expect(guard.begin(2)).toBe(true)
  })

  it('takes the slot back after a long time without word from the dialog', () => {
    let now = 1_000
    const guard = new PrintGuard(() => now)
    expect(guard.begin(1)).toBe(true)
    now += PRINT_SLOT_TIMEOUT_MS - 1
    expect(guard.begin(2)).toBe(false)
    now += 1
    expect(guard.busy).toBe(false)
    expect(guard.begin(2)).toBe(true)
    // The old holder's late callback does not free the new holder's slot.
    guard.end(1)
    expect(guard.busy).toBe(true)
  })
})
