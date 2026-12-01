import { describe, expect, it } from 'vitest'
import {
  BOOKMARK_DRAG_TYPE,
  bookmarkDragToken,
  INTERNAL_DRAG_TYPE_PREFIX,
  internalDrags,
  isBookmarkDrag,
  type DragEnd,
  type StartedDrag,
} from './internal-drag'

/** A stand-in for a drag's DataTransfer: what was set, and the types a drop would see. */
function fakeData() {
  const set = new Map<string, string>()
  return {
    setData: (type: string, value: string) => {
      set.set(type, value)
    },
    getData: (type: string) => set.get(type) ?? '',
    types: () => [...set.keys()],
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('internalDrags', () => {
  let counter = 0
  const tokens = () => {
    counter += 1
    return `Token-${String(counter)}`
  }

  it('knows its own drag by the nonce it set', () => {
    const drags = internalDrags<number>({ randomToken: tokens })
    const data = fakeData()
    expect(drags.start(7, data)).toBeNull()
    expect(data.types()).toEqual([expect.stringMatching(`^${INTERNAL_DRAG_TYPE_PREFIX}token-`)])
    expect(drags.current(['text/uri-list', ...data.types()])).toBe(7)
    expect(drags.current(data.types())).toBe(7)
    drags.end()
    expect(drags.current(data.types())).toBeNull()
  })

  it('forgets a stale drag when another drag comes by', () => {
    const drags = internalDrags<string>({ randomToken: tokens })
    const stale = fakeData()
    // The source went away before its dragend: the drag is still remembered.
    drags.start('tab 3', stale)
    // A file from Finder, plain text, or a page's drag naming our prefix: not ours.
    expect(drags.current(['Files'])).toBeNull()
    // Forgotten for good, even if the old nonce showed up again.
    expect(drags.current(stale.types())).toBeNull()
    drags.start('tab 4', fakeData())
    expect(drags.current([`${INTERNAL_DRAG_TYPE_PREFIX}forged`, 'text/uri-list'])).toBeNull()
  })

  it('gives every drag a different nonce', () => {
    const drags = internalDrags<number>()
    const first = fakeData()
    const second = fakeData()
    drags.start(1, first)
    drags.start(2, second)
    expect(first.types()[0]).not.toBe(second.types()[0])
    expect(drags.current(first.types())).toBeNull()
  })

  it("keeps a bookmark drag's token in its data, never in a type name", () => {
    const drags = internalDrags<number>()
    const data = fakeData()
    const token = drags.start(7, data, { bookmark: true })
    expect(token).toMatch(UUID)
    // Types are what any page under the drag sees: the fixed type and the own-drag nonce,
    // which is independent of the token.
    expect(data.types()).toHaveLength(2)
    expect(data.types()).toContain(BOOKMARK_DRAG_TYPE)
    for (const type of data.types()) expect(type).not.toContain(token)
    expect(drags.current(data.types())).toBe(7)
    expect(isBookmarkDrag(data.types())).toBe(true)
    // Another renderer reads the token from the data, on drop.
    expect(bookmarkDragToken(data)).toBe(token)
  })

  it('reports every drag it forgets, once, and how it ended', () => {
    const forgotten: [StartedDrag<number>, DragEnd][] = []
    const drags = internalDrags<number>({
      onForget: (drag, how) => {
        forgotten.push([drag, how])
      },
    })
    const first = drags.start(1, fakeData(), { bookmark: true })
    // Replaced: the first drag is over everywhere.
    drags.start(2, fakeData())
    drags.end({ settled: true })
    drags.end()
    const third = drags.start(3, fakeData(), { bookmark: true })
    // Stale: it may still be dropped elsewhere.
    expect(drags.current(['Files'])).toBeNull()
    expect(drags.current(['Files'])).toBeNull()
    const fourth = drags.start(4, fakeData(), { bookmark: true })
    drags.end()
    expect(forgotten).toEqual([
      [{ value: 1, token: first }, { settled: true }],
      [{ value: 2, token: null }, { settled: true }],
      [{ value: 3, token: third }, { settled: false }],
      [{ value: 4, token: fourth }, { settled: false }],
    ])
  })
})

describe('bookmark drags from elsewhere', () => {
  const token = '0f1e2d3c-4b5a-4968-8776-655443322110'
  const dataOf = (entries: Record<string, string>) => ({
    getData: (type: string) => entries[type] ?? '',
  })

  it('are told by the fixed type, and read their token from the data', () => {
    expect(isBookmarkDrag(['Files', BOOKMARK_DRAG_TYPE])).toBe(true)
    expect(isBookmarkDrag(['text/uri-list', `${INTERNAL_DRAG_TYPE_PREFIX}${token}`])).toBe(false)
    expect(bookmarkDragToken(dataOf({ [BOOKMARK_DRAG_TYPE]: token }))).toBe(token)
  })

  it('give no token for missing or malformed data (as during dragover)', () => {
    for (const value of [
      '',
      'not-a-token',
      `${token}0`,
      token.toUpperCase(),
      '00000000-0000-1000-8000-000000000000',
    ]) {
      expect(bookmarkDragToken(dataOf({ [BOOKMARK_DRAG_TYPE]: value }))).toBeNull()
    }
    expect(bookmarkDragToken(dataOf({ 'text/plain': token }))).toBeNull()
  })
})
