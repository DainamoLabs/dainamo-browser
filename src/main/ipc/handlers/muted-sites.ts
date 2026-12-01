import { isMuteOrigin, type MutedSites } from '../../services/muted-sites'
import { IpcRejection, type IpcRouter } from '../router'

/**
 * Muted sites (D-067) for dainamo://settings: the list, and unmuting a site. Muting happens
 * in the tab menu (main). The contract restricts both channels to the settings page.
 */
export function registerMutedSiteHandlers(
  router: IpcRouter,
  mutedSites: Pick<MutedSites, 'list' | 'setMuted'>,
): void {
  router.handle('muted-sites:list', () =>
    mutedSites.list().map(({ origin, mutedAt }) => ({ origin, mutedAt })),
  )
  router.handle('muted-sites:remove', async ({ origin }) => {
    if (!isMuteOrigin(origin)) throw new IpcRejection('invalid-request', 'not a site origin')
    await mutedSites.setMuted(origin, false)
  })
}
