import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BookmarkNotFoundError, InvalidBookmarkUrlError } from '../../services/bookmarks'
import type { Bookmark } from '../../storage/bookmark-repository'
import { registerBookmarkHandlers, type TabPageLookup } from './bookmarks'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const bookmark: Bookmark = {
  id: 7,
  url: 'https://a.example/',
  title: 'A',
  createdAt: 1,
  updatedAt: 1,
}

let ipc: TestRouter
const bookmarks = {
  list: vi.fn(() => Promise.resolve([bookmark])),
  bookmarkPage: vi.fn((url: string) =>
    url.startsWith('http')
      ? Promise.resolve({ bookmark, created: true })
      : Promise.reject(new InvalidBookmarkUrlError()),
  ),
  update: vi.fn((id: number, changes: { title?: string; url?: string }) => {
    if (id !== bookmark.id) return Promise.reject(new BookmarkNotFoundError(id))
    if (changes.url?.startsWith('javascript:') === true)
      return Promise.reject(new InvalidBookmarkUrlError())
    return Promise.resolve({ ...bookmark, ...changes })
  }),
  remove: vi.fn(() => Promise.resolve()),
}
const pages = new Map([
  [1, { url: 'https://a.example/', title: 'A', failed: false }],
  [2, { url: 'dainamo://newtab/', title: 'New Tab', failed: false }],
  [3, { url: 'https://down.example/', title: '', failed: true }],
])
const tabPage: TabPageLookup = (uiId, tabId) =>
  uiId === SENDERS.chrome ? pages.get(tabId) : undefined

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerBookmarkHandlers(ipc.router, bookmarks, tabPage)
})

describe('bookmark IPC handlers', () => {
  it("bookmarks a tab's committed page for the browser UI", async () => {
    await expect(
      ipc.call('bookmarks:bookmark-tab', SENDERS.chrome, { tabId: 1, url: 'https://a.example/' }),
    ).resolves.toEqual({ ok: true, value: { bookmark, created: true } })
    expect(bookmarks.bookmarkPage).toHaveBeenCalledWith('https://a.example/', 'A')
  })

  it('refuses when the tab has committed another page than the UI showed', async () => {
    await expect(
      ipc.call('bookmarks:bookmark-tab', SENDERS.chrome, { tabId: 1, url: 'https://b.example/' }),
    ).resolves.toMatchObject(invalid)
    expect(bookmarks.bookmarkPage).not.toHaveBeenCalled()
  })

  it('refuses to bookmark unknown tabs, internal pages and failed loads', async () => {
    for (const tabId of [2, 3, 42]) {
      const url = pages.get(tabId)?.url ?? 'https://a.example/'
      await expect(
        ipc.call('bookmarks:bookmark-tab', SENDERS.chrome, { tabId, url }),
      ).resolves.toMatchObject(invalid)
    }
  })

  it('lists, edits and removes bookmarks for dainamo://bookmarks', async () => {
    await expect(ipc.call('bookmarks:list', SENDERS.bookmarks)).resolves.toEqual({
      ok: true,
      value: [bookmark],
    })
    await expect(
      ipc.call('bookmarks:update', SENDERS.bookmarks, {
        id: 7,
        title: 'B',
        url: 'https://b.example/',
      }),
    ).resolves.toMatchObject({ ok: true, value: { title: 'B', url: 'https://b.example/' } })
    await expect(ipc.call('bookmarks:remove', SENDERS.bookmarks, { id: 7 })).resolves.toEqual({
      ok: true,
      value: undefined,
    })
    // The browser UI's editor renames and removes too.
    await expect(
      ipc.call('bookmarks:update', SENDERS.chrome, { id: 7, title: 'C' }),
    ).resolves.toMatchObject({ ok: true })
    await expect(ipc.call('bookmarks:remove', SENDERS.chrome, { id: 7 })).resolves.toMatchObject({
      ok: true,
    })
  })

  it('reports bad URLs and unknown bookmarks as invalid requests', async () => {
    await expect(
      ipc.call('bookmarks:update', SENDERS.bookmarks, { id: 7, url: 'javascript:alert(1)' }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('bookmarks:update', SENDERS.bookmarks, { id: 8, title: 'x' }),
    ).resolves.toMatchObject(invalid)
  })

  it.each([
    ['bookmarks:bookmark-tab', { tabId: 0, url: 'https://a.example/' }],
    ['bookmarks:bookmark-tab', { tabId: 1 }],
    ['bookmarks:bookmark-tab', { tabId: 1, url: `https://a.example/${'x'.repeat(8192)}` }],
    ['bookmarks:bookmark-tab', { url: 'https://a.example/' }],
    ['bookmarks:update', { id: 7 }],
    ['bookmarks:update', { id: 7, title: 'x'.repeat(1025) }],
    ['bookmarks:update', { id: 7, url: '' }],
    ['bookmarks:update', { id: 7, url: `https://a.example/${'x'.repeat(8192)}` }],
    ['bookmarks:update', { id: -1, title: 'x' }],
    ['bookmarks:remove', { id: '7' }],
    ['bookmarks:list', { all: true }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    const sender = channel === 'bookmarks:bookmark-tab' ? SENDERS.chrome : SENDERS.bookmarks
    await expect(ipc.call(channel, sender, payload)).resolves.toMatchObject(invalid)
  })

  it('keeps bookmarks away from other surfaces', async () => {
    for (const sender of [SENDERS.history, SENDERS.settings, SENDERS.newtab, SENDERS.unknown]) {
      await expect(ipc.call('bookmarks:list', sender)).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('bookmarks:update', sender, { id: 7, title: 'x' }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('bookmarks:remove', sender, { id: 7 })).resolves.toMatchObject(
        forbidden,
      )
    }
    // The browser UI cannot list bookmarks; the bookmarks page cannot bookmark tabs.
    await expect(ipc.call('bookmarks:list', SENDERS.chrome)).resolves.toMatchObject(forbidden)
    await expect(
      ipc.call('bookmarks:bookmark-tab', SENDERS.bookmarks, {
        tabId: 1,
        url: 'https://a.example/',
      }),
    ).resolves.toMatchObject(forbidden)
    expect(bookmarks.list).not.toHaveBeenCalled()
    expect(bookmarks.update).not.toHaveBeenCalled()
    expect(bookmarks.remove).not.toHaveBeenCalled()
    expect(bookmarks.bookmarkPage).not.toHaveBeenCalled()
  })
})
