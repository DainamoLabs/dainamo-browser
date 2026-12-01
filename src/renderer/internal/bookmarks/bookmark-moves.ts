import { MAX_IMPORT_BYTES } from '@shared/bookmarks'
import type { BookmarkImportOutcome } from '@shared/ipc/contract'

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

/** What to tell the user after an import. */
export function importMessage(outcome: BookmarkImportOutcome): {
  readonly tone: 'success' | 'error' | 'neutral'
  readonly text: string
} {
  switch (outcome.outcome) {
    case 'imported': {
      const parts = [
        `Imported ${plural(outcome.bookmarks, 'bookmark')} and ${plural(outcome.folders, 'folder')} into “${outcome.title}” on the bookmarks bar.`,
      ]
      if (outcome.skipped > 0) {
        parts.push(
          outcome.skipped === 1
            ? 'Left out 1 item that was not a web page.'
            : `Left out ${plural(outcome.skipped, 'item')} that were not web pages.`,
        )
      }
      if (outcome.truncated)
        parts.push('The file had more than can be imported; the rest was left out.')
      return { tone: 'success', text: parts.join(' ') }
    }
    case 'cancelled':
      return { tone: 'neutral', text: '' }
    case 'too-large':
      return {
        tone: 'error',
        text: `That file is too large to import (${String(MAX_IMPORT_BYTES / 1024 / 1024)} MB at most).`,
      }
    case 'invalid':
      return { tone: 'error', text: 'That file could not be read as bookmarks.' }
    case 'empty':
      return { tone: 'error', text: 'No web page bookmarks were found to import.' }
    case 'too-many':
      return { tone: 'error', text: 'There are too many bookmarks to import more.' }
    case 'not-found':
      return { tone: 'error', text: 'Those bookmarks could not be found.' }
  }
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
