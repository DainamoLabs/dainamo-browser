import { describe, expect, it } from 'vitest'
import {
  groupDropAt,
  insertionAt,
  markerX,
  tabDropAt,
  type DropItem,
  type StripFacts,
} from './tab-drop'

/**
 * Strip: pinned 1 | chip 50 [2 3] | 4 | chip 60 (collapsed) [5 6] | 7
 * Items drawn 100 px wide from x = 0 (chips 40 px), hidden tabs 5 and 6 not drawn.
 */
const groups = new Map([
  [2, 50],
  [3, 50],
  [5, 60],
  [6, 60],
])
const facts: StripFacts = {
  order: [1, 2, 3, 4, 5, 6, 7],
  groupOf: (id) => groups.get(id) ?? null,
  isPinned: (id) => id === 1,
  isCollapsed: (id) => id === 60,
}
const layout = (entries: readonly (readonly ['tab' | 'group', number, number])[]): DropItem[] => {
  let left = 0
  return entries.map(([kind, id, width]) => {
    const item = { kind, id, left, width }
    left += width
    return item
  })
}
const all = layout([
  ['tab', 1, 40],
  ['group', 50, 40],
  ['tab', 2, 100],
  ['tab', 3, 100],
  ['tab', 4, 100],
  ['group', 60, 40],
  ['tab', 7, 100],
])
const without = (id: number) => all.filter((item) => !(item.kind === 'tab' && item.id === id))

describe('insertionAt and markerX', () => {
  it('counts the items whose centre is left of the pointer', () => {
    expect(insertionAt(all, -5)).toBe(0)
    expect(insertionAt(all, 21)).toBe(1)
    expect(insertionAt(all, 130)).toBe(2)
    expect(insertionAt(all, 9999)).toBe(all.length)
  })

  it('draws the marker at the left edge of the next item, or after the last', () => {
    expect(markerX(all, 0, 0)).toBe(-1)
    expect(markerX(all, 2, 0)).toBe(79)
    expect(markerX(all, all.length, 0)).toBe(521)
    expect(markerX([], 0, 12)).toBe(12)
  })
})

describe('tabDropAt', () => {
  const items = without(7)
  const drop = (index: number, tabId = 7, ownGroup: number | null = null) =>
    tabDropAt(tabId === 7 ? items : without(tabId), index, facts, { tabId, ownGroup })

  it('joins a group right after its chip or between its tabs', () => {
    expect(drop(2)).toEqual({ toIndex: 1, groupId: 50 })
    expect(drop(3)).toEqual({ toIndex: 2, groupId: 50 })
  })

  it('stays out of a group at its end unless it is its own group', () => {
    expect(drop(4)).toEqual({ toIndex: 3, groupId: null })
    expect(drop(3, 2, 50)).toEqual({ toIndex: 2, groupId: 50 })
  })

  it('goes before a chip as before its first tab, and never into a collapsed group', () => {
    // Before the chip of 50: before tab 2.
    expect(drop(1)).toEqual({ toIndex: 1, groupId: null })
    // After the collapsed chip 60: after its hidden tabs, outside it.
    expect(drop(6)).toEqual({ toIndex: 6, groupId: null })
    // Before the collapsed chip: before its hidden tabs.
    expect(drop(5)).toEqual({ toIndex: 4, groupId: null })
  })

  it('places a tab dropped first or last', () => {
    expect(drop(0)).toEqual({ toIndex: 0, groupId: null })
    expect(drop(1, 4)).toEqual({ toIndex: 1, groupId: null })
  })
})

describe('groupDropAt', () => {
  it('drops a group between blocks, never among pinned tabs or inside another group', () => {
    // Without group 50 the strip is 1 4 5 6 7; its blocks are 4, [60], 7.
    expect(groupDropAt(all, 0, facts, 50)).toBe(1)
    expect(groupDropAt(all, 280, facts, 50)).toBe(1)
    expect(groupDropAt(all, 340, facts, 50)).toBe(2)
    // Past the collapsed group's chip: after its hidden tabs.
    expect(groupDropAt(all, 410, facts, 50)).toBe(4)
    expect(groupDropAt(all, 9999, facts, 50)).toBe(5)
  })

  it('moves a collapsed group by its chip alone', () => {
    // Without group 60 the strip is 1 2 3 4 7; blocks: [50 2 3], 4, 7.
    expect(groupDropAt(all, 100, facts, 60)).toBe(1)
    expect(groupDropAt(all, 200, facts, 60)).toBe(3)
  })
})
