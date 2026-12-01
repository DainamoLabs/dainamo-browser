import type { DownloadManager } from '../../downloads/download-manager'
import { IpcRejection, type IpcRouter } from '../router'

export type DownloadListAccess = Pick<
  DownloadManager,
  'list' | 'cancel' | 'pause' | 'resume' | 'showInFolder' | 'remove' | 'clear' | 'summary'
>

export interface DownloadHandlerDeps {
  /**
   * The downloads the sender (a browser UI, or a downloads page) sees: a private window's
   * are its private session's (D-051), every other window's are the profile's.
   */
  readonly downloadsFor: (senderId: number) => DownloadListAccess
  /** Shows the downloads page in the window whose browser UI is `uiContentsId`. */
  readonly showPage: (uiContentsId: number) => void
}

/**
 * dainamo://downloads acts on downloads by id; the browser UI reads the summary for its
 * toolbar button. No channel takes a path: "show in folder" uses the path main stored.
 */
export function registerDownloadHandlers(router: IpcRouter, deps: DownloadHandlerDeps): void {
  const ensure = (done: boolean, what: string) => {
    if (!done) throw new IpcRejection('invalid-request', `no download in progress to ${what}`)
  }

  const of = deps.downloadsFor
  router.handle('downloads:list', (_request, { senderId }) => of(senderId).list())
  router.handle('downloads:cancel', ({ id }, { senderId }) => {
    ensure(of(senderId).cancel(id), 'cancel')
  })
  router.handle('downloads:pause', ({ id }, { senderId }) => {
    ensure(of(senderId).pause(id), 'pause')
  })
  router.handle('downloads:resume', ({ id }, { senderId }) => {
    ensure(of(senderId).resume(id), 'resume')
  })
  router.handle('downloads:show-in-folder', async ({ id }, { senderId }) => {
    const outcome = await of(senderId).showInFolder(id)
    if (outcome === undefined) {
      throw new IpcRejection('invalid-request', 'no completed download with that id')
    }
    return outcome
  })
  router.handle('downloads:remove', async ({ id }, { senderId }) => {
    if (!(await of(senderId).remove(id))) {
      throw new IpcRejection('invalid-request', 'no finished download with that id')
    }
  })
  router.handle('downloads:clear', (_request, { senderId }) => of(senderId).clear())
  router.handle('downloads:get-summary', (_request, { senderId }) => of(senderId).summary())
  router.handle('downloads:show-page', (_request, { senderId }) => {
    deps.showPage(senderId)
  })
}
