import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HubService } from '../../ai/llmhub/hub-service'
import { registerLlmHubHandlers } from './llm-hub'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const HUB = 'llmhub-0123456789ab'
const CONFIG = '3f2b9a1c-7d4e-4b8a-9c1d-2e3f4a5b6c7d'
const VIEW = {
  id: CONFIG,
  name: 'Qwen',
  state: 'loading',
  reason: null,
  waiting: true,
  location: 'local',
} as const

let router: TestRouter
let hub: {
  [K in keyof HubService]: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  router = createTestRouter()
  hub = {
    status: vi.fn((id: string) =>
      Promise.resolve(id === HUB ? { outcome: 'ok', configs: [VIEW] } : null),
    ),
    statusOfEnabled: vi.fn(() =>
      Promise.resolve([{ providerId: HUB, result: { outcome: 'ok', configs: [VIEW] } }]),
    ),
    control: vi.fn((request: { readonly providerId: string }) =>
      Promise.resolve(request.providerId === HUB ? { outcome: 'done', config: VIEW } : null),
    ),
    cancelWait: vi.fn(() => true),
    waiting: vi.fn(() => 0),
    dispose: vi.fn(),
  }
  registerLlmHubHandlers(router.router, { hub: hub as unknown as HubService })
})

const TOKEN = 'a'.repeat(32)
const control = { id: HUB, configId: CONFIG, action: 'start', confirmation: TOKEN }

describe('LLM Hub IPC (P2-5)', () => {
  it("reads a hub's states for Settings and the enabled hubs' for the browser UI", async () => {
    expect(await router.call('ai:hub-status', SENDERS.settings, { id: HUB })).toEqual({
      ok: true,
      value: { outcome: 'ok', configs: [VIEW] },
    })
    expect(hub.status).toHaveBeenCalledWith(HUB, 'any')
    expect(await router.call('ai:hub-status-all', SENDERS.chrome)).toEqual({
      ok: true,
      value: { hubs: [{ providerId: HUB, result: { outcome: 'ok', configs: [VIEW] } }] },
    })
  })

  it('controls a hub: any from Settings, enabled ones from the browser UI', async () => {
    expect(await router.call('ai:hub-control', SENDERS.settings, control)).toEqual({
      ok: true,
      value: { outcome: 'done', config: VIEW },
    })
    // The sender's webContents id goes with it: a confirmation is good only for its sender.
    expect(hub.control).toHaveBeenLastCalledWith({
      providerId: HUB,
      configId: CONFIG,
      action: 'start',
      confirmation: TOKEN,
      scope: 'any',
      senderId: SENDERS.settings,
    })
    await router.call('ai:hub-control', SENDERS.chrome, { ...control, confirmation: null })
    expect(hub.control).toHaveBeenLastCalledWith({
      providerId: HUB,
      configId: CONFIG,
      action: 'start',
      confirmation: null,
      scope: 'enabled',
      senderId: SENDERS.chrome,
    })
    expect(
      await router.call('ai:hub-cancel-wait', SENDERS.chrome, { id: HUB, configId: CONFIG }),
    ).toEqual({
      ok: true,
      value: undefined,
    })
    expect(hub.cancelWait).toHaveBeenCalledWith(HUB, CONFIG)
  })

  it('rejects an unknown hub', async () => {
    const other = 'llmhub-00000000000f'
    expect(await router.call('ai:hub-status', SENDERS.settings, { id: other })).toMatchObject(
      invalid,
    )
    expect(
      await router.call('ai:hub-control', SENDERS.settings, { ...control, id: other }),
    ).toMatchObject(invalid)
  })

  it.each([
    ['a config id that changes the path', { ...control, configId: '../settings' }],
    ['a config id with a slash', { ...control, configId: 'a/b' }],
    ['an over-long config id', { ...control, configId: 'x'.repeat(129) }],
    ['an unknown action', { ...control, action: 'delete' }],
    ['no confirmation field', { id: HUB, configId: CONFIG, action: 'start' }],
    ['a boolean instead of a confirmation', { ...control, confirmation: true }],
    ['a malformed confirmation', { ...control, confirmation: 'yes' }],
    ['a reserved config id', { ...control, configId: 'export' }],
    ['an extra field', { ...control, command: 'rm -rf /' }],
    ['a malformed provider id', { ...control, id: 'llmhub' }],
  ])('rejects %s', async (_name, payload) => {
    expect(await router.call('ai:hub-control', SENDERS.settings, payload)).toMatchObject(invalid)
    expect(hub.control).not.toHaveBeenCalled()
  })

  it.each([
    [
      'ai:hub-status',
      { id: HUB },
      [SENDERS.chrome, SENDERS.newtab, SENDERS.history, SENDERS.suggestions, SENDERS.unknown],
    ],
    [
      'ai:hub-status-all',
      undefined,
      [SENDERS.settings, SENDERS.newtab, SENDERS.history, SENDERS.suggestions, SENDERS.unknown],
    ],
    [
      'ai:hub-control',
      control,
      [SENDERS.newtab, SENDERS.history, SENDERS.downloads, SENDERS.suggestions, SENDERS.unknown],
    ],
    [
      'ai:hub-cancel-wait',
      { id: HUB, configId: CONFIG },
      [SENDERS.newtab, SENDERS.bookmarks, SENDERS.suggestions, SENDERS.unknown],
    ],
  ])('refuses %s to other surfaces', async (channel, payload, senders) => {
    for (const sender of senders) {
      expect(await router.call(channel, sender, payload)).toMatchObject(forbidden)
    }
    expect(hub.status).not.toHaveBeenCalled()
    expect(hub.statusOfEnabled).not.toHaveBeenCalled()
    expect(hub.control).not.toHaveBeenCalled()
    expect(hub.cancelWait).not.toHaveBeenCalled()
  })
})
