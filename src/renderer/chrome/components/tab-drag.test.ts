import { describe, expect, it } from 'vitest'
import {
  clampDragDelta,
  computeDragOffset,
  computeDropIndex,
  dragGroup,
  exceedsDragThreshold,
  moveItem,
  previewLeft,
  type TabSlot,
} from './tab-drag'

describe('dragGroup', () => {
  it('keeps pinned tabs among the pinned ones and the others after them', () => {
    const pinned = [true, true, false, false, false]
    expect(dragGroup(pinned, 0)).toEqual({ start: 0, end: 2 })
    expect(dragGroup(pinned, 1)).toEqual({ start: 0, end: 2 })
    expect(dragGroup(pinned, 2)).toEqual({ start: 2, end: 5 })
    expect(dragGroup([false, false], 1)).toEqual({ start: 0, end: 2 })
  })
})

/** Three 100px tabs with 2px gaps, starting at x = 10. */
const slots: TabSlot[] = [
  { left: 10, width: 100 },
  { left: 112, width: 100 },
  { left: 214, width: 100 },
]

describe('exceedsDragThreshold', () => {
  it('ignores small jitter and starts a drag after ~4px', () => {
    expect(exceedsDragThreshold(0, 0)).toBe(false)
    expect(exceedsDragThreshold(2, 2)).toBe(false)
    expect(exceedsDragThreshold(4, 0)).toBe(true)
    expect(exceedsDragThreshold(0, -5)).toBe(true)
  })
})

describe('computeDropIndex', () => {
  it('keeps the original index until the neighbour centre is crossed', () => {
    expect(computeDropIndex({ slots, fromIndex: 0, deltaX: 0 })).toBe(0)
    expect(computeDropIndex({ slots, fromIndex: 0, deltaX: 101 })).toBe(0)
    expect(computeDropIndex({ slots, fromIndex: 0, deltaX: 103 })).toBe(1)
    expect(computeDropIndex({ slots, fromIndex: 0, deltaX: 205 })).toBe(2)
  })

  it('moves left when dragged left', () => {
    expect(computeDropIndex({ slots, fromIndex: 2, deltaX: -101 })).toBe(2)
    expect(computeDropIndex({ slots, fromIndex: 2, deltaX: -103 })).toBe(1)
    expect(computeDropIndex({ slots, fromIndex: 2, deltaX: -205 })).toBe(0)
  })

  it('clamps far drags to the ends of the strip', () => {
    expect(computeDropIndex({ slots, fromIndex: 1, deltaX: -10_000 })).toBe(0)
    expect(computeDropIndex({ slots, fromIndex: 1, deltaX: 10_000 })).toBe(2)
  })

  it('handles a single tab', () => {
    expect(computeDropIndex({ slots: [{ left: 0, width: 50 }], fromIndex: 0, deltaX: 80 })).toBe(0)
  })

  it('handles tabs of different widths', () => {
    const mixed: TabSlot[] = [
      { left: 0, width: 40 },
      { left: 40, width: 200 },
      { left: 240, width: 40 },
    ]
    // The narrow first tab must pass the wide tab's centre (x = 140).
    expect(computeDropIndex({ slots: mixed, fromIndex: 0, deltaX: 90 })).toBe(0)
    expect(computeDropIndex({ slots: mixed, fromIndex: 0, deltaX: 130 })).toBe(1)
  })

  it('rejects an out-of-range index', () => {
    expect(() => computeDropIndex({ slots, fromIndex: 3, deltaX: 0 })).toThrow(RangeError)
  })
})

describe('clampDragDelta', () => {
  it('keeps the dragged tab inside the strip', () => {
    expect(clampDragDelta({ slots, fromIndex: 1, deltaX: -500 })).toBe(-102)
    expect(clampDragDelta({ slots, fromIndex: 1, deltaX: 500 })).toBe(102)
    expect(clampDragDelta({ slots, fromIndex: 1, deltaX: 30 })).toBe(30)
  })
})

describe('previewLeft and computeDragOffset', () => {
  it('places the dragged tab in its preview slot', () => {
    expect(previewLeft(slots, 0, 0)).toBe(10)
    expect(previewLeft(slots, 0, 2)).toBe(214)
    expect(previewLeft(slots, 2, 0)).toBe(10)
  })

  it('keeps the dragged tab under the pointer after the preview reorders', () => {
    const input = { slots, fromIndex: 0, deltaX: 150 }
    const to = computeDropIndex(input)
    expect(to).toBe(1)
    // Pointer wants the tab's left edge at 160; the preview slot is at 112.
    expect(computeDragOffset(input, to)).toBe(48)
    expect(computeDragOffset({ slots, fromIndex: 0, deltaX: 20 }, 0)).toBe(20)
  })

  it('accounts for width differences when moving right', () => {
    const mixed: TabSlot[] = [
      { left: 0, width: 40 },
      { left: 40, width: 200 },
    ]
    // After moving, the wide tab sits at 0 and the dragged one at 200.
    expect(previewLeft(mixed, 0, 1)).toBe(200)
  })
})

describe('moveItem', () => {
  it('moves an element without mutating the input', () => {
    const input = ['a', 'b', 'c', 'd']
    expect(moveItem(input, 0, 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveItem(input, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moveItem(input, 1, 1)).toEqual(input)
    expect(input).toEqual(['a', 'b', 'c', 'd'])
  })

  it('rejects an out-of-range source', () => {
    expect(() => moveItem(['a'], 2, 0)).toThrow(RangeError)
  })
})
