import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  InvalidShortcutUrlError,
  ShortcutLimitError,
  ShortcutNotFoundError,
} from '../../services/shortcuts'
import type { Shortcut } from '../../storage/shortcut-repository'
import { registerShortcutHandlers } from './shortcuts'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const shortcut: Shortcut = { id: 3, url: 'https://a.example/', title: 'A', userChosen: true }
/** Pages get no storage details. */
const pageShortcut = { id: 3, url: 'https://a.example/', title: 'A' }

let ipc: TestRouter
const shortcuts = {
  list: vi.fn(() => Promise.resolve([shortcut])),
  add: vi.fn(({ url, title }: { url: string; title: string }) => {
    if (url === 'full.example') return Promise.reject(new ShortcutLimitError())
    if (!/^(https?:\/\/)?[a-z.]+\/?$/.test(url)) {
      return Promise.reject(new InvalidShortcutUrlError())
    }
    return Promise.resolve({ ...shortcut, url, title })
  }),
  update: vi.fn((id: number, changes: { url?: string; title?: string }) =>
    id === shortcut.id
      ? Promise.resolve({ ...shortcut, ...changes })
      : Promise.reject(new ShortcutNotFoundError(id)),
  ),
  remove: vi.fn(() => Promise.resolve()),
  move: vi.fn((id: number) =>
    id === shortcut.id
      ? Promise.resolve([shortcut])
      : Promise.reject(new ShortcutNotFoundError(id)),
  ),
}

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerShortcutHandlers(ipc.router, shortcuts)
})

describe('shortcut IPC handlers', () => {
  it('lists, adds, updates, moves and removes shortcuts for the new-tab page', async () => {
    await expect(ipc.call('shortcuts:list', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: [pageShortcut],
    })
    await expect(
      ipc.call('shortcuts:add', SENDERS.newtab, { url: 'b.example', title: 'B' }),
    ).resolves.toEqual({ ok: true, value: { id: 3, url: 'b.example', title: 'B' } })
    await expect(
      ipc.call('shortcuts:update', SENDERS.newtab, { id: 3, title: 'Renamed' }),
    ).resolves.toEqual({ ok: true, value: { ...pageShortcut, title: 'Renamed' } })
    expect(shortcuts.update).toHaveBeenCalledWith(3, { title: 'Renamed' })
    await expect(
      ipc.call('shortcuts:move', SENDERS.newtab, { id: 3, toIndex: 0 }),
    ).resolves.toEqual({ ok: true, value: [pageShortcut] })
    await expect(ipc.call('shortcuts:remove', SENDERS.newtab, { id: 3 })).resolves.toEqual({
      ok: true,
      value: undefined,
    })
  })

  it('turns bad URLs, a full list and unknown ids into invalid requests', async () => {
    for (const [channel, payload] of [
      ['shortcuts:add', { url: 'javascript:alert(1)', title: '' }],
      ['shortcuts:add', { url: 'full.example', title: '' }],
      ['shortcuts:update', { id: 99, title: 'x' }],
      ['shortcuts:move', { id: 99, toIndex: 0 }],
    ] as const) {
      await expect(ipc.call(channel, SENDERS.newtab, payload)).resolves.toMatchObject(invalid)
    }
  })

  it.each([
    ['shortcuts:add', { url: 'https://a.example/' }],
    ['shortcuts:add', { url: '', title: '' }],
    ['shortcuts:add', { url: 'https://a.example/', title: 'x'.repeat(65) }],
    ['shortcuts:add', { url: `https://a.example/${'x'.repeat(8200)}`, title: '' }],
    ['shortcuts:add', { url: 'https://a.example/', title: '', extra: 1 }],
    ['shortcuts:update', { id: 3 }],
    ['shortcuts:update', { id: -1, title: 'x' }],
    ['shortcuts:remove', { id: 'x' }],
    ['shortcuts:move', { id: 3, toIndex: -1 }],
    ['shortcuts:move', { id: 3, toIndex: 1.5 }],
    ['shortcuts:move', { id: 3, toIndex: 1000 }],
  ])('rejects malformed %s payload %j', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.newtab, payload)).resolves.toMatchObject(invalid)
    expect(shortcuts.add).not.toHaveBeenCalled()
    expect(shortcuts.update).not.toHaveBeenCalled()
    expect(shortcuts.move).not.toHaveBeenCalled()
  })

  it('is not available to the browser UI or other internal pages', async () => {
    for (const sender of [
      SENDERS.chrome,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.settings,
      SENDERS.unknown,
    ]) {
      await expect(ipc.call('shortcuts:list', sender)).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('shortcuts:add', sender, { url: 'https://a.example/', title: '' }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('shortcuts:remove', sender, { id: 3 })).resolves.toMatchObject(
        forbidden,
      )
    }
    expect(shortcuts.list).not.toHaveBeenCalled()
    expect(shortcuts.add).not.toHaveBeenCalled()
    expect(shortcuts.remove).not.toHaveBeenCalled()
  })
})
