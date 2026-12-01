import type { ReactNode } from 'react'
import type { TabState } from '@shared/ipc/contract'
import { dragEndOf } from '../../ui/internal-drag'
import { endInternalDrag, startInternalDrag } from '../state/bar-drop'
import { isBookmarkable } from '../state/bookmark-editor'
import { linkHtml } from './bar-drop'

/**
 * The address bar's page icon as a drag source (D-075): dropped on the bookmarks bar, the
 * tab's page is bookmarked there (main reads the tab's committed URL and title; the bar only
 * names the tab). Elsewhere it is a link to the page, as in Chrome. Only committed web pages
 * can be dragged; while the user edits the address, `tab` is null.
 */
export function PageIconDrag({
  tab,
  children,
}: {
  readonly tab: TabState | null
  readonly children: ReactNode
}) {
  if (!isBookmarkable(tab)) return <>{children}</>
  const { id, url, title } = tab
  return (
    <span
      draggable
      data-testid="page-icon-drag"
      className="flex shrink-0 cursor-grab items-center"
      onDragStart={(event) => {
        startInternalDrag({ kind: 'tab', tabId: id }, event.dataTransfer)
        event.dataTransfer.effectAllowed = 'copyLink'
        event.dataTransfer.setData('text/uri-list', url)
        event.dataTransfer.setData('text/plain', url)
        // A link with the page's title, as Chrome writes it: another window's bar (or an app)
        // keeps the title. Built as text: the title is escaped, never parsed here.
        event.dataTransfer.setData('text/html', linkHtml(url, title))
      }}
      onDragEnd={(event) => {
        endInternalDrag(dragEndOf(event.dataTransfer))
      }}
    >
      {children}
    </span>
  )
}
