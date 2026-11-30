import { isOpenableUrl } from '@shared/security/openable-url'
import type { TabManager } from '../../tabs/tab-manager'
import { IpcRejection, type IpcRouter } from '../router'

/** Finds the TabManager of the window whose browser UI sent the call. */
export type TabManagerLookup = (browserUiContentsId: number) => TabManager | undefined

/**
 * Tab intents from the browser UI. Operations on tabs that no longer exist are no-ops: the
 * UI may act on a snapshot that is a frame old (e.g. closing a tab twice).
 */
export function registerTabHandlers(router: IpcRouter, lookup: TabManagerLookup): void {
  const managerFor = (senderId: number): TabManager => {
    const manager = lookup(senderId)
    if (manager === undefined) throw new Error(`no tab manager for webContents ${senderId}`)
    return manager
  }

  router.handle('tabs:get-state', (_request, { senderId }) => managerFor(senderId).snapshot())

  router.handle('tabs:create', (request, { senderId }) => {
    const url = request?.url
    if (url !== undefined && !isOpenableUrl(url)) {
      throw new IpcRejection('invalid-request', 'this URL cannot be opened in a tab')
    }
    return managerFor(senderId).create({
      ...(url !== undefined && { url }),
      ...(request?.active !== undefined && { active: request.active }),
    })
  })

  router.handle('tabs:activate', ({ tabId }, { senderId }) => {
    managerFor(senderId).activate(tabId)
  })
  router.handle('tabs:close', ({ tabId }, { senderId }) => {
    managerFor(senderId).close(tabId)
  })
  router.handle('tabs:reload', ({ tabId }, { senderId }) => {
    managerFor(senderId).reload(tabId)
  })
  router.handle('tabs:move', ({ tabId, toIndex }, { senderId }) => {
    managerFor(senderId).move(tabId, toIndex)
  })
  router.handle('layout:set-content-insets', (insets, { senderId }) => {
    managerFor(senderId).setInsets(insets)
  })
}
