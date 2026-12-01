import { MAX_BOOKMARK_DEPTH, MAX_BOOKMARK_NODES } from '@shared/bookmarks'
import { HISTORY_RETENTION_MS } from '@shared/history'
import {
  importFolderTitle,
  IMPORT_BOOKMARK_CHUNK,
  MAX_IMPORT_ITEMS,
  MAX_IMPORT_VISITS,
  type ImportFailure,
  type ImportSource,
} from '@shared/import'
import type {
  BookmarkImportPart,
  HistoryImportPart,
  ImportBrowserInfo,
  ImportProgress,
  ImportResult,
  ImportState,
} from '@shared/ipc/contract'
import { bookmarkUrlOf } from '@shared/url/web-page-url'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { HistoryService } from '../services/history'
import { BookmarkTreeError, type BookmarkTreeInput } from '../storage/bookmark-repository'
import {
  detectBrowsers,
  resolveProfile,
  type BrowserLocations,
  type ResolvedProfile,
} from './browser-sources'
import { withoutDuplicates } from './duplicates'
import type { ImportProcess } from './import-process'
import type { ImportedNode, ImportJob, ImportTask } from './protocol'

export interface ImportRequest {
  readonly source: ImportSource
  readonly profile?: string | undefined
  readonly bookmarks: boolean
  readonly history: boolean
}

export interface BrowserImportDeps {
  readonly bookmarks: Pick<BookmarkService, 'importTreeInBatches' | 'count' | 'urls'>
  readonly history: Pick<HistoryService, 'importVisits'>
  /** Where browsers keep their data (looked up on each use: the home folder can change). */
  readonly locations: () => BrowserLocations
  /**
   * A native open dialog for the window of the page with webContents `contentsId`: the
   * chosen path, null when cancelled, undefined without a window.
   */
  readonly chooseHtmlFile: (contentsId: number) => Promise<string | null | undefined>
  readonly startProcess: (job: ImportJob) => ImportProcess
  /** A new private folder for one job's database copies, and its removal. */
  readonly makeTempDir: () => Promise<string>
  readonly removeTempDir: (dir: string) => Promise<void>
  /** Yields to the event loop between batches (a macrotask; `setImmediate` by default). */
  readonly pause?: () => Promise<void>
  readonly now?: () => Date
  /** Most visits one import reads (MAX_IMPORT_VISITS; smaller in tests). */
  readonly maxVisits?: number
  readonly log: Logger
}

/** Settings → Import (D-069 to D-074). One import runs at a time. */
export interface BrowserImport {
  listBrowsers(): Promise<ImportBrowserInfo[]>
  start(
    request: ImportRequest,
    contentsId: number,
    onProgress: (progress: ImportProgress) => void,
  ): Promise<ImportResult>
  /** The running import, with its latest progress (a page reloaded meanwhile). */
  state(): ImportState
  /** Stops the running import after its current batch; what was saved stays. */
  cancel(): void
  /** Cancels and waits for the running import to stop (at quit, before storage closes). */
  dispose(): Promise<void>
}

/** The import sandbox sent something that breaks the protocol's tree rules. */
class ProtocolViolation extends Error {
  constructor(what: string) {
    super(`import process protocol violation: ${what}`)
    this.name = 'ProtocolViolation'
  }
}

/** Builds the imported tree from the pre-order node list, checking every rule again. */
class TreeAssembler {
  readonly tree: BookmarkTreeInput[] = []
  private readonly folders = new Map<number, { children: BookmarkTreeInput[]; depth: number }>([
    [0, { children: this.tree, depth: 0 }],
  ])
  private next = 1

  constructor(
    private readonly maxItems: number,
    private readonly maxDepth: number,
  ) {}

  get count(): number {
    return this.next - 1
  }

  add(nodes: readonly ImportedNode[]): void {
    for (const node of nodes) {
      if (node.id !== this.next || node.id > this.maxItems) throw new ProtocolViolation('node id')
      this.next += 1
      const parent = this.folders.get(node.parent)
      if (parent === undefined) throw new ProtocolViolation('parent')
      const depth = parent.depth + 1
      if (node.url === undefined) {
        if (depth > this.maxDepth) throw new ProtocolViolation('depth')
        const children: BookmarkTreeInput[] = []
        parent.children.push({ kind: 'folder', title: node.title, children })
        this.folders.set(node.id, { children, depth })
      } else {
        if (depth > this.maxDepth + 1) throw new ProtocolViolation('depth')
        if (bookmarkUrlOf(node.url) !== node.url) throw new ProtocolViolation('url')
        parent.children.push({ kind: 'url', title: node.title, url: node.url })
      }
    }
  }
}

/** The running import. */
interface RunState {
  readonly source: ImportSource
  progress: ImportProgress | null
  cancelled: boolean
  process: ImportProcess | null
  done: Promise<unknown>
}

const setImmediatePause = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve)
  })

/** How long the import sandbox may stay silent (main copying, or it parsing, a large file). */
export const IMPORT_IDLE_TIMEOUT_MS = 120_000

export function createBrowserImport(deps: BrowserImportDeps): BrowserImport {
  const { log } = deps
  const pause = deps.pause ?? setImmediatePause
  const now = deps.now ?? (() => new Date())
  let running: RunState | null = null

  const tasksFor = async (
    request: ImportRequest,
    contentsId: number,
  ): Promise<ResolvedProfile | 'dismissed' | 'not-found'> => {
    if (request.source === 'html') {
      const path = await deps.chooseHtmlFile(contentsId)
      if (path === undefined || path === null) return 'dismissed'
      return { bookmarks: { kind: 'bookmarks', format: 'netscape-html', path }, history: null }
    }
    if (request.profile === undefined) return 'not-found'
    return (
      (await resolveProfile(deps.locations(), request.source, request.profile, log)) ?? 'not-found'
    )
  }

  const run = async (
    request: ImportRequest,
    contentsId: number,
    onProgress: (progress: ImportProgress) => void,
    state: RunState,
  ): Promise<ImportResult> => {
    const resolved = await tasksFor(request, contentsId)
    if (resolved === 'dismissed' || resolved === 'not-found') return { outcome: resolved }

    let bookmarks: BookmarkImportPart | null = null
    let history: HistoryImportPart | null = null
    const failed = (reason: ImportFailure) => ({ status: 'failed', reason }) as const
    const tasks: ImportTask[] = []
    // Imported folders sit under a new folder on the bar (depth 1): the import's own top
    // level is depth 2 of the tree, and its bookmarks may sit one level below its folders.
    const maxDepth = MAX_BOOKMARK_DEPTH - 2
    const room = MAX_BOOKMARK_NODES - (await deps.bookmarks.count()) - 1
    const maxItems = Math.max(1, Math.min(MAX_IMPORT_ITEMS, room))
    if (request.bookmarks) {
      if (resolved.bookmarks === null) bookmarks = failed('not-found')
      else if (room <= 0) bookmarks = failed('too-many')
      else tasks.push(resolved.bookmarks)
    }
    if (request.history) {
      if (resolved.history === null) history = failed('not-found')
      else tasks.push(resolved.history)
    }
    if (tasks.length === 0) return { outcome: 'finished', cancelled: false, bookmarks, history }

    const started = now()
    const until = started.getTime()
    const tempDir = await deps.makeTempDir()
    try {
      return await read(
        request,
        state,
        onProgress,
        { bookmarks, history },
        {
          tasks,
          tempDir,
          maxItems,
          maxDepth,
          maxVisits: deps.maxVisits ?? MAX_IMPORT_VISITS,
          // Dainamo keeps 90 days of history (D-022): older visits would be deleted at once.
          since: Math.max(0, until - HISTORY_RETENTION_MS),
          until,
        },
        started,
      )
    } finally {
      await deps.removeTempDir(tempDir).catch((error: unknown) => {
        log.error('could not remove the import folder', { error })
      })
    }
  }

  /** Runs the import sandbox for `job` and saves what it sends. */
  const read = async (
    request: ImportRequest,
    state: RunState,
    onProgress: (progress: ImportProgress) => void,
    parts: { bookmarks: BookmarkImportPart | null; history: HistoryImportPart | null },
    job: ImportJob,
    started: Date,
  ): Promise<ImportResult> => {
    let { bookmarks, history } = parts
    const failed = (reason: ImportFailure) => ({ status: 'failed', reason }) as const
    const { maxItems, maxDepth } = job
    const progress = { bookmarks: 0, visits: 0 }
    const report = (phase: ImportProgress['phase']) => {
      onProgress({ phase, ...progress })
    }
    const cancelled = () => state.cancelled
    const process = deps.startProcess(job)
    state.process = process
    const assembler = new TreeAssembler(maxItems, maxDepth)
    const visits = { added: 0, duplicates: 0, invalid: 0 }
    let received = 0
    const phases = new Map<'bookmarks' | 'history', 'open' | 'ended'>(
      job.tasks.map((task) => [task.kind, 'open']),
    )
    try {
      report('reading')
      for (;;) {
        const message = await process.receive()
        if (state.cancelled) break
        if (message.type === 'exited') {
          if (message.invalid === true) log.warn('import stopped: invalid message')
          break
        }
        if (message.type === 'done') break
        // Each requested part: chunks, then exactly one end (or one failure), nothing after.
        const kind = message.type.startsWith('history')
          ? 'history'
          : message.type === 'task-failed'
            ? message.kind
            : 'bookmarks'
        const phase = phases.get(kind)
        if (phase === undefined) throw new ProtocolViolation(`unrequested ${kind}`)
        if (phase === 'ended')
          throw new ProtocolViolation(`${message.type} after the end of ${kind}`)
        if (message.type !== 'bookmarks' && message.type !== 'history') phases.set(kind, 'ended')
        switch (message.type) {
          case 'bookmarks':
            assembler.add(message.nodes)
            break
          case 'bookmarks-end': {
            const deduplicated = withoutDuplicates(assembler.tree, deps.bookmarks.urls())
            let folder: { id: number; title: string } | null = null
            let stopped: 'folder-changed' | 'full' | null = null
            let added = 0
            let folders = 0
            if (deduplicated.bookmarks > 0) {
              report('saving')
              const saved = await deps.bookmarks.importTreeInBatches(
                importFolderTitle(request.source, started),
                deduplicated.tree,
                {
                  batchSize: IMPORT_BOOKMARK_CHUNK,
                  pause,
                  stopped: () => state.cancelled,
                },
              )
              folder = { id: saved.folder.id, title: saved.folder.title }
              added = saved.bookmarks
              // The new folder holding the import is not counted.
              folders = saved.folders - 1
              progress.bookmarks = added
              if (saved.refused !== null) {
                stopped = saved.refused === 'too-many' ? 'full' : 'folder-changed'
                log.warn('bookmark import stopped early', { refused: saved.refused, added })
              }
            }
            bookmarks = {
              status: 'imported',
              added,
              folders,
              duplicates: deduplicated.duplicates,
              invalid: message.invalid,
              truncated: message.truncated,
              folder,
              stopped,
            }
            log.info('imported bookmarks', {
              source: request.source,
              added,
              folders,
              duplicates: deduplicated.duplicates,
              invalid: message.invalid,
              truncated: message.truncated,
            })
            break
          }
          case 'history': {
            received += message.visits.length
            if (received > job.maxVisits) throw new ProtocolViolation('too many visits')
            report('saving')
            const result = await deps.history.importVisits(message.visits)
            visits.added += result.added
            visits.duplicates += result.duplicates
            visits.invalid += result.invalid
            progress.visits = visits.added
            // History arrives in many chunks: let input and IPC run between two of them.
            await pause()
            break
          }
          case 'history-end':
            history = {
              status: 'imported',
              ...visits,
              invalid: visits.invalid + message.invalid,
              truncated: message.truncated,
            }
            log.info('imported history', { source: request.source, ...history })
            break
          case 'task-failed':
            log.warn('import task failed', {
              source: request.source,
              kind: message.kind,
              reason: message.reason,
              detail: message.detail,
            })
            if (message.kind === 'bookmarks') bookmarks = failed(message.reason)
            else history = failed(message.reason)
            break
        }
        // Saving awaited: a cancel may have come in meanwhile.
        if (cancelled()) break
        report('reading')
        process.next()
      }
    } catch (error) {
      if (error instanceof ProtocolViolation) {
        log.warn('import stopped', { error })
      } else if (error instanceof BookmarkTreeError && error.code === 'too-many') {
        // Refused before anything was added (the tree cannot fit).
        bookmarks = failed('too-many')
      } else throw error
    } finally {
      process.kill()
    }

    // Parts the process never finished: cancelled (what was saved is reported) or failed.
    if (request.bookmarks && bookmarks === null) {
      bookmarks = state.cancelled
        ? {
            status: 'imported',
            added: 0,
            folders: 0,
            duplicates: 0,
            invalid: 0,
            truncated: false,
            folder: null,
            stopped: null,
          }
        : failed('failed')
    }
    if (request.history && history === null) {
      if (!state.cancelled && visits.added > 0) {
        log.warn('history import stopped midway', { source: request.source, ...visits })
      }
      // A process that died midway: the visits saved so far stay (logged), the part failed.
      history = state.cancelled
        ? { status: 'imported', ...visits, truncated: false }
        : failed('failed')
    }
    return { outcome: 'finished', cancelled: state.cancelled, bookmarks, history }
  }

  return {
    async listBrowsers() {
      const browsers = await detectBrowsers(deps.locations(), log)
      return browsers.map((browser) => ({
        ...browser,
        profiles: browser.profiles.map((profile) => ({ ...profile })),
      }))
    },

    async start(request, contentsId, onProgress) {
      if (running !== null) return { outcome: 'busy' }
      const state: RunState = {
        source: request.source,
        progress: null,
        cancelled: false,
        process: null,
        done: Promise.resolve(),
      }
      running = state
      const work = run(
        request,
        contentsId,
        (progress) => {
          state.progress = progress
          onProgress(progress)
        },
        state,
      )
      state.done = work.catch(() => undefined)
      try {
        return await work
      } finally {
        running = null
      }
    },

    state() {
      if (running === null) return { running: false }
      return { running: true, source: running.source, progress: running.progress }
    },

    cancel() {
      if (running === null) return
      running.cancelled = true
      running.process?.kill()
    },

    async dispose() {
      const current = running
      if (current === null) return
      current.cancelled = true
      current.process?.kill()
      await current.done
    },
  }
}
