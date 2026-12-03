import { describe, expect, it, vi } from 'vitest'
import { organizableCount, organizerWindowOf, type OrganizerTabManager } from './window-tabs'

function fakeManager(): OrganizerTabManager & { createGroup: ReturnType<typeof vi.fn> } {
  const pages = new Map([
    [1, { url: 'https://a.example/?q=1', title: 'A', failed: false }],
    [2, { url: 'https://b.example/', title: 'B', failed: false }],
    [3, { url: 'https://c.example/', title: 'C', failed: false }],
    [4, { url: 'https://d.example/', title: 'D', failed: false }],
    // A failed load: the error page's title is not the site's.
    [5, { url: 'https://e.example/?t=1', title: 'e.example/?t=1', failed: true }],
    // Never offered (D-151): a local file.
    [6, { url: 'file:///Users/me/plan.txt', title: 'plan.txt', failed: false }],
  ])
  return {
    isPrivate: true,
    tabIds: [1, 2, 3, 4, 5, 6],
    has: (id: number) => pages.has(id),
    isPinned: (id: number) => id === 1,
    groupOf: (id: number) => (id === 2 ? 7 : null),
    // Tab 4 is unloaded (restored or discarded): no webContents.
    contentsIdOf: (id: number) => (id === 4 ? undefined : id + 100),
    pageOf: (id: number) => pages.get(id),
    createGroup: vi.fn(() => 9),
  }
}

describe('organizerWindowOf', () => {
  it('reads the tabs from the manager, in strip order', () => {
    const manager = fakeManager()
    const win = organizerWindowOf(manager)
    expect(win.isPrivate).toBe(true)
    expect(win.tabs()).toEqual([
      {
        tabId: 1,
        contentsId: 101,
        title: 'A',
        url: 'https://a.example/?q=1',
        pinned: true,
        grouped: false,
      },
      {
        tabId: 2,
        contentsId: 102,
        title: 'B',
        url: 'https://b.example/',
        pinned: false,
        grouped: true,
      },
      {
        tabId: 3,
        contentsId: 103,
        title: 'C',
        url: 'https://c.example/',
        pinned: false,
        grouped: false,
      },
      {
        tabId: 4,
        contentsId: null,
        title: 'D',
        url: 'https://d.example/',
        pinned: false,
        grouped: false,
      },
      {
        tabId: 5,
        contentsId: 105,
        title: '',
        url: 'https://e.example/?t=1',
        pinned: false,
        grouped: false,
      },
      {
        tabId: 6,
        contentsId: 106,
        title: 'plan.txt',
        url: 'file:///Users/me/plan.txt',
        pinned: false,
        grouped: false,
      },
    ])
    expect(win.tab(9)).toBeUndefined()
    expect(win.createGroup([3, 4], { name: 'N', color: 'cyan' })).toBe(9)
    expect(manager.createGroup).toHaveBeenCalledWith([3, 4], { name: 'N', color: 'cyan' })
    // 3, 4 and 5: not 1 (pinned), 2 (grouped) or 6 (a file).
    expect(organizableCount(manager)).toBe(3)
  })
})
