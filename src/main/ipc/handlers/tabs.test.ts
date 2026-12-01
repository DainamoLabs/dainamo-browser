import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Surface } from '@shared/ipc/surface'
import { SEARCH_ENGINES } from '@shared/search-engines'
import { NavigationRefused } from '../../tabs/errors'
import type { TabManager } from '../../tabs/tab-manager'
import { createIpcRouter, type IpcMainLike } from '../router'
import type { IpcSenderInfo } from '../surface-resolver'
import { registerTabHandlers, type TabContextMenu, type TabGroupContextMenu } from './tabs'

type Listener = (event: IpcSenderInfo, ...args: unknown[]) => unknown

const CHROME_ID = 1
const SETTINGS_ID = 2
const NEWTAB_ID = 3
const surfaces = new Map<number, Surface>([
  [CHROME_ID, { kind: 'chrome' }],
  [SETTINGS_ID, { kind: 'internal', host: 'settings' }],
  [NEWTAB_ID, { kind: 'internal', host: 'newtab' }],
])

const fakeManager = () => ({
  snapshot: vi.fn(() => ({ tabs: [], activeTabId: null })),
  create: vi.fn(() => 7),
  activate: vi.fn(),
  close: vi.fn(),
  reload: vi.fn(),
  move: vi.fn(),
  setInsets: vi.fn(),
  navigate: vi.fn((_tabId: number, input: string) => {
    if (input.startsWith('file:')) throw new NavigationRefused('refused')
  }),
  goBack: vi.fn(),
  goForward: vi.fn(),
  stop: vi.fn(),
  resolveExternalRequest: vi.fn(),
  zoom: vi.fn(),
  setMuted: vi.fn(),
  has: vi.fn((tabId: number) => tabId === 3),
  group: vi.fn((groupId: number) => (groupId === 8 ? { id: 8 } : undefined)),
  updateGroup: vi.fn(),
  moveGroup: vi.fn(),
})

let listeners: Map<string, Listener>
let manager: ReturnType<typeof fakeManager>
let showContextMenu: ReturnType<typeof vi.fn<TabContextMenu>>
let showGroupMenu: ReturnType<typeof vi.fn<TabGroupContextMenu>>

beforeEach(() => {
  listeners = new Map()
  const ipcMain: IpcMainLike = {
    handle: (channel, listener) => listeners.set(channel, listener),
    removeHandler: (channel) => listeners.delete(channel),
  }
  const router = createIpcRouter({
    ipcMain,
    resolveSurface: (event) => surfaces.get(event.sender.id) ?? null,
    log: { warn: vi.fn(), error: vi.fn() },
  })
  manager = fakeManager()
  showContextMenu = vi.fn<TabContextMenu>()
  showGroupMenu = vi.fn<TabGroupContextMenu>()
  // The handlers only use the methods faked above.
  const asManager = manager as unknown as TabManager
  registerTabHandlers(
    router,
    (id) => (id === CHROME_ID ? asManager : undefined),
    () => SEARCH_ENGINES.duckduckgo,
    showContextMenu,
    showGroupMenu,
  )
})

const call = (channel: string, senderId: number, ...args: unknown[]) => {
  const listener = listeners.get(channel)
  if (listener === undefined) throw new Error(`no listener for ${channel}`)
  const mainFrame = { url: 'irrelevant', parent: null }
  return listener({ sender: { id: senderId, mainFrame }, senderFrame: mainFrame }, ...args)
}

describe('navigation IPC handlers', () => {
  it('forwards navigation intents', async () => {
    await expect(
      call('tabs:navigate', CHROME_ID, { tabId: 2, input: 'example.com' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    await call('tabs:go-back', CHROME_ID, { tabId: 2 })
    await call('tabs:go-forward', CHROME_ID, { tabId: 2 })
    await call('tabs:stop', CHROME_ID, { tabId: 2 })
    await call('tabs:reload', CHROME_ID, { tabId: 2, bypassCache: true })
    await call('tabs:resolve-external-request', CHROME_ID, { tabId: 2, requestId: 5, allow: false })
    await call('tabs:zoom', CHROME_ID, { tabId: 2, direction: 'reset' })
    expect(manager.zoom).toHaveBeenCalledWith(2, 'reset')
    await call('tabs:set-muted', CHROME_ID, { tabId: 2, muted: true })
    expect(manager.setMuted).toHaveBeenCalledWith(2, true)
    expect(manager.navigate).toHaveBeenCalledWith(2, 'example.com')
    expect(manager.goBack).toHaveBeenCalledWith(2)
    expect(manager.goForward).toHaveBeenCalledWith(2)
    expect(manager.stop).toHaveBeenCalledWith(2)
    expect(manager.reload).toHaveBeenCalledWith(2, true)
    expect(manager.resolveExternalRequest).toHaveBeenCalledWith(2, 5, false)
  })

  it('reports refused addresses as invalid requests', async () => {
    await expect(
      call('tabs:navigate', CHROME_ID, { tabId: 2, input: 'file:///etc/passwd' }),
    ).resolves.toMatchObject({ ok: false, error: { code: 'invalid-request' } })
  })

  it.each([
    ['tabs:navigate', { tabId: 2, input: '' }],
    ['tabs:navigate', { tabId: 2, input: 'x'.repeat(9000) }],
    ['tabs:navigate', { tabId: 2 }],
    ['tabs:reload', { tabId: 2, bypassCache: 'yes' }],
    ['tabs:resolve-external-request', { tabId: 2, requestId: 1 }],
    ['tabs:resolve-external-request', { tabId: 2, requestId: 0, allow: true }],
    ['tabs:zoom', { tabId: 2, direction: 'sideways' }],
    ['tabs:zoom', { tabId: 2 }],
    ['tabs:set-muted', { tabId: 2 }],
    ['tabs:set-muted', { tabId: 2, muted: 'yes' }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(call(channel, CHROME_ID, payload)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
  })

  it('serves the search engine to the browser UI and the new-tab page only', async () => {
    for (const sender of [CHROME_ID, NEWTAB_ID]) {
      await expect(call('search:get-engine', sender)).resolves.toMatchObject({
        ok: true,
        value: { id: 'duckduckgo', name: 'DuckDuckGo' },
      })
    }
    for (const channel of [
      'search:get-engine',
      'tabs:navigate',
      'tabs:resolve-external-request',
      'tabs:zoom',
      'tabs:set-muted',
    ]) {
      await expect(call(channel, SETTINGS_ID)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    }
    // The new-tab page navigates only its own tab (newtab:navigate), never through tab ids.
    for (const channel of ['tabs:navigate', 'tabs:create', 'tabs:get-state']) {
      await expect(call(channel, NEWTAB_ID, { tabId: 1, input: 'x' })).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    }
  })
})

describe('tab IPC handlers', () => {
  it('forwards valid intents to the window tab manager', async () => {
    await expect(call('tabs:create', CHROME_ID)).resolves.toEqual({ ok: true, value: 7 })
    await expect(
      call('tabs:create', CHROME_ID, { url: 'https://example.com/', active: false }),
    ).resolves.toEqual({ ok: true, value: 7 })
    expect(manager.create).toHaveBeenLastCalledWith({ url: 'https://example.com/', active: false })

    await call('tabs:activate', CHROME_ID, { tabId: 3 })
    await call('tabs:close', CHROME_ID, { tabId: 3 })
    await call('tabs:reload', CHROME_ID, { tabId: 3 })
    await call('tabs:move', CHROME_ID, { tabId: 3, toIndex: 0 })
    await call('layout:set-content-insets', CHROME_ID, { top: 80, right: 0, bottom: 0, left: 0 })
    expect(manager.activate).toHaveBeenCalledWith(3)
    expect(manager.close).toHaveBeenCalledWith(3)
    expect(manager.reload).toHaveBeenCalledWith(3, undefined)
    expect(manager.move).toHaveBeenCalledWith(3, 0, undefined)
    await call('tabs:move', CHROME_ID, { tabId: 3, toIndex: 2, groupId: 8 })
    expect(manager.move).toHaveBeenLastCalledWith(3, 2, 8)
    await call('tabs:move', CHROME_ID, { tabId: 3, toIndex: 2, groupId: null })
    expect(manager.move).toHaveBeenLastCalledWith(3, 2, null)
    expect(manager.setInsets).toHaveBeenCalledWith({ top: 80, right: 0, bottom: 0, left: 0 })
    await expect(call('tabs:get-state', CHROME_ID)).resolves.toEqual({
      ok: true,
      value: { tabs: [], activeTabId: null },
    })
  })

  it.each([
    ['tabs:activate', { tabId: 0 }],
    ['tabs:close', { tabId: '3' }],
    ['tabs:move', { tabId: 1, toIndex: -1 }],
    ['tabs:move', { tabId: 1, toIndex: 0, groupId: 0 }],
    ['tabs:move', { tabId: 1, toIndex: 0, groupId: '8' }],
    ['tab-groups:update', { groupId: 8, color: 'orange' }],
    ['tab-groups:update', { groupId: 8, name: 'x'.repeat(201) }],
    ['tab-groups:update', { groupId: 8, collapsed: 1 }],
    ['tab-groups:update', { groupId: 8, extra: true }],
    ['tab-groups:move', { groupId: 8, toIndex: -1 }],
    ['tab-groups:move', { groupId: 8 }],
    ['tab-groups:show-context-menu', { groupId: 1.5 }],
    ['tabs:create', { url: 'https://a.example/', extra: true }],
    ['layout:set-content-insets', { top: -1, right: 0, bottom: 0, left: 0 }],
    ['layout:set-content-insets', { top: 1.5, right: 0, bottom: 0, left: 0 }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(call(channel, CHROME_ID, payload)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid-request' },
    })
  })

  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'dainamo://ui/', 'data:text/html,x'])(
    'refuses to open %s',
    async (url) => {
      await expect(call('tabs:create', CHROME_ID, { url })).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-request' },
      })
      expect(manager.create).not.toHaveBeenCalled()
    },
  )

  it('shows the tab menu for a tab of the sender window only', async () => {
    await expect(call('tabs:show-context-menu', CHROME_ID, { tabId: 3 })).resolves.toEqual({
      ok: true,
      value: undefined,
    })
    expect(showContextMenu).toHaveBeenCalledWith(CHROME_ID, 3)
    // A tab id of another window (or none) shows nothing.
    await call('tabs:show-context-menu', CHROME_ID, { tabId: 4 })
    expect(showContextMenu).toHaveBeenCalledTimes(1)
    for (const payload of [{ tabId: 0 }, { tabId: 3, x: 1 }, {}, undefined]) {
      await expect(call('tabs:show-context-menu', CHROME_ID, payload)).resolves.toMatchObject({
        ok: false,
        error: { code: 'invalid-request' },
      })
    }
    for (const sender of [SETTINGS_ID, NEWTAB_ID, 99]) {
      await expect(call('tabs:show-context-menu', sender, { tabId: 3 })).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    }
    expect(showContextMenu).toHaveBeenCalledTimes(1)
  })

  it('acts on groups of the sender window only (D-064)', async () => {
    await expect(
      call('tab-groups:update', CHROME_ID, { groupId: 8, name: 'Trip', collapsed: true }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(manager.updateGroup).toHaveBeenCalledWith(8, { name: 'Trip', collapsed: true })
    await call('tab-groups:update', CHROME_ID, { groupId: 8, color: 'cyan' })
    expect(manager.updateGroup).toHaveBeenLastCalledWith(8, { color: 'cyan' })
    // A group of another window (or a stale one) is left alone.
    await call('tab-groups:update', CHROME_ID, { groupId: 9, name: 'x' })
    expect(manager.updateGroup).toHaveBeenCalledTimes(2)
    await call('tab-groups:move', CHROME_ID, { groupId: 8, toIndex: 3 })
    expect(manager.moveGroup).toHaveBeenCalledWith(8, 3)
    await call('tab-groups:show-context-menu', CHROME_ID, { groupId: 8 })
    await call('tab-groups:show-context-menu', CHROME_ID, { groupId: 9 })
    expect(showGroupMenu).toHaveBeenCalledTimes(1)
    expect(showGroupMenu).toHaveBeenCalledWith(CHROME_ID, 8)
    for (const channel of [
      'tab-groups:update',
      'tab-groups:move',
      'tab-groups:show-context-menu',
    ]) {
      for (const sender of [SETTINGS_ID, NEWTAB_ID, 99]) {
        await expect(
          call(channel, sender, { groupId: 8, toIndex: 0, name: 'x' }),
        ).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } })
      }
    }
    expect(manager.moveGroup).toHaveBeenCalledTimes(1)
  })

  it('rejects internal pages and unknown senders', async () => {
    for (const channel of ['tabs:create', 'tabs:get-state', 'layout:set-content-insets']) {
      await expect(call(channel, SETTINGS_ID)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
      await expect(call(channel, 99)).resolves.toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      })
    }
    expect(manager.create).not.toHaveBeenCalled()
  })
})
