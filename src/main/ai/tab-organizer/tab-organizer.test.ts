import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatRequest } from '@core/ai/types'
import type { TabOrganizerState } from '@shared/ipc/contract'
import type { TabGroupColor } from '@shared/tab-groups'
import { TAB_ORGANIZER_LIMITS } from '@shared/tab-organizer'
import { testLogger } from '../../storage/testing'
import { createFakeProvider, type FakeProvider, type FakeStep } from '../testing/fake-provider'
import { createFakeModelRegistry, type FakeModelRegistry } from '../testing/fake-registry'
import type { OrganizerTab } from './organize-request'
import { ORGANIZER_SYSTEM_PROMPT, TAB_LIST_SOURCE } from './organize-request'
import {
  createTabOrganizer,
  OrganizerRejection,
  type OrganizerWindow,
  type TabOrganizer,
  type TabOrganizerTimeouts,
} from './tab-organizer'

const UI = 10
const OTHER_UI = 20

interface FakeWindow extends OrganizerWindow {
  readonly list: OrganizerTab[]
  readonly made: { ids: readonly number[]; name: string; color: TabGroupColor }[]
}

function fakeWindow(count: number, isPrivate = false, firstId = 1): FakeWindow {
  const list: OrganizerTab[] = Array.from({ length: count }, (_, index) => ({
    tabId: firstId + index,
    contentsId: 100 + firstId + index,
    title: `Page ${String(firstId + index)}`,
    url: `https://site${String(firstId + index)}.example/path?session=SECRET#frag`,
    pinned: false,
    grouped: false,
  }))
  const made: FakeWindow['made'] = []
  return {
    isPrivate,
    list,
    made,
    tabs: () => list,
    tab: (tabId) => list.find((tab) => tab.tabId === tabId),
    createGroup(ids, visual) {
      made.push({ ids, ...visual })
      for (const id of ids) {
        const at = list.findIndex((tab) => tab.tabId === id)
        const current = list[at]
        if (current !== undefined) list[at] = { ...current, grouped: true }
      }
      return made.length
    },
  }
}

const proposal = (groups: readonly { name: string; color?: string; tabs: number[] }[]) =>
  JSON.stringify({ groups })

interface Setup {
  readonly organizer: TabOrganizer
  readonly provider: FakeProvider
  readonly registry: FakeModelRegistry
  readonly windows: Map<number, FakeWindow>
  readonly states: Map<number, TabOrganizerState[]>
  readonly consent: {
    readonly stored: Map<string, string>
    has: (providerId: string, origin: string | null) => boolean
    allow: ReturnType<typeof vi.fn>
  }
  readonly origin: { value: string | null }
  readonly last: (uiId?: number) => TabOrganizerState | undefined
}

let current: Setup | undefined

afterEach(() => {
  current?.organizer.dispose()
  current = undefined
  vi.useRealTimers()
})

function setup(
  options: {
    readonly location?: 'local' | 'remote'
    readonly respond?: (request: ChatRequest) => readonly FakeStep[]
    readonly answer?: string
    readonly tabs?: number
    readonly isPrivate?: boolean
    readonly noModel?: boolean
    readonly timeouts?: Partial<TabOrganizerTimeouts>
    readonly maxRuns?: number
  } = {},
): Setup {
  const provider = createFakeProvider({
    id: 'prov',
    displayName: 'Cloud‮ AI',
    location: options.location ?? 'local',
    models: [{ id: 'm1', displayName: 'Model One' }],
    respond:
      options.respond ??
      (() => [
        { text: options.answer ?? proposal([{ name: 'Sites', color: 'blue', tabs: [1, 2] }]) },
      ]),
  })
  const registry = createFakeModelRegistry(
    [provider],
    options.noModel === true ? null : { providerId: 'prov', modelId: 'm1' },
  )
  const windows = new Map<number, FakeWindow>([
    [UI, fakeWindow(options.tabs ?? 3, options.isPrivate)],
    [OTHER_UI, fakeWindow(3, false, 50)],
  ])
  const states = new Map<number, TabOrganizerState[]>()
  const stored = new Map<string, string>()
  const origin = { value: 'https://api.cloud.example' as string | null }
  const consent = {
    stored,
    has: (providerId: string, at: string | null) => at !== null && stored.get(providerId) === at,
    allow: vi.fn((providerId: string, at: string) => {
      stored.set(providerId, at)
      return Promise.resolve(true)
    }),
  }
  const organizer = createTabOrganizer({
    registry,
    window: (uiId) => windows.get(uiId),
    originOf: () => origin.value,
    consent,
    emit: (uiId, state) => {
      const list = states.get(uiId) ?? []
      list.push(state)
      states.set(uiId, list)
    },
    focus: () => undefined,
    log: testLogger(),
    ...(options.timeouts !== undefined && { timeouts: options.timeouts }),
    ...(options.maxRuns !== undefined && { maxRuns: options.maxRuns }),
  })
  current = {
    organizer,
    provider,
    registry,
    windows,
    states,
    consent,
    origin,
    last: (uiId = UI) => states.get(uiId)?.at(-1),
  }
  return current
}

/** Waits until the window's panel shows `status`. */
async function until(s: Setup, status: TabOrganizerState['status'], uiId = UI) {
  await vi.waitFor(() => {
    expect(s.last(uiId)?.status).toBe(status)
  })
  const state = s.last(uiId)
  if (state === undefined) throw new Error('no state')
  return state
}

const idOf = (state: TabOrganizerState | undefined): number => {
  if (state === undefined || state.status === 'idle') throw new Error('no panel')
  return state.id
}

/** The tab list a request carried (its untrusted-text part). */
const tabListOf = (request: ChatRequest | undefined) => {
  const part = request?.messages.find((message) => message.role === 'user')?.content[0]
  return part?.kind === 'untrusted-text' ? part : undefined
}

describe('tab organizer', () => {
  it('asks a local default model at once, with titles and stripped addresses only', async () => {
    const s = setup()
    expect(s.provider.requests).toHaveLength(0)
    s.organizer.organize(UI)
    const state = await until(s, 'proposal')
    expect(s.provider.requests).toHaveLength(1)
    const request = s.provider.requests[0]
    expect(request?.messages[0]).toEqual({
      role: 'system',
      content: [{ kind: 'text', text: ORGANIZER_SYSTEM_PROMPT }],
    })
    const list = tabListOf(request)
    expect(list).toEqual({
      kind: 'untrusted-text',
      source: TAB_LIST_SOURCE,
      text: '1. Page 1 — site1.example/path\n2. Page 2 — site2.example/path\n3. Page 3 — site3.example/path',
    })
    expect(JSON.stringify(request)).not.toContain('SECRET')
    expect(JSON.stringify(request)).not.toContain('frag')
    expect(state).toMatchObject({
      status: 'proposal',
      model: { providerName: 'Cloud AI', modelName: 'm1', location: 'local' },
      groups: [
        {
          index: 0,
          name: 'Sites',
          color: 'blue',
          tabs: [
            { number: 1, title: 'Page 1', address: 'site1.example/path' },
            { number: 2, title: 'Page 2', address: 'site2.example/path' },
          ],
        },
      ],
      ungrouped: 1,
    })
    // Nothing changes until the user applies.
    expect(s.windows.get(UI)?.made).toEqual([])
    expect(s.organizer.state(UI)).toEqual(state)
  })

  it('applies the user’s edits in one step, to the bound tabs, then closes', async () => {
    const s = setup({
      tabs: 5,
      answer: proposal([
        { name: 'A', color: 'red', tabs: [1, 2, 3] },
        { name: 'B', color: 'green', tabs: [4, 5] },
      ]),
    })
    s.organizer.organize(UI)
    const id = idOf(await until(s, 'proposal'))
    expect(
      s.organizer.apply(UI, id, [
        { index: 0, name: ' Renamed‮ ', tabs: [1, 3] },
        // Group B unchecked: left out.
      ]),
    ).toBe('applied')
    expect(s.windows.get(UI)?.made).toEqual([{ ids: [1, 3], name: 'Renamed', color: 'red' }])
    expect(s.last()).toEqual({ status: 'idle' })
    // A proposal applies once.
    expect(s.organizer.apply(UI, id, [{ index: 1, name: 'B', tabs: [4] }])).toBe('stale')
    expect(s.windows.get(UI)?.made).toHaveLength(1)
  })

  it('skips tabs closed, moved, pinned, grouped or given another page process meanwhile', async () => {
    const s = setup({ tabs: 6, answer: proposal([{ name: 'All', tabs: [1, 2, 3, 4, 5, 6] }]) })
    s.organizer.organize(UI)
    const id = idOf(await until(s, 'proposal'))
    const win = s.windows.get(UI)
    if (win === undefined) throw new Error('no window')
    const at = (tabId: number) => win.list.findIndex((tab) => tab.tabId === tabId)
    const change = (tabId: number, patch: Partial<OrganizerTab>) => {
      const tab = win.list[at(tabId)]
      if (tab !== undefined) win.list[at(tabId)] = { ...tab, ...patch }
    }
    // 1 closed (or moved to another window: gone from this one).
    win.list.splice(at(1), 1)
    change(2, { pinned: true })
    change(3, { grouped: true })
    // Another webContents in the same tab: not the tab the user saw.
    change(4, { contentsId: 999 })
    // Discarded meanwhile (no webContents now): the same tab, kept.
    change(5, { contentsId: null })
    expect(s.organizer.apply(UI, id, [{ index: 0, name: 'All', tabs: [1, 2, 3, 4, 5, 6] }])).toBe(
      'applied',
    )
    expect(win.made).toEqual([{ ids: [5, 6], name: 'All', color: 'grey' }])
    expect(s.last()).toMatchObject({ status: 'applied', groups: 1, tabs: 2, skipped: 4 })
  })

  it('accepts only edits that narrow the proposal main issued', async () => {
    const s = setup({
      tabs: 4,
      answer: proposal([
        { name: 'A', tabs: [1, 2] },
        { name: 'B', tabs: [3] },
      ]),
    })
    s.organizer.organize(UI)
    const id = idOf(await until(s, 'proposal'))
    const bad = [
      // Tab 4 was offered, but the proposal did not put it in a group.
      [{ index: 0, name: 'A', tabs: [1, 4] }],
      // Tab 3 is group B's.
      [{ index: 0, name: 'A', tabs: [3] }],
      [{ index: 5, name: 'X', tabs: [1] }],
      [
        { index: 0, name: 'A', tabs: [1] },
        { index: 0, name: 'A', tabs: [2] },
      ],
      [{ index: 0, name: 'A', tabs: [1, 1] }],
    ]
    for (const edits of bad) {
      expect(() => s.organizer.apply(UI, id, edits)).toThrow(OrganizerRejection)
    }
    expect(s.windows.get(UI)?.made).toEqual([])
    // Another window's proposal id, or a made-up one, is stale here.
    expect(s.organizer.apply(OTHER_UI, id, [{ index: 0, name: 'A', tabs: [1] }])).toBe('stale')
    expect(s.organizer.apply(UI, id + 1000, [{ index: 0, name: 'A', tabs: [1] }])).toBe('stale')
    expect(s.windows.get(OTHER_UI)?.made).toEqual([])
    expect(s.windows.get(UI)?.made).toEqual([])
    // The proposal is still there to apply properly.
    expect(s.organizer.apply(UI, id, [{ index: 1, name: 'B', tabs: [3] }])).toBe('applied')
    expect(s.windows.get(UI)?.made).toEqual([{ ids: [3], name: 'B', color: 'blue' }])
  })

  it('shows an error and applies nothing when the model answers no valid proposal', async () => {
    for (const [answer, failure] of [
      ['Sorry, I cannot help with that.', 'invalid-output'],
      [proposal([{ name: 'X', tabs: [77] }]), 'no-groups'],
    ] as const) {
      const s = setup({ answer })
      s.organizer.organize(UI)
      expect(await until(s, 'error')).toMatchObject({ failure, detail: '' })
      expect(s.windows.get(UI)?.made).toEqual([])
      s.organizer.dispose()
    }
  })

  it('stops a model that sends too much', async () => {
    const s = setup({
      respond: () => [{ text: 'x'.repeat(TAB_ORGANIZER_LIMITS.maxAnswerLength) }, { text: 'more' }],
    })
    s.organizer.organize(UI)
    expect(await until(s, 'error')).toMatchObject({ failure: 'too-long' })
    expect(s.provider.active()).toBe(0)
  })

  it('reports provider errors with their cleaned message', async () => {
    const s = setup({
      respond: () => [{ error: 'unauthorized', message: 'Bad key‮\n for Cloud' }],
    })
    s.organizer.organize(UI)
    expect(await until(s, 'error')).toMatchObject({
      failure: 'unauthorized',
      detail: 'Bad key for Cloud',
    })
  })

  it('times out a model that never answers, and cancel stops a running one', async () => {
    const s = setup({ respond: () => [{ hang: true }], timeouts: { firstEventMs: 30 } })
    s.organizer.organize(UI)
    expect(await until(s, 'error')).toMatchObject({ failure: 'timeout' })
    await vi.waitFor(() => {
      expect(s.provider.active()).toBe(0)
    })

    s.organizer.organize(UI)
    const working = await until(s, 'working')
    expect(s.provider.active()).toBe(1)
    s.organizer.cancel(UI, idOf(working))
    expect(s.last()).toEqual({ status: 'idle' })
    await vi.waitFor(() => {
      expect(s.provider.active()).toBe(0)
    })
  })

  it('says so when there is no model or too few tabs, and sends nothing', () => {
    const none = setup({ noModel: true })
    none.organizer.organize(UI)
    expect(none.last()).toMatchObject({ status: 'no-model', hasProviders: true })
    none.registry.set([], null)
    none.organizer.organize(UI)
    expect(none.last()).toMatchObject({ status: 'no-model', hasProviders: false })
    expect(none.provider.requests).toHaveLength(0)
    none.organizer.dispose()

    const few = setup({ tabs: 1 })
    few.organizer.organize(UI)
    expect(few.last()).toMatchObject({ status: 'too-few', count: 1 })
    expect(few.provider.requests).toHaveLength(0)
  })

  it('skips a tab that navigated elsewhere since the list was sent (L2)', async () => {
    const s = setup({ tabs: 3, answer: proposal([{ name: 'All', tabs: [1, 2, 3] }]) })
    s.organizer.organize(UI)
    const id = idOf(await until(s, 'proposal'))
    const win = s.windows.get(UI)
    const at = win?.list.findIndex((tab) => tab.tabId === 2) ?? -1
    const moved = win?.list[at]
    if (win === undefined || moved === undefined) throw new Error('no tab')
    // Same tab and webContents, another page; a new query alone is the same address.
    win.list[at] = { ...moved, url: 'https://elsewhere.example/other' }
    const third = win.list[2]
    if (third !== undefined) win.list[2] = { ...third, url: `${third.url}&page=2#top` }
    expect(s.organizer.apply(UI, id, [{ index: 0, name: 'All', tabs: [1, 2, 3] }])).toBe('applied')
    expect(win.made).toEqual([{ ids: [1, 3], name: 'All', color: 'grey' }])
    expect(s.last()).toMatchObject({ status: 'applied', tabs: 2, skipped: 1 })
  })

  it('stops at a first chunk past the cap, before keeping it (L3)', async () => {
    const s = setup({
      respond: () => [{ text: 'x'.repeat(TAB_ORGANIZER_LIMITS.maxAnswerLength + 1) }],
    })
    s.organizer.organize(UI)
    expect(await until(s, 'error')).toMatchObject({ failure: 'too-long' })
  })

  it('limits suggestions running at once', async () => {
    const s = setup({ respond: () => [{ hang: true }], maxRuns: 1 })
    s.organizer.organize(UI)
    await until(s, 'working')
    s.organizer.organize(OTHER_UI)
    expect(s.last(OTHER_UI)).toMatchObject({ status: 'error', failure: 'busy' })
    expect(s.provider.requests).toHaveLength(1)
  })
})

describe('tab organizer consent (D-152)', () => {
  it('asks before a remote model, sends only on start, and stores "Don’t ask again"', async () => {
    const s = setup({ location: 'remote' })
    s.organizer.organize(UI)
    const confirm = s.last()
    expect(confirm).toMatchObject({
      status: 'confirm',
      tabCount: 3,
      leftOut: 0,
      canRemember: true,
      model: { location: 'remote', providerName: 'Cloud AI' },
    })
    expect(s.provider.requests).toHaveLength(0)
    expect(s.organizer.start(UI, idOf(confirm) + 1000, false)).toBe('stale')
    expect(s.organizer.start(OTHER_UI, idOf(confirm), false)).toBe('stale')
    expect(s.provider.requests).toHaveLength(0)

    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('started')
    await until(s, 'proposal')
    expect(s.provider.requests).toHaveLength(1)
    expect(s.consent.allow).toHaveBeenCalledWith('prov', 'https://api.cloud.example')
    // Answered: the same confirmation cannot send again.
    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('stale')

    // Stored: the next suggestion goes without asking.
    s.organizer.organize(UI)
    await until(s, 'proposal')
    expect(s.provider.requests).toHaveLength(2)
  })

  it('asks again once the provider is re-pointed, and never sends to a changed destination', () => {
    const s = setup({ location: 'remote' })
    s.consent.stored.set('prov', 'https://api.cloud.example')
    s.origin.value = 'https://elsewhere.example'
    s.organizer.organize(UI)
    const confirm = s.last()
    expect(confirm).toMatchObject({ status: 'confirm' })
    // It moves again before the user answers: nothing goes, a new card names it.
    s.origin.value = 'https://third.example'
    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('changed')
    const again = s.last()
    expect(again).toMatchObject({ status: 'confirm' })
    expect(idOf(again)).not.toBe(idOf(confirm))
    expect(s.provider.requests).toHaveLength(0)
    expect(s.consent.allow).not.toHaveBeenCalled()
  })

  it('in a private window: always asks, never offers or stores "Don’t ask again"', async () => {
    const s = setup({ location: 'remote', isPrivate: true })
    s.consent.stored.set('prov', 'https://api.cloud.example')
    s.organizer.organize(UI)
    const confirm = s.last()
    expect(confirm).toMatchObject({ status: 'confirm', canRemember: false })
    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('started')
    await until(s, 'proposal')
    expect(s.consent.allow).not.toHaveBeenCalled()
  })

  it('says "busy" when a confirmed send cannot start (N1)', async () => {
    const s = setup({ location: 'remote', respond: () => [{ hang: true }], maxRuns: 1 })
    s.organizer.organize(UI)
    const confirm = s.last()
    s.consent.stored.set('prov', 'https://api.cloud.example')
    s.organizer.organize(OTHER_UI)
    await until(s, 'working', OTHER_UI)
    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('busy')
    expect(s.last()).toMatchObject({ status: 'error', failure: 'busy' })
    expect(s.provider.requests).toHaveLength(1)
    expect(s.consent.allow).not.toHaveBeenCalled()
  })

  it('a card for a remote model, answered after the default became local, sends only to the local one (N3)', async () => {
    const s = setup({ location: 'remote' })
    s.organizer.organize(UI)
    const confirm = s.last()
    expect(confirm).toMatchObject({ status: 'confirm', model: { location: 'remote' } })
    const local = createFakeProvider({
      id: 'desk',
      displayName: 'Desk',
      location: 'local',
      models: [{ id: 'small', displayName: 'Small' }],
      respond: () => [{ text: proposal([{ name: 'Sites', tabs: [1, 2] }]) }],
    })
    s.registry.set([s.provider, local], { providerId: 'desk', modelId: 'small' })
    // The card named the remote model: its answer is not used; a local model needs none.
    expect(s.organizer.start(UI, idOf(confirm), true)).toBe('changed')
    expect(await until(s, 'proposal')).toMatchObject({ model: { location: 'local' } })
    expect(s.provider.requests).toHaveLength(0)
    expect(local.requests).toHaveLength(1)
    expect(s.consent.allow).not.toHaveBeenCalled()
  })

  it('sends nothing after the user declines', () => {
    const s = setup({ location: 'remote' })
    s.organizer.organize(UI)
    const confirm = s.last()
    s.organizer.cancel(UI, idOf(confirm))
    expect(s.last()).toEqual({ status: 'idle' })
    expect(s.organizer.start(UI, idOf(confirm), false)).toBe('stale')
    expect(s.provider.requests).toHaveLength(0)
    expect(s.consent.allow).not.toHaveBeenCalled()
  })
})
