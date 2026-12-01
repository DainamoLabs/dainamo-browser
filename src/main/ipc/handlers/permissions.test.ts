import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SitePermissionEntry } from '@shared/permissions'
import { registerPermissionHandlers } from './permissions'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const entry: SitePermissionEntry = {
  origin: 'https://maps.example',
  permission: 'geolocation',
  decision: 'allow',
  updatedAt: 5,
}

let ipc: TestRouter
const sitePermissions = { list: vi.fn(() => [entry]), revoke: vi.fn(() => Promise.resolve(true)) }
const manager = { resolvePermissionRequest: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerPermissionHandlers(ipc.router, {
    sitePermissions,
    managerOf: (id) => (id === SENDERS.chrome ? manager : undefined),
  })
})

const ALL_SENDERS = Object.values(SENDERS)

describe('permission IPC handlers', () => {
  it('lets the browser UI answer a prompt', async () => {
    await expect(
      ipc.call('permissions:resolve-request', SENDERS.chrome, {
        tabId: 2,
        requestId: 9,
        allow: true,
      }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(manager.resolvePermissionRequest).toHaveBeenCalledWith(2, 9, true)
  })

  it('lets the settings page list and revoke decisions', async () => {
    await expect(ipc.call('permissions:list', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: [entry],
    })
    await expect(
      ipc.call('permissions:revoke', SENDERS.settings, {
        origin: 'https://maps.example',
        permission: 'geolocation',
      }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(sitePermissions.revoke).toHaveBeenCalledWith('https://maps.example', 'geolocation')
  })

  it.each([
    ['permissions:resolve-request', SENDERS.chrome, { tabId: 2, requestId: 9 }],
    ['permissions:resolve-request', SENDERS.chrome, { tabId: 2, requestId: 0, allow: true }],
    ['permissions:revoke', SENDERS.settings, { origin: 'https://a.example', permission: 'midi' }],
    ['permissions:revoke', SENDERS.settings, { origin: 'x'.repeat(400), permission: 'camera' }],
    [
      'permissions:revoke',
      SENDERS.settings,
      { origin: 'dainamo://settings', permission: 'camera' },
    ],
    [
      'permissions:revoke',
      SENDERS.settings,
      { origin: 'https://a.example/path', permission: 'camera' },
    ],
    ['permissions:list', SENDERS.settings, { all: true }],
  ])('rejects malformed %s payloads', async (channel, sender, payload) => {
    await expect(ipc.call(channel, sender, payload)).resolves.toMatchObject(invalid)
  })

  it('refuses every other surface', async () => {
    for (const sender of ALL_SENDERS.filter((id) => id !== SENDERS.chrome)) {
      await expect(
        ipc.call('permissions:resolve-request', sender, { tabId: 2, requestId: 9, allow: true }),
      ).resolves.toMatchObject(forbidden)
    }
    for (const sender of ALL_SENDERS.filter((id) => id !== SENDERS.settings)) {
      await expect(ipc.call('permissions:list', sender)).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('permissions:revoke', sender, {
          origin: 'https://a.example',
          permission: 'camera',
        }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(manager.resolvePermissionRequest).not.toHaveBeenCalled()
    expect(sitePermissions.revoke).not.toHaveBeenCalled()
  })
})
