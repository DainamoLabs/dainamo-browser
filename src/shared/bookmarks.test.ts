import { describe, expect, it } from 'vitest'
import { folderOutline } from './bookmarks'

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
