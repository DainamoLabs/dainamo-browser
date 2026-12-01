import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BarItemGoneError } from '../../bookmarks/bookmark-bar'
import {
  BookmarkNotFoundError,
  BookmarkTreeError,
  InvalidBookmarkUrlError,
} from '../../services/bookmarks'
import type { Bookmark, BookmarkNode } from '../../storage/bookmark-repository'
import { registerBookmarkHandlers, type TabPageLookup } from './bookmarks'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const bookmark: Bookmark = {
  id: 7,
  url: 'https://a.example/',
  title: 'A',
  createdAt: 1,
  updatedAt: 1,
}
const node = (changes: Partial<BookmarkNode> = {}): BookmarkNode => ({
  ...bookmark,
  parentId: 1,
  kind: 'url',
  root: null,
  position: 0,
  ...changes,
})
const folder = node({ id: 9, kind: 'folder', url: '', title: 'F' })
const bar = node({ id: 1, kind: 'folder', url: '', title: 'Bookmarks bar', root: 'bar' })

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
    if (changes.title === ' ') return Promise.reject(new BookmarkTreeError('empty-name'))
    return Promise.resolve(node(changes))
  }),
  remove: vi.fn(() => Promise.resolve()),
  folders: vi.fn(() => Promise.resolve([bar, folder])),
  children: vi.fn(() => Promise.resolve([node()])),
  path: vi.fn(() => Promise.resolve([bar, folder])),
  node: vi.fn((id: number) =>
    Promise.resolve(id === folder.id ? folder : id === bookmark.id ? node() : null),
  ),
  createFolder: vi.fn((parentId: number, title: string) =>
    parentId === folder.id
      ? Promise.resolve(node({ id: 10, kind: 'folder', url: '', title, parentId }))
      : Promise.reject(new BookmarkTreeError('not-a-folder')),
  ),
  addBookmark: vi.fn((_parentId: number, url: string) =>
    url.startsWith('https:')
      ? Promise.resolve(bookmark)
      : Promise.reject(new InvalidBookmarkUrlError()),
  ),
  move: vi.fn((id: number, parentId: number) =>
    id === parentId
      ? Promise.reject(new BookmarkTreeError('cycle'))
      : Promise.resolve(node({ id, parentId })),
  ),
  contentsOf: vi.fn(() => Promise.resolve({ bookmarks: 3, folders: 1 })),
  childCount: vi.fn(() => Promise.resolve(1)),
}
const transfer = {
  importHtml: vi.fn(() => Promise.resolve({ outcome: 'cancelled' as const })),
  exportHtml: vi.fn(() => Promise.resolve({ outcome: 'exported' as const, bookmarks: 2 })),
  listChromeProfiles: vi.fn(() => Promise.resolve([{ id: 'Default', name: 'Person 1' }])),
  importChrome: vi.fn(() => Promise.resolve({ outcome: 'not-found' as const })),
}
const barState = { visible: true, items: [], total: 0 }
const bookmarkBar = {
  state: vi.fn(() => Promise.resolve(barState)),
  open: vi.fn((_ui: number, id: number) =>
    id === bookmark.id ? Promise.resolve() : Promise.reject(new BarItemGoneError()),
  ),
  showFolderMenu: vi.fn(() => Promise.resolve()),
  showOverflow: vi.fn(() => Promise.resolve()),
  showContextMenu: vi.fn(() => Promise.resolve()),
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
  registerBookmarkHandlers(ipc.router, { bookmarks, tabPage, transfer, bar: bookmarkBar })
})

const anchor = { x: 10, y: 20 }

describe('bookmark IPC handlers', () => {
  it("bookmarks a tab's committed page for the browser UI", async () => {
    await expect(
      ipc.call('bookmarks:bookmark-tab', SENDERS.chrome, { tabId: 1, url: 'https://a.example/' }),
    ).resolves.toEqual({ ok: true, value: { bookmark, created: true, folderId: 1 } })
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
    // A folder renamed to nothing.
    await expect(
      ipc.call('bookmarks:update', SENDERS.bookmarks, { id: 7, title: ' ' }),
    ).resolves.toMatchObject(invalid)
  })

  it('serves folders, listings and contents', async () => {
    await expect(ipc.call('bookmarks:get-folders', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: [bar, folder],
    })
    await expect(
      ipc.call('bookmarks:list-folder', SENDERS.bookmarks, { folderId: 9 }),
    ).resolves.toEqual({
      ok: true,
      value: { folder, path: [bar, folder], children: [node()], total: 1 },
    })
    expect(bookmarks.children).toHaveBeenLastCalledWith(9, 500, 0)
    // Later pages start at an offset; a page is never more than 500 rows.
    await expect(
      ipc.call('bookmarks:list-folder', SENDERS.bookmarks, { folderId: 9, offset: 500 }),
    ).resolves.toMatchObject({ ok: true })
    expect(bookmarks.children).toHaveBeenLastCalledWith(9, 500, 500)
    // A bookmark is not a folder; an unknown id is not there.
    for (const folderId of [7, 42]) {
      await expect(
        ipc.call('bookmarks:list-folder', SENDERS.bookmarks, { folderId }),
      ).resolves.toMatchObject(invalid)
    }
    await expect(ipc.call('bookmarks:get-contents', SENDERS.bookmarks, { id: 9 })).resolves.toEqual(
      { ok: true, value: { bookmarks: 3, folders: 1 } },
    )
  })

  it('creates folders, adds bookmarks and moves nodes', async () => {
    await expect(
      ipc.call('bookmarks:create-folder', SENDERS.bookmarks, { parentId: 9, title: ' New ' }),
    ).resolves.toMatchObject({ ok: true, value: { id: 10, title: 'New' } })
    await expect(
      ipc.call('bookmarks:create-folder', SENDERS.bookmarks, { parentId: 7, title: 'x' }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('bookmarks:add', SENDERS.bookmarks, {
        parentId: 9,
        url: 'https://a.example/',
        title: 'A',
      }),
    ).resolves.toEqual({ ok: true, value: bookmark })
    await expect(
      ipc.call('bookmarks:add', SENDERS.bookmarks, {
        parentId: 9,
        url: 'javascript:alert(1)',
        title: 'A',
      }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('bookmarks:move', SENDERS.bookmarks, { id: 7, parentId: 9, index: 0 }),
    ).resolves.toMatchObject({ ok: true, value: { id: 7, parentId: 9 } })
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 9, 0, { remember: false })
    await expect(
      ipc.call('bookmarks:move', SENDERS.bookmarks, { id: 9, parentId: 9, index: 0 }),
    ).resolves.toMatchObject(invalid)
  })

  it("remembers the star editor's folder choice only from the browser UI", async () => {
    await ipc.call('bookmarks:move', SENDERS.chrome, { id: 7, parentId: 9, index: 0 })
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 9, 0, { remember: true })
  })

  it('runs import and export for the page that asked, by its webContents', async () => {
    await expect(ipc.call('bookmarks:import-html', SENDERS.bookmarks)).resolves.toEqual({
      ok: true,
      value: { outcome: 'cancelled' },
    })
    expect(transfer.importHtml).toHaveBeenCalledWith(SENDERS.bookmarks)
    await expect(ipc.call('bookmarks:export-html', SENDERS.bookmarks)).resolves.toEqual({
      ok: true,
      value: { outcome: 'exported', bookmarks: 2 },
    })
    expect(transfer.exportHtml).toHaveBeenCalledWith(SENDERS.bookmarks)
    await expect(ipc.call('bookmarks:list-chrome-profiles', SENDERS.bookmarks)).resolves.toEqual({
      ok: true,
      value: [{ id: 'Default', name: 'Person 1' }],
    })
    await expect(
      ipc.call('bookmarks:import-chrome', SENDERS.bookmarks, { profile: 'Default' }),
    ).resolves.toEqual({ ok: true, value: { outcome: 'not-found' } })
    expect(transfer.importChrome).toHaveBeenCalledWith('Default')
  })

  it('serves the bar and opens its items through main', async () => {
    await expect(ipc.call('bookmarks:get-bar', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: barState,
    })
    await expect(
      ipc.call('bookmarks:open', SENDERS.chrome, { id: 7, disposition: 'background-tab' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(bookmarkBar.open).toHaveBeenCalledWith(SENDERS.chrome, 7, 'background-tab')
    await expect(
      ipc.call('bookmarks:open', SENDERS.chrome, { id: 9, disposition: 'current' }),
    ).resolves.toMatchObject(invalid)
    await ipc.call('bookmarks:show-folder-menu', SENDERS.chrome, { id: 9, anchor })
    expect(bookmarkBar.showFolderMenu).toHaveBeenCalledWith(SENDERS.chrome, 9, anchor)
    await ipc.call('bookmarks:show-bar-overflow', SENDERS.chrome, { fromIndex: 3, anchor })
    expect(bookmarkBar.showOverflow).toHaveBeenCalledWith(SENDERS.chrome, 3, anchor)
    await ipc.call('bookmarks:show-context-menu', SENDERS.chrome, { id: 7 })
    expect(bookmarkBar.showContextMenu).toHaveBeenCalledWith(SENDERS.chrome, 7)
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
    ['bookmarks:list-folder', { folderId: 0 }],
    ['bookmarks:list-folder', {}],
    ['bookmarks:list-folder', { folderId: 9, offset: -1 }],
    ['bookmarks:list-folder', { folderId: 9, offset: 1.5 }],
    ['bookmarks:list-folder', { folderId: 9, offset: 100_001 }],
    ['bookmarks:get-contents', { id: 1.5 }],
    ['bookmarks:create-folder', { parentId: 9, title: '   ' }],
    ['bookmarks:create-folder', { parentId: 9, title: 'x'.repeat(1025) }],
    ['bookmarks:create-folder', { parentId: 9, title: 'x', index: -1 }],
    ['bookmarks:add', { parentId: 9, url: 'https://a.example/' }],
    ['bookmarks:add', { parentId: 9, url: `https://a.example/${'x'.repeat(8192)}`, title: '' }],
    ['bookmarks:move', { id: 7, parentId: 9 }],
    ['bookmarks:move', { id: 7, parentId: 9, index: 0, extra: true }],
    ['bookmarks:import-html', { path: '/etc/passwd' }],
    ['bookmarks:export-html', { path: '/tmp/x.html' }],
    ['bookmarks:import-chrome', { profile: '' }],
    ['bookmarks:import-chrome', { profile: 'x'.repeat(65) }],
    ['bookmarks:import-chrome', {}],
    ['bookmarks:get-bar', { all: true }],
    ['bookmarks:open', { id: 7 }],
    ['bookmarks:open', { id: 7, disposition: 'window' }],
    ['bookmarks:open', { url: 'https://a.example/', disposition: 'current' }],
    ['bookmarks:show-folder-menu', { id: 9 }],
    ['bookmarks:show-folder-menu', { id: 9, anchor: { x: 'a', y: 0 } }],
    ['bookmarks:show-bar-overflow', { fromIndex: -1, anchor }],
    ['bookmarks:show-context-menu', { id: 0 }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    const chromeOnly = [
      'bookmarks:bookmark-tab',
      'bookmarks:get-bar',
      'bookmarks:open',
      'bookmarks:show-folder-menu',
      'bookmarks:show-bar-overflow',
      'bookmarks:show-context-menu',
    ]
    const sender = chromeOnly.includes(channel) ? SENDERS.chrome : SENDERS.bookmarks
    await expect(ipc.call(channel, sender, payload)).resolves.toMatchObject(invalid)
  })

  it('keeps bookmarks away from other surfaces', async () => {
    const pageChannels: [string, unknown?][] = [
      ['bookmarks:list'],
      ['bookmarks:update', { id: 7, title: 'x' }],
      ['bookmarks:remove', { id: 7 }],
      ['bookmarks:get-folders'],
      ['bookmarks:list-folder', { folderId: 9 }],
      ['bookmarks:get-contents', { id: 9 }],
      ['bookmarks:create-folder', { parentId: 9, title: 'x' }],
      ['bookmarks:add', { parentId: 9, url: 'https://a.example/', title: '' }],
      ['bookmarks:move', { id: 7, parentId: 9, index: 0 }],
      ['bookmarks:import-html'],
      ['bookmarks:export-html'],
      ['bookmarks:list-chrome-profiles'],
      ['bookmarks:import-chrome', { profile: 'Default' }],
    ]
    const chromeChannels: [string, unknown?][] = [
      ['bookmarks:bookmark-tab', { tabId: 1, url: 'https://a.example/' }],
      ['bookmarks:get-bar'],
      ['bookmarks:open', { id: 7, disposition: 'current' }],
      ['bookmarks:show-folder-menu', { id: 9, anchor }],
      ['bookmarks:show-bar-overflow', { fromIndex: 0, anchor }],
      ['bookmarks:show-context-menu', { id: 7 }],
    ]
    for (const sender of [
      SENDERS.history,
      SENDERS.settings,
      SENDERS.newtab,
      SENDERS.downloads,
      SENDERS.suggestions,
      SENDERS.unknown,
    ]) {
      for (const [channel, payload] of [...pageChannels, ...chromeChannels]) {
        await expect(ipc.call(channel, sender, payload), channel).resolves.toMatchObject(forbidden)
      }
    }
    // The browser UI cannot list, import or export; the bookmarks page cannot use the bar.
    for (const channel of [
      'bookmarks:list',
      'bookmarks:list-folder',
      'bookmarks:create-folder',
      'bookmarks:add',
      'bookmarks:import-html',
      'bookmarks:export-html',
      'bookmarks:list-chrome-profiles',
      'bookmarks:import-chrome',
    ]) {
      const payload = pageChannels.find(([name]) => name === channel)?.[1]
      await expect(ipc.call(channel, SENDERS.chrome, payload), channel).resolves.toMatchObject(
        forbidden,
      )
    }
    for (const [channel, payload] of chromeChannels) {
      await expect(ipc.call(channel, SENDERS.bookmarks, payload), channel).resolves.toMatchObject(
        forbidden,
      )
    }
    for (const mock of [
      ...Object.values(bookmarks),
      ...Object.values(transfer),
      ...Object.values(bookmarkBar),
    ]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })
})
