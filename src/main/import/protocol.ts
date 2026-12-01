import { z } from 'zod'
import { MAX_BOOKMARK_DEPTH, MAX_BOOKMARK_URL_LENGTH } from '@shared/bookmarks'
import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import {
  IMPORT_BOOKMARK_CHUNK,
  IMPORT_FAILURES,
  IMPORT_VISIT_CHUNK,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_DATABASE_BYTES,
  MAX_IMPORT_ITEMS,
  MAX_IMPORT_TITLE_LENGTH,
  MAX_IMPORT_VISITS,
} from '@shared/import'

/**
 * Messages between main and the import sandbox (D-071, D-087). Both sides validate what they
 * receive: main treats the sandbox like any other source of untrusted data.
 *
 * Flow: main sends one `job` (what to parse, never a path). For each source it needs, the
 * sandbox asks with `read`; main reads the file (or a copy of a database) itself and answers
 * `source` (the parts and their sizes) followed by the bytes in `chunk`s, each acknowledged
 * with `chunk-received`, or `source-failed`. The sandbox answers the job with parse messages,
 * and after each one waits for `next` (so main paces it and holds at most one chunk in
 * memory); it ends with `done`. Bookmarks come as a pre-order list of nodes (each folder
 * before its contents; parent 0 is the import's top level), history as visits, newest first.
 */

const count = z.number().int().min(0)

export const BOOKMARK_FORMATS = [
  'netscape-html',
  'chrome-json',
  'firefox-places',
  'safari-plist',
] as const
export const HISTORY_FORMATS = ['chrome-history', 'firefox-places', 'safari-history'] as const

/** Formats stored in an SQLite database (copied with its side files, D-071). */
export const DATABASE_FORMATS: ReadonlySet<string> = new Set([
  'firefox-places',
  'chrome-history',
  'safari-history',
])

/** One part of an import, as main resolved it: what to read and where. */
export type ImportTask =
  | {
      readonly kind: 'bookmarks'
      readonly format: (typeof BOOKMARK_FORMATS)[number]
      readonly path: string
    }
  | {
      readonly kind: 'history'
      readonly format: (typeof HISTORY_FORMATS)[number]
      readonly path: string
    }

/** Limits of one import job (main sets them). */
const limits = {
  /** Most bookmarks and folders to send, and deepest folder nesting (top level is 1). */
  maxItems: z.number().int().min(1).max(MAX_IMPORT_ITEMS),
  maxDepth: z.number().int().min(1).max(MAX_BOOKMARK_DEPTH),
  /** Visits wanted: newest first, in [since, until] (ms since 1970), at most maxVisits. */
  maxVisits: z.number().int().min(1).max(MAX_IMPORT_VISITS),
  since: z.number().int().min(0),
  until: z.number().int().min(0),
}

/** A job as main runs it: tasks with the paths main resolved, and a private folder. */
export interface ImportJob {
  readonly tasks: readonly ImportTask[]
  /** A private folder main made for this job (database copies go there). */
  readonly tempDir: string
  readonly maxItems: number
  readonly maxDepth: number
  readonly maxVisits: number
  readonly since: number
  readonly until: number
}

/** Most sources one job reads (bookmarks and history; one when they share a database). */
export const MAX_JOB_SOURCES = 2

const sourceId = z
  .number()
  .int()
  .min(0)
  .max(MAX_JOB_SOURCES - 1)

/** The job as the sandbox sees it: formats and source numbers, no paths. */
export const sandboxJobSchema = z.strictObject({
  tasks: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('bookmarks'),
          format: z.enum(BOOKMARK_FORMATS),
          source: sourceId,
        }),
        z.strictObject({
          kind: z.literal('history'),
          format: z.enum(HISTORY_FORMATS),
          source: sourceId,
        }),
      ]),
    )
    .min(1)
    .max(2),
  ...limits,
})

/**
 * The files of one source: a bookmark file, or a database with the side files a running
 * browser keeps next to it (`-wal`, `-journal`).
 */
export const SOURCE_PARTS = ['file', 'database', 'wal', 'journal'] as const
export type SourcePart = (typeof SOURCE_PARTS)[number]

/** Bytes per `chunk` message (main reads and sends one at a time). */
export const SOURCE_CHUNK_BYTES = 8 * 1024 * 1024

export const toSandboxSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('job'), job: sandboxJobSchema }),
  z.strictObject({
    type: z.literal('source'),
    source: sourceId,
    parts: z
      .array(
        z.strictObject({
          part: z.enum(SOURCE_PARTS),
          size: z.number().int().min(0).max(Math.max(MAX_IMPORT_BYTES, MAX_IMPORT_DATABASE_BYTES)),
        }),
      )
      .min(1)
      .max(3),
  }),
  z.strictObject({
    type: z.literal('chunk'),
    bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength <= SOURCE_CHUNK_BYTES),
  }),
  /** Every byte of the source was sent and the files did not change meanwhile. */
  z.strictObject({ type: z.literal('source-end') }),
  z.strictObject({
    type: z.literal('source-failed'),
    source: sourceId,
    reason: z.enum(IMPORT_FAILURES),
    detail: z.string().max(200),
  }),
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

/** What the sandbox reports about the job (relayed to the import service). */
export const resultMessageSchema = z.discriminatedUnion('type', [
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

/** Everything the sandbox may send: results, and its requests for source bytes. */
export const fromSandboxSchema = z.discriminatedUnion('type', [
  ...resultMessageSchema.options,
  /** The bytes of a source; `again` once more for a database whose copy did not open. */
  z.strictObject({ type: z.literal('read'), source: sourceId, again: z.boolean() }),
  z.strictObject({ type: z.literal('chunk-received') }),
])

export type SandboxJob = z.output<typeof sandboxJobSchema>
export type SandboxTask = SandboxJob['tasks'][number]
export type ToSandbox = z.output<typeof toSandboxSchema>
export type FromSandbox = z.output<typeof fromSandboxSchema>
export type ResultMessage = z.output<typeof resultMessageSchema>
export type ImportedNode = z.output<typeof importedNodeSchema>
export type ImportedVisitMessage = z.output<typeof importedVisitSchema>

/** Sources of a job: one per distinct path, in task order; each task names its source. */
export function sandboxJobOf(job: ImportJob): {
  readonly job: SandboxJob
  readonly sources: readonly { readonly path: string; readonly database: boolean }[]
} {
  const sources: { path: string; database: boolean }[] = []
  const tasks = job.tasks.map((task) => {
    let source = sources.findIndex((known) => known.path === task.path)
    if (source === -1) {
      source = sources.push({ path: task.path, database: DATABASE_FORMATS.has(task.format) }) - 1
    }
    return task.kind === 'bookmarks'
      ? { kind: task.kind, format: task.format, source }
      : { kind: task.kind, format: task.format, source }
  })
  return {
    job: {
      tasks,
      maxItems: job.maxItems,
      maxDepth: job.maxDepth,
      maxVisits: job.maxVisits,
      since: job.since,
      until: job.until,
    },
    sources,
  }
}
