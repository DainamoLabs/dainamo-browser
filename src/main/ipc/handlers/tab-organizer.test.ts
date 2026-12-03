import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabOrganizerState } from '@shared/ipc/contract'
import type { OrganizerTab } from '../../ai/tab-organizer/organize-request'
import { createTabOrganizer, type TabOrganizer } from '../../ai/tab-organizer/tab-organizer'
import { createFakeProvider, type FakeProvider } from '../../ai/testing/fake-provider'
import { createFakeModelRegistry } from '../../ai/testing/fake-registry'
import { testLogger } from '../../storage/testing'
import { registerTabOrganizerHandlers } from './tab-organizer'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_CHROME,
  SENDERS,
  type TestRouter,
} from './test-router'

const ok = (value: unknown) => ({ ok: true, value })

let router: TestRouter
let organizer: TabOrganizer
let provider: FakeProvider
let focused: Set<number>
let clock: number
let made: Map<number, number[][]>
let states: Map<number, TabOrganizerState>

const windowTabs = (first: number): OrganizerTab[] =>
  [first, first + 1, first + 2].map((tabId) => ({
    tabId,
    contentsId: tabId + 1000,
    title: `Tab ${String(tabId)}`,
    url: `https://t${String(tabId)}.example/`,
    pinned: false,
    grouped: false,
  }))

beforeEach(() => {
  router = createTestRouter()
  provider = createFakeProvider({
    id: 'remote',
    displayName: 'Remote',
    location: 'remote',
    models: [{ id: 'm', displayName: 'M' }],
    respond: () => [{ text: JSON.stringify({ groups: [{ name: 'G', tabs: [1, 2] }] }) }],
  })
  focused = new Set([SENDERS.chrome, OTHER_CHROME])
  clock = 10_000
  made = new Map()
  states = new Map()
  const tabs = new Map([
    [SENDERS.chrome, windowTabs(1)],
    [OTHER_CHROME, windowTabs(11)],
  ])
  organizer = createTabOrganizer({
    registry: createFakeModelRegistry([provider], { providerId: 'remote', modelId: 'm' }),
    window: (uiId) => {
      const list = tabs.get(uiId)
      if (list === undefined) return undefined
      return {
        isPrivate: false,
        tabs: () => list,
        tab: (tabId) => list.find((tab) => tab.tabId === tabId),
        createGroup: (ids) => {
          made.set(uiId, [...(made.get(uiId) ?? []), [...ids]])
          return 1
        },
      }
    },
    originOf: () => 'https://remote.example',
    consent: { has: () => false, allow: () => Promise.resolve(true) },
    emit: (uiId, state) => {
      states.set(uiId, state)
    },
    focus: () => undefined,
    log: testLogger(),
  })
  registerTabOrganizerHandlers(router.router, {
    organizer,
    isWindow: (uiId) => uiId === SENDERS.chrome || uiId === OTHER_CHROME,
    isFocused: (uiId) => focused.has(uiId),
    now: () => clock,
  })
})

const idOf = (uiId: number) => {
  const state = states.get(uiId)
  if (state === undefined || state.status === 'idle') throw new Error('no panel')
  return state.id
}

/** The menu click (main's own) and the remote confirmation's Send. */
const confirmAndPropose = async (uiId: number) => {
  organizer.organize(uiId)
  expect(
    await router.call('tab-organizer:start', uiId, { id: idOf(uiId), remember: false }),
  ).toEqual(ok({ outcome: 'started' }))
  await vi.waitFor(() => {
    expect(states.get(uiId)?.status).toBe('proposal')
  })
  return idOf(uiId)
}

describe('tab organizer IPC', () => {
  it('serves the sender window’s own panel', async () => {
    expect(await router.call('tab-organizer:get-state', SENDERS.chrome)).toEqual(
      ok({ status: 'idle' }),
    )
    organizer.organize(SENDERS.chrome)
    expect(await router.call('tab-organizer:get-state', SENDERS.chrome)).toMatchObject(
      ok({ status: 'confirm', tabCount: 3 }),
    )
    expect(await router.call('tab-organizer:get-state', OTHER_CHROME)).toEqual(
      ok({ status: 'idle' }),
    )
  })

  it('starts and applies on valid calls from the focused window', async () => {
    const id = await confirmAndPropose(SENDERS.chrome)
    expect(provider.requests).toHaveLength(1)
    expect(
      await router.call('tab-organizer:apply', SENDERS.chrome, {
        id,
        groups: [{ index: 0, name: 'Mine', tabs: [2] }],
      }),
    ).toEqual(ok({ outcome: 'applied' }))
    expect(made.get(SENDERS.chrome)).toEqual([[2]])
  })

  it.each([
    ['tab-organizer:start', { id: 1 }],
    ['tab-organizer:start', { id: 0, remember: false }],
    ['tab-organizer:start', { id: 1, remember: 'yes' }],
    ['tab-organizer:start', { id: 1, remember: false, extra: 1 }],
    ['tab-organizer:cancel', { id: -1 }],
    ['tab-organizer:apply', { id: 1, groups: [] }],
    ['tab-organizer:apply', { id: 1, groups: [{ index: 0, name: 'A', tabs: [] }] }],
    ['tab-organizer:apply', { id: 1, groups: [{ index: 0, name: 'A', tabs: [0] }] }],
    ['tab-organizer:apply', { id: 1, groups: [{ index: 0, name: 'A', tabs: [101] }] }],
    ['tab-organizer:apply', { id: 1, groups: [{ index: 12, name: 'A', tabs: [1] }] }],
    ['tab-organizer:apply', { id: 1, groups: [{ index: 0, name: 'x'.repeat(201), tabs: [1] }] }],
    // Tab ids are never accepted: only the proposal's numbers.
    ['tab-organizer:apply', { id: 1, groups: [{ index: 0, name: 'A', tabs: [1], tabIds: [5] }] }],
    [
      'tab-organizer:apply',
      { id: 1, groups: Array.from({ length: 13 }, (_, index) => ({ index, name: '', tabs: [1] })) },
    ],
  ])('rejects an invalid %s payload', async (channel, payload) => {
    expect(await router.call(channel, SENDERS.chrome, payload)).toMatchObject(invalid)
  })

  it('rejects edits outside the proposal, applying nothing', async () => {
    const id = await confirmAndPropose(SENDERS.chrome)
    expect(
      await router.call('tab-organizer:apply', SENDERS.chrome, {
        id,
        groups: [{ index: 0, name: 'G', tabs: [1, 3] }],
      }),
    ).toMatchObject(invalid)
    expect(made.size).toBe(0)
  })

  it('keeps every channel to the browser UI', async () => {
    organizer.organize(SENDERS.chrome)
    const id = idOf(SENDERS.chrome)
    for (const sender of [
      SENDERS.newtab,
      SENDERS.settings,
      SENDERS.history,
      SENDERS.suggestions,
      SENDERS.unknown,
    ]) {
      expect(await router.call('tab-organizer:get-state', sender)).toMatchObject(forbidden)
      expect(
        await router.call('tab-organizer:start', sender, { id, remember: false }),
      ).toMatchObject(forbidden)
      expect(await router.call('tab-organizer:cancel', sender, { id })).toMatchObject(forbidden)
      expect(
        await router.call('tab-organizer:apply', sender, {
          id,
          groups: [{ index: 0, name: 'A', tabs: [1] }],
        }),
      ).toMatchObject(forbidden)
    }
    expect(provider.requests).toHaveLength(0)
    expect(states.get(SENDERS.chrome)).toMatchObject({ status: 'confirm' })
  })

  it('never lets one window start, cancel or apply another window’s panel', async () => {
    const id = await confirmAndPropose(SENDERS.chrome)
    clock += 5000
    organizer.organize(SENDERS.chrome)
    const confirmId = idOf(SENDERS.chrome)
    expect(
      await router.call('tab-organizer:start', OTHER_CHROME, { id: confirmId, remember: false }),
    ).toEqual(ok({ outcome: 'stale' }))
    expect(await router.call('tab-organizer:cancel', OTHER_CHROME, { id: confirmId })).toEqual(
      ok(undefined),
    )
    expect(states.get(SENDERS.chrome)).toMatchObject({ status: 'confirm', id: confirmId })
    expect(
      await router.call('tab-organizer:apply', OTHER_CHROME, {
        id,
        groups: [{ index: 0, name: 'G', tabs: [1] }],
      }),
    ).toEqual(ok({ outcome: 'stale' }))
    expect(made.size).toBe(0)
    expect(provider.requests).toHaveLength(1)
  })

  it('needs the focused window for start and apply, not for cancel', async () => {
    organizer.organize(SENDERS.chrome)
    const id = idOf(SENDERS.chrome)
    focused.clear()
    expect(
      await router.call('tab-organizer:start', SENDERS.chrome, { id, remember: false }),
    ).toMatchObject(forbidden)
    expect(provider.requests).toHaveLength(0)
    expect(await router.call('tab-organizer:cancel', SENDERS.chrome, { id })).toEqual(ok(undefined))
    expect(states.get(SENDERS.chrome)).toEqual({ status: 'idle' })

    focused.add(SENDERS.chrome)
    const proposal = await confirmAndPropose(SENDERS.chrome)
    focused.clear()
    expect(
      await router.call('tab-organizer:apply', SENDERS.chrome, {
        id: proposal,
        groups: [{ index: 0, name: 'G', tabs: [1] }],
      }),
    ).toMatchObject(forbidden)
    expect(made.size).toBe(0)
  })

  it('takes at most one start and one apply per window per second', async () => {
    organizer.organize(SENDERS.chrome)
    const first = idOf(SENDERS.chrome)
    expect(
      await router.call('tab-organizer:start', SENDERS.chrome, {
        id: first + 999,
        remember: false,
      }),
    ).toEqual(ok({ outcome: 'stale' }))
    expect(
      await router.call('tab-organizer:start', SENDERS.chrome, { id: first, remember: false }),
    ).toEqual(ok({ outcome: 'too-soon' }))
    expect(provider.requests).toHaveLength(0)
    // Another window is not held back.
    organizer.organize(OTHER_CHROME)
    expect(
      await router.call('tab-organizer:start', OTHER_CHROME, {
        id: idOf(OTHER_CHROME),
        remember: false,
      }),
    ).toEqual(ok({ outcome: 'started' }))
    clock += 1000
    expect(
      await router.call('tab-organizer:start', SENDERS.chrome, { id: first, remember: false }),
    ).toEqual(ok({ outcome: 'started' }))
    await vi.waitFor(() => {
      expect(states.get(SENDERS.chrome)?.status).toBe('proposal')
    })
    const id = idOf(SENDERS.chrome)
    const edits = { id, groups: [{ index: 0, name: 'G', tabs: [1] }] }
    expect(
      await router.call('tab-organizer:apply', SENDERS.chrome, { ...edits, id: id + 9 }),
    ).toEqual(ok({ outcome: 'stale' }))
    expect(await router.call('tab-organizer:apply', SENDERS.chrome, edits)).toEqual(
      ok({ outcome: 'too-soon' }),
    )
    clock += 1000
    expect(await router.call('tab-organizer:apply', SENDERS.chrome, edits)).toEqual(
      ok({ outcome: 'applied' }),
    )
  })
})
