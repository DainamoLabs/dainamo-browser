/**
 * Pure tab ordering rules, kept separate from Electron so they can be unit tested.
 * Ids are opaque; arrays are never mutated.
 */

/** Returns `order` with `id` inserted at `index` (clamped to the ends). */
export function insertAt<T>(order: readonly T[], id: T, index: number): T[] {
  const at = clamp(index, 0, order.length)
  return [...order.slice(0, at), id, ...order.slice(at)]
}

/** Returns `order` with `id` moved to `toIndex` (clamped), or `order` unchanged if absent. */
export function moveTo<T>(order: readonly T[], id: T, toIndex: number): readonly T[] {
  const from = order.indexOf(id)
  if (from === -1) return order
  const rest = order.filter((other) => other !== id)
  return insertAt(rest, id, toIndex)
}

/**
 * Where a tab opened from `openerId` goes: after the opener and after any tabs the opener
 * already opened directly to its right (so links opened in sequence keep their order, like
 * desktop browsers). Falls back to the end.
 */
export function insertionIndexForChild<T>(
  order: readonly T[],
  openerId: T,
  openerOf: (id: T) => T | undefined,
): number {
  const openerIndex = order.indexOf(openerId)
  if (openerIndex === -1) return order.length
  let index = openerIndex + 1
  while (index < order.length) {
    const next = order[index]
    if (next === undefined || openerOf(next) !== openerId) break
    index += 1
  }
  return index
}

/**
 * The tab to activate when `closingId` (the active tab) closes: its opener if it was opened
 * from a tab that still exists and nothing else was activated since, else the tab to the
 * right, else the tab to the left. Null when no tabs remain.
 */
export function successorOf<T>(
  order: readonly T[],
  closingId: T,
  returnTo: T | undefined,
): T | null {
  const index = order.indexOf(closingId)
  if (index === -1) return order[0] ?? null
  if (returnTo !== undefined && returnTo !== closingId && order.includes(returnTo)) return returnTo
  return order[index + 1] ?? order[index - 1] ?? null
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}
