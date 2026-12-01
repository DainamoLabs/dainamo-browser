import { describe, expect, it } from 'vitest'
import { normalizeStrip, StripModel } from './strip-model'

/** A model with tabs 1..n (pinned ones first) and group ids from 100. */
function model(tabs: number, pinned: readonly number[] = []): StripModel {
  let next = 100
  const strip = new StripModel(() => next++)
  for (let id = 1; id <= tabs; id += 1) {
    strip.insert(id, { index: strip.size, pinned: pinned.includes(id) })
  }
  return strip
}

/** The strip as a string: `[p]` pinned, `g100(` … `)` groups. */
function render(strip: StripModel): string {
  const parts: string[] = []
  let open: number | null = null
  for (const id of strip.tabs) {
    const group = strip.groupOf(id)
    if (group !== open) {
      if (open !== null) parts.push(')')
      if (group !== null) parts.push(`g${String(group)}(`)
      open = group
    }
    parts.push(strip.isPinned(id) ? `${String(id)}p` : String(id))
  }
  if (open !== null) parts.push(')')
  return parts.join(' ')
}

/** Every group's tabs are contiguous, pinned tabs come first and are never grouped. */
function expectInvariants(strip: StripModel): void {
  const order = strip.tabs
  const firstUnpinned = order.findIndex((id) => !strip.isPinned(id))
  if (firstUnpinned !== -1) {
    expect(order.slice(firstUnpinned).every((id) => !strip.isPinned(id))).toBe(true)
  }
  for (const id of order) if (strip.isPinned(id)) expect(strip.groupOf(id)).toBeNull()
  for (const group of strip.groupList()) {
    const indices = order.flatMap((id, index) => (strip.groupOf(id) === group.id ? [index] : []))
    expect(indices.length).toBeGreaterThan(0)
    expect(indices.at(-1)).toBe((indices[0] ?? 0) + indices.length - 1)
  }
}

describe('StripModel groups', () => {
  it('creates a group where its first tab is, gathering the others there', () => {
    const strip = model(5)
    const group = strip.createGroup([4, 2])
    expect(group).toBe(100)
    expect(render(strip)).toBe('1 g100( 2 4 ) 3 5')
    expect(strip.group(100)).toEqual({ id: 100, name: '', color: 'grey', collapsed: false })
    expectInvariants(strip)
  })

  it('gives each new group the next unused colour and a cleaned name', () => {
    const strip = model(4)
    strip.createGroup([1], { name: '  Work‮\n  stuff ' })
    strip.createGroup([3])
    expect(strip.groupList().map((group) => [group.name, group.color])).toEqual([
      ['Work stuff', 'grey'],
      ['', 'blue'],
    ])
  })

  it('unpins tabs that join a group (pinned tabs are never grouped)', () => {
    const strip = model(4, [1, 2])
    strip.createGroup([2, 4])
    expect(render(strip)).toBe('1p g100( 2 4 ) 3')
    strip.addToGroup(1, 100)
    expect(render(strip)).toBe('g100( 2 4 1 ) 3')
    expectInvariants(strip)
  })

  it('pinning a grouped tab takes it out of its group; the empty group goes', () => {
    const strip = model(3)
    strip.createGroup([3])
    strip.setPinned(3, true)
    expect(render(strip)).toBe('3p 1 2')
    expect(strip.groupList()).toEqual([])
  })

  it('adds to the end of a group and removes to just after it', () => {
    const strip = model(5)
    strip.createGroup([2, 3])
    strip.addToGroup(5, 100)
    expect(render(strip)).toBe('1 g100( 2 3 5 ) 4')
    strip.removeFromGroup(2)
    expect(render(strip)).toBe('1 g100( 3 5 ) 2 4')
    expectInvariants(strip)
  })

  it('ungroups in place and drops a group with its last tab', () => {
    const strip = model(4)
    strip.createGroup([2, 3])
    strip.ungroup(100)
    expect(render(strip)).toBe('1 2 3 4')
    strip.createGroup([4])
    strip.remove(4)
    expect(strip.groupList()).toEqual([])
  })

  it('a new tab joins a group only when placed strictly inside it, or when asked', () => {
    const strip = model(4)
    strip.createGroup([2, 3])
    strip.insert(5, { index: 2 })
    expect(render(strip)).toBe('1 g100( 2 5 3 ) 4')
    strip.insert(6, { index: 4 })
    expect(render(strip)).toBe('1 g100( 2 5 3 ) 6 4')
    strip.insert(7, { index: 99, groupId: 100 })
    expect(render(strip)).toBe('1 g100( 2 5 3 7 ) 6 4')
    strip.insert(8, { index: 2, groupId: null })
    expect(render(strip)).toBe('1 8 g100( 2 5 3 7 ) 6 4')
    expectInvariants(strip)
  })

  it('moves tabs into, within and out of groups by their neighbours', () => {
    const strip = model(6)
    strip.createGroup([2, 3, 4])
    // Into the middle of the group: joins it.
    strip.move(6, 2)
    expect(render(strip)).toBe('1 g100( 2 6 3 4 ) 5')
    // To the group's edge: a member stays a member…
    strip.move(6, 4)
    expect(render(strip)).toBe('1 g100( 2 3 4 6 ) 5')
    // …an outsider stays outside.
    strip.move(1, 4)
    expect(render(strip)).toBe('g100( 2 3 4 6 ) 1 5')
    // Away from the group: leaves it.
    strip.move(2, 5)
    expect(render(strip)).toBe('g100( 3 4 6 ) 1 5 2')
    expectInvariants(strip)
  })

  it('takes the group the strip names, and never leaves an outsider inside a run', () => {
    const strip = model(5)
    strip.createGroup([2, 3, 4])
    strip.move(1, 0, 100)
    expect(render(strip)).toBe('g100( 1 2 3 4 ) 5')
    strip.move(1, 2, null)
    // An explicit "no group" inside the run snaps to the run's nearer edge.
    expect(render(strip)).toBe('g100( 2 3 4 ) 1 5')
    // An unknown group is no group.
    strip.move(5, 0, 999)
    expect(render(strip)).toBe('5 g100( 2 3 4 ) 1')
    expectInvariants(strip)
  })

  it('moves whole groups, never into pinned tabs or another group', () => {
    const strip = model(7, [1])
    strip.createGroup([2, 3])
    strip.createGroup([5, 6])
    expect(render(strip)).toBe('1p g100( 2 3 ) 4 g101( 5 6 ) 7')
    strip.moveGroup(100, 99)
    expect(render(strip)).toBe('1p 4 g101( 5 6 ) 7 g100( 2 3 )')
    strip.moveGroup(100, 0)
    expect(render(strip)).toBe('1p g100( 2 3 ) 4 g101( 5 6 ) 7')
    // Index 3 of "1 4 5 6 7" is between 5 and 6, as near one edge of 101 as the other:
    // the start wins.
    strip.moveGroup(100, 3)
    expect(render(strip)).toBe('1p 4 g100( 2 3 ) g101( 5 6 ) 7')
    strip.moveGroup(101, 99)
    strip.createGroup([7])
    expect(render(strip)).toBe('1p 4 g100( 2 3 ) g102( 7 ) g101( 5 6 )')
    expectInvariants(strip)
  })

  it('updates a group and reports hidden (collapsed) tabs', () => {
    const strip = model(3)
    strip.createGroup([2, 3])
    strip.updateGroup(100, { name: 'Trip', color: 'green', collapsed: true })
    expect(strip.group(100)).toEqual({ id: 100, name: 'Trip', color: 'green', collapsed: true })
    expect([1, 2, 3].map((id) => strip.isHidden(id))).toEqual([false, true, true])
    expect(strip.members(100)).toEqual([2, 3])
  })

  it('keeps groups contiguous whatever sequence of operations runs', () => {
    // A deterministic pseudo-random walk over every operation.
    let seed = 7
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      // The high bits: an LCG's low bits repeat with a short period.
      return Math.floor(seed / 65536) % n
    }
    const strip = model(10, [1])
    let nextTab = 11
    for (let step = 0; step < 2000; step += 1) {
      const tabs = strip.tabs
      const pick = () => tabs[random(tabs.length)] ?? 1
      const groups = strip.groupList()
      const group = groups[random(Math.max(groups.length, 1))]?.id ?? 100
      switch (random(10)) {
        case 0:
          strip.insert(nextTab++, { index: random(tabs.length + 1) })
          break
        case 1:
          if (tabs.length > 3) strip.remove(pick())
          break
        case 2:
          strip.move(pick(), random(tabs.length))
          break
        case 3:
          strip.move(pick(), random(tabs.length), random(2) === 0 ? null : group)
          break
        case 4:
          strip.createGroup([pick(), pick()])
          break
        case 5:
          strip.addToGroup(pick(), group)
          break
        case 6:
          strip.removeFromGroup(pick())
          break
        case 7:
          strip.moveGroup(group, random(tabs.length))
          break
        case 8:
          strip.setPinned(pick(), random(3) === 0)
          break
        default:
          strip.ungroup(group)
      }
      expectInvariants(strip)
    }
  })
})

describe('StripModel pinning by drag (D-064)', () => {
  it('pins a tab dropped before a pinned one and unpins one dropped after an unpinned one', () => {
    const strip = model(5, [1, 2])
    strip.move(4, 1)
    expect(render(strip)).toBe('1p 4p 2p 3 5')
    strip.move(1, 4)
    expect(render(strip)).toBe('4p 2p 3 5 1')
  })

  it('keeps the state at the boundary between pinned and other tabs', () => {
    const strip = model(4, [1, 2])
    strip.move(3, 2)
    expect(render(strip)).toBe('1p 2p 3 4')
    strip.move(1, 1)
    expect(render(strip)).toBe('2p 1p 3 4')
  })

  it('says where a tab from another window lands by the same rule', () => {
    const strip = model(4, [1, 2])
    expect(strip.pinnedAt(0, false)).toBe(true)
    expect(strip.pinnedAt(1, false)).toBe(true)
    // The boundary keeps the tab's state.
    expect(strip.pinnedAt(2, false)).toBe(false)
    expect(strip.pinnedAt(2, true)).toBe(true)
    expect(strip.pinnedAt(3, true)).toBe(false)
    expect(strip.pinnedAt(4, true)).toBe(false)
    expect(model(0).pinnedAt(0, true)).toBe(true)
    expect(model(2, [1, 2]).pinnedAt(2, false)).toBe(false)
  })

  it('a grouped tab dropped among pinned tabs is pinned and leaves its group', () => {
    const strip = model(4, [1])
    strip.createGroup([3, 4])
    strip.move(4, 0)
    expect(render(strip)).toBe('4p 1p 2 g100( 3 )')
  })
})

describe('normalizeStrip', () => {
  it('gathers each group at its first tab and puts pinned tabs first', () => {
    const groups = new Map([
      [3, 7],
      [5, 7],
      [6, 8],
    ])
    expect(
      normalizeStrip(
        [1, 2, 3, 4, 5, 6, 9],
        (id) => id === 9,
        (id) => groups.get(id) ?? null,
      ),
    ).toEqual([9, 1, 2, 3, 5, 4, 6])
  })
})
