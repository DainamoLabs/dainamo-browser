import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import {
  IMPORT_BOOKMARK_CHUNK,
  IMPORT_FAILURES,
  IMPORT_VISIT_CHUNK,
  type ImportFailure,
} from '@shared/import'
import { historyUrlOf } from '@shared/url/web-page-url'
import {
  ChromeBookmarksFormatError,
  parseChromeBookmarks,
} from '../../bookmarks/chrome-bookmarks-json'
import type { ImportLimits, ParsedBookmarks } from '../../bookmarks/import-tree'
import { decodeBookmarkFile, parseNetscapeBookmarks } from '../../bookmarks/netscape-html'
import { cleanBookmarkTitle } from '../../services/bookmarks'
import type { BookmarkTreeInput } from '../../storage/bookmark-repository'
import type { ImportedNode, ResultMessage, SandboxJob, SandboxTask, SourcePart } from '../protocol'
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
  loadSqlite,
  openSqliteDatabase,
  sqliteFile,
  SqliteMemoryError,
  SqliteOpenError,
  type SqlDatabase,
} from './sqlite'

/** Main could not read a source (it says why, in the settings page's terms). */
export class SourceFailedError extends Error {
  constructor(
    readonly reason: ImportFailure,
    detail: string,
  ) {
    super(detail)
    this.name = 'SourceFailedError'
  }
}

/** Where the bytes of one part of a source go as they arrive. */
export interface PartSink {
  write(bytes: Uint8Array): void
  /** All announced bytes arrived. */
  finish(): void
  /** The source failed midway: drop what arrived. */
  discard(): void
}

/** How the job talks to main (the sandbox's port; plain functions in tests). */
export interface SandboxIo {
  /** Sends a result and resolves when main asks for the next message. */
  send(message: ResultMessage): Promise<void>
  /**
   * Asks main for the bytes of `source` and hands each announced part to the sink `sinkFor`
   * returns. Resolves when every part arrived; rejects with SourceFailedError when main
   * could not read the source.
   */
  read(
    source: number,
    again: boolean,
    sinkFor: (part: SourcePart, size: number) => PartSink,
  ): Promise<void>
}

/** The bytes of a bookmark file, as one array. */
function bytesSink(size: number, done: (bytes: Uint8Array) => void): PartSink {
  const bytes = new Uint8Array(size)
  let written = 0
  return {
    write(chunk) {
      if (written + chunk.byteLength > size) throw new RangeError('more bytes than announced')
      bytes.set(chunk, written)
      written += chunk.byteLength
    },
    finish() {
      if (written !== size) throw new RangeError('fewer bytes than announced')
      done(bytes)
    },
    discard: () => undefined,
  }
}

/** A source of the wrong kind for its format: main never sends one. */
class UnexpectedPartError extends Error {
  constructor(part: string) {
    super(`unexpected source part ${part}`)
    this.name = 'UnexpectedPartError'
  }
}

/** Reads a bookmark file's bytes from main. */
async function readFile(io: SandboxIo, source: number): Promise<Uint8Array> {
  const result: Uint8Array[] = []
  await io.read(source, false, (part, size) => {
    if (part !== 'file' || result.length > 0) throw new UnexpectedPartError(part)
    return bytesSink(size, (bytes) => result.push(bytes))
  })
  const [bytes] = result
  if (bytes === undefined) throw new UnexpectedPartError('none')
  return bytes
}

/**
 * Reads a database's files from main into SQLite's in-memory file system and opens them.
 * A copy that does not open (a browser wrote while main copied it) is asked for once more.
 */
async function readDatabase(io: SandboxIo, source: number): Promise<SqlDatabase> {
  const sqlite3 = await loadSqlite()
  const name = `/source-${String(source)}.db`
  const names: Readonly<Record<SourcePart, string | undefined>> = {
    file: undefined,
    database: name,
    wal: `${name}-wal`,
    journal: `${name}-journal`,
  }
  for (const again of [false, true]) {
    const received = new Set<SourcePart>()
    await io.read(source, again, (part, size) => {
      const target = names[part]
      if (target === undefined || received.has(part)) throw new UnexpectedPartError(part)
      received.add(part)
      return sqliteFile(sqlite3, target, size)
    })
    if (!received.has('database')) throw new UnexpectedPartError('no database')
    // Side files main did not send are emptied: the first copy may have had them.
    for (const part of ['wal', 'journal'] as const) {
      const target = names[part]
      if (!received.has(part) && target !== undefined) sqliteFile(sqlite3, target, 0).finish()
    }
    try {
      return openSqliteDatabase(sqlite3, name)
    } catch (error) {
      if (again || !(error instanceof SqliteOpenError)) throw error
    }
  }
  throw new SqliteOpenError(null)
}

/**
 * Runs one import job in the import sandbox (D-071, D-087): asks main for each task's
 * source, parses it and sends the results in chunks through `io.send`, which resolves when
 * main asks for the next message. A task that fails is reported (`task-failed`) and the
 * next one still runs. Never throws for a bad source.
 */
export async function runImportJob(job: SandboxJob, io: SandboxIo): Promise<void> {
  // Firefox keeps bookmarks and history in one database: it is read once per job.
  const databases = new Map<number, Promise<SqlDatabase>>()
  const database = (source: number) => {
    let known = databases.get(source)
    if (known === undefined) {
      known = readDatabase(io, source)
      databases.set(source, known)
    }
    return known
  }
  try {
    for (const task of job.tasks) {
      try {
        if (task.kind === 'bookmarks') {
          const limits = { maxItems: job.maxItems, maxDepth: job.maxDepth }
          await sendBookmarks(await readBookmarks(task, limits, io, database), io)
        } else {
          const range = { since: job.since, until: job.until, limit: job.maxVisits + 1 }
          await sendVisits(readVisits(task, await database(task.source), range), job, io)
        }
      } catch (error) {
        await io.send({
          type: 'task-failed',
          kind: task.kind,
          reason: reasonOf(error),
          detail: detailOf(error),
        })
      }
    }
  } finally {
    for (const opened of databases.values()) {
      await opened.then(
        (db) => {
          db.close()
        },
        // Its failure was reported with its task.
        () => undefined,
      )
    }
  }
  await io.send({ type: 'done' })
}

function reasonOf(error: unknown): ImportFailure {
  if (error instanceof SourceFailedError && IMPORT_FAILURES.includes(error.reason))
    return error.reason
  if (error instanceof SqliteMemoryError) return 'no-memory'
  if (
    error instanceof BplistError ||
    error instanceof SafariBookmarksFormatError ||
    error instanceof ChromeBookmarksFormatError ||
    error instanceof UnexpectedSchemaError ||
    error instanceof SqliteOpenError ||
    // SQLite errors reading a copy: a damaged or half-written database.
    (error instanceof Error && error.name === 'SQLite3Error')
  ) {
    return 'invalid'
  }
  return 'failed'
}

function detailOf(error: unknown): string {
  if (error instanceof SourceFailedError || error instanceof SqliteOpenError)
    return error.message.slice(0, 200)
  if (error instanceof Error) return error.name.slice(0, 200)
  return typeof error
}

async function readBookmarks(
  task: Extract<SandboxTask, { kind: 'bookmarks' }>,
  limits: ImportLimits,
  io: SandboxIo,
  database: (source: number) => Promise<SqlDatabase>,
): Promise<ParsedBookmarks> {
  switch (task.format) {
    case 'netscape-html':
      return parseNetscapeBookmarks(decodeBookmarkFile(await readFile(io, task.source)), limits)
    case 'chrome-json':
      return parseChromeBookmarks(
        new TextDecoder('utf-8').decode(await readFile(io, task.source)),
        limits,
      )
    case 'safari-plist':
      return parseSafariBookmarks(await readFile(io, task.source), limits)
    case 'firefox-places':
      return firefoxBookmarks(await database(task.source), limits)
  }
}

function readVisits(
  task: Extract<SandboxTask, { kind: 'history' }>,
  db: SqlDatabase,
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
async function sendBookmarks(parsed: ParsedBookmarks, io: SandboxIo): Promise<void> {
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
      await io.send({ type: 'bookmarks', nodes: chunk })
      chunk = []
    }
  }
  if (chunk.length > 0) await io.send({ type: 'bookmarks', nodes: chunk })
  await io.send({ type: 'bookmarks-end', invalid: parsed.skipped, truncated: parsed.truncated })
}

/** Visits with web URLs, cleaned titles and times in range, in chunks. */
async function sendVisits(
  visits: Iterable<RawVisit>,
  job: SandboxJob,
  io: SandboxIo,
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
      await io.send({ type: 'history', visits: chunk })
      chunk = []
    }
  }
  // The query stops at maxVisits + 1 rows: when left-out rows used some of them up, older
  // visits beyond the cap may remain unread.
  if (read === job.maxVisits + 1) truncated = true
  if (chunk.length > 0) await io.send({ type: 'history', visits: chunk })
  await io.send({ type: 'history-end', invalid, truncated })
}
