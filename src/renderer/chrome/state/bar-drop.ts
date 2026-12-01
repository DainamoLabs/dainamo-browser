import { create } from 'zustand'
import { MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import type { BookmarkDropSource } from '@shared/ipc/contract'
import {
  bookmarkDragToken,
  internalDrags,
  isBookmarkDrag,
  type DragEnd,
} from '../../ui/internal-drag'
import { bridge } from '../bridge'
import type { BarDropTarget } from '../components/bar-drop'

/**
 * Drags onto the bookmarks bar (D-075). Drags that start in this browser UI (a bar item, the
 * address bar's page icon) are remembered here when they start: the bar never trusts a
 * `DataTransfer` type for what is dragged, because a web page can start a drag with any type.
 * The drag carries a random per-drag type only so a remembered drag whose source went away
 * before `dragend` is never taken for a later one. A bar item's drag also carries a token as
 * drag data, registered with main (D-084), so the bar of another window or a bookmarks page
 * can name it in a drop and main moves the item. Every other drop is an untrusted link.
 * Tabs dragged out of the strip use pointer events (D-065), so the bar also offers its hit
 * test and draws the strip's marker.
 */
export type InternalBarDrag =
  | {
      readonly kind: 'bookmark'
      readonly id: number
      readonly isFolder: boolean
      /** Its index on the bar. */
      readonly fromIndex: number
    }
  | { readonly kind: 'tab'; readonly tabId: number }

function reportBookmarkDrag(action: string) {
  return (error: unknown) => {
    console.error(`[bookmarks] ${action} failed`, error)
  }
}

const drags = internalDrags<InternalBarDrag>({
  onForget: ({ token }, { settled }) => {
    // Over here. Settled (dropped in this UI, or cancelled): main forgets the token at once;
    // otherwise it keeps it briefly for a drop in another window still on its way (D-084).
    if (token !== null) {
      bridge.bookmarks.dragEnd(token, settled).catch(reportBookmarkDrag('end a drag'))
    }
  },
})

export function startInternalDrag(drag: InternalBarDrag, data: DataTransfer): void {
  const token = drags.start(drag, data, { bookmark: drag.kind === 'bookmark' })
  if (drag.kind === 'bookmark' && token !== null) {
    bridge.bookmarks.dragStart(drag.id, token).catch(reportBookmarkDrag('register a drag'))
  }
}

/** The drag ended (default: maybe dropped in another window, which keeps its token briefly). */
export function endInternalDrag(how?: DragEnd): void {
  drags.end(how)
}

/** The drag this browser UI started, if the event's `types` show it is still in progress. */
export function currentInternalDrag(types: readonly string[]): InternalBarDrag | null {
  return drags.current(types)
}

/**
 * Whether a drag is a bookmark from another window's bar or from a bookmarks page (D-084),
 * from its types (during `dragover`). Not this browser UI's own drags.
 */
export function isRegisteredBookmarkDrag(types: readonly string[]): boolean {
  return drags.current(types) === null && isBookmarkDrag(types)
}

/** On `drop`: such a drag's token (drag data is readable only then), to name in the drop. */
export function registeredBookmarkToken(data: DataTransfer): string | null {
  return isRegisteredBookmarkDrag(data.types) ? bookmarkDragToken(data) : null
}

type BarHitTest = (clientX: number, clientY: number) => BarDropTarget | null

let hitTest: BarHitTest | null = null

/** The bar registers its hit test while it is shown. Returns the unregister function. */
export function registerBarHitTest(test: BarHitTest): () => void {
  hitTest = test
  return () => {
    if (hitTest === test) hitTest = null
  }
}

/** Where a tab dragged from the strip would drop on the bar at a point; null: not on it. */
export function barTargetAt(clientX: number, clientY: number): BarDropTarget | null {
  return hitTest === null ? null : hitTest(clientX, clientY)
}

interface TabBarDrop {
  /** Where a tab dragged from the strip would drop on the bar at the pointer. */
  readonly candidate: BarDropTarget | null
  /**
   * Whether main says this window is the topmost one under the pointer (D-086): with another
   * window in front of the bar, the release goes to that window, so no marker shows.
   */
  readonly overOwnWindow: boolean
}

/** The drop a tab dragged from the strip would make on the bar now. */
export const useTabBarDrop = create<TabBarDrop>(() => ({
  candidate: null,
  overOwnWindow: false,
}))

/** What the bar shows for a tab drag: a target only while this window is under the pointer. */
export function shownTabBarDrop(state: TabBarDrop): BarDropTarget | null {
  return state.overOwnWindow ? state.candidate : null
}

export function setTabBarDrop(candidate: BarDropTarget | null): void {
  const current = useTabBarDrop.getState().candidate
  if (JSON.stringify(current) !== JSON.stringify(candidate)) useTabBarDrop.setState({ candidate })
}

export function setTabDragOverOwnWindow(overOwnWindow: boolean): void {
  if (useTabBarDrop.getState().overOwnWindow !== overOwnWindow) {
    useTabBarDrop.setState({ overOwnWindow })
  }
}

/** The tab drag ended: nothing is shown until main reports the next drag's window again. */
export function resetTabBarDrop(): void {
  useTabBarDrop.setState({ candidate: null, overOwnWindow: false })
}

/** A short message the bar shows after a drop main refused (null: none). */
export const useBarNotice = create<{ readonly text: string | null }>(() => ({ text: null }))

const NOTICE_MS = 4_000
let noticeTimer: ReturnType<typeof setTimeout> | undefined

export function showBarNotice(text: string): void {
  clearTimeout(noticeTimer)
  useBarNotice.setState({ text })
  noticeTimer = setTimeout(() => {
    useBarNotice.setState({ text: null })
  }, NOTICE_MS)
}

/**
 * Sends a drop on the bar to main, which validates and applies it (D-075): into the bar root
 * `rootId` at the slot, or at the end of a folder. A refused drop is said briefly on the bar.
 */
export function dropOnBar(source: BookmarkDropSource, target: BarDropTarget, rootId: number): void {
  const [parentId, slot] =
    target.kind === 'into' ? [target.folderId, MAX_BOOKMARK_NODES] : [rootId, target.slot]
  bridge.bookmarks.drop(source, parentId, slot).catch((error: unknown) => {
    console.error('[bookmarks] drop on the bar failed', { kind: source.kind }, error)
    const moving = source.kind === 'bookmark' || source.kind === 'registered'
    showBarNotice(moving ? 'That could not be moved there.' : 'That could not be bookmarked.')
  })
}
