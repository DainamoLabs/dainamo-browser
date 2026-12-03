import type { TabManager } from '../../tabs/tab-manager'
import { isOfferableUrl, type OrganizerTab } from './organize-request'
import type { OrganizerWindow } from './tab-organizer'

/** What the organizer reads and changes of a window's tabs (its `TabManager`). */
export type OrganizerTabManager = Pick<
  TabManager,
  | 'isPrivate'
  | 'tabIds'
  | 'has'
  | 'isPinned'
  | 'groupOf'
  | 'contentsIdOf'
  | 'pageOf'
  | 'createGroup'
>

/** A window's tabs as the organizer sees them, read from main's own tab state. */
export function organizerWindowOf(manager: OrganizerTabManager): OrganizerWindow {
  const tab = (tabId: number): OrganizerTab | undefined => {
    if (!manager.has(tabId)) return undefined
    const page = manager.pageOf(tabId)
    return {
      tabId,
      contentsId: manager.contentsIdOf(tabId) ?? null,
      // An error page's title is Dainamo's or the failed URL's, never the site's: none.
      title: page === undefined || page.failed ? '' : page.title,
      url: page?.url ?? '',
      pinned: manager.isPinned(tabId),
      grouped: manager.groupOf(tabId) !== null,
    }
  }
  return {
    isPrivate: manager.isPrivate,
    tabs: () => manager.tabIds.flatMap((id) => tab(id) ?? []),
    tab,
    createGroup: (tabIds, visual) => manager.createGroup(tabIds, visual),
  }
}

/** How many of a window's tabs the organizer could offer (the menu item's enabled state). */
export function organizableCount(
  manager: Pick<OrganizerTabManager, 'tabIds' | 'isPinned' | 'groupOf' | 'pageOf'>,
): number {
  return manager.tabIds.filter(
    (id) =>
      !manager.isPinned(id) &&
      manager.groupOf(id) === null &&
      isOfferableUrl(manager.pageOf(id)?.url ?? ''),
  ).length
}
