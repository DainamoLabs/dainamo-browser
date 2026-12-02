import { isLoginOrigin } from '@shared/passwords'
import type { PasswordManager } from '../../passwords/password-manager'
import { IpcRejection, type IpcRouter } from '../router'

/** What the handlers use of the password manager (a fake in tests). */
export type PasswordHandlerDeps = Pick<
  PasswordManager,
  | 'tabState'
  | 'resolveOffer'
  | 'accounts'
  | 'fill'
  | 'authSaved'
  | 'authSignIn'
  | 'status'
  | 'list'
  | 'reveal'
  | 'copy'
  | 'edit'
  | 'remove'
  | 'neverSaved'
  | 'removeNeverSaved'
  | 'exportCsv'
  | 'importCsv'
>

/**
 * The password manager's IPC (D17). The browser UI names tabs of its own window (main reads
 * each tab's origin itself) and never receives a password. dainamo://passwords alone lists,
 * reveals, copies, edits, removes, exports and imports; reveal, copy and export
 * re-authenticate first (D-107). The contract restricts each channel to its surface.
 */
export function registerPasswordHandlers(router: IpcRouter, deps: PasswordHandlerDeps): void {
  router.handle('passwords:get-tab-state', ({ tabId }, { senderId }) => {
    const state = deps.tabState(senderId, tabId)
    if (state === undefined) throw new IpcRejection('invalid-request', 'no such tab')
    return state
  })
  router.handle('passwords:resolve-offer', async ({ tabId, offerId, action }, { senderId }) => {
    await deps.resolveOffer(senderId, tabId, offerId, action)
  })
  router.handle('passwords:accounts', async ({ tabId }, { senderId }) => {
    const accounts = await deps.accounts(senderId, tabId)
    if (accounts === undefined) throw new IpcRejection('invalid-request', 'no such tab')
    return accounts
  })
  router.handle('passwords:fill', async ({ tabId, loginId }, { senderId }) => ({
    outcome: await deps.fill(senderId, tabId, loginId),
  }))
  router.handle('passwords:auth-saved', ({ tabId, requestId }, { senderId }) =>
    deps.authSaved(senderId, tabId, requestId),
  )
  router.handle('passwords:auth-sign-in', async ({ tabId, requestId, loginId }, { senderId }) => {
    await deps.authSignIn(senderId, tabId, requestId, loginId)
  })
  router.handle('passwords:status', () => deps.status())
  router.handle('passwords:list', () => deps.list())
  router.handle('passwords:reveal', ({ id }, { senderId }) => deps.reveal(senderId, id))
  router.handle('passwords:copy', async ({ id }, { senderId }) => ({
    outcome: await deps.copy(senderId, id),
  }))
  router.handle('passwords:edit', async ({ id, username, password }) => ({
    outcome: await deps.edit(id, {
      ...(username !== undefined && { username }),
      ...(password !== undefined && { password }),
    }),
  }))
  router.handle('passwords:remove', async ({ id }) => {
    await deps.remove(id)
  })
  router.handle('passwords:list-never-saved', () => deps.neverSaved())
  router.handle('passwords:remove-never-saved', async ({ origin }) => {
    if (!isLoginOrigin(origin)) throw new IpcRejection('invalid-request', 'not an origin')
    await deps.removeNeverSaved(origin)
  })
  router.handle('passwords:export', (_request, { senderId }) => deps.exportCsv(senderId))
  router.handle('passwords:import', (_request, { senderId }) => deps.importCsv(senderId))
}
