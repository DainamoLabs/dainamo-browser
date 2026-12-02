import type { InternalHost } from '@shared/internal-url'

/** Document titles of internal pages, shown in the tab strip. */
export const PAGE_TITLES: Readonly<Record<InternalHost, string>> = {
  newtab: 'New Tab',
  settings: 'Settings',
  history: 'History',
  bookmarks: 'Bookmarks',
  downloads: 'Downloads',
  passwords: 'Passwords',
}
