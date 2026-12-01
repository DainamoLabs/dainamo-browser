import { create } from 'zustand'
import { MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import type { Bookmark, TabId, TabState } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { useTabs } from './tabs'

/** The bookmark being edited from the address bar's star (or Cmd/Ctrl+D). */
export interface BookmarkEditor {
  /** Distinguishes each opening of the editor. */
  readonly session: number
  readonly tabId: TabId
  /** The tab's URL when the editor opened; the editor closes when the tab leaves it. */
  readonly pageUrl: string
  readonly bookmark: Bookmark
  /** True when opening the editor created the bookmark. */
  readonly created: boolean
  /** The folder holding the bookmark (the folder picker). */
  readonly folderId: number
  /** The name being typed (saved on Done, Enter or when the editor closes; Escape drops it). */
  readonly title: string
}

interface BookmarkEditorStore {
  readonly editor: BookmarkEditor | null
}

let nextSession = 1

/** UI-local editing state; bookmarks themselves live in the main process. */
export const useBookmarkEditor = create<BookmarkEditorStore>(() => ({ editor: null }))

/** Only committed web pages can be bookmarked. */
export function isBookmarkable(tab: TabState | null): tab is TabState {
  return tab !== null && tab.error === null && /^https?:\/\//i.test(tab.url)
}

function report(action: string) {
  return (error: unknown) => {
    console.error(`[bookmarks] ${action} failed`, error)
  }
}

/** Bookmarks the tab's page if needed and opens the editor for it. */
export function openBookmarkEditor(tab: TabState): void {
  if (!isBookmarkable(tab)) return
  const { id: tabId, url: pageUrl } = tab
  bridge.bookmarks
    .bookmarkTab(tabId, pageUrl)
    .then(({ bookmark, created, folderId }) => {
      // The user may have switched tabs or navigated while the call was in flight.
      const active = useTabs.getState()
      const current = active.tabs.find((t) => t.id === active.activeTabId)
      if (current?.id !== tabId || current.url !== pageUrl) return
      useBookmarkEditor.setState({
        editor: {
          session: nextSession++,
          tabId,
          pageUrl,
          bookmark,
          created,
          folderId,
          title: bookmark.title,
        },
      })
    })
    .catch(report('bookmark tab'))
}

export function setBookmarkTitleDraft(title: string): void {
  useBookmarkEditor.setState(({ editor }) =>
    editor === null ? {} : { editor: { ...editor, title } },
  )
}

/**
 * Closes the editor, saving a changed name unless `discardName` (Escape: the bookmark stays,
 * with the name it had).
 */
export function closeBookmarkEditor({ discardName = false } = {}): void {
  const { editor } = useBookmarkEditor.getState()
  if (editor === null) return
  useBookmarkEditor.setState({ editor: null })
  if (discardName) return
  const title = editor.title.trim()
  if (title === editor.bookmark.title) return
  bridge.bookmarks.rename(editor.bookmark.id, title).catch(report('rename bookmark'))
}

/**
 * Moves the edited bookmark to the end of `folderId`. Main remembers the folder for the next
 * new bookmark (D-054).
 */
export function moveEditedBookmark(folderId: number): void {
  const { editor } = useBookmarkEditor.getState()
  if (editor === null || editor.folderId === folderId) return
  const previous = editor.folderId
  useBookmarkEditor.setState({ editor: { ...editor, folderId } })
  bridge.bookmarks
    .move(editor.bookmark.id, folderId, MAX_BOOKMARK_NODES)
    .catch((error: unknown) => {
      report('move bookmark')(error)
      useBookmarkEditor.setState(({ editor: current }) =>
        current?.session === editor.session ? { editor: { ...current, folderId: previous } } : {},
      )
    })
}

/** Removes the edited bookmark and closes the editor. */
export function removeEditedBookmark(): void {
  const { editor } = useBookmarkEditor.getState()
  if (editor === null) return
  useBookmarkEditor.setState({ editor: null })
  bridge.bookmarks.remove(editor.bookmark.id).catch(report('remove bookmark'))
}
