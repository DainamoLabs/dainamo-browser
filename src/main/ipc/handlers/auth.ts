import type { TabManager } from '../../tabs/tab-manager'
import type { IpcRouter } from '../router'

/** The tab manager of the window whose browser UI sent the call. */
export type AuthManagerLookup = (
  browserUiContentsId: number,
) => Pick<TabManager, 'resolveAuthRequest'> | undefined

/**
 * The sign-in prompt's answer (D-046): browser UI only, for a tab of the sender's window and
 * the prompt id it shows. The credentials are handed to the waiting request and never
 * stored, logged or sent anywhere else by Dainamo.
 */
export function registerAuthHandlers(router: IpcRouter, lookup: AuthManagerLookup): void {
  router.handle('auth:resolve-request', ({ tabId, requestId, credentials }, { senderId }) => {
    const manager = lookup(senderId)
    if (manager === undefined) throw new Error(`no tab manager for webContents ${senderId}`)
    manager.resolveAuthRequest(tabId, requestId, credentials)
  })
}
