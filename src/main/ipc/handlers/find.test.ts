import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FIND_QUERY_LENGTH } from '@shared/find'
import type { TabManager } from '../../tabs/tab-manager'
import { registerFindHandlers } from './find'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
let manager: {
  setFindQuery: ReturnType<typeof vi.fn>
  stepFind: ReturnType<typeof vi.fn>
  closeFind: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  router = createTestRouter()
  manager = { setFindQuery: vi.fn(), stepFind: vi.fn(), closeFind: vi.fn() }
  // The handlers only use the methods faked above.
  const asManager = manager as unknown as TabManager
  registerFindHandlers(router.router, (id) => (id === SENDERS.chrome ? asManager : undefined))
})

describe('find IPC handlers', () => {
  it('forwards the find bar intents to the window tab manager', async () => {
    await expect(
      router.call('find:set-query', SENDERS.chrome, { tabId: 2, query: 'apple' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    await router.call('find:set-query', SENDERS.chrome, { tabId: 2, query: '' })
    await router.call('find:step', SENDERS.chrome, { tabId: 2, direction: 'previous' })
    await router.call('find:close', SENDERS.chrome, { tabId: 2 })
    expect(manager.setFindQuery).toHaveBeenCalledWith(2, 'apple')
    expect(manager.setFindQuery).toHaveBeenLastCalledWith(2, '')
    expect(manager.stepFind).toHaveBeenCalledWith(2, 'previous')
    expect(manager.closeFind).toHaveBeenCalledWith(2)
  })

  it.each([
    ['find:set-query', { tabId: 2, query: 'x'.repeat(MAX_FIND_QUERY_LENGTH + 1) }],
    ['find:set-query', { tabId: 2 }],
    ['find:set-query', { tabId: 2, query: 7 }],
    ['find:set-query', { tabId: 0, query: 'a' }],
    ['find:set-query', { tabId: 2, query: 'a', extra: true }],
    ['find:step', { tabId: 2, direction: 'sideways' }],
    ['find:step', { tabId: 2 }],
    ['find:close', { tabId: '2' }],
    ['find:close', undefined],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
  })

  it('accepts a query of the maximum length', async () => {
    const query = 'x'.repeat(MAX_FIND_QUERY_LENGTH)
    await expect(
      router.call('find:set-query', SENDERS.chrome, { tabId: 2, query }),
    ).resolves.toMatchObject({ ok: true })
  })

  it('is for the browser UI only', async () => {
    for (const sender of [SENDERS.newtab, SENDERS.settings, SENDERS.history, SENDERS.unknown]) {
      await expect(
        router.call('find:set-query', sender, { tabId: 2, query: 'a' }),
      ).resolves.toMatchObject(forbidden)
      await expect(
        router.call('find:step', sender, { tabId: 2, direction: 'next' }),
      ).resolves.toMatchObject(forbidden)
      await expect(router.call('find:close', sender, { tabId: 2 })).resolves.toMatchObject(
        forbidden,
      )
    }
    expect(manager.setFindQuery).not.toHaveBeenCalled()
    expect(manager.stepFind).not.toHaveBeenCalled()
    expect(manager.closeFind).not.toHaveBeenCalled()
  })
})
