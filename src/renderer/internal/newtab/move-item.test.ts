import { describe, expect, it } from 'vitest'
import { moveItem } from './move-item'

const items = [1, 2, 3, 4].map((id) => ({ id }))
const ids = (list: readonly { id: number }[]) => list.map((item) => item.id)

describe('moveItem', () => {
  it('moves an item into the place of the item at the target index', () => {
    expect(ids(moveItem(items, 1, 2))).toEqual([2, 3, 1, 4])
    expect(ids(moveItem(items, 4, 0))).toEqual([4, 1, 2, 3])
    expect(ids(moveItem(items, 2, 1))).toEqual([1, 2, 3, 4])
  })

  it('clamps the index and ignores unknown ids', () => {
    expect(ids(moveItem(items, 1, 99))).toEqual([2, 3, 4, 1])
    expect(ids(moveItem(items, 3, -5))).toEqual([3, 1, 2, 4])
    expect(ids(moveItem(items, 9, 0))).toEqual([1, 2, 3, 4])
  })
})
