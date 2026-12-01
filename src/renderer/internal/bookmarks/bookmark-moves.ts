/** Where a dragged row would land relative to the row under the pointer. */
export type DropPlace = 'before' | 'after' | 'into'

/**
 * The drop place for a pointer at `offsetY` within a row of `height`: folders take drops in
 * their middle half (into the folder), other rows split at their middle.
 */
export function dropPlaceOf(offsetY: number, height: number, isFolder: boolean): DropPlace {
  if (isFolder) {
    if (offsetY < height / 4) return 'before'
    if (offsetY > (height * 3) / 4) return 'after'
    return 'into'
  }
  return offsetY < height / 2 ? 'before' : 'after'
}

/**
 * The gap a row dropped next to the row at `targetIndex` of the same listing goes into (the
 * `slot` of main's drop, counted before the move, D-075), or null when it would stay where it
 * is (dropped beside itself). `fromIndex` is null when the row comes from another folder.
 */
export function dropSlotFor(
  fromIndex: number | null,
  targetIndex: number,
  place: 'before' | 'after',
): number | null {
  const slot = place === 'before' ? targetIndex : targetIndex + 1
  return fromIndex !== null && (slot === fromIndex || slot === fromIndex + 1) ? null : slot
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
