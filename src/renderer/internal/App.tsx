import type { InternalHost } from '@shared/internal-url'
import { DainamoMark } from '../ui/brand/DainamoMark'
import { BookmarksPage } from './bookmarks/BookmarksPage'
import { PlaceholderPage } from './components/PlaceholderPage'
import { HistoryPage } from './history/HistoryPage'
import { PAGE_TITLES } from './page-titles'

/** Routes an internal page by its host (dainamo://<host>/). */
export function App({ host }: { readonly host: InternalHost | null }) {
  switch (host) {
    case 'history':
      return <HistoryPage />
    case 'bookmarks':
      return <BookmarksPage />
    case 'newtab':
      return <NewTabPlaceholder />
    case 'settings':
    case 'downloads':
      return <PlaceholderPage title={PAGE_TITLES[host]} />
    case null:
      return null
  }
}

/** The new-tab page arrives in M6; until then, a quiet mark. */
function NewTabPlaceholder() {
  return (
    <main className="flex h-full flex-col items-center justify-center gap-3">
      <DainamoMark size={40} className="opacity-80" />
      <span className="text-[13px] text-text-subtle">Dainamo</span>
    </main>
  )
}
