import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabStripLayout } from '@shared/ipc/contract'
import { testLogger } from '../storage/testing'
import type { MovedTabs, TabManager } from '../tabs/tab-manager'
import { createTabDragController, stripUnder, windowUnder, type DragWindow } from './tab-drag'

/** A window's tabs as the controller uses them: an order, groups and the moves it asks for. */
function fakeManager(order: number[], groups: Record<number, number> = {}) {
  const tabs = [...order]
  const groupOf = new Map(Object.entries(groups).map(([tab, group]) => [Number(tab), group]))
  const manager = {
    get tabIds() {
      return [...tabs]
    },
    get size() {
      return tabs.length
    },
    has: (id: number) => tabs.includes(id),
    groupOf: (id: number) => groupOf.get(id) ?? null,
    isPinned: () => false,
    group: (id: number) =>
      [...groupOf.values()].includes(id) ? { id, collapsed: false } : undefined,
    groupMembers: (id: number) => tabs.filter((tab) => groupOf.get(tab) === id),
    move: vi.fn(),
    moveGroup: vi.fn(),
    release: vi.fn((id: number) => {
      tabs.splice(tabs.indexOf(id), 1)
      return { kind: 'unloaded', id }
    }),
    releaseGroup: vi.fn((id: number) => {
      const members = tabs.filter((tab) => groupOf.get(tab) === id)
      for (const tab of members) tabs.splice(tabs.indexOf(tab), 1)
      return { tabs: members.map((tab) => ({ kind: 'unloaded', id: tab })) }
    }),
    adoptMoved: vi.fn(),
    closeIfEmpty: vi.fn(),
  }
  return manager
}

type FakeManager = ReturnType<typeof fakeManager>

function fakeWindow(
  uiId: number,
  manager: FakeManager,
  content: { x: number; y: number; width: number; height: number },
  kind: DragWindow['kind'] = 'regular',
) {
  return {
    uiId,
    kind,
    manager: manager as unknown as TabManager,
    contentBounds: () => content,
    bounds: () => ({ ...content, y: content.y - 28 }),
    showMarker: vi.fn(),
    showOverOwnWindow: vi.fn(),
    dragEnded: vi.fn(),
    setPosition: vi.fn(),
    focus: vi.fn(),
    isMinimized: () => false,
  }
}

/** A strip at y 4–36 with 100 px tabs from x 80. */
const layoutOf = (ids: readonly number[], groups: Record<number, number> = {}): TabStripLayout => {
  const items: TabStripLayout['items'][number][] = []
  let left = 80
  let previous: number | null = null
  for (const id of ids) {
    const group = groups[id] ?? null
    if (group !== null && group !== previous) {
      items.push({ kind: 'group', id: group, left, width: 40 })
      left += 40
    }
    previous = group
    items.push({ kind: 'tab', id, left, width: 100 })
    left += 100
  }
  return { left: 80, top: 4, right: left + 40, bottom: 36, items }
}

describe('stripUnder', () => {
  const a = fakeWindow(1, fakeManager([1]), { x: 0, y: 0, width: 800, height: 600 })
  const b = fakeWindow(2, fakeManager([2]), { x: 500, y: 100, width: 800, height: 600 })
  const layouts = new Map([
    [1, layoutOf([1])],
    [2, layoutOf([2])],
  ])

  it('finds the topmost window under the pointer, if the pointer is on its strip', () => {
    expect(stripUnder([a, b], layouts, { x: 100, y: 20 })).toMatchObject({ window: a, x: 100 })
    expect(stripUnder([b, a], layouts, { x: 600, y: 120 })).toMatchObject({ window: b, x: 100 })
    // Over the topmost window but below its strip: no target, even if a strip is behind it.
    expect(stripUnder([b, a], layouts, { x: 600, y: 20 })).toBeNull()
    expect(stripUnder([a, b], layouts, { x: 600, y: 300 })).toBeNull()
    // Within the strip's slack, and past its last tab (the new-tab button).
    expect(stripUnder([a], layouts, { x: 100, y: 47 })).toMatchObject({ window: a })
    expect(stripUnder([a], layouts, { x: 100, y: 49 })).toBeNull()
    expect(stripUnder([a], layouts, { x: 250, y: 20 })).toMatchObject({ window: a })
  })

  it('skips minimized windows and windows that never reported a strip', () => {
    const minimized = { ...a, isMinimized: () => true }
    expect(stripUnder([minimized, b], layouts, { x: 100, y: 20 })).toBeNull()
    expect(stripUnder([a], new Map(), { x: 100, y: 20 })).toBeNull()
  })
})

describe('windowUnder', () => {
  const a = fakeWindow(1, fakeManager([1]), { x: 0, y: 0, width: 800, height: 600 })
  const b = fakeWindow(2, fakeManager([2]), { x: 500, y: 100, width: 800, height: 600 })

  it('finds the topmost window under the pointer, strip or not', () => {
    // Where they overlap, the first (most recently focused) wins.
    expect(windowUnder([b, a], { x: 600, y: 300 })).toBe(b)
    expect(windowUnder([a, b], { x: 600, y: 300 })).toBe(a)
    expect(windowUnder([b, a], { x: 100, y: 300 })).toBe(a)
    expect(windowUnder([a, b], { x: 1_400, y: 20 })).toBeNull()
    const minimized = { ...b, isMinimized: () => true }
    expect(windowUnder([minimized, a], { x: 600, y: 300 })).toBe(a)
  })
})

describe('the tab drag controller', () => {
  let cursor = { x: 0, y: 0 }
  let windows: ReturnType<typeof fakeWindow>[] = []
  const openWindow = vi.fn<(moved: MovedTabs, kind: string, bounds: object) => void>()

  beforeEach(() => {
    vi.useFakeTimers()
    openWindow.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const make = () =>
    createTabDragController({
      // New objects on every call, as production builds them: identity is the uiId.
      windows: () => windows.map((window) => ({ ...window })),
      cursor: () => cursor,
      openWindow,
      log: testLogger(),
      pollMs: 16,
      maxDurationMs: 1_000,
    })

  it('drops a tab into another window at the index under the pointer, without reloading', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    const target = fakeWindow(2, fakeManager([3, 4]), { x: 900, y: 0, width: 800, height: 600 })
    windows = [source, target]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2]))
    drags.setLayout(2, layoutOf([3, 4]))
    drags.detach(1, { kind: 'tab', tabId: 2 })
    // Over target's strip, between its two tabs (x 180 in its window).
    cursor = { x: 1080, y: 20 }
    vi.advanceTimersByTime(16)
    expect(target.showMarker).toHaveBeenLastCalledWith(179)
    expect(drags.drop(1)).toBe('moved')
    expect(target.showMarker).toHaveBeenLastCalledWith(null)
    const targetManager = target.manager as unknown as FakeManager
    expect(targetManager.adoptMoved).toHaveBeenCalledWith(
      { tabs: [{ kind: 'unloaded', id: 2 }] },
      { index: 1, groupId: null },
    )
    expect((source.manager as unknown as FakeManager).release).toHaveBeenCalledWith(2, true)
    expect((source.manager as unknown as FakeManager).closeIfEmpty).toHaveBeenCalled()
    expect(target.focus).toHaveBeenCalled()
  })

  it('opens a new window at the pointer for a tab dropped away from any strip', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    windows = [source]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2]))
    drags.detach(1, { kind: 'tab', tabId: 1 })
    cursor = { x: 1400, y: 500 }
    expect(drags.drop(1)).toBe('new-window')
    expect(openWindow).toHaveBeenCalledWith({ tabs: [{ kind: 'unloaded', id: 1 }] }, 'regular', {
      x: 1320,
      y: 482,
      width: 800,
      height: 600,
    })
  })

  it('moves the window itself when its only tab is dragged out', () => {
    const source = fakeWindow(1, fakeManager([1]), { x: 0, y: 0, width: 800, height: 600 })
    windows = [source]
    const drags = make()
    drags.setLayout(1, layoutOf([1]))
    drags.detach(1, { kind: 'tab', tabId: 1 })
    cursor = { x: 1000, y: 400 }
    expect(drags.drop(1)).toBe('window-moved')
    expect(source.setPosition).toHaveBeenCalledWith(920, 382)
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('never moves tabs between private and regular windows (D-048)', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    const other = fakeWindow(
      2,
      fakeManager([3]),
      { x: 900, y: 0, width: 800, height: 600 },
      'private',
    )
    windows = [source, other]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2]))
    drags.setLayout(2, layoutOf([3]))
    drags.detach(1, { kind: 'tab', tabId: 2 })
    cursor = { x: 1000, y: 20 }
    vi.advanceTimersByTime(16)
    expect(other.showMarker).not.toHaveBeenCalledWith(expect.any(Number))
    // Dropped there, it gets a regular window of its own instead.
    expect(drags.drop(1)).toBe('new-window')
    expect((other.manager as unknown as FakeManager).adoptMoved).not.toHaveBeenCalled()
    expect(openWindow).toHaveBeenCalledWith(expect.anything(), 'regular', expect.anything())
  })

  it('moves a whole group, and a drop back on its own strip is a move within it', () => {
    const groups = { 2: 9, 3: 9 }
    const source = fakeWindow(1, fakeManager([1, 2, 3, 4], groups), {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    })
    const target = fakeWindow(2, fakeManager([5]), { x: 900, y: 0, width: 800, height: 600 })
    windows = [source, target]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2, 3, 4], groups))
    drags.setLayout(2, layoutOf([5]))
    drags.detach(1, { kind: 'group', groupId: 9 })
    // Back over its own strip, past the middle of tab 4 (x 480): after it.
    cursor = { x: 480, y: 20 }
    expect(drags.drop(1)).toBe('moved')
    expect((source.manager as unknown as FakeManager).moveGroup).toHaveBeenCalledWith(9, 2)
    drags.detach(1, { kind: 'group', groupId: 9 })
    cursor = { x: 900 + 90, y: 20 }
    expect(drags.drop(1)).toBe('moved')
    expect((target.manager as unknown as FakeManager).adoptMoved).toHaveBeenCalledWith(
      {
        tabs: [
          { kind: 'unloaded', id: 2 },
          { kind: 'unloaded', id: 3 },
        ],
      },
      { index: 0 },
    )
  })

  it('cancels on request, when the source window closes, and when a drag never ends', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    const target = fakeWindow(2, fakeManager([3]), { x: 900, y: 0, width: 800, height: 600 })
    windows = [source, target]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2]))
    drags.setLayout(2, layoutOf([3]))
    cursor = { x: 1000, y: 20 }

    drags.detach(1, { kind: 'tab', tabId: 2 })
    vi.advanceTimersByTime(16)
    expect(target.showMarker).toHaveBeenLastCalledWith(expect.any(Number))
    drags.cancel(1)
    expect(target.showMarker).toHaveBeenLastCalledWith(null)
    expect(drags.drop(1)).toBe('cancelled')

    drags.detach(1, { kind: 'tab', tabId: 2 })
    drags.windowClosed(1)
    expect(drags.drop(1)).toBe('cancelled')

    // The target closing mid-drag: the drop then opens a new window.
    windows = [source, target]
    drags.setLayout(1, layoutOf([1, 2]))
    drags.detach(1, { kind: 'tab', tabId: 2 })
    vi.advanceTimersByTime(16)
    windows = [source]
    drags.windowClosed(2)
    expect(drags.drop(1)).toBe('new-window')

    drags.detach(1, { kind: 'tab', tabId: 1 })
    vi.advanceTimersByTime(1_100)
    expect(source.dragEnded).toHaveBeenCalledTimes(1)
    expect(drags.drop(1)).toBe('cancelled')
    drags.dispose()
  })

  it('a tab dropped back on its own strip moves within it, keeping its group', () => {
    const groups = { 2: 9, 3: 9 }
    const source = fakeWindow(1, fakeManager([1, 2, 3, 4], groups), {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    })
    windows = [source]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2, 3, 4], groups))
    drags.detach(1, { kind: 'tab', tabId: 3 })
    // Over its own place, between tab 2 and tab 4 (x 330 in the strip without it).
    cursor = { x: 300, y: 20 }
    expect(drags.drop(1)).toBe('moved')
    const manager = source.manager as unknown as FakeManager
    expect(manager.move).toHaveBeenCalledWith(3, 2, 9)
    expect(manager.release).not.toHaveBeenCalled()
    expect(manager.adoptMoved).not.toHaveBeenCalled()
  })

  it('a drag started in another window ends the first one, and resets its UI', () => {
    const first = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    const second = fakeWindow(2, fakeManager([3, 4]), { x: 900, y: 0, width: 800, height: 600 })
    windows = [first, second]
    const drags = make()
    drags.detach(1, { kind: 'tab', tabId: 2 })
    // The same window starting again is its own new drag: its UI is not reset.
    drags.detach(1, { kind: 'tab', tabId: 1 })
    expect(first.dragEnded).not.toHaveBeenCalled()
    drags.detach(2, { kind: 'tab', tabId: 3 })
    expect(first.dragEnded).toHaveBeenCalledTimes(1)
    expect(drags.drop(1)).toBe('cancelled')
    expect(second.dragEnded).not.toHaveBeenCalled()
    drags.dispose()
  })

  it('tells the source window whether it is the topmost window under the pointer (D-086)', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    const front = fakeWindow(2, fakeManager([3]), { x: 400, y: 50, width: 800, height: 600 })
    // `front` was focused last: it is in front of the source where they overlap.
    windows = [front, source]
    const drags = make()
    drags.setLayout(1, layoutOf([1, 2]))
    // Over the source's bar area, where no other window covers it.
    cursor = { x: 100, y: 60 }
    drags.detach(1, { kind: 'tab', tabId: 2 })
    expect(source.showOverOwnWindow).toHaveBeenLastCalledWith(true)
    // Over the same spot of the source's bar, but another window is in front there.
    cursor = { x: 500, y: 60 }
    vi.advanceTimersByTime(16)
    expect(source.showOverOwnWindow).toHaveBeenLastCalledWith(false)
    // Told on changes only, and never to the other window.
    vi.advanceTimersByTime(64)
    expect(source.showOverOwnWindow).toHaveBeenCalledTimes(2)
    cursor = { x: 300, y: 60 }
    vi.advanceTimersByTime(16)
    expect(source.showOverOwnWindow).toHaveBeenLastCalledWith(true)
    expect(front.showOverOwnWindow).not.toHaveBeenCalled()
    // Off every window.
    cursor = { x: 2_000, y: 60 }
    vi.advanceTimersByTime(16)
    expect(source.showOverOwnWindow).toHaveBeenLastCalledWith(false)
    expect(drags.isOverOwnWindow(1)).toBe(false)
    drags.dispose()
  })

  it('ignores drags of tabs or groups the sender does not have', () => {
    const source = fakeWindow(1, fakeManager([1, 2]), { x: 0, y: 0, width: 800, height: 600 })
    windows = [source]
    const drags = make()
    drags.detach(1, { kind: 'tab', tabId: 77 })
    expect(drags.drop(1)).toBe('cancelled')
    drags.detach(1, { kind: 'group', groupId: 5 })
    expect(drags.drop(1)).toBe('cancelled')
    drags.detach(99, { kind: 'tab', tabId: 1 })
    expect(drags.drop(99)).toBe('cancelled')
  })
})
