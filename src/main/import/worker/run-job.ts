import type { DatabaseSync } from 'node:sqlite'
import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import {
  IMPORT_BOOKMARK_CHUNK,
  IMPORT_VISIT_CHUNK,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_DATABASE_BYTES,
} from '@shared/import'
import { historyUrlOf } from '@shared/url/web-page-url'
import { ChromeBookmarksFormatError, parseChromeBookmarks } from '../../bookmarks/chrome-bookmarks'
import type { ImportLimits, ParsedBookmarks } from '../../bookmarks/import-tree'
import { decodeBookmarkFile, parseNetscapeBookmarks } from '../../bookmarks/netscape-html'
import { cleanBookmarkTitle } from '../../services/bookmarks'
import type { BookmarkTreeInput } from '../../storage/bookmark-repository'
import type { FromWorker, ImportJob, ImportTask, ImportedNode } from '../protocol'
import { BplistError } from './bplist'
import {
  chromeVisits,
  firefoxBookmarks,
  firefoxVisits,
  safariVisits,
  UnexpectedSchemaError,
  type RawVisit,
  type VisitRange,
} from './browser-databases'
import { SafariBookmarksFormatError, parseSafariBookmarks } from './safari-bookmarks'
import {
  copyDatabase,
  failureOf,
  ImportReadError,
  readSourceFile,
  type CopiedDatabase,
} from './source-files'

/**
 * Runs one import job in the import process (D-071): reads each task's source, parses it
 * and sends the results to main in chunks through `send`, which resolves when main asks for
 * the next message. A task that fails is reported (`task-failed`) and the next one still
 * runs. Never throws for a bad source.
 */
export async function runImportJob(
  job: ImportJob,
  send: (message: FromWorker) => Promise<void>,
): Promise<void> {
  // Firefox keeps bookmarks and history in one database: it is copied once per job.
  const databases = new Map<string, CopiedDatabase>()
  const database = async (path: string) => {
    const known = databases.get(path)
    if (known !== undefined) return known.db
    const copied = await copyDatabase(path, job.tempDir, MAX_IMPORT_DATABASE_BYTES)
    databases.set(path, copied)
    return copied.db
  }
  try {
    for (const task of job.tasks) {
      try {
        if (task.kind === 'bookmarks') {
          const limits = { maxItems: job.maxItems, maxDepth: job.maxDepth }
          await sendBookmarks(await readBookmarks(task, limits, database), send)
        } else {
          const range = { since: job.since, until: job.until, limit: job.maxVisits + 1 }
          await sendVisits(readVisits(task, await database(task.path), range), job, send)
        }
      } catch (error) {
        await send({
          type: 'task-failed',
          kind: task.kind,
          reason: reasonOf(error),
          detail: detailOf(error),
        })
      }
    }
  } finally {
    for (const copied of databases.values()) await copied.close()
  }
  await send({ type: 'done' })
}

function reasonOf(error: unknown) {
  if (error instanceof ImportReadError) return error.reason
  if (
    error instanceof BplistError ||
    error instanceof SafariBookmarksFormatError ||
    error instanceof ChromeBookmarksFormatError ||
    error instanceof UnexpectedSchemaError
  ) {
    return 'invalid'
  }
  // SQLite errors reading a copy: a damaged or half-written database.
  if ((error as { code?: unknown } | null)?.code === 'ERR_SQLITE_ERROR') return 'invalid'
  return failureOf(error)
}

function detailOf(error: unknown): string {
  if (error instanceof ImportReadError) return error.message.slice(0, 200)
  if (error instanceof Error) return error.name.slice(0, 200)
  return typeof error
}

async function readBookmarks(
  task: Extract<ImportTask, { kind: 'bookmarks' }>,
  limits: ImportLimits,
  database: (path: string) => Promise<DatabaseSync>,
): Promise<ParsedBookmarks> {
  switch (task.format) {
    case 'netscape-html':
      return parseNetscapeBookmarks(
        decodeBookmarkFile(await readSourceFile(task.path, MAX_IMPORT_BYTES)),
        limits,
      )
    case 'chrome-json':
      return parseChromeBookmarks(
        (await readSourceFile(task.path, MAX_IMPORT_BYTES)).toString('utf8'),
        limits,
      )
    case 'safari-plist':
      return parseSafariBookmarks(await readSourceFile(task.path, MAX_IMPORT_BYTES), limits)
    case 'firefox-places':
      return firefoxBookmarks(await database(task.path), limits)
  }
}

function readVisits(
  task: Extract<ImportTask, { kind: 'history' }>,
  db: DatabaseSync,
  range: VisitRange,
): Iterable<RawVisit> {
  switch (task.format) {
    case 'chrome-history':
      return chromeVisits(db, range)
    case 'firefox-places':
      return firefoxVisits(db, range)
    case 'safari-history':
      return safariVisits(db, range)
  }
}

/** The tree as a pre-order list of nodes (folders before their contents), in chunks. */
async function sendBookmarks(
  parsed: ParsedBookmarks,
  send: (message: FromWorker) => Promise<void>,
): Promise<void> {
  let chunk: ImportedNode[] = []
  let next = 1
  const stack = [...parsed.tree].reverse().map((node) => ({ node, parent: 0 }))
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const id = next
    next += 1
    const { node } = item
    chunk.push({
      id,
      parent: item.parent,
      title: node.title,
      ...(node.kind === 'url' && { url: node.url }),
    })
    if (node.kind === 'folder') {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        const child: BookmarkTreeInput | undefined = node.children[index]
        if (child !== undefined) stack.push({ node: child, parent: id })
      }
    }
    if (chunk.length === IMPORT_BOOKMARK_CHUNK) {
      await send({ type: 'bookmarks', nodes: chunk })
      chunk = []
    }
  }
  if (chunk.length > 0) await send({ type: 'bookmarks', nodes: chunk })
  await send({ type: 'bookmarks-end', invalid: parsed.skipped, truncated: parsed.truncated })
}

/** Visits with web URLs, cleaned titles and times in range, in chunks. */
async function sendVisits(
  visits: Iterable<RawVisit>,
  job: ImportJob,
  send: (message: FromWorker) => Promise<void>,
): Promise<void> {
  let chunk: { url: string; title: string; visitedAt: number; typed: boolean }[] = []
  let invalid = 0
  let kept = 0
  let read = 0
  let truncated = false
  for (const visit of visits) {
    if (kept === job.maxVisits) {
      truncated = true
      break
    }
    read += 1
    const url = visit.url.length > MAX_HISTORY_URL_LENGTH ? null : historyUrlOf(visit.url)
    const valid =
      url !== null &&
      url.length <= MAX_HISTORY_URL_LENGTH &&
      Number.isSafeInteger(visit.visitedAt) &&
      visit.visitedAt >= job.since &&
      visit.visitedAt <= job.until
    if (!valid) {
      invalid += 1
      continue
    }
    kept += 1
    chunk.push({
      url,
      title: cleanBookmarkTitle(visit.title),
      visitedAt: visit.visitedAt,
      typed: visit.typed,
    })
    if (chunk.length === IMPORT_VISIT_CHUNK) {
      await send({ type: 'history', visits: chunk })
      chunk = []
    }
  }
  // The query stops at maxVisits + 1 rows: when left-out rows used some of them up, older
  // visits beyond the cap may remain unread.
  if (read === job.maxVisits + 1) truncated = true
  if (chunk.length > 0) await send({ type: 'history', visits: chunk })
  await send({ type: 'history-end', invalid, truncated })
}
