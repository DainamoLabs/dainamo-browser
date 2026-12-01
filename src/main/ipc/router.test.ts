import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Surface } from '@shared/ipc/surface'
import { createIpcRouter, type IpcMainLike, type IpcRouter } from './router'
import type { IpcSenderInfo } from './surface-resolver'

type Listener = (event: IpcSenderInfo, ...args: unknown[]) => unknown

const appInfo = {
  name: 'Dainamo Browser',
  version: '0.1.0',
  platform: 'darwin' as const,
  versions: { electron: '45', chrome: '156', node: '24' },
}

const CHROME_ID = 1
const SETTINGS_ID = 2
const NEWTAB_ID = 3
const surfaces = new Map<number, Surface>([
  [CHROME_ID, { kind: 'chrome' }],
  [SETTINGS_ID, { kind: 'internal', host: 'settings' }],
  [NEWTAB_ID, { kind: 'internal', host: 'newtab' }],
])

const eventFrom = (id: number): IpcSenderInfo => {
  const mainFrame = { url: 'irrelevant', parent: null }
  return { sender: { id, mainFrame }, senderFrame: mainFrame }
}

let listeners: Map<string, Listener>
let ipcMain: IpcMainLike
type LogFn = (message: string, context?: unknown) => void
let log: { warn: Mock<LogFn>; error: Mock<LogFn> }
let router: IpcRouter

beforeEach(() => {
  listeners = new Map()
  ipcMain = {
    handle: (channel, listener) => listeners.set(channel, listener),
    removeHandler: (channel) => listeners.delete(channel),
  }
  log = { warn: vi.fn<LogFn>(), error: vi.fn<LogFn>() }
  router = createIpcRouter({
    ipcMain,
    resolveSurface: (event) => surfaces.get(event.sender.id) ?? null,
    log,
  })
})

const call = (channel: string, senderId: number, ...args: unknown[]) => {
  const listener = listeners.get(channel)
  if (listener === undefined) throw new Error(`no listener for ${channel}`)
  return listener(eventFrom(senderId), ...args)
}

describe('IPC router', () => {
  it('runs the handler for an allowed surface and wraps the result', async () => {
    const handler = vi.fn(() => appInfo)
    router.handle('app:get-info', handler)

    await expect(call('app:get-info', CHROME_ID)).resolves.toEqual({ ok: true, value: appInfo })
    await expect(call('app:get-info', SETTINGS_ID)).resolves.toEqual({ ok: true, value: appInfo })
    expect(handler).toHaveBeenCalledWith(undefined, {
      surface: { kind: 'chrome' },
      senderId: CHROME_ID,
    })
  })

  it('rejects surfaces the channel does not allow, without running the handler', async () => {
    const handler = vi.fn(() => appInfo)
    router.handle('app:get-info', handler)

    await expect(call('app:get-info', NEWTAB_ID)).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    })
    await expect(call('app:get-info', 99)).resolves.toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    })
    expect(handler).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(2)
  })

  it('rejects requests that fail schema validation or carry extra arguments', async () => {
    const handler = vi.fn(() => appInfo)
    router.handle('app:get-info', handler)

    await expect(call('app:get-info', CHROME_ID, { unexpected: true })).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
    await expect(call('app:get-info', CHROME_ID, undefined, 'extra')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('reports handler failures as internal errors without leaking details', async () => {
    router.handle('app:get-info', () => {
      throw new Error('secret path /Users/someone/profile')
    })

    const result = await call('app:get-info', CHROME_ID)
    expect(result).toEqual({
      ok: false,
      error: { code: 'internal', message: 'app:get-info failed' },
    })
    expect(log.error).toHaveBeenCalledOnce()
  })

  it('refuses duplicate handlers and removes handlers on dispose', () => {
    router.handle('app:get-info', () => appInfo)
    expect(() => {
      router.handle('app:get-info', () => appInfo)
    }).toThrow(/already has a handler/)

    router.dispose()
    expect(listeners.size).toBe(0)
  })

  describe('emit', () => {
    const state = { isMaximized: false, isFullScreen: false, isFocused: true, isPrivate: false }
    const target = (destroyed = false) => ({
      id: 7,
      isDestroyed: () => destroyed,
      send: vi.fn(),
    })

    it('sends events to allowed surfaces', () => {
      const t = target()
      router.emit(t, { kind: 'chrome' }, 'window:state-changed', state)
      expect(t.send).toHaveBeenCalledWith('window:state-changed', state)
    })

    it('refuses to send events to surfaces that may not receive them', () => {
      const t = target()
      expect(() => {
        router.emit(t, { kind: 'internal', host: 'newtab' }, 'window:state-changed', state)
      }).toThrow(/may not be sent/)
      expect(t.send).not.toHaveBeenCalled()
    })

    it('skips destroyed targets', () => {
      const t = target(true)
      router.emit(t, { kind: 'chrome' }, 'window:state-changed', state)
      expect(t.send).not.toHaveBeenCalled()
    })
  })
})
