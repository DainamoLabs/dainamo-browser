import type { TabGroupState, TabState } from '@shared/ipc/contract'
import type { StripFacts } from '@shared/tab-drop'

/**
 * Pure helpers for the tab strip: what it shows (tabs and group chips) and when a press
 * becomes a drag, or leaves the strip for another window (D-064, D-065). DOM-free so they
 * can be unit tested; where a drop lands is `@shared/tab-drop`, shared with main.
 */

/** Pointer movement (in px, either axis) before a press on a tab becomes a drag. */
export const DRAG_THRESHOLD_PX = 4

/** How far (CSS px) above or below the strip the pointer goes before a tab leaves it. */
export const DETACH_DISTANCE_PX = 30

/** True once the pointer has moved far enough from where it went down to start a drag. */
export function exceedsDragThreshold(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX
}

/** True once a dragged tab is far enough above or below the strip to leave it. */
export function isDetached(strip: { readonly top: number; readonly bottom: number }, y: number) {
  return y < strip.top - DETACH_DISTANCE_PX || y > strip.bottom + DETACH_DISTANCE_PX
}

/** One thing the strip draws: a group's chip or a tab. */
export type StripItem =
  | { readonly kind: 'group'; readonly group: TabGroupState; readonly size: number }
  | { readonly kind: 'tab'; readonly tab: TabState; readonly group: TabGroupState | null }

/**
 * The strip's items in order: each group's chip before its first tab, and the group's tabs
 * unless it is collapsed (main never hides the active tab, D-064).
 */
export function stripItems(
  tabs: readonly TabState[],
  groups: readonly TabGroupState[],
): StripItem[] {
  const byId = new Map(groups.map((group) => [group.id, group]))
  const sizes = new Map<number, number>()
  for (const tab of tabs) {
    if (tab.groupId !== null) sizes.set(tab.groupId, (sizes.get(tab.groupId) ?? 0) + 1)
  }
  const items: StripItem[] = []
  let previous: number | null = null
  for (const tab of tabs) {
    const group = tab.groupId === null ? null : (byId.get(tab.groupId) ?? null)
    if (group !== null && group.id !== previous) {
      items.push({ kind: 'group', group, size: sizes.get(group.id) ?? 0 })
    }
    previous = group?.id ?? null
    if (group?.collapsed !== true) items.push({ kind: 'tab', tab, group })
  }
  return items
}

/** The facts the shared drop rules need, from a snapshot. */
export function snapshotFacts(
  tabs: readonly TabState[],
  groups: readonly TabGroupState[],
): StripFacts {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const collapsed = new Set(groups.filter((group) => group.collapsed).map((group) => group.id))
  return {
    order: tabs.map((tab) => tab.id),
    groupOf: (id) => byId.get(id)?.groupId ?? null,
    isPinned: (id) => byId.get(id)?.isPinned === true,
    isCollapsed: (id) => collapsed.has(id),
  }
}
