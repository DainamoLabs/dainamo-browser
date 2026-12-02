import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { MAX_AUTH_PASSWORD_LENGTH, MAX_AUTH_USERNAME_LENGTH } from '@shared/http-auth'
import type { TabManager } from '../../tabs/tab-manager'
import { registerAuthHandlers } from './auth'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
let resolveAuthRequest: Mock<TabManager['resolveAuthRequest']>

beforeEach(() => {
  router = createTestRouter()
  resolveAuthRequest = vi.fn<TabManager['resolveAuthRequest']>()
  registerAuthHandlers(router.router, (id) =>
    id === SENDERS.chrome
      ? { resolveAuthRequest, authRequestOf: () => null, contentsIdOf: () => 9 }
      : undefined,
  )
})

const credentials = { username: 'alice', password: 'hunter2' }

describe('auth IPC handlers', () => {
  it('hands the answer to the window tab manager', async () => {
    await expect(
      router.call('auth:resolve-request', SENDERS.chrome, { tabId: 2, requestId: 5, credentials }),
    ).resolves.toEqual({ ok: true, value: undefined })
    await router.call('auth:resolve-request', SENDERS.chrome, {
      tabId: 2,
      requestId: 6,
      credentials: null,
    })
    expect(resolveAuthRequest).toHaveBeenNthCalledWith(1, 2, 5, credentials)
    expect(resolveAuthRequest).toHaveBeenNthCalledWith(2, 2, 6, null)
  })

  it('accepts empty and maximum-length credentials', async () => {
    for (const answer of [
      { username: '', password: '' },
      {
        username: 'u'.repeat(MAX_AUTH_USERNAME_LENGTH),
        password: 'p'.repeat(MAX_AUTH_PASSWORD_LENGTH),
      },
    ]) {
      await expect(
        router.call('auth:resolve-request', SENDERS.chrome, {
          tabId: 2,
          requestId: 1,
          credentials: answer,
        }),
      ).resolves.toMatchObject({ ok: true })
    }
  })

  it.each([
    { tabId: 2, requestId: 1 },
    { tabId: 2, requestId: 0, credentials: null },
    { tabId: 0, requestId: 1, credentials: null },
    { tabId: 2, requestId: 1, credentials: { username: 'a' } },
    { tabId: 2, requestId: 1, credentials: { username: 'a', password: 7 } },
    { tabId: 2, requestId: 1, credentials: { ...credentials, realm: 'x' } },
    { tabId: 2, requestId: 1, credentials, extra: true },
    {
      tabId: 2,
      requestId: 1,
      credentials: { username: 'u'.repeat(MAX_AUTH_USERNAME_LENGTH + 1), password: '' },
    },
    {
      tabId: 2,
      requestId: 1,
      credentials: { username: '', password: 'p'.repeat(MAX_AUTH_PASSWORD_LENGTH + 1) },
    },
    undefined,
  ])('rejects malformed payload %#', async (payload) => {
    await expect(
      router.call('auth:resolve-request', SENDERS.chrome, payload),
    ).resolves.toMatchObject(invalid)
    expect(resolveAuthRequest).not.toHaveBeenCalled()
  })

  it('is for the browser UI only', async () => {
    for (const sender of [
      SENDERS.newtab,
      SENDERS.settings,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.downloads,
      SENDERS.unknown,
    ]) {
      await expect(
        router.call('auth:resolve-request', sender, { tabId: 2, requestId: 1, credentials }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(resolveAuthRequest).not.toHaveBeenCalled()
  })

  it('tells the password manager of typed credentials for the prompt shown (D17)', async () => {
    const answered = vi.fn()
    const request = {
      id: 5,
      kind: 'server' as const,
      origin: 'https://a.example',
      realm: 'r',
      retry: false,
      insecure: false,
      takeFocus: false,
    }
    const local = createTestRouter()
    registerAuthHandlers(
      local.router,
      () => ({ resolveAuthRequest, authRequestOf: () => request, contentsIdOf: () => 9 }),
      answered,
    )
    await local.call('auth:resolve-request', SENDERS.chrome, {
      tabId: 2,
      requestId: 5,
      credentials,
    })
    expect(answered).toHaveBeenCalledWith(9, 2, request, credentials)
    // A stale prompt id, or a cancel, is not an answer to offer.
    await local.call('auth:resolve-request', SENDERS.chrome, {
      tabId: 2,
      requestId: 4,
      credentials,
    })
    await local.call('auth:resolve-request', SENDERS.chrome, {
      tabId: 2,
      requestId: 5,
      credentials: null,
    })
    expect(answered).toHaveBeenCalledTimes(1)
  })
})
