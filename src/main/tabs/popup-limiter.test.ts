import { describe, expect, it } from 'vitest'
import { createPopupLimiter } from './popup-limiter'

describe('popup limiter', () => {
  it('allows a short burst, then blocks until the burst window passes', () => {
    const limiter = createPopupLimiter()
    expect(limiter.tryAcquire(1, 0)).toBe(true)
    expect(limiter.tryAcquire(1, 10)).toBe(true)
    expect(limiter.tryAcquire(1, 20)).toBe(false)
    expect(limiter.tryAcquire(1, 1_100)).toBe(true)
  })

  it('caps sustained popups and recovers after the long window', () => {
    const limiter = createPopupLimiter()
    const allowed = [0, 1_500, 3_000, 4_500, 6_000, 7_500, 9_000].map((t) =>
      limiter.tryAcquire(1, t),
    )
    expect(allowed).toEqual([true, true, true, true, true, true, false])
    expect(limiter.tryAcquire(1, 31_000)).toBe(true)
  })

  it('tracks openers independently and can forget them', () => {
    const limiter = createPopupLimiter()
    limiter.tryAcquire(1, 0)
    limiter.tryAcquire(1, 1)
    expect(limiter.tryAcquire(2, 2)).toBe(true)
    limiter.forget(1)
    expect(limiter.tryAcquire(1, 3)).toBe(true)
  })
})
