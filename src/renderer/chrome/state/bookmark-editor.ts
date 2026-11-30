import { create } from 'zustand'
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
    .then(({ bookmark, created }) => {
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

/** Removes the edited bookmark and closes the editor. */
export function removeEditedBookmark(): void {
  const { editor } = useBookmarkEditor.getState()
  if (editor === null) return
  useBookmarkEditor.setState({ editor: null })
  bridge.bookmarks.remove(editor.bookmark.id).catch(report('remove bookmark'))
}
