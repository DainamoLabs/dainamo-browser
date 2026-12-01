import type { TabId } from '@shared/ipc/contract'
import { isOpenableUrl } from '@shared/security/openable-url'
import type { SearchEngine } from '@shared/search-engines'
import { NavigationRefused } from '../../tabs/errors'
import type { TabManager } from '../../tabs/tab-manager'
import { IpcRejection, type IpcRouter } from '../router'

/** Finds the TabManager of the window whose browser UI sent the call. */
export type TabManagerLookup = (browserUiContentsId: number) => TabManager | undefined

/** Shows the tab strip's context menu for `tabId` in the window of `browserUiContentsId`. */
export type TabContextMenu = (browserUiContentsId: number, tabId: TabId) => void

/**
 * Tab intents from the browser UI. Operations on tabs that no longer exist are no-ops: the
 * UI may act on a snapshot that is a frame old (e.g. closing a tab twice).
 */
export function registerTabHandlers(
  router: IpcRouter,
  lookup: TabManagerLookup,
  searchEngine: () => SearchEngine,
  showContextMenu: TabContextMenu,
): void {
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
    const id = managerFor(senderId).create({
      ...(url !== undefined && { url }),
      ...(request?.active !== undefined && { active: request.active }),
    })
    // A private window opens the regular profile's pages in a regular window (D-050).
    if (id === null) throw new IpcRejection('invalid-request', 'this page opened in another window')
    return id
  })

  router.handle('tabs:activate', ({ tabId }, { senderId }) => {
    managerFor(senderId).activate(tabId)
  })
  router.handle('tabs:close', ({ tabId }, { senderId }) => {
    managerFor(senderId).close(tabId)
  })
  router.handle('tabs:reload', ({ tabId, bypassCache }, { senderId }) => {
    managerFor(senderId).reload(tabId, bypassCache)
  })
  router.handle('tabs:navigate', ({ tabId, input }, { senderId }) => {
    try {
      managerFor(senderId).navigate(tabId, input)
    } catch (error) {
      if (error instanceof NavigationRefused) {
        throw new IpcRejection('invalid-request', 'this address cannot be opened')
      }
      throw error
    }
  })
  router.handle('tabs:go-back', ({ tabId }, { senderId }) => {
    managerFor(senderId).goBack(tabId)
  })
  router.handle('tabs:go-forward', ({ tabId }, { senderId }) => {
    managerFor(senderId).goForward(tabId)
  })
  router.handle('tabs:stop', ({ tabId }, { senderId }) => {
    managerFor(senderId).stop(tabId)
  })
  router.handle('tabs:resolve-external-request', ({ tabId, requestId, allow }, { senderId }) => {
    managerFor(senderId).resolveExternalRequest(tabId, requestId, allow)
  })
  router.handle('tabs:set-muted', ({ tabId, muted }, { senderId }) => {
    managerFor(senderId).setMuted(tabId, muted)
  })
  router.handle('tabs:zoom', ({ tabId, direction }, { senderId }) => {
    managerFor(senderId).zoom(tabId, direction)
  })
  router.handle('search:get-engine', () => {
    const { id, name, template } = searchEngine()
    return { id, name, template }
  })
  router.handle('tabs:move', ({ tabId, toIndex }, { senderId }) => {
    managerFor(senderId).move(tabId, toIndex)
  })
  router.handle('tabs:show-context-menu', ({ tabId }, { senderId }) => {
    // Only tabs of the sender's own window.
    if (managerFor(senderId).has(tabId)) showContextMenu(senderId, tabId)
  })
  router.handle('layout:set-content-insets', (insets, { senderId }) => {
    managerFor(senderId).setInsets(insets)
  })
}
