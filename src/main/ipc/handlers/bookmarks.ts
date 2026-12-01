import { BOOKMARK_LIST_PAGE, FOLDER_TREE_PAGE, indexForSlot } from '@shared/bookmarks'
import type { TabId } from '@shared/ipc/contract'
import { BarItemGoneError, type BookmarkBar } from '../../bookmarks/bookmark-bar'
import {
  DragSenderGoneError,
  DragTokenTakenError,
  type BookmarkDragRegistry,
} from '../../bookmarks/bookmark-drags'
import type { BookmarkTransfer } from '../../bookmarks/bookmark-transfer'
import {
  BookmarkNotFoundError,
  BookmarkTreeError,
  InvalidBookmarkUrlError,
  type BookmarkService,
  type TreeFolder,
} from '../../services/bookmarks'
import { NavigationRefused } from '../../tabs/errors'
import { IpcRejection, type IpcRouter } from '../router'

/** The committed page of a tab in the calling browser UI's window, if the tab exists. */
export type TabPageLookup = (
  browserUiContentsId: number,
  tabId: TabId,
) => { readonly url: string; readonly title: string; readonly failed: boolean } | undefined

export interface BookmarkHandlerDeps {
  readonly bookmarks: Pick<
    BookmarkService,
    | 'list'
    | 'bookmarkPage'
    | 'update'
    | 'remove'
    | 'folders'
    | 'children'
    | 'path'
    | 'node'
    | 'createFolder'
    | 'addBookmark'
    | 'move'
    | 'contentsOf'
    | 'childCount'
    | 'roots'
    | 'rootFolders'
    | 'subfolders'
    | 'subfolderCount'
  >
  readonly tabPage: TabPageLookup
  readonly transfer: BookmarkTransfer
  readonly bar: Pick<
    BookmarkBar,
    'state' | 'open' | 'showFolderMenu' | 'showOverflow' | 'showContextMenu'
  >
  /** Bookmark drags in progress, by their per-drag token (D-084). */
  readonly drags: Pick<BookmarkDragRegistry, 'start' | 'end' | 'take'>
}

const TREE_ERRORS: Readonly<Record<BookmarkTreeError['code'], string>> = {
  'not-found': 'no such bookmark or folder',
  'not-a-folder': 'that is not a folder',
  root: 'the bookmarks bar and other bookmarks cannot be moved or deleted',
  cycle: 'a folder cannot go inside itself',
  'too-deep': 'folders cannot be nested that deep',
  'too-many': 'there are too many bookmarks',
  'empty-name': 'a folder needs a name',
}

/**
 * Bookmarks: the star, its editor and the bookmarks bar in the browser UI, and
 * dainamo://bookmarks. Service errors that describe a bad request become `invalid-request`
 * rejections with a user-safe message.
 */
export function registerBookmarkHandlers(router: IpcRouter, deps: BookmarkHandlerDeps): void {
  const { bookmarks, tabPage, transfer, bar, drags } = deps

  const rejectBadRequests = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof InvalidBookmarkUrlError) {
        throw new IpcRejection('invalid-request', 'only web pages can be bookmarked')
      }
      if (error instanceof BookmarkNotFoundError || error instanceof BarItemGoneError) {
        throw new IpcRejection('invalid-request', 'no such bookmark')
      }
      if (error instanceof BookmarkTreeError) {
        throw new IpcRejection('invalid-request', TREE_ERRORS[error.code])
      }
      if (error instanceof NavigationRefused) {
        throw new IpcRejection('invalid-request', 'only web pages open from bookmarks')
      }
      throw error
    }
  }

  router.handle('bookmarks:list', () => bookmarks.list())

  router.handle('bookmarks:bookmark-tab', ({ tabId, url }, { senderId }) => {
    const page = tabPage(senderId, tabId)
    if (page === undefined) throw new IpcRejection('invalid-request', 'no such tab')
    if (page.failed) throw new IpcRejection('invalid-request', 'the page did not load')
    if (page.url !== url) throw new IpcRejection('invalid-request', 'the tab shows another page')
    return rejectBadRequests(async () => {
      const { bookmark, created } = await bookmarks.bookmarkPage(page.url, page.title)
      const parentId = (await bookmarks.node(bookmark.id))?.parentId ?? null
      if (parentId === null) throw new BookmarkNotFoundError(bookmark.id)
      return { bookmark, created, folderId: parentId }
    })
  })

  router.handle('bookmarks:update', ({ id, title, url }) =>
    rejectBadRequests(() =>
      bookmarks.update(id, {
        ...(title !== undefined && { title }),
        ...(url !== undefined && { url }),
      }),
    ),
  )

  router.handle('bookmarks:remove', async ({ id }) => {
    await bookmarks.remove(id)
  })

  router.handle('bookmarks:get-folders', () => bookmarks.folders())

  router.handle('bookmarks:list-folder', ({ folderId, offset = 0 }) =>
    rejectBadRequests(async () => {
      const folder = await bookmarks.node(folderId)
      if (folder?.kind !== 'folder') throw new BookmarkNotFoundError(folderId)
      const [path, children, total] = await Promise.all([
        bookmarks.path(folderId),
        bookmarks.children(folderId, BOOKMARK_LIST_PAGE, offset),
        bookmarks.childCount(folderId),
      ])
      return { folder, path, children, total }
    }),
  )

  router.handle('bookmarks:get-contents', ({ id }) =>
    rejectBadRequests(() => bookmarks.contentsOf(id)),
  )

  router.handle('bookmarks:create-folder', ({ parentId, title, index }) =>
    rejectBadRequests(() => bookmarks.createFolder(parentId, title, index)),
  )

  router.handle('bookmarks:add', ({ parentId, url, title, index }) =>
    rejectBadRequests(() => bookmarks.addBookmark(parentId, url, title, index)),
  )

  router.handle('bookmarks:move', ({ id, parentId, index }, { surface }) =>
    rejectBadRequests(() =>
      // From the browser UI, the move is the star editor's folder choice (D-054).
      bookmarks.move(id, parentId, index, { remember: surface.kind === 'chrome' }),
    ),
  )

  /** The node `id`, which was just added or moved. */
  const nodeOrThrow = async (id: number) => {
    const node = await bookmarks.node(id)
    if (node === null) throw new BookmarkNotFoundError(id)
    return node
  }

  router.handle('bookmarks:drag-start', ({ id, token }, { senderId, surface }) =>
    rejectBadRequests(async () => {
      const node = await nodeOrThrow(id)
      // Roots never move, so they are never dragged.
      if (node.root !== null) throw new BookmarkTreeError('root')
      // The bar drags only its own items.
      if (surface.kind === 'chrome' && node.parentId !== bookmarks.roots.bar) {
        throw new IpcRejection('invalid-request', 'the bar drags only its own items')
      }
      try {
        drags.start(senderId, token, id)
      } catch (error) {
        if (error instanceof DragTokenTakenError || error instanceof DragSenderGoneError) {
          throw new IpcRejection('invalid-request', error.message)
        }
        throw error
      }
    }),
  )

  router.handle('bookmarks:drag-end', ({ token, settled }, { senderId }) => {
    drags.end(senderId, token, settled)
  })

  /** A bookmark moved into `parentId` at `slot` (counted before the move). */
  const moveToSlot = async (id: number, parentId: number, slot: number) => {
    const node = await nodeOrThrow(id)
    return bookmarks.move(id, parentId, indexForSlot(node, parentId, slot))
  }

  router.handle('bookmarks:drop', ({ source, parentId, slot }, { senderId, surface }) =>
    rejectBadRequests(async () => {
      const parent = await bookmarks.node(parentId)
      if (parent?.kind !== 'folder') throw new BookmarkNotFoundError(parentId)
      if (surface.kind === 'chrome') {
        // The bar takes drops on itself and on the folders it shows (D-075).
        const { bar: barRoot } = bookmarks.roots
        if (parent.id !== barRoot && parent.parentId !== barRoot) {
          throw new IpcRejection('invalid-request', 'drops go onto the bookmarks bar')
        }
      } else if (source.kind !== 'bookmark' && source.kind !== 'registered') {
        throw new IpcRejection('invalid-request', 'only bookmarks can be dropped here')
      }
      switch (source.kind) {
        case 'bookmark':
          return moveToSlot(source.id, parentId, slot)
        case 'registered': {
          // A bookmark drag the bar or the bookmarks page started, in any window (D-084):
          // the token is used up whatever happens next.
          const id = drags.take(source.token)
          if (id === null) throw new IpcRejection('invalid-request', 'that drag is over')
          return moveToSlot(id, parentId, slot)
        }
        case 'tab': {
          // The tab's committed page, read here: the UI only names the tab.
          const page = tabPage(senderId, source.tabId)
          if (page === undefined) throw new IpcRejection('invalid-request', 'no such tab')
          if (page.failed) throw new IpcRejection('invalid-request', 'the page did not load')
          const added = await bookmarks.addBookmark(parentId, page.url, page.title, slot)
          return nodeOrThrow(added.id)
        }
        case 'link': {
          // Untrusted (a page's link): web URLs only, the title cleaned (D-058).
          const added = await bookmarks.addBookmark(parentId, source.url, source.title, slot)
          return nodeOrThrow(added.id)
        }
      }
    }),
  )

  const treeFolder = ({ node, hasSubfolders }: TreeFolder) => ({ ...node, hasSubfolders })

  router.handle('bookmarks:list-subfolders', ({ parentId, after }) =>
    rejectBadRequests(async () => {
      if (parentId === undefined) {
        const roots = await bookmarks.rootFolders()
        return {
          folders: roots.map(treeFolder),
          total: roots.length,
          next: null,
          restarted: false,
        }
      }
      // Keyset paging on the last folder the page has, at its position now: positions are
      // dense and shift when folders are added, moved or removed (D-076). If that folder is
      // gone or elsewhere, the branch starts again.
      let from: number | undefined
      let restarted = false
      if (after !== undefined) {
        const anchor = await bookmarks.node(after)
        if (anchor?.kind === 'folder' && anchor.parentId === parentId) from = anchor.position
        else restarted = true
      }
      const [page, total] = await Promise.all([
        bookmarks.subfolders(parentId, FOLDER_TREE_PAGE + 1, from),
        bookmarks.subfolderCount(parentId),
      ])
      const shown = page.slice(0, FOLDER_TREE_PAGE)
      const last = shown.at(-1)
      const next = page.length > FOLDER_TREE_PAGE && last !== undefined ? last.node.id : null
      return { folders: shown.map(treeFolder), total, next, restarted }
    }),
  )
  router.handle('bookmarks:export-html', (_request, { senderId }) => transfer.exportHtml(senderId))

  router.handle('bookmarks:get-bar', () => bar.state())
  router.handle('bookmarks:open', ({ id, disposition }, { senderId }) =>
    rejectBadRequests(() => bar.open(senderId, id, disposition)),
  )
  router.handle('bookmarks:show-folder-menu', ({ id, anchor }, { senderId }) =>
    rejectBadRequests(() => bar.showFolderMenu(senderId, id, anchor)),
  )
  router.handle('bookmarks:show-bar-overflow', ({ fromIndex, anchor }, { senderId }) =>
    bar.showOverflow(senderId, fromIndex, anchor),
  )
  router.handle('bookmarks:show-context-menu', ({ id, anchor }, { senderId }) =>
    rejectBadRequests(() => bar.showContextMenu(senderId, id, anchor)),
  )
}
