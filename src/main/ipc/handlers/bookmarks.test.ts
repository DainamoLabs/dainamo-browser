import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BarItemGoneError } from '../../bookmarks/bookmark-bar'
import {
  BOOKMARK_DRAG_ENDED_GRACE_MS,
  createBookmarkDragRegistry,
  type BookmarkDragRegistry,
} from '../../bookmarks/bookmark-drags'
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
const bar = node({
  id: 1,
  parentId: null,
  kind: 'folder',
  url: '',
  title: 'Bookmarks bar',
  root: 'bar',
})
/** A folder inside folder 9 (not on the bar itself). */
const nested = node({ id: 12, parentId: 9, kind: 'folder', url: '', title: 'N' })
const nodes = new Map<number, BookmarkNode>([
  [bar.id, bar],
  [folder.id, folder],
  [nested.id, nested],
  [bookmark.id, node({ position: 2 })],
])

let ipc: TestRouter
let drags: BookmarkDragRegistry
let clock = 0
const TOKEN = '0f1e2d3c-4b5a-4968-8776-655443322110'
const OTHER_TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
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
  node: vi.fn((id: number) => Promise.resolve(nodes.get(id) ?? null)),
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
  roots: { bar: 1, other: 2 },
  rootFolders: vi.fn(() => Promise.resolve([{ node: bar, hasSubfolders: true }])),
  subfolders: vi.fn((parentId: number, limit: number) =>
    parentId === folder.id
      ? Promise.resolve(
          Array.from({ length: Math.min(limit, 501) }, (_, index) => ({
            node: node({ id: 100 + index, parentId, kind: 'folder', url: '', position: index * 2 }),
            hasSubfolders: index === 0,
          })),
        )
      : Promise.reject(new BookmarkNotFoundError(parentId)),
  ),
  subfolderCount: vi.fn(() => Promise.resolve(501)),
}
const transfer = {
  exportHtml: vi.fn(() => Promise.resolve({ outcome: 'exported' as const, bookmarks: 2 })),
}
const barState = { visible: true, rootId: 1, items: [], total: 0 }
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
  clock = 1_000
  drags = createBookmarkDragRegistry({ now: () => clock, watchSender: () => () => undefined })
  registerBookmarkHandlers(ipc.router, {
    bookmarks,
    tabPage,
    transfer,
    bar: bookmarkBar,
    drags,
  })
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

  it('runs export for the page that asked, by its webContents', async () => {
    await expect(ipc.call('bookmarks:export-html', SENDERS.bookmarks)).resolves.toEqual({
      ok: true,
      value: { outcome: 'exported', bookmarks: 2 },
    })
    expect(transfer.exportHtml).toHaveBeenCalledWith(SENDERS.bookmarks)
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
    expect(bookmarkBar.showContextMenu).toHaveBeenLastCalledWith(SENDERS.chrome, 7, undefined)
    // From the keyboard: below the item.
    await ipc.call('bookmarks:show-context-menu', SENDERS.chrome, { id: 7, anchor })
    expect(bookmarkBar.showContextMenu).toHaveBeenLastCalledWith(SENDERS.chrome, 7, anchor)
  })

  it('moves a dropped bookmark, counting the slot before the move', async () => {
    // Bookmark 7 sits at position 2 of the bar: dropped into slot 4 it ends at index 3.
    const source = { kind: 'bookmark', id: 7 }
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, { source, parentId: 1, slot: 4 }),
    ).resolves.toMatchObject({ ok: true, value: { id: 7, parentId: 1 } })
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 1, 3)
    await ipc.call('bookmarks:drop', SENDERS.chrome, { source, parentId: 1, slot: 0 })
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 1, 0)
    // Into another folder: the slot as is. Never remembered as the star's folder.
    await ipc.call('bookmarks:drop', SENDERS.bookmarks, { source, parentId: 9, slot: 4 })
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 9, 4)
    // A folder into itself (the service refuses cycles), an unknown node or folder.
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, {
        source: { kind: 'bookmark', id: 9 },
        parentId: 9,
        slot: 0,
      }),
    ).resolves.toMatchObject(invalid)
    for (const [id, parentId] of [
      [42, 1],
      [7, 42],
      [9, 7],
    ] as const) {
      await expect(
        ipc.call('bookmarks:drop', SENDERS.bookmarks, {
          source: { kind: 'bookmark', id },
          parentId,
          slot: 0,
        }),
      ).resolves.toMatchObject(invalid)
    }
  })

  it('moves the bookmark a registered drag names, once, from any window or surface', async () => {
    // The bookmarks page in one window starts dragging bookmark 7; the bar of another window
    // takes the drop (D-084).
    await expect(
      ipc.call('bookmarks:drag-start', SENDERS.bookmarks, { id: 7, token: TOKEN }),
    ).resolves.toEqual({ ok: true, value: undefined })
    const source = { kind: 'registered', token: TOKEN }
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, { source, parentId: 1, slot: 4 }),
    ).resolves.toMatchObject({ ok: true, value: { id: 7, parentId: 1 } })
    // The slot counts before the move, as for the bar's own drags.
    expect(bookmarks.move).toHaveBeenLastCalledWith(7, 1, 3)
    // Single use: dropping the same drag again moves nothing.
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, { source, parentId: 1, slot: 0 }),
    ).resolves.toMatchObject(invalid)
    expect(bookmarks.move).toHaveBeenCalledOnce()

    // The bar's drag of a folder, dropped on the bookmarks page.
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 9, token: OTHER_TOKEN })
    await expect(
      ipc.call('bookmarks:drop', SENDERS.bookmarks, {
        source: { kind: 'registered', token: OTHER_TOKEN },
        parentId: 12,
        slot: 0,
      }),
    ).resolves.toMatchObject({ ok: true, value: { id: 9, parentId: 12 } })
    expect(bookmarks.move).toHaveBeenLastCalledWith(9, 12, 0)
  })

  it('moves nothing for a forged, ended or expired token', async () => {
    const drop = (token: string, sender: number = SENDERS.chrome) =>
      ipc.call('bookmarks:drop', sender, {
        source: { kind: 'registered', token },
        parentId: 1,
        slot: 0,
      })
    // Never registered (a page can put any type in a drag, but cannot guess a token).
    await expect(drop(TOKEN)).resolves.toMatchObject(invalid)
    // Ended by its own sender: kept only for a short grace, for a drop still on its way.
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 7, token: TOKEN })
    await ipc.call('bookmarks:drag-end', SENDERS.chrome, { token: TOKEN, settled: false })
    clock += BOOKMARK_DRAG_ENDED_GRACE_MS
    await expect(drop(TOKEN, SENDERS.bookmarks)).resolves.toMatchObject(invalid)
    // Another surface cannot end someone else's drag.
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 7, token: OTHER_TOKEN })
    await ipc.call('bookmarks:drag-end', SENDERS.bookmarks, { token: OTHER_TOKEN, settled: true })
    clock += BOOKMARK_DRAG_ENDED_GRACE_MS
    await expect(drop(OTHER_TOKEN)).resolves.toMatchObject({ ok: true })
    expect(bookmarks.move).toHaveBeenCalledOnce()
  })

  it('expires a token at once when the drag was dropped in its own renderer, or cancelled', async () => {
    // The bar dropped its own item on itself (by id) and reports the drag settled: a page that
    // saw the drag cannot replay its token, not even within the grace period.
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 7, token: TOKEN })
    await ipc.call('bookmarks:drop', SENDERS.chrome, {
      source: { kind: 'bookmark', id: 7 },
      parentId: 1,
      slot: 0,
    })
    await ipc.call('bookmarks:drag-end', SENDERS.chrome, { token: TOKEN, settled: true })
    await expect(
      ipc.call('bookmarks:drop', SENDERS.bookmarks, {
        source: { kind: 'registered', token: TOKEN },
        parentId: 9,
        slot: 0,
      }),
    ).resolves.toMatchObject(invalid)
    expect(bookmarks.move).toHaveBeenCalledOnce()
  })

  it('registers drags of existing bookmarks and folders only', async () => {
    // A root, an unknown id; a token another drag holds.
    for (const id of [1, 42]) {
      await expect(
        ipc.call('bookmarks:drag-start', SENDERS.chrome, { id, token: TOKEN }),
      ).resolves.toMatchObject(invalid)
    }
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 7, token: TOKEN })
    await expect(
      ipc.call('bookmarks:drag-start', SENDERS.bookmarks, { id: 9, token: TOKEN }),
    ).resolves.toMatchObject(invalid)
    expect(drags.take(TOKEN)).toBe(7)
    // The bar drags only its own items; the bookmarks page any bookmark or folder.
    await expect(
      ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 12, token: OTHER_TOKEN }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('bookmarks:drag-start', SENDERS.bookmarks, { id: 12, token: OTHER_TOKEN }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(drags.take(OTHER_TOKEN)).toBe(12)
  })

  it('bookmarks a dropped tab from its committed page, at the slot', async () => {
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, {
        source: { kind: 'tab', tabId: 1 },
        parentId: 1,
        slot: 1,
      }),
    ).resolves.toMatchObject({ ok: true, value: { id: 7 } })
    expect(bookmarks.addBookmark).toHaveBeenLastCalledWith(1, 'https://a.example/', 'A', 1)
    // Internal pages, failed loads and tabs of other windows are refused.
    for (const tabId of [2, 3, 42]) {
      await expect(
        ipc.call('bookmarks:drop', SENDERS.chrome, {
          source: { kind: 'tab', tabId },
          parentId: 1,
          slot: 0,
        }),
      ).resolves.toMatchObject(invalid)
    }
    expect(bookmarks.addBookmark).toHaveBeenCalledTimes(2)
  })

  it('bookmarks a dropped link, web URLs only', async () => {
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, {
        source: { kind: 'link', url: 'https://a.example/', title: 'Link' },
        parentId: 9,
        slot: 0,
      }),
    ).resolves.toMatchObject({ ok: true })
    expect(bookmarks.addBookmark).toHaveBeenLastCalledWith(9, 'https://a.example/', 'Link', 0)
    for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'dainamo://settings/']) {
      await expect(
        ipc.call('bookmarks:drop', SENDERS.chrome, {
          source: { kind: 'link', url, title: '' },
          parentId: 1,
          slot: 0,
        }),
      ).resolves.toMatchObject(invalid)
    }
  })

  it('takes bar drops only on the bar and its folders, and page drops of bookmarks only', async () => {
    // Folder 12 is inside a bar folder, not on the bar.
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, {
        source: { kind: 'bookmark', id: 7 },
        parentId: 12,
        slot: 0,
      }),
    ).resolves.toMatchObject(invalid)
    await expect(
      ipc.call('bookmarks:drop', SENDERS.bookmarks, {
        source: { kind: 'bookmark', id: 7 },
        parentId: 12,
        slot: 0,
      }),
    ).resolves.toMatchObject({ ok: true })
    // A registered drag dropped on the page is a bookmark too.
    await ipc.call('bookmarks:drag-start', SENDERS.chrome, { id: 7, token: TOKEN })
    await expect(
      ipc.call('bookmarks:drop', SENDERS.bookmarks, {
        source: { kind: 'registered', token: TOKEN },
        parentId: 12,
        slot: 0,
      }),
    ).resolves.toMatchObject({ ok: true })
    // The bar's rule holds for registered drags as well.
    await ipc.call('bookmarks:drag-start', SENDERS.bookmarks, { id: 7, token: OTHER_TOKEN })
    await expect(
      ipc.call('bookmarks:drop', SENDERS.chrome, {
        source: { kind: 'registered', token: OTHER_TOKEN },
        parentId: 12,
        slot: 0,
      }),
    ).resolves.toMatchObject(invalid)
    for (const source of [
      { kind: 'tab', tabId: 1 },
      { kind: 'link', url: 'https://a.example/', title: '' },
    ]) {
      await expect(
        ipc.call('bookmarks:drop', SENDERS.bookmarks, { source, parentId: 9, slot: 0 }),
      ).resolves.toMatchObject(invalid)
    }
    expect(bookmarks.addBookmark).not.toHaveBeenCalled()
  })

  it('pages through subfolders for the lazy tree', async () => {
    await expect(ipc.call('bookmarks:list-subfolders', SENDERS.bookmarks, {})).resolves.toEqual({
      ok: true,
      value: {
        folders: [{ ...bar, hasSubfolders: true }],
        total: 1,
        next: null,
        restarted: false,
      },
    })
    const first = (await ipc.call('bookmarks:list-subfolders', SENDERS.bookmarks, {
      parentId: 9,
    })) as { ok: true; value: { folders: unknown[]; total: number; next: number | null } }
    expect(first.value.folders).toHaveLength(500)
    expect(first.value.folders[0]).toMatchObject({ id: 100, hasSubfolders: true })
    // `next` is the last folder's id (100 + 499), not its position.
    expect(first.value).toMatchObject({ total: 501, next: 599, restarted: false })
    // One more than a page is asked for, to know whether there is a next page.
    expect(bookmarks.subfolders).toHaveBeenLastCalledWith(9, 501, undefined)
    // The next page continues after where that folder is now (main reads its position).
    nodes.set(599, node({ id: 599, parentId: 9, kind: 'folder', url: '', position: 640 }))
    await expect(
      ipc.call('bookmarks:list-subfolders', SENDERS.bookmarks, { parentId: 9, after: 599 }),
    ).resolves.toMatchObject({ ok: true, value: { restarted: false } })
    expect(bookmarks.subfolders).toHaveBeenLastCalledWith(9, 501, 640)
    // Gone, moved to another folder, or not a folder: the branch starts again.
    for (const after of [598, 1, 7]) {
      await expect(
        ipc.call('bookmarks:list-subfolders', SENDERS.bookmarks, { parentId: 9, after }),
      ).resolves.toMatchObject({ ok: true, value: { restarted: true } })
      expect(bookmarks.subfolders).toHaveBeenLastCalledWith(9, 501, undefined)
    }
    nodes.delete(599)
    await expect(
      ipc.call('bookmarks:list-subfolders', SENDERS.bookmarks, { parentId: 7 }),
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
    ['bookmarks:export-html', { path: '/tmp/x.html' }],
    ['bookmarks:get-bar', { all: true }],
    ['bookmarks:open', { id: 7 }],
    ['bookmarks:open', { id: 7, disposition: 'window' }],
    ['bookmarks:open', { url: 'https://a.example/', disposition: 'current' }],
    ['bookmarks:show-folder-menu', { id: 9 }],
    ['bookmarks:show-folder-menu', { id: 9, anchor: { x: 'a', y: 0 } }],
    ['bookmarks:show-bar-overflow', { fromIndex: -1, anchor }],
    ['bookmarks:show-context-menu', { id: 0 }],
    ['bookmarks:show-context-menu', { id: 7, anchor: { x: -1, y: 0 } }],
    ['bookmarks:drop', { source: { kind: 'bookmark', id: 7 }, parentId: 1 }],
    ['bookmarks:drop', { source: { kind: 'bookmark', id: 7 }, parentId: 1, slot: -1 }],
    ['bookmarks:drop', { source: { kind: 'bookmark', id: 7 }, parentId: 1, slot: 100_001 }],
    ['bookmarks:drop', { source: { kind: 'bookmark', id: 0 }, parentId: 1, slot: 0 }],
    ['bookmarks:drop', { source: { kind: 'file', path: '/etc/hosts' }, parentId: 1, slot: 0 }],
    ['bookmarks:drop', { source: { kind: 'tab', tabId: 1, url: 'x' }, parentId: 1, slot: 0 }],
    ['bookmarks:drop', { source: { kind: 'link', url: '', title: '' }, parentId: 1, slot: 0 }],
    ['bookmarks:drop', { source: { kind: 'registered', token: 'abc' }, parentId: 1, slot: 0 }],
    [
      'bookmarks:drop',
      { source: { kind: 'registered', token: TOKEN.toUpperCase() }, parentId: 1, slot: 0 },
    ],
    [
      'bookmarks:drop',
      { source: { kind: 'registered', token: TOKEN, id: 7 }, parentId: 1, slot: 0 },
    ],
    ['bookmarks:drag-start', { id: 7 }],
    ['bookmarks:drag-start', { id: 0, token: TOKEN }],
    ['bookmarks:drag-start', { id: 7, token: `${TOKEN}0` }],
    ['bookmarks:drag-start', { id: 7, token: '00000000-0000-1000-8000-000000000000' }],
    ['bookmarks:drag-start', { id: 7, token: TOKEN, extra: 1 }],
    ['bookmarks:drag-end', {}],
    ['bookmarks:drag-end', { token: 42, settled: false }],
    ['bookmarks:drag-end', { token: TOKEN }],
    ['bookmarks:drag-end', { token: TOKEN, settled: 'yes' }],
    [
      'bookmarks:drop',
      {
        source: { kind: 'link', url: `https://a.example/${'x'.repeat(8192)}`, title: '' },
        parentId: 1,
        slot: 0,
      },
    ],
    [
      'bookmarks:drop',
      {
        source: { kind: 'link', url: 'https://a.example/', title: 'x'.repeat(1025) },
        parentId: 1,
        slot: 0,
      },
    ],
    ['bookmarks:list-subfolders', { parentId: 0 }],
    ['bookmarks:list-subfolders', { parentId: 9, after: -1 }],
    ['bookmarks:list-subfolders', { parentId: 9, after: 1.5 }],
    ['bookmarks:list-subfolders', { parentId: 9, limit: 10_000 }],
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
      ['bookmarks:export-html'],
      ['bookmarks:drop', { source: { kind: 'bookmark', id: 7 }, parentId: 9, slot: 0 }],
      ['bookmarks:drop', { source: { kind: 'registered', token: TOKEN }, parentId: 9, slot: 0 }],
      ['bookmarks:drag-start', { id: 7, token: TOKEN }],
      ['bookmarks:drag-end', { token: TOKEN, settled: true }],
      ['bookmarks:list-subfolders', { parentId: 9 }],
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
    // The browser UI cannot list or export; the bookmarks page cannot use the bar.
    for (const channel of [
      'bookmarks:list',
      'bookmarks:list-folder',
      'bookmarks:create-folder',
      'bookmarks:add',
      'bookmarks:export-html',
      'bookmarks:list-subfolders',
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
      ...Object.values(bookmarks).filter((value) => typeof value === 'function'),
      ...Object.values(transfer),
      ...Object.values(bookmarkBar),
    ]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })
})
