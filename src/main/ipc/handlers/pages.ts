import type { OpenDisposition } from '@shared/ipc/contract'
import { isOpenableUrl } from '@shared/security/openable-url'
import { IpcRejection, type IpcRouter } from '../router'

/** Opens `url` from the tab whose webContents is `tabContentsId`; false if there is no such tab. */
export type OpenFromTab = (
  tabContentsId: number,
  url: string,
  disposition: OpenDisposition,
) => boolean

/**
 * Links on internal pages (history and bookmark entries). Only web pages may be opened this
 * way: never internal pages, file:, javascript: or data: URLs, whatever the page sends.
 */
export function registerPageHandlers(
  router: IpcRouter,
  openFromTab: OpenFromTab,
  /** Whether the tab whose webContents is `tabContentsId` is in a private window. */
  isPrivateTab: (tabContentsId: number) => boolean = () => false,
): void {
  router.handle('pages:get-window-kind', (_request, { senderId }) => ({
    isPrivate: isPrivateTab(senderId),
  }))
  router.handle('pages:open-url', ({ url, disposition }, { senderId }) => {
    if (!/^https?:\/\//i.test(url) || !isOpenableUrl(url)) {
      throw new IpcRejection('invalid-request', 'only web pages can be opened')
    }
    if (!openFromTab(senderId, url, disposition)) {
      throw new IpcRejection('forbidden', 'the calling page is not a tab')
    }
  })
}
