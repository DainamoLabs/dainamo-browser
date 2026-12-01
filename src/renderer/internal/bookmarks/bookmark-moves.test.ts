import { describe, expect, it } from 'vitest'
import { dropPlaceOf, importMessage, moveIndexFor, plural } from './bookmark-moves'

describe('dropPlaceOf', () => {
  it('splits bookmark rows in half and folder rows in quarters', () => {
    expect(dropPlaceOf(10, 48, false)).toBe('before')
    expect(dropPlaceOf(30, 48, false)).toBe('after')
    expect(dropPlaceOf(5, 48, true)).toBe('before')
    expect(dropPlaceOf(24, 48, true)).toBe('into')
    expect(dropPlaceOf(45, 48, true)).toBe('after')
  })
})

describe('moveIndexFor', () => {
  it('accounts for the node leaving its old place in the same folder', () => {
    // [a, b, c, d]: a dropped before d ends at index 2.
    expect(moveIndexFor(0, 3, 'before')).toBe(2)
    expect(moveIndexFor(0, 3, 'after')).toBe(3)
    // d dropped before a ends at 0.
    expect(moveIndexFor(3, 0, 'before')).toBe(0)
    expect(moveIndexFor(3, 0, 'after')).toBe(1)
    // From another folder, nothing shifts.
    expect(moveIndexFor(null, 2, 'before')).toBe(2)
    expect(moveIndexFor(null, 2, 'after')).toBe(3)
  })
})

describe('importMessage', () => {
  it('summarises imports and explains failures', () => {
    expect(
      importMessage({
        outcome: 'imported',
        folderId: 3,
        title: 'Imported (2026-11-30)',
        bookmarks: 1,
        folders: 2,
        skipped: 3,
        truncated: true,
      }),
    ).toEqual({
      tone: 'success',
      text: 'Imported 1 bookmark and 2 folders into “Imported (2026-11-30)” on the bookmarks bar. Left out 3 items that were not web pages. The file had more than can be imported; the rest was left out.',
    })
    expect(importMessage({ outcome: 'cancelled' }).tone).toBe('neutral')
    expect(importMessage({ outcome: 'too-large' })).toEqual({
      tone: 'error',
      text: 'That file is too large to import (10 MB at most).',
    })
    expect(plural(1200, 'bookmark')).toBe('1,200 bookmarks')
  })
})
