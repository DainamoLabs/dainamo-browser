import { describe, expect, it } from 'vitest'
import { insertAt, insertionIndexForChild, moveTo, pinnedFirst, successorOf } from './tab-order'

describe('insertAt / moveTo', () => {
  it('inserts with clamping', () => {
    expect(insertAt([1, 2, 3], 9, 1)).toEqual([1, 9, 2, 3])
    expect(insertAt([1, 2], 9, 99)).toEqual([1, 2, 9])
    expect(insertAt([1, 2], 9, -5)).toEqual([9, 1, 2])
  })

  it('moves to a target index', () => {
    expect(moveTo([1, 2, 3, 4], 1, 2)).toEqual([2, 3, 1, 4])
    expect(moveTo([1, 2, 3, 4], 4, 0)).toEqual([4, 1, 2, 3])
    expect(moveTo([1, 2, 3], 2, 99)).toEqual([1, 3, 2])
  })

  it('leaves the order alone for unknown ids', () => {
    const order = [1, 2]
    expect(moveTo(order, 7, 0)).toBe(order)
  })
})

describe('insertionIndexForChild', () => {
  it('places children after the opener and its earlier children', () => {
    const openers = new Map([
      [5, 1],
      [6, 1],
    ])
    const openerOf = (id: number) => openers.get(id)
    expect(insertionIndexForChild([1, 2, 3], 1, openerOf)).toBe(1)
    expect(insertionIndexForChild([1, 5, 6, 2, 3], 1, openerOf)).toBe(3)
    expect(insertionIndexForChild([1, 2], 42, openerOf)).toBe(2)
  })
})

describe('successorOf', () => {
  it('prefers the tab to the right, then the left', () => {
    expect(successorOf([1, 2, 3], 2, undefined)).toBe(3)
    expect(successorOf([1, 2, 3], 3, undefined)).toBe(2)
    expect(successorOf([1], 1, undefined)).toBeNull()
  })

  it('returns to the opener when one is recorded and still open', () => {
    expect(successorOf([1, 2, 3], 3, 1)).toBe(1)
    expect(successorOf([2, 3], 3, 1)).toBe(2)
  })
})

describe('pinnedFirst', () => {
  const pinned = new Set([10, 11])
  const isPinned = (id: number) => pinned.has(id)

  it('keeps pinned tabs before the others, each group in its own order', () => {
    expect(pinnedFirst([1, 10, 2, 11, 3], isPinned)).toEqual([10, 11, 1, 2, 3])
    expect(pinnedFirst([11, 10, 1], isPinned)).toEqual([11, 10, 1])
    expect(pinnedFirst([1, 2], isPinned)).toEqual([1, 2])
  })

  it('clamps moves across the line between the groups', () => {
    // An unpinned tab dragged to the front stops after the pinned ones.
    expect(pinnedFirst(moveTo([10, 11, 1, 2], 2, 0), isPinned)).toEqual([10, 11, 2, 1])
    // A pinned tab dragged to the end stops at the last pinned slot.
    expect(pinnedFirst(moveTo([10, 11, 1, 2], 10, 3), isPinned)).toEqual([11, 10, 1, 2])
    // A new tab inserted among pinned ones lands first among the others.
    expect(pinnedFirst(insertAt([10, 11, 1], 5, 1), isPinned)).toEqual([10, 11, 5, 1])
  })
})
