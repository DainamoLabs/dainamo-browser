import type { TabManager } from '../../tabs/tab-manager'
import type { IpcRouter } from '../router'
import type { TabManagerLookup } from './tabs'

/**
 * The find bar's intents (docs/architecture.md, "Find in page"). Opening is a command
 * (Cmd/Ctrl+F); these act on a tab of the sender's window. Tabs that no longer exist are
 * ignored, like other tab intents.
 */
export function registerFindHandlers(router: IpcRouter, lookup: TabManagerLookup): void {
  const managerFor = (senderId: number): TabManager => {
    const manager = lookup(senderId)
    if (manager === undefined) throw new Error(`no tab manager for webContents ${senderId}`)
    return manager
  }

  router.handle('find:set-query', ({ tabId, query }, { senderId }) => {
    managerFor(senderId).setFindQuery(tabId, query)
  })
  router.handle('find:step', ({ tabId, direction }, { senderId }) => {
    managerFor(senderId).stepFind(tabId, direction)
  })
  router.handle('find:close', ({ tabId }, { senderId }) => {
    managerFor(senderId).closeFind(tabId)
  })
}
