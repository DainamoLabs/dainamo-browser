/**
 * Pure geometry for dragging a tab to a new position. Kept DOM-free so it can be unit tested.
 *
 * All slots are measured once, when the drag starts, in the order the tabs had then. Using
 * that fixed layout (instead of re-measuring the live preview) makes the result depend only on
 * the pointer position, so the preview never oscillates between two orders.
 */

/** Horizontal extent of one tab in the strip, in CSS px. */
export interface TabSlot {
  readonly left: number
  readonly width: number
}

export interface TabDragInput {
  /** Every tab's slot, in strip order, measured at drag start. */
  readonly slots: readonly TabSlot[]
  /** Index of the dragged tab in `slots`. */
  readonly fromIndex: number
  /** Horizontal pointer movement since the drag started. */
  readonly deltaX: number
}

/** Pointer movement (in px, either axis) before a press on a tab becomes a drag. */
export const DRAG_THRESHOLD_PX = 4

/** True once the pointer has moved far enough from where it went down to start a drag. */
export function exceedsDragThreshold(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX
}

function slotAt(slots: readonly TabSlot[], index: number): TabSlot {
  const slot = slots[index]
  if (slot === undefined) {
    throw new RangeError(`Tab slot ${index} is out of range (0..${slots.length - 1})`)
  }
  return slot
}

/**
 * Limits the drag so the dragged tab stays between the first tab's left edge and the last
 * tab's right edge.
 */
export function clampDragDelta({ slots, fromIndex, deltaX }: TabDragInput): number {
  const from = slotAt(slots, fromIndex)
  const first = slotAt(slots, 0)
  const last = slotAt(slots, slots.length - 1)
  const min = first.left - from.left
  const max = last.left + last.width - (from.left + from.width)
  return Math.min(max, Math.max(min, deltaX))
}

/**
 * The index the dragged tab should move to: the number of other tabs whose centre lies left
 * of the dragged tab's centre. A tab swaps with its neighbour once it crosses that
 * neighbour's centre, like desktop browsers do.
 */
export function computeDropIndex(input: TabDragInput): number {
  const { slots, fromIndex } = input
  const from = slotAt(slots, fromIndex)
  const first = slotAt(slots, 0)
  const last = slotAt(slots, slots.length - 1)
  const delta = clampDragDelta(input)
  // Dragged against either end of the strip: always reachable, even past a narrower tab.
  if (delta < 0 && from.left + delta <= first.left) return 0
  if (delta > 0 && from.left + from.width + delta >= last.left + last.width) {
    return slots.length - 1
  }
  const draggedCentre = from.left + from.width / 2 + delta
  let index = 0
  slots.forEach((slot, i) => {
    const centre = slot.left + slot.width / 2
    // A tab exactly at the dragged centre counts as passed in the direction of travel.
    if (i < fromIndex ? centre < draggedCentre : i > fromIndex && centre <= draggedCentre) {
      index += 1
    }
  })
  return index
}

/**
 * Where the dragged tab's own box sits after the preview has moved it to `toIndex`,
 * assuming the gaps between tabs stay constant.
 */
export function previewLeft(slots: readonly TabSlot[], fromIndex: number, toIndex: number): number {
  const from = slotAt(slots, fromIndex)
  const target = slotAt(slots, toIndex)
  if (toIndex <= fromIndex) return target.left
  // Tabs between the two positions shift left by the dragged tab's width.
  return target.left + target.width - from.width
}

/**
 * The translateX that keeps the dragged tab under the pointer while the preview has already
 * moved it to `toIndex`.
 */
export function computeDragOffset(input: TabDragInput, toIndex: number): number {
  const from = slotAt(input.slots, input.fromIndex)
  return from.left + clampDragDelta(input) - previewLeft(input.slots, input.fromIndex, toIndex)
}

/** Returns a copy of `items` with the element at `from` moved to `to`. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const result = [...items]
  const [moved] = result.splice(from, 1)
  if (moved === undefined) throw new RangeError(`Cannot move item ${from} of ${items.length}`)
  result.splice(to, 0, moved)
  return result
}

/**
 * The run of tabs a tab can be dragged within: pinned tabs only among the pinned ones at
 * the start of the strip, other tabs only after them (D-055). `end` is exclusive.
 */
export function dragGroup(
  pinned: readonly boolean[],
  index: number,
): { readonly start: number; readonly end: number } {
  const pinnedCount = pinned.filter(Boolean).length
  return pinned[index] === true
    ? { start: 0, end: pinnedCount }
    : { start: pinnedCount, end: pinned.length }
}
