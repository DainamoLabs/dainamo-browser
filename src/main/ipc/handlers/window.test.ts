import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerWindowHandlers } from './window'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

// window:get-state reads Electron's windows; the menu channel only calls its dependency.
vi.mock('electron', () => ({ BrowserWindow: {}, webContents: {} }))

let ipc: TestRouter
const showAppMenu = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerWindowHandlers(ipc.router, { isPrivateWindow: () => false, showAppMenu })
})

describe('window:show-app-menu', () => {
  it('shows the application menu over the sending browser UI’s window', async () => {
    await expect(
      ipc.call('window:show-app-menu', SENDERS.chrome, { anchor: { x: 1200, y: 40 } }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(showAppMenu).toHaveBeenCalledWith(SENDERS.chrome, { x: 1200, y: 40 })
  })

  it.each([
    undefined,
    {},
    { anchor: { x: -1, y: 0 } },
    { anchor: { x: 1.5, y: 0 } },
    { anchor: { x: 0, y: 20_000 } },
    { anchor: { x: 0, y: 0 }, extra: true },
  ])('rejects the malformed payload %j', async (payload) => {
    await expect(ipc.call('window:show-app-menu', SENDERS.chrome, payload)).resolves.toMatchObject(
      invalid,
    )
    expect(showAppMenu).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of Object.values(SENDERS).filter((id) => id !== SENDERS.chrome)) {
      await expect(
        ipc.call('window:show-app-menu', sender, { anchor: { x: 0, y: 0 } }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(showAppMenu).not.toHaveBeenCalled()
  })
})
