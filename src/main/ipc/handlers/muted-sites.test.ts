import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerMutedSiteHandlers } from './muted-sites'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
const sites = {
  list: vi.fn(() => [{ origin: 'https://a.example', mutedAt: 5 }]),
  setMuted: vi.fn(() => Promise.resolve()),
}

beforeEach(() => {
  vi.clearAllMocks()
  router = createTestRouter()
  registerMutedSiteHandlers(router.router, sites)
})

describe('muted sites IPC (D-067)', () => {
  it('lists and unmutes sites for the settings page', async () => {
    await expect(router.call('muted-sites:list', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: [{ origin: 'https://a.example', mutedAt: 5 }],
    })
    await expect(
      router.call('muted-sites:remove', SENDERS.settings, { origin: 'https://a.example' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(sites.setMuted).toHaveBeenCalledWith('https://a.example', false)
  })

  it.each([
    [{ origin: '' }],
    [{ origin: 'x'.repeat(301) }],
    [{ origin: 'https://a.example/path' }],
    [{ origin: 'dainamo://settings' }],
    [{ origin: 'https://a.example', extra: 1 }],
    [{}],
  ])('rejects %j', async (payload) => {
    await expect(
      router.call('muted-sites:remove', SENDERS.settings, payload),
    ).resolves.toMatchObject(invalid)
    expect(sites.setMuted).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of [SENDERS.chrome, SENDERS.newtab, SENDERS.history, SENDERS.unknown]) {
      await expect(router.call('muted-sites:list', sender)).resolves.toMatchObject(forbidden)
      await expect(
        router.call('muted-sites:remove', sender, { origin: 'https://a.example' }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(sites.setMuted).not.toHaveBeenCalled()
  })
})
