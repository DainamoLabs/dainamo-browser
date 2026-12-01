import { useEffect, useId, useRef } from 'react'
import { Star } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import {
  closeBookmarkEditor,
  isBookmarkable,
  moveEditedBookmark,
  openBookmarkEditor,
  removeEditedBookmark,
  setBookmarkTitleDraft,
  useBookmarkEditor,
} from '../state/bookmark-editor'
import { selectActiveTab, useTabs, whenActive } from '../state/tabs'
import { BookmarkFolderPicker } from './BookmarkFolderPicker'

/**
 * Edits the bookmark of the active page: its name, or removing it. Drawn as a bar between
 * the toolbar and the content area (which shrinks), because the page's native view paints
 * over any DOM popover (D-020). It closes, saving the name, on Done or Enter, and when the
 * tab is switched, navigates or its bookmark disappears. Escape closes it without saving the
 * name; the bookmark stays (as in Chrome).
 */
export function BookmarkEditorBar() {
  const editor = useBookmarkEditor((s) => s.editor)
  const tab = useTabs(selectActiveTab)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const folderPickerId = useId()
  const bookmarkId = editor?.bookmark.id
  /** The session whose bookmark has shown up in a tab snapshot (a new one takes a moment). */
  const seenStarred = useRef<number | null>(null)

  // Cmd/Ctrl+D from the app menu (it works while the page has focus).
  useEffect(
    () =>
      bridge.browser.onEditBookmark((tabId) => {
        whenActive(tabId, (active) => {
          if (isBookmarkable(active)) openBookmarkEditor(active)
        })
      }),
    [],
  )

  useEffect(() => {
    if (editor === null) return
    if (tab?.id !== editor.tabId || tab.url !== editor.pageUrl) {
      closeBookmarkEditor()
      return
    }
    if (tab.isBookmarked) seenStarred.current = editor.session
    // Removed elsewhere (another window, dainamo://bookmarks) while being edited.
    else if (seenStarred.current === editor.session) closeBookmarkEditor()
  }, [editor, tab])

  useEffect(() => {
    if (bookmarkId === undefined) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [bookmarkId])

  if (editor === null) return null

  return (
    <section
      data-testid="bookmark-editor"
      aria-label="Edit bookmark"
      className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      <Star
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        fill="currentColor"
        className="shrink-0 text-accent"
      />
      <h2 className="shrink-0 text-[13px] font-medium text-text">
        {editor.created ? 'Bookmark added' : 'Edit bookmark'}
      </h2>
      <label htmlFor={inputId} className="ml-2 shrink-0 text-[12px] text-text-muted">
        Name
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        data-testid="bookmark-name"
        value={editor.title}
        maxLength={1024}
        spellCheck={false}
        autoComplete="off"
        placeholder={editor.bookmark.url}
        className={cx(
          'h-7 min-w-0 max-w-md flex-1 rounded-md border border-border bg-surface-2 px-2',
          'text-[13px] text-text outline-none select-text placeholder:text-text-subtle',
          'focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
        )}
        onChange={(event) => {
          setBookmarkTitleDraft(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault()
            closeBookmarkEditor({ discardName: event.key === 'Escape' })
          }
        }}
      />
      <label htmlFor={folderPickerId} className="ml-2 shrink-0 text-[12px] text-text-muted">
        Folder
      </label>
      <BookmarkFolderPicker
        id={folderPickerId}
        value={editor.folderId}
        session={editor.session}
        onChange={moveEditedBookmark}
      />
      <div className="ml-auto flex shrink-0 gap-2">
        <Button data-testid="bookmark-remove" onClick={removeEditedBookmark}>
          Remove
        </Button>
        <Button
          variant="primary"
          data-testid="bookmark-done"
          onClick={() => {
            closeBookmarkEditor()
          }}
        >
          Done
        </Button>
      </div>
    </section>
  )
}
