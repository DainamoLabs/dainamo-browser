import { isAdblockSite } from '@shared/adblock'
import type { AdblockListsState, AdblockTabState, TabId } from '@shared/ipc/contract'
import type { AdblockExceptions } from '../../adblock/exceptions'
import { IpcRejection, type IpcRouter } from '../router'

export interface AdblockHandlerDeps {
  /** The shield of tab `tabId` in the window whose browser UI is `uiId`; undefined if none. */
  readonly tabState: (uiId: number, tabId: TabId) => AdblockTabState | undefined
  /**
   * Allows or blocks ads again on the site of tab `tabId` (window `uiId`) and reloads it.
   * Resolves with its new state; undefined if the tab is not in that window or not a web page.
   */
  readonly setTabAllowed: (
    uiId: number,
    tabId: TabId,
    allowed: boolean,
  ) => Promise<AdblockTabState | undefined>
  /** The profile's exceptions (Settings never sees private windows'). */
  readonly exceptions: Pick<AdblockExceptions, 'list' | 'setAllowed'>
  readonly lists: () => AdblockListsState
}

/**
 * Ad and tracker blocking (D15). The shield (browser UI) names tabs of its own window; the
 * site of an exception is read from the tab by main. Settings lists and removes the profile's
 * exceptions and shows the lists in use. The contract restricts each channel to its surface.
 */
export function registerAdblockHandlers(router: IpcRouter, deps: AdblockHandlerDeps): void {
  router.handle('adblock:get-tab-state', ({ tabId }, { senderId }) => {
    const state = deps.tabState(senderId, tabId)
    if (state === undefined) throw new IpcRejection('invalid-request', 'no such tab')
    return state
  })
  router.handle('adblock:set-site-allowed', async ({ tabId, allowed }, { senderId }) => {
    const state = await deps.setTabAllowed(senderId, tabId, allowed)
    if (state === undefined) throw new IpcRejection('invalid-request', 'not a web page tab')
    return state
  })
  router.handle('adblock:list-exceptions', () =>
    deps.exceptions.list().map(({ site, addedAt }) => ({ site, addedAt })),
  )
  router.handle('adblock:remove-exception', async ({ site }) => {
    if (!isAdblockSite(site)) throw new IpcRejection('invalid-request', 'not a site')
    await deps.exceptions.setAllowed(site, false)
  })
  router.handle('adblock:get-lists', () => deps.lists())
}
