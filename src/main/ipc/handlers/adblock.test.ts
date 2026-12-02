import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdblockListsState, AdblockTabState } from '@shared/ipc/contract'
import { registerAdblockHandlers } from './adblock'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
const STATE: AdblockTabState = { tabId: 3, status: 'on', blocked: 4, site: 'site.example' }
const LISTS: AdblockListsState = {
  source: 'bundled',
  lists: [{ id: 'easylist', version: '1' }],
  listsFetchedAt: 5,
  lastCheckAt: null,
  lastOutcome: null,
  checking: false,
}
const deps = {
  tabState: vi.fn((_ui: number, tabId: number) => (tabId === 3 ? STATE : undefined)),
  setTabAllowed: vi.fn((_ui: number, tabId: number, allowed: boolean) =>
    Promise.resolve(
      tabId === 3
        ? { ...STATE, status: allowed ? ('allowed' as const) : ('on' as const) }
        : undefined,
    ),
  ),
  exceptions: {
    list: vi.fn(() => [{ site: 'news.example', addedAt: 9 }]),
    setAllowed: vi.fn(() => Promise.resolve()),
  },
  lists: vi.fn(() => LISTS),
}

beforeEach(() => {
  vi.clearAllMocks()
  router = createTestRouter()
  registerAdblockHandlers(router.router, deps)
})

describe('ad blocking IPC (D15)', () => {
  it('gives the browser UI its tab shields, and changes a tab site', async () => {
    await expect(
      router.call('adblock:get-tab-state', SENDERS.chrome, { tabId: 3 }),
    ).resolves.toEqual({ ok: true, value: STATE })
    expect(deps.tabState).toHaveBeenCalledWith(SENDERS.chrome, 3)
    await expect(
      router.call('adblock:set-site-allowed', SENDERS.chrome, { tabId: 3, allowed: true }),
    ).resolves.toEqual({ ok: true, value: { ...STATE, status: 'allowed' } })
    expect(deps.setTabAllowed).toHaveBeenCalledWith(SENDERS.chrome, 3, true)
  })

  it('rejects tabs that are not in the window or not web pages', async () => {
    await expect(
      router.call('adblock:get-tab-state', SENDERS.chrome, { tabId: 4 }),
    ).resolves.toMatchObject(invalid)
    await expect(
      router.call('adblock:set-site-allowed', SENDERS.chrome, { tabId: 4, allowed: true }),
    ).resolves.toMatchObject(invalid)
  })

  it('gives Settings the exceptions and lists, and removes an exception', async () => {
    await expect(router.call('adblock:list-exceptions', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: [{ site: 'news.example', addedAt: 9 }],
    })
    await expect(router.call('adblock:get-lists', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: LISTS,
    })
    await expect(
      router.call('adblock:remove-exception', SENDERS.settings, { site: 'news.example' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(deps.exceptions.setAllowed).toHaveBeenCalledWith('news.example', false)
  })

  it.each([
    ['adblock:get-tab-state', {}],
    ['adblock:get-tab-state', { tabId: -1 }],
    ['adblock:get-tab-state', { tabId: 'x' }],
    ['adblock:set-site-allowed', { tabId: 3 }],
    ['adblock:set-site-allowed', { tabId: 3, allowed: 'yes' }],
    ['adblock:set-site-allowed', { tabId: 3, allowed: true, site: 'evil.example' }],
  ])('rejects %s %j', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    expect(deps.setTabAllowed).not.toHaveBeenCalled()
  })

  it.each([
    [{}],
    [{ site: '' }],
    [{ site: 'x'.repeat(256) }],
    [{ site: 'https://news.example' }],
    [{ site: 'News.example' }],
    [{ site: 'news.example', extra: 1 }],
  ])('rejects removing %j', async (payload) => {
    await expect(
      router.call('adblock:remove-exception', SENDERS.settings, payload),
    ).resolves.toMatchObject(invalid)
    expect(deps.exceptions.setAllowed).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of [SENDERS.settings, SENDERS.newtab, SENDERS.history, SENDERS.unknown]) {
      await expect(
        router.call('adblock:get-tab-state', sender, { tabId: 3 }),
      ).resolves.toMatchObject(forbidden)
      await expect(
        router.call('adblock:set-site-allowed', sender, { tabId: 3, allowed: true }),
      ).resolves.toMatchObject(forbidden)
    }
    for (const sender of [SENDERS.chrome, SENDERS.newtab, SENDERS.downloads, SENDERS.unknown]) {
      await expect(router.call('adblock:list-exceptions', sender)).resolves.toMatchObject(forbidden)
      await expect(router.call('adblock:get-lists', sender)).resolves.toMatchObject(forbidden)
      await expect(
        router.call('adblock:remove-exception', sender, { site: 'news.example' }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(deps.setTabAllowed).not.toHaveBeenCalled()
    expect(deps.exceptions.setAllowed).not.toHaveBeenCalled()
  })
})
