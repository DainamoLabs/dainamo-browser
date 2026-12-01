import { describe, expect, it } from 'vitest'
import { dropPlaceOf, dropSlotFor, plural } from './bookmark-moves'

describe('dropPlaceOf', () => {
  it('splits bookmark rows in half and folder rows in quarters', () => {
    expect(dropPlaceOf(10, 48, false)).toBe('before')
    expect(dropPlaceOf(30, 48, false)).toBe('after')
    expect(dropPlaceOf(5, 48, true)).toBe('before')
    expect(dropPlaceOf(24, 48, true)).toBe('into')
    expect(dropPlaceOf(45, 48, true)).toBe('after')
  })
})

describe('dropSlotFor', () => {
  it('names the gap before or after the target row, counted before the move', () => {
    // [a, b, c, d]: a dropped before d goes into gap 3 (main puts it at index 2).
    expect(dropSlotFor(0, 3, 'before')).toBe(3)
    expect(dropSlotFor(0, 3, 'after')).toBe(4)
    expect(dropSlotFor(3, 0, 'before')).toBe(0)
    expect(dropSlotFor(3, 0, 'after')).toBe(1)
    // From another folder.
    expect(dropSlotFor(null, 2, 'before')).toBe(2)
    expect(dropSlotFor(null, 2, 'after')).toBe(3)
  })

  it('knows a row dropped beside itself stays put', () => {
    expect(dropSlotFor(1, 1, 'before')).toBeNull()
    expect(dropSlotFor(1, 1, 'after')).toBeNull()
    expect(dropSlotFor(1, 0, 'after')).toBeNull()
    expect(dropSlotFor(1, 2, 'before')).toBeNull()
  })
})

describe('plural', () => {
  it('counts with grouping and the right ending', () => {
    expect(plural(1, 'bookmark')).toBe('1 bookmark')
    expect(plural(1200, 'bookmark')).toBe('1,200 bookmarks')
  })
})
