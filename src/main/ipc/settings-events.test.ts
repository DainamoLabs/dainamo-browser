import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentsRole } from '../app/contents-registry'
import { createSettingsService, type SettingsService } from '../services/settings'
import { createSettingsRepository } from '../storage/settings-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createIpcRouter, type IpcMainLike } from './router'
import { installSettingsEvents, type BroadcastTarget } from './settings-events'
import { createSurfaceResolver } from './surface-resolver'

interface FakeContents extends BroadcastTarget {
  readonly sent: [string, unknown][]
  destroyed: boolean
  /** Make reading the main frame throw (a renderer going away). */
  broken: boolean
}

/**
 * A webContents whose `mainFrame` getter returns a new object on every read, so the
 * broadcast passes the resolver's frame-identity check only if it reads the frame once and
 * uses that same object as the sender's main frame, as an IPC event would.
 */
const contents = (id: number, url: string): FakeContents => {
  const sent: [string, unknown][] = []
  const target = {
    id,
    sent,
    destroyed: false,
    broken: false,
    isDestroyed: () => target.destroyed,
    send: (channel: string, payload: unknown) => {
      sent.push([channel, payload])
    },
  } as FakeContents
  Object.defineProperty(target, 'mainFrame', {
    get: () => {
      if (target.broken) throw new Error('Render frame was disposed')
      return { url, parent: null }
    },
  })
  return target
}

const ui = contents(1, 'dainamo://ui/')
const settingsPage = contents(2, 'dainamo://settings/search')
const newTab = contents(3, 'dainamo://newtab/')
const webPage = contents(4, 'https://example.com/')
/** Not a registered tab, even though it shows the settings page. */
const stranger = contents(5, 'dainamo://settings/')
/** A registered tab whose renderer is going away. */
const failing = contents(6, 'dainamo://settings/')
/** A second settings page, after the failing one in the list. */
const laterSettingsPage = contents(7, 'dainamo://settings/privacy')
const all = [failing, ui, settingsPage, newTab, webPage, stranger, laterSettingsPage]

const roles = new Map<number, ContentsRole>([
  [1, 'browser-ui'],
  [2, 'tab'],
  [3, 'tab'],
  [4, 'tab'],
  [6, 'tab'],
  [7, 'tab'],
])

let settings: SettingsService
let dispose: () => void
let log: ReturnType<typeof testLogger>

beforeEach(async () => {
  for (const target of all) {
    target.sent.length = 0
    target.destroyed = false
    target.broken = false
  }
  settings = await createSettingsService(
    createSettingsRepository(openTestDatabase(), testLogger()),
    testLogger(),
  )
  const ipcMain: IpcMainLike = { handle: vi.fn(), removeHandler: vi.fn() }
  const router = createIpcRouter({
    ipcMain,
    resolveSurface: () => null,
    log: { warn: vi.fn(), error: vi.fn() },
  })
  log = testLogger()
  dispose = installSettingsEvents({
    settings,
    router,
    allContents: () => all,
    // The real IPC sender resolver, as main wires it.
    resolveSurface: createSurfaceResolver({
      roleOf: (id) => roles.get(id),
      browserUiOrigin: 'dainamo://ui',
    }),
    log,
  })
})

describe('settings events', () => {
  it('sends new settings to settings pages only, and the search engine to browser UIs', async () => {
    await settings.set('search.engine', {
      kind: 'custom',
      name: 'Fixture',
      template: 'http://127.0.0.1:1/search?q=%s',
    })
    expect(settingsPage.sent).toEqual([['settings:changed', settings.current()]])
    expect(laterSettingsPage.sent).toEqual([['settings:changed', settings.current()]])
    expect(ui.sent).toEqual([
      [
        'search:engine-changed',
        { id: 'custom', name: 'Fixture', template: 'http://127.0.0.1:1/search?q=%s' },
      ],
    ])
    expect(newTab.sent).toEqual([])
    expect(webPage.sent).toEqual([])
    expect(stranger.sent).toEqual([])
  })

  it('sends the AI sidebar state to browser UIs only', async () => {
    await settings.set('aiSidebar.open', true)
    await settings.set('aiSidebar.width', 400)
    expect(ui.sent).toEqual([
      ['sidebar:state-changed', { open: true, width: 360 }],
      ['sidebar:state-changed', { open: true, width: 400 }],
    ])
    for (const other of [newTab, webPage, stranger]) expect(other.sent).toEqual([])
    expect(settingsPage.sent.map(([channel]) => channel)).toEqual([
      'settings:changed',
      'settings:changed',
    ])
  })

  it('tells browser UIs only about search engine changes', async () => {
    await settings.set('startup.behavior', 'restore')
    expect(settingsPage.sent).toHaveLength(1)
    expect(ui.sent).toEqual([])
    await settings.reset('search.engine')
    expect(ui.sent).toEqual([
      [
        'search:engine-changed',
        { id: 'duckduckgo', name: 'DuckDuckGo', template: 'https://duckduckgo.com/?q=%s' },
      ],
    ])
  })

  it('a target that throws does not stop the targets after it', async () => {
    failing.broken = true
    await settings.set('startup.behavior', 'restore')
    // `failing` comes first in the list; everyone after it still gets the change.
    expect(failing.sent).toEqual([])
    expect(settingsPage.sent).toHaveLength(1)
    expect(laterSettingsPage.sent).toHaveLength(1)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]?.[0]).toBe('could not send a settings change')
    expect(log.warn.mock.calls[0]?.[1]).toMatchObject({ contentsId: failing.id })
  })

  it('skips destroyed contents', async () => {
    settingsPage.destroyed = true
    await settings.set('search.engine', { kind: 'preset', id: 'google' })
    expect(settingsPage.sent).toEqual([])
    expect(laterSettingsPage.sent).toHaveLength(1)
    expect(ui.sent).toHaveLength(1)
  })

  it('stops after dispose', async () => {
    dispose()
    await settings.set('startup.behavior', 'restore')
    expect(settingsPage.sent).toEqual([])
  })
})
