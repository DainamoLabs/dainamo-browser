/**
 * `items` with the item `id` moved to `toIndex` (clamped), the others keeping their order:
 * the same rule main applies to `shortcuts:move`, so an optimistic reorder matches the result.
 */
export function moveItem<T extends { readonly id: number }>(
  items: readonly T[],
  id: number,
  toIndex: number,
): T[] {
  const moved = items.find((item) => item.id === id)
  if (moved === undefined) return [...items]
  const rest = items.filter((item) => item.id !== id)
  const index = Math.max(0, Math.min(toIndex, rest.length))
  return [...rest.slice(0, index), moved, ...rest.slice(index)]
}
