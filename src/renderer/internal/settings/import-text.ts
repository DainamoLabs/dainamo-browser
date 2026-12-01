import { MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import {
  IMPORT_SOURCE_NAMES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_DATABASE_BYTES,
  MAX_IMPORT_ITEMS,
  MAX_IMPORT_VISITS,
  type ImportFailure,
  type ImportSource,
} from '@shared/import'
import type {
  BookmarkImportPart,
  HistoryImportPart,
  ImportProgress,
  ImportResult,
} from '@shared/ipc/contract'

/** What Settings → Import tells the user after an import (D8). */
export interface ImportSummary {
  readonly tone: 'success' | 'error' | 'neutral'
  readonly lines: readonly string[]
  /** The new bookmarks folder, to show in the bookmarks manager. */
  readonly folderId: number | null
}

export function plural(count: number, noun: string, nouns = `${noun}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? noun : nouns}`
}

const megabytes = (bytes: number) => `${String(Math.round(bytes / 1024 / 1024))} MB`

/**
 * The import call itself failed (an error in Dainamo, not in the other browser's data).
 * Some of it may have been saved before the error.
 */
export const IMPORT_ERROR_SUMMARY: ImportSummary = {
  tone: 'error',
  lines: [
    'The import stopped because of an error. Anything it saved before stays: check your bookmarks and history.',
  ],
  folderId: null,
}

/** How to let Dainamo read Safari's data on macOS. */
export const FULL_DISK_ACCESS_HELP =
  'macOS does not let Dainamo read Safari’s data. Open System Settings → Privacy & Security → Full Disk Access, turn on Dainamo Browser, then quit and reopen Dainamo and try again.'

/**
 * Whether `part` of `source` comes from a database (its limit is MAX_IMPORT_DATABASE_BYTES):
 * all history, and Firefox's bookmarks (`places.sqlite`). Chrome's bookmarks (JSON),
 * Safari's (a plist) and bookmark files are plain files (MAX_IMPORT_BYTES).
 */
export function readFromDatabase(source: ImportSource, part: 'bookmarks' | 'history'): boolean {
  return source !== 'html' && (part === 'history' || source === 'firefox')
}

function failureText(
  source: ImportSource,
  part: 'bookmarks' | 'history',
  reason: ImportFailure,
): string {
  const browser = IMPORT_SOURCE_NAMES[source]
  const what = source === 'html' ? 'That file' : `${browser}’s ${part}`
  const verb = source !== 'html' && part === 'bookmarks' ? 'are' : 'is'
  switch (reason) {
    case 'not-found':
      return source === 'html' ? 'That file could not be found.' : `${what} could not be found.`
    case 'needs-access':
      return source === 'safari'
        ? FULL_DISK_ACCESS_HELP
        : `${what} could not be read: the system refused access.`
    case 'unreadable':
      return source === 'html'
        ? 'That file could not be read.'
        : `${what} could not be read. If ${browser} is open, quit it and try again.`
    case 'invalid':
      return `${what} could not be understood: the file may be damaged or from an unsupported version.`
    case 'too-large':
      return `${what} ${verb} too large to import (${megabytes(
        readFromDatabase(source, part) ? MAX_IMPORT_DATABASE_BYTES : MAX_IMPORT_BYTES,
      )} at most).`
    case 'no-memory':
      return `${what} ${verb} too large to import: there was not enough memory to read ${
        source !== 'html' && part === 'bookmarks' ? 'them' : 'it'
      }.`
    case 'too-many':
      return `There are too many bookmarks to import more (${MAX_IMPORT_ITEMS.toLocaleString('en-US')} at most).`
    case 'failed':
      return `Importing ${source === 'html' ? 'that file' : `${browser}’s ${part}`} stopped unexpectedly.`
  }
}

function bookmarkLines(part: Extract<BookmarkImportPart, { status: 'imported' }>): string[] {
  const lines: string[] = []
  if (part.folder !== null) {
    lines.push(
      `Imported ${plural(part.added, 'bookmark')}${
        part.folders > 0 ? ` and ${plural(part.folders, 'folder')}` : ''
      } into “${part.folder.title}” on the bookmarks bar.`,
    )
  } else if (part.duplicates > 0) {
    lines.push(
      part.duplicates === 1
        ? 'No new bookmarks: the one found was already bookmarked.'
        : `No new bookmarks: all ${part.duplicates.toLocaleString('en-US')} found were already bookmarked.`,
    )
  } else lines.push('No bookmarks were found to import.')
  if (part.folder !== null && part.duplicates > 0) {
    lines.push(`Skipped ${plural(part.duplicates, 'bookmark')} you already had.`)
  }
  if (part.invalid > 0) {
    lines.push(
      part.invalid === 1
        ? 'Left out 1 bookmark that was not a web page.'
        : `Left out ${plural(part.invalid, 'bookmark')} that were not web pages.`,
    )
  }
  if (part.truncated)
    lines.push('There were more bookmarks than one import can add; the rest were left out.')
  if (part.stopped === 'folder-changed') {
    lines.push(
      'The import stopped early because its folder was moved or deleted; the bookmarks saved before stay.',
    )
  } else if (part.stopped === 'full') {
    lines.push(
      `The import stopped early: Dainamo holds at most ${MAX_BOOKMARK_NODES.toLocaleString('en-US')} bookmarks and folders.`,
    )
  }
  return lines
}

function historyLines(part: Extract<HistoryImportPart, { status: 'imported' }>): string[] {
  const lines: string[] = []
  if (part.added > 0) lines.push(`Imported ${plural(part.added, 'history visit')}.`)
  else if (part.duplicates > 0)
    lines.push('No new history: every visit found was already in your history.')
  else lines.push('No history from the last 90 days was found to import.')
  if (part.added > 0 && part.duplicates > 0) {
    lines.push(`Skipped ${plural(part.duplicates, 'visit')} already in your history.`)
  }
  if (part.invalid > 0) {
    lines.push(
      part.invalid === 1
        ? 'Left out 1 visit that was not to a web page.'
        : `Left out ${plural(part.invalid, 'visit')} that were not to web pages.`,
    )
  }
  if (part.truncated) {
    lines.push(`Only the newest ${MAX_IMPORT_VISITS.toLocaleString('en-US')} visits were imported.`)
  }
  return lines
}

/** The summary of an import's result. */
export function importSummary(source: ImportSource, result: ImportResult): ImportSummary {
  switch (result.outcome) {
    case 'dismissed':
      return { tone: 'neutral', lines: [], folderId: null }
    case 'busy':
      return { tone: 'error', lines: ['Another import is still running.'], folderId: null }
    case 'not-found':
      return {
        tone: 'error',
        lines: ['That browser profile is no longer there. Look for browsers again.'],
        folderId: null,
      }
    case 'finished':
      break
  }
  const lines: string[] = []
  if (result.cancelled) lines.push('Import cancelled. What was already saved stays.')
  let failures = 0
  let successes = 0
  if (result.bookmarks !== null) {
    if (result.bookmarks.status === 'failed') {
      failures += 1
      lines.push(failureText(source, 'bookmarks', result.bookmarks.reason))
    } else {
      successes += 1
      lines.push(...bookmarkLines(result.bookmarks))
    }
  }
  if (result.history !== null) {
    if (result.history.status === 'failed') {
      // The same advice for both parts (Full Disk Access) is given once.
      const text = failureText(source, 'history', result.history.reason)
      failures += 1
      if (!lines.includes(text)) lines.push(text)
    } else {
      successes += 1
      lines.push(...historyLines(result.history))
    }
  }
  const folder = result.bookmarks?.status === 'imported' ? result.bookmarks.folder : null
  const stoppedEarly = result.bookmarks?.status === 'imported' && result.bookmarks.stopped !== null
  return {
    tone:
      result.cancelled || stoppedEarly
        ? 'neutral'
        : failures > 0 && successes === 0
          ? 'error'
          : 'success',
    lines,
    folderId: folder?.id ?? null,
  }
}

/** The status line while an import runs. */
export function progressText(progress: ImportProgress | null): string {
  if (progress === null) return 'Starting…'
  const counts = [
    progress.bookmarks > 0 ? plural(progress.bookmarks, 'bookmark') : null,
    progress.visits > 0 ? plural(progress.visits, 'visit') : null,
  ].filter((part): part is string => part !== null)
  const verb = progress.phase === 'reading' ? 'Reading…' : 'Saving…'
  return counts.length === 0 ? verb : `${verb} ${counts.join(', ')} saved`
}
