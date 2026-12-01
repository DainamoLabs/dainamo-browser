import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Platform } from '@shared/platform'
import { createDefaultBrowser, type ProtocolClientApp } from '../../app/default-browser'
import { testLogger } from '../../storage/testing'
import { registerDefaultBrowserHandlers } from './default-browser'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let ipc: TestRouter
let registered: Set<string>
let app: ProtocolClientApp & { isPackaged: boolean }

let openSystemSettings: ReturnType<typeof vi.fn<() => Promise<void>>>

const setup = (isPackaged: boolean, platform: Platform = 'darwin') => {
  registered = new Set()
  app = {
    isPackaged,
    isDefaultProtocolClient: (scheme: string) => registered.has(scheme),
    setAsDefaultProtocolClient: vi.fn((scheme: string) => {
      registered.add(scheme)
      return true
    }),
  }
  openSystemSettings = vi.fn(() => Promise.resolve())
  ipc = createTestRouter()
  registerDefaultBrowserHandlers(
    ipc.router,
    createDefaultBrowser({ app, platform, openSystemSettings, log: testLogger() }),
  )
}

beforeEach(() => {
  setup(true)
})

describe('default-browser IPC handlers', () => {
  it('reports the status and registers http and https from settings', async () => {
    await expect(ipc.call('default-browser:get-status', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: { isDefault: false, canSetDefault: true, action: 'register' },
    })
    await expect(ipc.call('default-browser:make-default', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: { isDefault: true, canSetDefault: true, action: 'register' },
    })
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('http')
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('https')
  })

  it('on Windows, reports the status as unknown and opens its settings instead', async () => {
    setup(true, 'win32')
    const isDefault = vi.spyOn(app, 'isDefaultProtocolClient')
    await expect(ipc.call('default-browser:get-status', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: { isDefault: null, canSetDefault: true, action: 'system-settings' },
    })
    await expect(ipc.call('default-browser:make-default', SENDERS.settings)).resolves.toMatchObject(
      { ok: true },
    )
    expect(openSystemSettings).toHaveBeenCalledTimes(1)
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(isDefault).not.toHaveBeenCalled()
  })

  it('on Linux, asks the system once, and again only after registering', async () => {
    setup(true, 'linux')
    const isDefault = vi.spyOn(app, 'isDefaultProtocolClient')
    for (let i = 0; i < 3; i += 1) await ipc.call('default-browser:get-status', SENDERS.settings)
    expect(isDefault).toHaveBeenCalledTimes(1)
    await expect(ipc.call('default-browser:make-default', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: { isDefault: true, canSetDefault: true, action: 'register' },
    })
    await ipc.call('default-browser:get-status', SENDERS.settings)
    expect(isDefault).toHaveBeenCalledTimes(3)
  })

  it('never registers a development run', async () => {
    setup(false)
    await expect(ipc.call('default-browser:get-status', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: { isDefault: false, canSetDefault: false, action: 'register' },
    })
    await expect(ipc.call('default-browser:make-default', SENDERS.settings)).resolves.toMatchObject(
      invalid,
    )
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled()
    setup(false, 'win32')
    await expect(ipc.call('default-browser:make-default', SENDERS.settings)).resolves.toMatchObject(
      invalid,
    )
    expect(openSystemSettings).not.toHaveBeenCalled()
  })

  it('rejects payloads', async () => {
    await expect(
      ipc.call('default-browser:make-default', SENDERS.settings, { scheme: 'mailto' }),
    ).resolves.toMatchObject(invalid)
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of Object.values(SENDERS).filter((id) => id !== SENDERS.settings)) {
      await expect(ipc.call('default-browser:get-status', sender)).resolves.toMatchObject(forbidden)
      await expect(ipc.call('default-browser:make-default', sender)).resolves.toMatchObject(
        forbidden,
      )
    }
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled()
  })
})
