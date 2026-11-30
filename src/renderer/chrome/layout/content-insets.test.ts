import { describe, expect, it } from 'vitest'
import { insetsFromRect, sameInsets } from './content-insets'

describe('insetsFromRect', () => {
  it('measures right and bottom from the window inner edges', () => {
    expect(
      insetsFromRect({ top: 40, right: 1200, bottom: 800, left: 0 }, { width: 1280, height: 800 }),
    ).toEqual({ top: 40, right: 80, bottom: 0, left: 0 })
  })

  it('rounds to whole pixels and never goes negative', () => {
    expect(
      insetsFromRect(
        { top: 40.4, right: 1001, bottom: 600.6, left: -2 },
        { width: 1000, height: 600 },
      ),
    ).toEqual({ top: 40, right: 0, bottom: 0, left: 0 })
  })

  it('treats non-finite values as zero', () => {
    expect(
      insetsFromRect(
        { top: Number.NaN, right: 10, bottom: 10, left: 0 },
        { width: 10, height: 10 },
      ),
    ).toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
  })
})

describe('sameInsets', () => {
  const insets = { top: 40, right: 0, bottom: 0, left: 0 }

  it('compares every edge', () => {
    expect(sameInsets(null, insets)).toBe(false)
    expect(sameInsets({ ...insets }, insets)).toBe(true)
    expect(sameInsets({ ...insets, left: 1 }, insets)).toBe(false)
  })
})
