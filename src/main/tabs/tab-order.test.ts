import { describe, expect, it } from 'vitest'
import { insertAt, insertionIndexForChild, moveTo, successorOf } from './tab-order'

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
