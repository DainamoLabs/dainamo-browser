import type { InternalHost } from '@shared/internal-url'
import { BookmarksPage } from './bookmarks/BookmarksPage'
import { DownloadsPage } from './downloads/DownloadsPage'
import { HistoryPage } from './history/HistoryPage'
import { NewTabPage } from './newtab/NewTabPage'
import { PasswordsPage } from './passwords/PasswordsPage'
import { PrivateNewTabPage } from './newtab/PrivateNewTabPage'
import { SettingsPage } from './settings/SettingsPage'
import { useIsPrivateWindow } from './use-window-kind'

/** Routes an internal page by its host (dainamo://<host>/). */
export function App({ host }: { readonly host: InternalHost | null }) {
  switch (host) {
    case 'history':
      return <HistoryPage />
    case 'bookmarks':
      return <BookmarksPage />
    case 'newtab':
      return <NewTabRoute />
    case 'settings':
      return <SettingsPage />
    case 'downloads':
      return <DownloadsPage />
    case 'passwords':
      return <PasswordsPage />
    case null:
      return null
  }
}

/** A private window's new-tab page explains private browsing instead (D-050). */
function NewTabRoute() {
  const isPrivate = useIsPrivateWindow()
  if (isPrivate === null) return null
  return isPrivate ? <PrivateNewTabPage /> : <NewTabPage />
}
