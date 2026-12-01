import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, type SettingKey, type Settings } from '@shared/settings/schema'
import { registerSidebarHandlers } from './sidebar'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let ipc: TestRouter
let settings: Settings
const set = vi.fn((key: SettingKey, value: unknown) => {
  settings = { ...settings, [key]: value }
  return Promise.resolve()
})

beforeEach(() => {
  vi.clearAllMocks()
  settings = defaultSettings()
  ipc = createTestRouter()
  registerSidebarHandlers(ipc.router, { current: () => settings, set })
})

const ALL_SENDERS = Object.values(SENDERS)

describe('sidebar IPC handlers', () => {
  it('reads and changes the sidebar from the browser UI', async () => {
    await expect(ipc.call('sidebar:get-state', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: { open: false, width: 360 },
    })
    await ipc.call('sidebar:set-open', SENDERS.chrome, { open: true })
    await ipc.call('sidebar:set-width', SENDERS.chrome, { width: 420 })
    await expect(ipc.call('sidebar:get-state', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: { open: true, width: 420 },
    })
  })

  it('lets the new-tab page open it, and nothing else', async () => {
    await expect(ipc.call('newtab:open-ai-sidebar', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: undefined,
    })
    expect(set).toHaveBeenCalledWith('aiSidebar.open', true)
    await expect(
      ipc.call('newtab:open-ai-sidebar', SENDERS.newtab, 'what is up'),
    ).resolves.toMatchObject(invalid)
  })

  it.each([
    ['sidebar:set-open', { open: 'yes' }],
    ['sidebar:set-width', { width: 100 }],
    ['sidebar:set-width', { width: 9000 }],
    ['sidebar:set-width', { width: 300.5 }],
    ['sidebar:set-width', {}],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    expect(set).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of ALL_SENDERS.filter((id) => id !== SENDERS.chrome)) {
      await expect(ipc.call('sidebar:get-state', sender)).resolves.toMatchObject(forbidden)
      await expect(ipc.call('sidebar:set-open', sender, { open: true })).resolves.toMatchObject(
        forbidden,
      )
      await expect(ipc.call('sidebar:set-width', sender, { width: 400 })).resolves.toMatchObject(
        forbidden,
      )
    }
    for (const sender of ALL_SENDERS.filter((id) => id !== SENDERS.newtab)) {
      await expect(ipc.call('newtab:open-ai-sidebar', sender)).resolves.toMatchObject(forbidden)
    }
    expect(set).not.toHaveBeenCalled()
  })
})
