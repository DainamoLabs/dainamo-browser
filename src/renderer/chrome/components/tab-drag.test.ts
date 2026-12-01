import { describe, expect, it } from 'vitest'
import type { TabGroupState, TabState } from '@shared/ipc/contract'
import { exceedsDragThreshold, isDetached, snapshotFacts, stripItems } from './tab-drag'

const tab = (id: number, groupId: number | null = null, isPinned = false) =>
  ({ id, groupId, isPinned }) as TabState
const group = (id: number, collapsed = false): TabGroupState => ({
  id,
  name: `G${String(id)}`,
  color: 'blue',
  collapsed,
})

describe('exceedsDragThreshold', () => {
  it('starts a drag after 4 px in any direction', () => {
    expect(exceedsDragThreshold(3, 0)).toBe(false)
    expect(exceedsDragThreshold(0, -4)).toBe(true)
    expect(exceedsDragThreshold(3, 3)).toBe(true)
  })
})

describe('isDetached', () => {
  it('detaches a tab dragged 30 px above or below the strip', () => {
    const strip = { top: 4, bottom: 36 }
    expect(isDetached(strip, 20)).toBe(false)
    expect(isDetached(strip, 66)).toBe(false)
    expect(isDetached(strip, 67)).toBe(true)
    expect(isDetached(strip, -27)).toBe(true)
  })
})

describe('stripItems', () => {
  it('puts a chip before each group and hides the tabs of collapsed groups', () => {
    const tabs = [tab(1, null, true), tab(2, 7), tab(3, 7), tab(4), tab(5, 8), tab(6, 8)]
    const items = stripItems(tabs, [group(7), group(8, true)])
    expect(
      items.map((item) => (item.kind === 'group' ? `g${String(item.group.id)}` : item.tab.id)),
    ).toEqual([1, 'g7', 2, 3, 4, 'g8'])
    expect(items[1]).toMatchObject({ kind: 'group', size: 2 })
    expect(items[2]).toMatchObject({ kind: 'tab', group: { id: 7 } })
  })

  it('draws a tab whose group is unknown as ungrouped', () => {
    expect(stripItems([tab(1, 9)], [])).toEqual([{ kind: 'tab', tab: tab(1, 9), group: null }])
  })
})

describe('snapshotFacts', () => {
  it('answers from the snapshot', () => {
    const facts = snapshotFacts([tab(1, null, true), tab(2, 7)], [group(7, true)])
    expect(facts.order).toEqual([1, 2])
    expect(facts.groupOf(2)).toBe(7)
    expect(facts.groupOf(99)).toBeNull()
    expect(facts.isPinned(1)).toBe(true)
    expect(facts.isCollapsed(7)).toBe(true)
  })
})
