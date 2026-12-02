import type { AuthCredentials, AuthRequest, TabId } from '@shared/ipc/contract'
import type { TabManager } from '../../tabs/tab-manager'
import type { IpcRouter } from '../router'

/** The tab manager of the window whose browser UI sent the call. */
export type AuthManagerLookup = (
  browserUiContentsId: number,
) => Pick<TabManager, 'resolveAuthRequest' | 'authRequestOf' | 'contentsIdOf'> | undefined

/**
 * Told when the user signs in to a site's prompt with typed credentials, before they are
 * sent, so the password manager can offer to save them once the page loads (D17).
 */
export type AuthAnsweredHook = (
  contentsId: number,
  tabId: TabId,
  request: AuthRequest,
  credentials: AuthCredentials,
) => void

/**
 * The sign-in prompt's answer (D-046): browser UI only, for a tab of the sender's window and
 * the prompt id it shows. The credentials are handed to the waiting request and never
 * logged or sent anywhere else by Dainamo; the password manager may offer to save them
 * (D17), and stores them only if the user says so.
 */
export function registerAuthHandlers(
  router: IpcRouter,
  lookup: AuthManagerLookup,
  answered?: AuthAnsweredHook,
): void {
  router.handle('auth:resolve-request', ({ tabId, requestId, credentials }, { senderId }) => {
    const manager = lookup(senderId)
    if (manager === undefined) throw new Error(`no tab manager for webContents ${senderId}`)
    const request = manager.authRequestOf(tabId)
    const contentsId = manager.contentsIdOf(tabId)
    if (
      answered !== undefined &&
      credentials !== null &&
      request?.id === requestId &&
      contentsId !== undefined
    ) {
      answered(contentsId, tabId, request, credentials)
    }
    manager.resolveAuthRequest(tabId, requestId, credentials)
  })
}
