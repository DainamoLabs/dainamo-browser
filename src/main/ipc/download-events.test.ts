import { describe, expect, it, vi } from 'vitest'
import type { DownloadEvent } from '@shared/ipc/contract'
import type { ContentsRole } from '../app/contents-registry'
import { testLogger } from '../storage/testing'
import { installDownloadEvents } from './download-events'
import { createIpcRouter } from './router'
import type { BroadcastTarget } from './settings-events'
import { createSurfaceResolver } from './surface-resolver'

interface FakeContents extends BroadcastTarget {
  readonly sent: [string, unknown][]
}

/** Each read of `mainFrame` is a new object, as in Electron. */
const contents = (id: number, url: string, broken = false): FakeContents => {
  const sent: [string, unknown][] = []
  const target = {
    id,
    sent,
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      sent.push([channel, payload])
    },
  } as FakeContents
  Object.defineProperty(target, 'mainFrame', {
    get: () => {
      if (broken) throw new Error('Render frame was disposed')
      return { url, parent: null }
    },
  })
  return target
}

describe('download events', () => {
  it('sends changes to downloads pages and the summary to browser UIs only', () => {
    const failing = contents(6, 'dainamo://downloads/', true)
    const ui = contents(1, 'dainamo://ui/')
    const downloadsPage = contents(2, 'dainamo://downloads/')
    const settingsPage = contents(3, 'dainamo://settings/')
    const webPage = contents(4, 'https://example.com/')
    const stranger = contents(5, 'dainamo://downloads/')
    const roles = new Map<number, ContentsRole>([
      [1, 'browser-ui'],
      [2, 'tab'],
      [3, 'tab'],
      [4, 'tab'],
      [6, 'tab'],
    ])
    let emit: (event: DownloadEvent) => void = () => undefined
    const summary = { active: 1, receivedBytes: 1, totalBytes: 2, indeterminate: false, started: 1 }
    const log = testLogger()
    const dispose = installDownloadEvents({
      downloads: {
        onEvent: (listener) => {
          emit = listener
          return () => undefined
        },
        summary: () => summary,
      },
      router: createIpcRouter({
        ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
        resolveSurface: () => null,
        log: { warn: vi.fn(), error: vi.fn() },
      }),
      allContents: () => [failing, ui, downloadsPage, settingsPage, webPage, stranger],
      resolveSurface: createSurfaceResolver({
        roleOf: (id) => roles.get(id),
        browserUiOrigin: 'dainamo://ui',
      }),
      log,
    })

    emit({ kind: 'removed', id: 4 })
    expect(downloadsPage.sent).toEqual([['downloads:changed', { kind: 'removed', id: 4 }]])
    expect(ui.sent).toEqual([['downloads:summary-changed', summary]])
    expect(settingsPage.sent).toEqual([])
    expect(webPage.sent).toEqual([])
    expect(stranger.sent).toEqual([])
    expect(log.warn).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('leaves out the contents the events are not for (the other window kind)', () => {
    const ui = contents(1, 'dainamo://ui/')
    const privateUi = contents(2, 'dainamo://ui/')
    const privatePage = contents(3, 'dainamo://downloads/')
    let emit: (event: DownloadEvent) => void = () => undefined
    const dispose = installDownloadEvents({
      downloads: {
        onEvent: (listener) => {
          emit = listener
          return () => undefined
        },
        summary: () => ({
          active: 0,
          receivedBytes: 0,
          totalBytes: 0,
          indeterminate: false,
          started: 0,
        }),
      },
      router: createIpcRouter({
        ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
        resolveSurface: () => null,
        log: { warn: vi.fn(), error: vi.fn() },
      }),
      allContents: () => [ui, privateUi, privatePage],
      resolveSurface: createSurfaceResolver({
        roleOf: (id) => (id === 3 ? 'tab' : 'browser-ui'),
        browserUiOrigin: 'dainamo://ui',
      }),
      includes: (id) => id !== 1,
      log: testLogger(),
    })
    emit({ kind: 'removed', id: 1 })
    expect(ui.sent).toEqual([])
    expect(privateUi.sent).toHaveLength(1)
    expect(privatePage.sent).toEqual([['downloads:changed', { kind: 'removed', id: 1 }]])
    dispose()
  })
})
