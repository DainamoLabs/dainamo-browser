import type { TabId } from '@shared/ipc/contract'
import {
  BookmarkNotFoundError,
  InvalidBookmarkUrlError,
  type BookmarkService,
} from '../../services/bookmarks'
import { IpcRejection, type IpcRouter } from '../router'

/** The committed page of a tab in the calling browser UI's window, if the tab exists. */
export type TabPageLookup = (
  browserUiContentsId: number,
  tabId: TabId,
) => { readonly url: string; readonly title: string; readonly failed: boolean } | undefined

/**
 * Bookmarks: the star and its editor in the browser UI, and dainamo://bookmarks. Service
 * errors that describe a bad request become `invalid-request` rejections.
 */
export function registerBookmarkHandlers(
  router: IpcRouter,
  bookmarks: Pick<BookmarkService, 'list' | 'bookmarkPage' | 'update' | 'remove'>,
  tabPage: TabPageLookup,
): void {
  const rejectBadRequests = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof InvalidBookmarkUrlError) {
        throw new IpcRejection('invalid-request', 'only web pages can be bookmarked')
      }
      if (error instanceof BookmarkNotFoundError) {
        throw new IpcRejection('invalid-request', 'no such bookmark')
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
    return rejectBadRequests(() => bookmarks.bookmarkPage(page.url, page.title))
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
}
