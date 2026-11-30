import { Star } from 'lucide-react'
import { cx } from '../../ui/cx'
import {
  closeBookmarkEditor,
  isBookmarkable,
  openBookmarkEditor,
  useBookmarkEditor,
} from '../state/bookmark-editor'
import { selectActiveTab, useTabs } from '../state/tabs'

/**
 * The star at the right end of the address bar: filled when the page is bookmarked. Clicking
 * it bookmarks the page (if needed) and opens the bookmark editor; clicking again closes it.
 */
export function BookmarkStar() {
  const tab = useTabs(selectActiveTab)
  const editing = useBookmarkEditor((s) => s.editor !== null && s.editor.tabId === tab?.id)
  if (!isBookmarkable(tab)) return null
  const bookmarked = tab.isBookmarked

  return (
    <button
      type="button"
      data-testid="bookmark-star"
      data-bookmarked={bookmarked}
      aria-label={bookmarked ? 'Edit bookmark' : 'Bookmark this tab'}
      aria-pressed={bookmarked}
      title={bookmarked ? 'Edit bookmark' : 'Bookmark this tab'}
      className={cx(
        '-mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-md',
        'transition-colors duration-100 hover:bg-surface-3',
        bookmarked ? 'text-accent' : 'text-text-subtle hover:text-text',
      )}
      onClick={() => {
        if (editing) closeBookmarkEditor()
        else openBookmarkEditor(tab)
      }}
    >
      <Star
        size={15}
        strokeWidth={1.75}
        aria-hidden="true"
        fill={bookmarked ? 'currentColor' : 'none'}
      />
    </button>
  )
}
