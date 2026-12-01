import { z } from 'zod'
import { MAX_BOOKMARK_DEPTH, MAX_BOOKMARK_URL_LENGTH } from '@shared/bookmarks'
import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import {
  IMPORT_BOOKMARK_CHUNK,
  IMPORT_FAILURES,
  IMPORT_VISIT_CHUNK,
  MAX_IMPORT_ITEMS,
  MAX_IMPORT_TITLE_LENGTH,
  MAX_IMPORT_VISITS,
} from '@shared/import'

/**
 * Messages between main and the import process (D-071). Both sides validate what they
 * receive: main treats the import process like any other source of untrusted data.
 *
 * Flow: main sends one `job`; the process answers with messages, and after each one waits
 * for `next` (so main paces it and holds at most one chunk in memory); it ends with `done`.
 * Bookmarks come as a pre-order list of nodes (each folder before its contents; parent 0 is
 * the import's top level), history as visits, newest first.
 */

const path = z.string().min(1).max(4096)
const count = z.number().int().min(0)

export const BOOKMARK_FORMATS = [
  'netscape-html',
  'chrome-json',
  'firefox-places',
  'safari-plist',
] as const
export const HISTORY_FORMATS = ['chrome-history', 'firefox-places', 'safari-history'] as const

export const importTaskSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bookmarks'), format: z.enum(BOOKMARK_FORMATS), path }),
  z.strictObject({ kind: z.literal('history'), format: z.enum(HISTORY_FORMATS), path }),
])

export const importJobSchema = z.strictObject({
  tasks: z.array(importTaskSchema).min(1).max(2),
  /** A private folder main made for this job (database copies go there). */
  tempDir: path,
  /** Most bookmarks and folders to send, and deepest folder nesting (top level is 1). */
  maxItems: z.number().int().min(1).max(MAX_IMPORT_ITEMS),
  maxDepth: z.number().int().min(1).max(MAX_BOOKMARK_DEPTH),
  /** Visits wanted: newest first, in [since, until] (ms since 1970), at most maxVisits. */
  maxVisits: z.number().int().min(1).max(MAX_IMPORT_VISITS),
  since: z.number().int().min(0),
  until: z.number().int().min(0),
})

export const toWorkerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('job'), job: importJobSchema }),
  z.strictObject({ type: z.literal('next') }),
])

const title = z.string().max(MAX_IMPORT_TITLE_LENGTH)

export const importedNodeSchema = z.strictObject({
  /** 1, 2, 3, … in the order sent, across chunks. */
  id: z.number().int().min(1).max(MAX_IMPORT_ITEMS),
  /** 0 for the top level, else the id of a folder sent before. */
  parent: z.number().int().min(0).max(MAX_IMPORT_ITEMS),
  title,
  /** Absent for a folder. */
  url: z.string().min(1).max(MAX_BOOKMARK_URL_LENGTH).optional(),
})

export const importedVisitSchema = z.strictObject({
  url: z.string().min(1).max(MAX_HISTORY_URL_LENGTH),
  title,
  visitedAt: z.number().int().min(0),
  typed: z.boolean(),
})

export const fromWorkerSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('bookmarks'),
    nodes: z.array(importedNodeSchema).min(1).max(IMPORT_BOOKMARK_CHUNK),
  }),
  z.strictObject({
    type: z.literal('bookmarks-end'),
    /** Non-web bookmarks left out (javascript:, file:, …). */
    invalid: count,
    /** Items past the limits were left out. */
    truncated: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('history'),
    visits: z.array(importedVisitSchema).min(1).max(IMPORT_VISIT_CHUNK),
  }),
  z.strictObject({ type: z.literal('history-end'), invalid: count, truncated: z.boolean() }),
  z.strictObject({
    type: z.literal('task-failed'),
    kind: z.enum(['bookmarks', 'history']),
    reason: z.enum(IMPORT_FAILURES),
    /** For the log: an error name or code, never file contents. */
    detail: z.string().max(200),
  }),
  z.strictObject({ type: z.literal('done') }),
])

export type ImportTask = z.output<typeof importTaskSchema>
export type ImportJob = z.output<typeof importJobSchema>
export type ToWorker = z.output<typeof toWorkerSchema>
export type FromWorker = z.output<typeof fromWorkerSchema>
export type ImportedNode = z.output<typeof importedNodeSchema>
export type ImportedVisitMessage = z.output<typeof importedVisitSchema>
