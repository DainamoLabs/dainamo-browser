import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../../storage/testing'
import type { ChatSession } from '../chat/chat-session'
import { createPageActions, type WindowTab } from './page-actions'
import type { ReadableTab } from './page-reader'
import type { PageAttachmentInput } from './page-text'

/** Window 1 has tabs 1–3 (3 unloaded) and 4 (an error page); window 2 has tab 9. */
const WINDOWS: ReadonlyMap<number, readonly WindowTab[]> = new Map([
  [
    1,
    [
      {
        tabId: 1,
        title: 'One',
        url: 'https://one.example/a?k=SECRET',
        failed: false,
        unloaded: false,
        active: true,
      },
      {
        tabId: 2,
        title: 'Two',
        url: 'https://two.example/',
        failed: false,
        unloaded: false,
        active: false,
      },
      {
        tabId: 3,
        title: 'Three',
        url: 'https://three.example/',
        failed: false,
        unloaded: true,
        active: false,
      },
      {
        tabId: 4,
        title: 'https://down.example/?q=SECRET',
        url: 'https://down.example/x',
        failed: true,
        unloaded: false,
        active: false,
      },
    ],
  ],
  [
    2,
    [
      {
        tabId: 9,
        title: 'Nine',
        url: 'https://nine.example/',
        failed: false,
        unloaded: false,
        active: true,
      },
    ],
  ],
])

function setup(
  options: {
    room?: number
    gate?: Promise<void>
    /** Where an unloaded tab ends up once loaded (a redirect). */
    redirect?: string
    siteAllowed?: (url: string) => boolean
  } = {},
) {
  const attached: number[] = []
  const lists: unknown[] = []
  const loads: number[] = []
  const reads: number[] = []
  let room = options.room ?? 8
  const fake = {
    conversationId: 'c1',
    attachedTabs: () => new Set(attached),
    canAttachPage: (tabId: number) => attached.includes(tabId) || room > 0,
    attach: (input: PageAttachmentInput) => {
      if (!attached.includes(input.tabId)) room -= 1
      attached.push(input.tabId)
      return attached.length
    },
    attachTabList: (list: unknown) => {
      lists.push(list)
      return 1
    },
  }
  const session = fake as unknown as ChatSession
  const loaded = new Set<number>()
  const windowTabs = (uiId: number): WindowTab[] =>
    (WINDOWS.get(uiId) ?? []).map((info) => ({
      ...info,
      unloaded: info.unloaded && !loaded.has(info.tabId),
      url: loaded.has(info.tabId) && options.redirect !== undefined ? options.redirect : info.url,
    }))
  const readable = (info: WindowTab): ReadableTab => ({
    tabId: info.tabId,
    contentsId: info.tabId * 10,
    document: 1,
    url: info.url,
    title: info.title,
    failed: info.failed,
    run: async () => {
      reads.push(info.tabId)
      await options.gate
      return { kind: 'text', text: `Body ${String(info.tabId)}`, truncated: false, url: info.url }
    },
    current: () => ({ contentsId: info.tabId * 10, document: 1, url: info.url }),
  })
  const actions = createPageActions({
    session: () => session,
    activeTab: () => undefined,
    tabOf: () => undefined,
    openSidebar: vi.fn(),
    focus: vi.fn(),
    notify: vi.fn(),
    language: () => 'English',
    windowTabs,
    tabById: (uiId, tabId) => {
      const info = windowTabs(uiId).find((candidate) => candidate.tabId === tabId)
      return info === undefined || info.unloaded ? undefined : readable(info)
    },
    loadTab: (uiId, tabId) => {
      if (windowTabs(uiId).find((info) => info.tabId === tabId)?.unloaded !== true) {
        return Promise.resolve(false)
      }
      loads.push(tabId)
      loaded.add(tabId)
      return Promise.resolve(true)
    },
    ...(options.siteAllowed !== undefined && { siteAllowed: options.siteAllowed }),
    log: testLogger(),
  })
  return { actions, fake, session, attached, lists, loads, reads }
}

const at = (tabId: number, outcome: string, reason: string | null = null) => ({
  tabId,
  outcome,
  reason,
})

describe('page actions: several tabs (P3-2)', () => {
  it("lists only the window's own tabs, with why one cannot be read, reading nothing", () => {
    const { actions, session, reads, attached } = setup()
    attached.push(2)
    expect(actions.listTabs(1, session)).toEqual([
      {
        tabId: 1,
        title: 'One',
        host: 'one.example',
        reason: null,
        unloaded: false,
        active: true,
        attached: false,
      },
      {
        tabId: 2,
        title: 'Two',
        host: 'two.example',
        reason: null,
        unloaded: false,
        active: false,
        attached: true,
      },
      {
        tabId: 3,
        title: 'Three',
        host: 'three.example',
        reason: null,
        unloaded: true,
        active: false,
        attached: false,
      },
      expect.objectContaining({ tabId: 4, reason: 'error' }),
    ])
    expect(actions.listTabs(2, session).map((choice) => choice.tabId)).toEqual([9])
    expect(reads).toEqual([])
  })

  it("reads the chosen tabs, never another window's, and loads only on request", async () => {
    const { actions, session, attached, loads, reads } = setup()
    await expect(actions.attachTabs(1, session, [1, 9, 3, 4, 1], false)).resolves.toEqual([
      at(1, 'attached'),
      at(9, 'missing'),
      at(3, 'unloaded'),
      at(4, 'unsupported', 'error'),
    ])
    expect(reads).toEqual([1])
    expect(loads).toEqual([])
    // "Load" with several tabs loads none: one click loads one tab.
    await expect(actions.attachTabs(1, session, [3, 2], true)).resolves.toEqual([
      at(3, 'unloaded'),
      at(2, 'attached'),
    ])
    expect(loads).toEqual([])
    await expect(actions.attachTabs(1, session, [3], true)).resolves.toEqual([at(3, 'attached')])
    expect(loads).toEqual([3])
    expect(attached).toEqual([1, 2, 3])
    // Window 2 cannot reach window 1's tabs, even with "load".
    await expect(actions.attachTabs(2, session, [2, 3], true)).resolves.toEqual([
      at(2, 'missing'),
      at(3, 'missing'),
    ])
  })

  it('checks site exceptions again on where a loaded tab ended up', async () => {
    const siteAllowed = (url: string) => !url.startsWith('https://blocked.example/')
    const { actions, session, loads, reads } = setup({
      redirect: 'https://blocked.example/after',
      siteAllowed,
    })
    await expect(actions.attachTabs(1, session, [3], true)).resolves.toEqual([
      at(3, 'unsupported', 'excluded'),
    ])
    expect(loads).toEqual([3])
    expect(reads).toEqual([])
    // Not excluded where it ended up: read as usual.
    const allowed = setup({ redirect: 'https://fine.example/after', siteAllowed })
    await expect(allowed.actions.attachTabs(1, allowed.session, [3], true)).resolves.toEqual([
      at(3, 'attached'),
    ])
    expect(allowed.reads).toEqual([3])
  })

  it('stops at the page limit, but a tab already attached may be read again', async () => {
    const { actions, session, attached } = setup({ room: 1 })
    await expect(actions.attachTabs(1, session, [1, 2], false)).resolves.toEqual([
      at(1, 'attached'),
      at(2, 'limit'),
    ])
    await expect(actions.attachTabs(1, session, [1], false)).resolves.toEqual([at(1, 'attached')])
    expect(attached).toEqual([1, 1])
  })

  it('reads one request per window at a time, and drops reads for a replaced conversation', async () => {
    let open = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const { actions, fake, session, attached } = setup({ gate })
    const first = actions.attachTabs(1, session, [1, 2], false)
    await expect(actions.attachTabs(1, session, [2], false)).resolves.toEqual([at(2, 'busy')])
    fake.conversationId = 'c2'
    open()
    await expect(first).resolves.toEqual([
      at(1, 'unsupported', 'unavailable'),
      at(2, 'unsupported', 'unavailable'),
    ])
    expect(attached).toEqual([])
    // Free again once the first request finished.
    await expect(actions.attachTabs(1, session, [2], false)).resolves.toEqual([at(2, 'attached')])
  })

  it('attaches a tab list without query strings or an error page title', () => {
    const { actions, session, lists, reads } = setup()
    expect(actions.attachTabList(1, session)).toBe('attached')
    expect(lists).toEqual([
      {
        tabs: [
          { title: 'One', address: 'one.example/a' },
          { title: 'Two', address: 'two.example' },
          { title: 'Three', address: 'three.example' },
          { title: '', address: 'down.example/x' },
        ],
        leftOut: 0,
      },
    ])
    expect(JSON.stringify(lists)).not.toContain('SECRET')
    expect(actions.attachTabList(5, session)).toBe('empty')
    expect(reads).toEqual([])
  })
})
