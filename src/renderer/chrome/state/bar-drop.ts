import { create } from 'zustand'
import { MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import type { BookmarkDropSource } from '@shared/ipc/contract'
import { internalDrags } from '../../ui/internal-drag'
import { bridge } from '../bridge'
import type { BarDropTarget } from '../components/bar-drop'

/**
 * Drags onto the bookmarks bar (D-075). Drags that start in this browser UI (a bar item, the
 * address bar's page icon) are remembered here when they start: the bar never trusts a
 * `DataTransfer` type for what is dragged, because a web page can start a drag with any type.
 * The drag carries a random per-drag type only so a remembered drag whose source went away
 * before `dragend` is never taken for a later one. Every other drop is an untrusted link.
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

const drags = internalDrags<InternalBarDrag>()

export function startInternalDrag(drag: InternalBarDrag, data: DataTransfer): void {
  drags.start(drag, data)
}

export function endInternalDrag(): void {
  drags.end()
}

/** The drag this browser UI started, if the event's `types` show it is still in progress. */
export function currentInternalDrag(types: readonly string[]): InternalBarDrag | null {
  return drags.current(types)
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

/** The drop a tab dragged from the strip would make on the bar now (the bar shows it). */
export const useTabBarDrop = create<{ readonly target: BarDropTarget | null }>(() => ({
  target: null,
}))

export function setTabBarDrop(target: BarDropTarget | null): void {
  const current = useTabBarDrop.getState().target
  if (JSON.stringify(current) !== JSON.stringify(target)) useTabBarDrop.setState({ target })
}

/**
 * Sends a drop on the bar to main, which validates and applies it (D-075): into the bar root
 * `rootId` at the slot, or at the end of a folder.
 */
export function dropOnBar(source: BookmarkDropSource, target: BarDropTarget, rootId: number): void {
  const [parentId, slot] =
    target.kind === 'into' ? [target.folderId, MAX_BOOKMARK_NODES] : [rootId, target.slot]
  bridge.bookmarks.drop(source, parentId, slot).catch((error: unknown) => {
    console.error('[bookmarks] drop on the bar failed', { kind: source.kind }, error)
  })
}
