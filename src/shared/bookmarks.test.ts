import { describe, expect, it } from 'vitest'
import { folderOutline, indexForSlot } from './bookmarks'

const f = (id: number, parentId: number | null, position: number) => ({ id, parentId, position })

describe('folderOutline', () => {
  it('lists folders depth first by position, with depths', () => {
    const outline = folderOutline([
      f(4, 1, 1),
      f(2, null, 1),
      f(1, null, 0),
      f(3, 1, 0),
      f(5, 3, 0),
      f(6, 2, 0),
    ])
    expect(outline.map(({ folder, depth }) => [folder.id, depth])).toEqual([
      [1, 0],
      [3, 1],
      [5, 2],
      [4, 1],
      [2, 0],
      [6, 1],
    ])
  })

  it('drops orphans and survives very deep trees', () => {
    expect(folderOutline([f(1, null, 0), f(2, 99, 0)]).map(({ folder }) => folder.id)).toEqual([1])
    const chain = Array.from({ length: 50_000 }, (_, i) => f(i + 1, i === 0 ? null : i, 0))
    const outline = folderOutline(chain)
    expect(outline).toHaveLength(50_000)
    expect(outline.at(-1)?.depth).toBe(49_999)
  })
})

describe('indexForSlot', () => {
  const at = (position: number) => ({ parentId: 1, position })

  it('counts one less when a node moves down within its own folder', () => {
    // Children A B C D, A (0) dropped in slot 3 (between C and D): B C A D.
    expect(indexForSlot(at(0), 1, 3)).toBe(2)
    // Dropped in its own gaps (slot 0 or 1), it stays at 0.
    expect(indexForSlot(at(0), 1, 0)).toBe(0)
    expect(indexForSlot(at(0), 1, 1)).toBe(0)
    // Moving up is unaffected.
    expect(indexForSlot(at(3), 1, 1)).toBe(1)
    // Past the end: main clamps to the end.
    expect(indexForSlot(at(1), 1, 100_000)).toBe(99_999)
  })

  it('takes the slot as is from another folder, and never goes below 0', () => {
    expect(indexForSlot(at(0), 2, 3)).toBe(3)
    expect(indexForSlot({ parentId: null, position: 0 }, 1, 2)).toBe(2)
    expect(indexForSlot(at(0), 2, -4)).toBe(0)
  })
})
