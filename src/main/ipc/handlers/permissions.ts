import { isPermissionOrigin } from '@shared/permissions'
import type { SitePermissionService } from '../../services/site-permissions'
import type { TabManager } from '../../tabs/tab-manager'
import { IpcRejection, type IpcRouter } from '../router'

export interface PermissionHandlerDeps {
  readonly sitePermissions: Pick<SitePermissionService, 'list' | 'revoke'>
  /** The tab manager of the window whose browser UI sent the call. */
  readonly managerOf: (
    browserUiContentsId: number,
  ) => Pick<TabManager, 'resolvePermissionRequest'> | undefined
}

/**
 * Site permissions (D-032): the browser UI answers prompts; dainamo://settings lists and
 * revokes remembered decisions. The contract restricts each channel to its surface.
 */
export function registerPermissionHandlers(router: IpcRouter, deps: PermissionHandlerDeps): void {
  router.handle('permissions:resolve-request', ({ tabId, requestId, allow }, { senderId }) => {
    const manager = deps.managerOf(senderId)
    if (manager === undefined) throw new Error(`no tab manager for webContents ${senderId}`)
    manager.resolvePermissionRequest(tabId, requestId, allow)
  })

  router.handle('permissions:list', () =>
    deps.sitePermissions.list().map(({ origin, permission, decision, updatedAt }) => ({
      origin,
      permission,
      decision,
      updatedAt,
    })),
  )

  router.handle('permissions:revoke', async ({ origin, permission }) => {
    if (!isPermissionOrigin(origin)) throw new IpcRejection('invalid-request', 'not a site origin')
    await deps.sitePermissions.revoke(origin, permission)
  })
}
