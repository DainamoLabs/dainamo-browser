import type { InternalHost } from '@shared/internal-url'
import { BookmarksPage } from './bookmarks/BookmarksPage'
import { PlaceholderPage } from './components/PlaceholderPage'
import { HistoryPage } from './history/HistoryPage'
import { NewTabPage } from './newtab/NewTabPage'
import { SettingsPage } from './settings/SettingsPage'
import { PAGE_TITLES } from './page-titles'

/** Routes an internal page by its host (dainamo://<host>/). */
export function App({ host }: { readonly host: InternalHost | null }) {
  switch (host) {
    case 'history':
      return <HistoryPage />
    case 'bookmarks':
      return <BookmarksPage />
    case 'newtab':
      return <NewTabPage />
    case 'settings':
      return <SettingsPage />
    case 'downloads':
      return <PlaceholderPage title={PAGE_TITLES[host]} />
    case null:
      return null
  }
}
