import { describe, expect, it } from 'vitest'
import type { ImportFailure, ImportSource } from '@shared/import'
import {
  FULL_DISK_ACCESS_HELP,
  IMPORT_ERROR_SUMMARY,
  importSummary,
  plural,
  progressText,
} from './import-text'

const imported = {
  status: 'imported' as const,
  added: 0,
  folders: 0,
  duplicates: 0,
  invalid: 0,
  truncated: false,
  folder: null,
  stopped: null,
}
const visits = {
  status: 'imported' as const,
  added: 0,
  duplicates: 0,
  invalid: 0,
  truncated: false,
}

describe('import summary (D8)', () => {
  it('counts what was imported, skipped and left out', () => {
    expect(
      importSummary('firefox', {
        outcome: 'finished',
        cancelled: false,
        bookmarks: {
          ...imported,
          added: 1200,
          folders: 1,
          duplicates: 3,
          invalid: 1,
          folder: { id: 9, title: 'Imported from Firefox (2026-12-01)' },
        },
        history: { ...visits, added: 1, duplicates: 2, truncated: true },
      }),
    ).toEqual({
      tone: 'success',
      folderId: 9,
      lines: [
        'Imported 1,200 bookmarks and 1 folder into “Imported from Firefox (2026-12-01)” on the bookmarks bar.',
        'Skipped 3 bookmarks you already had.',
        'Left out 1 bookmark that was not a web page.',
        'Imported 1 history visit.',
        'Skipped 2 visits already in your history.',
        'Only the newest 250,000 visits were imported.',
      ],
    })
  })

  it('says when a second import found nothing new', () => {
    expect(
      importSummary('chrome', {
        outcome: 'finished',
        cancelled: false,
        bookmarks: { ...imported, duplicates: 4 },
        history: { ...visits, duplicates: 10 },
      }).lines,
    ).toEqual([
      'No new bookmarks: all 4 found were already bookmarked.',
      'No new history: every visit found was already in your history.',
    ])
  })

  it('explains Full Disk Access once for Safari', () => {
    const summary = importSummary('safari', {
      outcome: 'finished',
      cancelled: false,
      bookmarks: { status: 'failed', reason: 'needs-access' },
      history: { status: 'failed', reason: 'needs-access' },
    })
    expect(summary).toEqual({ tone: 'error', lines: [FULL_DISK_ACCESS_HELP], folderId: null })
  })

  it('names the problem for each failure', () => {
    const failed = (reason: 'unreadable' | 'too-large' | 'invalid' | 'failed') =>
      importSummary('chrome', {
        outcome: 'finished',
        cancelled: false,
        bookmarks: null,
        history: { status: 'failed', reason },
      }).lines
    expect(failed('unreadable')).toEqual([
      'Chrome’s history could not be read. If Chrome is open, quit it and try again.',
    ])
    expect(failed('too-large')).toEqual([
      'Chrome’s history is too large to import (512 MB at most).',
    ])
    expect(failed('invalid')[0]).toMatch(/could not be understood/)
    expect(
      importSummary('html', {
        outcome: 'finished',
        cancelled: false,
        bookmarks: { status: 'failed', reason: 'too-large' },
        history: null,
      }).lines,
    ).toEqual(['That file is too large to import (100 MB at most).'])
  })

  it('names the limit of the file a part comes from, and running out of memory apart', () => {
    const failed = (source: ImportSource, part: 'bookmarks' | 'history', reason: ImportFailure) =>
      importSummary(source, {
        outcome: 'finished',
        cancelled: false,
        bookmarks: part === 'bookmarks' ? { status: 'failed', reason } : null,
        history: part === 'history' ? { status: 'failed', reason } : null,
      }).lines
    // Firefox's bookmarks are in places.sqlite: the database limit.
    expect(failed('firefox', 'bookmarks', 'too-large')).toEqual([
      'Firefox’s bookmarks are too large to import (512 MB at most).',
    ])
    expect(failed('chrome', 'bookmarks', 'too-large')).toEqual([
      'Chrome’s bookmarks are too large to import (100 MB at most).',
    ])
    expect(failed('safari', 'bookmarks', 'too-large')).toEqual([
      'Safari’s bookmarks are too large to import (100 MB at most).',
    ])
    expect(failed('safari', 'history', 'too-large')).toEqual([
      'Safari’s history is too large to import (512 MB at most).',
    ])
    // Within the limit, but the sandbox could not hold it: no limit is quoted.
    expect(failed('firefox', 'history', 'no-memory')).toEqual([
      'Firefox’s history is too large to import: there was not enough memory to read it.',
    ])
    expect(failed('firefox', 'bookmarks', 'no-memory')).toEqual([
      'Firefox’s bookmarks are too large to import: there was not enough memory to read them.',
    ])
  })

  it('says when saving stopped early, with what was saved', () => {
    const summary = importSummary('firefox', {
      outcome: 'finished',
      cancelled: false,
      bookmarks: {
        ...imported,
        added: 1000,
        folder: { id: 3, title: 'Imported from Firefox (2026-12-01)' },
        stopped: 'folder-changed',
      },
      history: { ...visits, added: 5 },
    })
    expect(summary.tone).toBe('neutral')
    expect(summary.lines).toEqual([
      'Imported 1,000 bookmarks into “Imported from Firefox (2026-12-01)” on the bookmarks bar.',
      'The import stopped early because its folder was moved or deleted; the bookmarks saved before stay.',
      'Imported 5 history visits.',
    ])
    expect(IMPORT_ERROR_SUMMARY.lines[0]).toMatch(/^The import stopped because of an error/)
  })

  it('reports a cancelled import with what it saved', () => {
    expect(
      importSummary('firefox', {
        outcome: 'finished',
        cancelled: true,
        bookmarks: null,
        history: { ...visits, added: 2000 },
      }),
    ).toEqual({
      tone: 'neutral',
      folderId: null,
      lines: ['Import cancelled. What was already saved stays.', 'Imported 2,000 history visits.'],
    })
  })

  it('handles the other outcomes', () => {
    expect(importSummary('html', { outcome: 'dismissed' }).lines).toEqual([])
    expect(importSummary('chrome', { outcome: 'busy' }).tone).toBe('error')
    expect(importSummary('chrome', { outcome: 'not-found' }).lines[0]).toMatch(/no longer there/)
  })

  it('shows progress', () => {
    expect(progressText(null)).toBe('Starting…')
    expect(progressText({ phase: 'reading', bookmarks: 0, visits: 0 })).toBe('Reading…')
    expect(progressText({ phase: 'saving', bookmarks: 1, visits: 12_000 })).toBe(
      'Saving… 1 bookmark, 12,000 visits saved',
    )
    expect(plural(2, 'folder')).toBe('2 folders')
  })
})
