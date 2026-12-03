import { vi } from 'vitest'
import type { Surface } from '@shared/ipc/surface'
import { createIpcRouter, type IpcMainLike, type IpcRouter } from '../router'
import type { IpcSenderInfo } from '../surface-resolver'

/** Test-only: a router over a fake ipcMain, with senders identified by webContents id. */
type Listener = (event: IpcSenderInfo, ...args: unknown[]) => unknown

export const SENDERS = {
  chrome: 1,
  history: 2,
  bookmarks: 3,
  settings: 4,
  newtab: 5,
  downloads: 6,
  suggestions: 7,
  passwords: 10,
  unknown: 99,
} as const

/** A second dainamo://settings page (another tab); not in SENDERS, which has one per surface. */
export const OTHER_SETTINGS = 8
/** A second window's browser UI; not in SENDERS either. */
export const OTHER_CHROME = 9
/** A second dainamo://newtab page (another tab or window); not in SENDERS either. */
export const OTHER_NEWTAB = 11

const SURFACES = new Map<number, Surface>([
  [SENDERS.chrome, { kind: 'chrome' }],
  [SENDERS.history, { kind: 'internal', host: 'history' }],
  [SENDERS.bookmarks, { kind: 'internal', host: 'bookmarks' }],
  [SENDERS.settings, { kind: 'internal', host: 'settings' }],
  [SENDERS.newtab, { kind: 'internal', host: 'newtab' }],
  [SENDERS.downloads, { kind: 'internal', host: 'downloads' }],
  [SENDERS.suggestions, { kind: 'suggestions' }],
  [SENDERS.passwords, { kind: 'internal', host: 'passwords' }],
  [OTHER_SETTINGS, { kind: 'internal', host: 'settings' }],
  [OTHER_CHROME, { kind: 'chrome' }],
  [OTHER_NEWTAB, { kind: 'internal', host: 'newtab' }],
])

export interface TestRouter {
  readonly router: IpcRouter
  call(channel: string, senderId: number, ...args: unknown[]): Promise<unknown>
}

export function createTestRouter(): TestRouter {
  const listeners = new Map<string, Listener>()
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => listeners.set(channel, listener),
    removeHandler: (channel) => listeners.delete(channel),
  }
  const router = createIpcRouter({
    ipcMain,
    resolveSurface: (event) => SURFACES.get(event.sender.id) ?? null,
    log: { warn: vi.fn(), error: vi.fn() },
  })
  return {
    router,
    call(channel, senderId, ...args) {
      const listener = listeners.get(channel)
      if (listener === undefined) throw new Error(`no listener for ${channel}`)
      const mainFrame = { url: 'irrelevant', parent: null }
      return Promise.resolve(
        listener({ sender: { id: senderId, mainFrame }, senderFrame: mainFrame }, ...args),
      )
    },
  }
}

export const forbidden = { ok: false, error: { code: 'forbidden' } }
export const invalid = { ok: false, error: { code: 'invalid-request' } }
