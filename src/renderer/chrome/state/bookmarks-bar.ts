import { create } from 'zustand'
import type { BookmarkBarState, BookmarkEditRequest } from '@shared/ipc/contract'
import { bridge } from '../bridge'

/** Mirror of main's bookmarks bar state (D-054); hidden until main says otherwise. */
export const useBookmarksBar = create<BookmarkBarState>(() => ({
  visible: false,
  // Not known until main answers: drops wait for it.
  rootId: 0,
  items: [],
  total: 0,
}))

/** Mirrors main's bar state into the store. Returns a cleanup function. */
export function syncBookmarksBar(): () => void {
  let receivedPush = false
  const unsubscribe = bridge.bookmarks.onBarChanged((state) => {
    receivedPush = true
    useBookmarksBar.setState(state)
  })
  bridge.bookmarks
    .getBar()
    .then((state) => {
      if (!receivedPush) useBookmarksBar.setState(state)
    })
    .catch((error: unknown) => {
      console.error('[bookmarks] initial bar state unavailable', error)
    })
  return unsubscribe
}

/** A bar item being edited from its context menu ("Edit…", "Rename…"). */
export interface BarItemEditor extends BookmarkEditRequest {
  /** The URL being typed (bookmarks only). */
  readonly urlDraft: string
  readonly titleDraft: string
  /** Why the last save failed, shown in the editor. */
  readonly error: string | null
}

export const useBarItemEditor = create<{ readonly editor: BarItemEditor | null }>(() => ({
  editor: null,
}))

/** Opens the editor when main asks (the bar's context menu). Returns a cleanup function. */
export function syncBarItemEditor(): () => void {
  return bridge.bookmarks.onEditRequest((request) => {
    useBarItemEditor.setState({
      editor: { ...request, titleDraft: request.title, urlDraft: request.url, error: null },
    })
  })
}

export function setBarItemDraft(changes: { readonly title?: string; readonly url?: string }) {
  useBarItemEditor.setState(({ editor }) =>
    editor === null
      ? {}
      : {
          editor: {
            ...editor,
            titleDraft: changes.title ?? editor.titleDraft,
            urlDraft: changes.url ?? editor.urlDraft,
            error: null,
          },
        },
  )
}

export function closeBarItemEditor(): void {
  useBarItemEditor.setState({ editor: null })
}

/** Saves the edited title (and URL for bookmarks); main validates both. */
export function saveBarItemEditor(): void {
  const { editor } = useBarItemEditor.getState()
  if (editor === null) return
  const title = editor.titleDraft.trim()
  const url = editor.urlDraft.trim()
  if (editor.kind === 'folder' && title === '') {
    useBarItemEditor.setState({ editor: { ...editor, error: 'A folder needs a name.' } })
    return
  }
  const changes = {
    ...(title !== editor.title && { title }),
    ...(editor.kind === 'url' && url !== editor.url && { url }),
  }
  if (Object.keys(changes).length === 0) {
    closeBarItemEditor()
    return
  }
  bridge.bookmarks
    .update(editor.id, changes)
    .then(() => {
      if (useBarItemEditor.getState().editor?.id === editor.id) closeBarItemEditor()
    })
    .catch((error: unknown) => {
      console.error('[bookmarks] could not save the bookmark', error)
      useBarItemEditor.setState(({ editor: current }) =>
        current?.id === editor.id
          ? {
              editor: {
                ...current,
                error:
                  editor.kind === 'url'
                    ? 'Enter a web address (http or https).'
                    : 'The folder could not be renamed.',
              },
            }
          : {},
      )
    })
}
