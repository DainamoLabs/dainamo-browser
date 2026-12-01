import { randomUUID } from 'node:crypto'
import { access, constants, copyFile, link, mkdir, rename, rm, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { DownloadItem } from 'electron'
import type { Download, DownloadEvent, DownloadSummary } from '@shared/ipc/contract'
import { urlForLog, type Logger } from '../logging'
import type {
  DownloadRecord,
  DownloadRepository,
  DownloadState,
} from '../storage/download-repository'
import { downloadUrlOf } from './download-url'
import { numberedName, PARTIAL_SUFFIX, sanitizeFilename, uniquePath } from './filename'

/** The parts of Electron's DownloadItem the manager uses (tests pass a fake). */
export type DownloadItemLike = Pick<
  DownloadItem,
  | 'getURL'
  | 'getURLChain'
  | 'getFilename'
  | 'getMimeType'
  | 'getTotalBytes'
  | 'getReceivedBytes'
  | 'isPaused'
  | 'canResume'
  | 'setSavePath'
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'on'
  | 'removeListener'
>

type EndState = Exclude<DownloadState, 'progressing'>

export interface DownloadManagerOptions {
  readonly repository: DownloadRepository
  /** The folder downloads go to (the setting, or the system Downloads folder). */
  readonly directory: () => string
  /** "Ask where to save each file". */
  readonly askWhereToSave: () => boolean
  /**
   * Where a download waits while the user picks its location (it starts at once, as in
   * Chrome). Inside the profile; emptied at startup.
   */
  readonly pendingDirectory: string
  /**
   * Shows a save dialog on the window of the tab with webContents `contentsId`: the chosen
   * path, null if the user cancelled, undefined if there is no such window. Throws if the
   * window already shows a dialog.
   */
  readonly chooseSavePath: (
    contentsId: number | undefined,
    defaultPath: string,
  ) => Promise<string | null | undefined>
  /** A key for the window showing webContents `contentsId` (its save dialogs queue there). */
  readonly windowOf: (contentsId: number | undefined) => number | undefined
  /**
   * Whether the page in `contentsId` may start this download of `url` (its first URL, before
   * redirects): the per-tab budget (D-028), or a download the user asked the browser for.
   * Called once per download, before anything is written.
   */
  readonly allowDownload: (contentsId: number | undefined, url: string) => boolean
  /** Marks a completed file as downloaded from the internet (`mark-downloaded.ts`). */
  readonly markDownloaded: (path: string, url: string) => Promise<void>
  /** Electron's `shell.showItemInFolder`. */
  readonly showItemInFolder: (path: string) => void
  readonly log: Logger
  readonly now?: () => number
  /** Progress events per download are sent at most this often. */
  readonly throttleMs?: number
}

/** The downloads list shows at most this many. */
export const DOWNLOAD_LIST_LIMIT = 500

/**
 * "Ask where to save": at most this many save dialogs wait per window (the one shown
 * included); further downloads from that window are cancelled.
 */
export const MAX_QUEUED_SAVE_DIALOGS = 3

export interface DownloadManager {
  /**
   * Session `will-download` handler: picks the save path before it returns. False if the
   * download is refused (budget, dialog queue full, quitting): the caller cancels it with
   * `event.preventDefault()` before anything is written.
   */
  handle(item: DownloadItemLike, contentsId: number | undefined): boolean
  list(): Promise<Download[]>
  /** False if `id` is not a download in progress. */
  cancel(id: number): boolean
  pause(id: number): boolean
  resume(id: number): boolean
  /** Undefined for an unknown id or a download that is not completed. */
  showInFolder(id: number): Promise<'shown' | 'missing' | undefined>
  /** False for unknown ids and downloads in progress (cancel them first). */
  remove(id: number): Promise<boolean>
  clear(): Promise<void>
  summary(): DownloadSummary
  onEvent(listener: (event: DownloadEvent) => void): () => void
  /** Quit: cancels downloads in progress, deletes their partial files, stops listening. */
  dispose(): Promise<void>
}

/** A download this run of the app is handling. */
interface Tracked {
  /** The downloads-list id; null until it is listed (ask mode: after the user chose). */
  id: number | null
  readonly item: DownloadItemLike
  readonly url: string
  readonly mimeType: string
  readonly startedAt: number
  filename: string
  /** Final path; '' until chosen in ask mode. */
  path: string
  /**
   * Where Chromium writes the file until it completes and is moved to `path`:
   * `<path>.dainamo-partial`, or a file in the pending folder in ask mode.
   */
  readonly partialPath: string
  /** Ask mode: the user has answered the dialog (or there was no window to ask in). */
  located: boolean
  /** The user chose `path` in the save dialog, where a file already was: replace it. */
  replaceConfirmed: boolean
  state: DownloadState
  paused: boolean
  canResume: boolean
  received: number
  total: number
  /** Chromium finished with the item. */
  ended: EndState | null
  /** The list row has its final state. */
  finished: boolean
  endedAt: number | null
  emitTimer: NodeJS.Timeout | undefined
  readonly detach: () => void
}

export function createDownloadManager(options: DownloadManagerOptions): DownloadManager {
  const { repository, log } = options
  const now = options.now ?? Date.now
  const throttleMs = options.throttleMs ?? 250
  /** Downloads in progress (or finishing) by list id. */
  const live = new Map<number, Tracked>()
  /** Every download not yet finished, listed or not (for dispose). */
  const handling = new Set<Tracked>()
  /** Final paths of downloads in progress, so two never pick the same name. */
  const reserved = new Set<string>()
  const listeners = new Set<(event: DownloadEvent) => void>()
  let started = 0
  let disposed = false
  /** Ask-mode save dialogs per window, one after another; `size` counts the waiting ones. */
  const dialogQueues = new Map<number, { tail: Promise<unknown>; size: number }>()

  const send = (event: DownloadEvent) => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch (error) {
        log.error('download listener failed', { error })
      }
    }
  }

  const infoOf = (tracked: Tracked, id: number): Download => ({
    id,
    url: tracked.url,
    filename: tracked.filename,
    mimeType: tracked.mimeType,
    receivedBytes: tracked.received,
    totalBytes: tracked.total,
    state: tracked.state,
    paused: tracked.paused,
    canResume: tracked.canResume,
    startedAt: tracked.startedAt,
    endedAt: tracked.endedAt,
    fileMissing: false,
  })

  const emitNow = (tracked: Tracked) => {
    clearTimeout(tracked.emitTimer)
    tracked.emitTimer = undefined
    if (tracked.id !== null && !disposed)
      send({ kind: 'updated', download: infoOf(tracked, tracked.id) })
  }

  /** Progress is throttled; state changes (`immediate`) are sent at once. */
  const emit = (tracked: Tracked, immediate: boolean) => {
    if (immediate) {
      emitNow(tracked)
      return
    }
    if (tracked.emitTimer !== undefined) return
    tracked.emitTimer = setTimeout(() => {
      emitNow(tracked)
    }, throttleMs)
  }

  const readItem = (tracked: Tracked) => {
    const { item } = tracked
    tracked.received = Math.max(0, item.getReceivedBytes())
    tracked.total = Math.max(0, item.getTotalBytes())
    tracked.paused = item.isPaused()
    tracked.canResume = item.canResume()
  }

  /** Adds a download to the list (it then shows on dainamo://downloads). */
  const list = async (tracked: Tracked) => {
    const record = await repository.add({
      url: tracked.url,
      filename: tracked.filename,
      path: tracked.path,
      mimeType: tracked.mimeType,
      totalBytes: tracked.total,
      startedAt: tracked.startedAt,
    })
    tracked.id = record.id
    started += 1
    live.set(record.id, tracked)
    emit(tracked, true)
  }

  /** Records how a download ended, once Chromium is done and its location is known. */
  const finish = async (tracked: Tracked) => {
    const ended = tracked.ended
    if (ended === null || !tracked.located || tracked.finished || tracked.id === null) return
    tracked.finished = true
    let state: EndState = ended
    const reservedPath = tracked.path
    if (ended === 'completed') {
      try {
        // Marked before it gets its final name, so it never appears there unmarked.
        await mark(tracked, tracked.partialPath)
        const placed = tracked.replaceConfirmed
          ? await replaceFile(tracked.partialPath, tracked.path)
          : await placeFile(tracked.partialPath, tracked.path)
        // A copy (another file system) may not carry the mark over.
        if (placed.copied) await mark(tracked, placed.path)
        tracked.path = placed.path
        tracked.filename = basename(placed.path)
      } catch (error) {
        log.error('could not move a finished download to its name', { id: tracked.id, error })
        state = 'interrupted'
      }
    }
    reserved.delete(reservedPath)
    await rm(tracked.partialPath, { force: true }).catch((error: unknown) => {
      log.warn('could not remove a partial download file', { id: tracked.id, error })
    })
    tracked.state = state
    tracked.paused = false
    tracked.canResume = false
    tracked.endedAt = now()
    handling.delete(tracked)
    try {
      await repository.finish(tracked.id, {
        state,
        path: tracked.path,
        filename: tracked.filename,
        totalBytes: tracked.total,
        receivedBytes: tracked.received,
        endedAt: tracked.endedAt,
      })
    } catch (error) {
      log.error('could not record a finished download', { id: tracked.id, error })
    }
    live.delete(tracked.id)
    emit(tracked, true)
    log.info('download finished', { id: tracked.id, state })
  }

  /**
   * Marks a file as downloaded from the internet. A failure is logged and the file kept:
   * the download did succeed, and deleting it would lose data the user asked for (D-027).
   */
  const mark = async (tracked: Tracked, path: string) => {
    try {
      await options.markDownloaded(path, tracked.item.getURL())
    } catch (error) {
      log.error('could not mark a download as coming from the internet', {
        id: tracked.id,
        error,
      })
    }
  }

  const track = (
    item: DownloadItemLike,
    init: { path: string; partialPath: string; filename: string; located: boolean },
  ) => {
    const onUpdated = (_event: unknown, state: 'progressing' | 'interrupted') => {
      readItem(tracked)
      const previous = tracked.state
      tracked.state = state
      emit(tracked, previous !== state)
    }
    const onDone = (_event: unknown, state: EndState) => {
      readItem(tracked)
      tracked.ended = state
      tracked.detach()
      void finish(tracked)
    }
    const tracked: Tracked = {
      id: null,
      item,
      url: downloadUrlOf(item.getURL()),
      mimeType: item.getMimeType().slice(0, 255),
      startedAt: now(),
      filename: init.filename,
      path: init.path,
      partialPath: init.partialPath,
      located: init.located,
      replaceConfirmed: false,
      state: 'progressing',
      paused: false,
      canResume: false,
      received: 0,
      total: Math.max(0, item.getTotalBytes()),
      ended: null,
      finished: false,
      endedAt: null,
      emitTimer: undefined,
      detach: () => {
        item.removeListener('updated', onUpdated)
        item.removeListener('done', onDone)
      },
    }
    item.on('updated', onUpdated)
    item.on('done', onDone)
    handling.add(tracked)
    return tracked
  }

  const listOrCancel = (tracked: Tracked) => {
    list(tracked)
      .then(() => finish(tracked))
      .catch((error: unknown) => {
        log.error('could not record a download; cancelling it', { error })
        drop(tracked)
      })
  }

  /** The listed download `id`, if Chromium is still working on it. */
  const running = (id: number): Tracked | undefined => {
    const tracked = live.get(id)
    return tracked?.ended === null ? tracked : undefined
  }

  /** Stops handling a download that never made the list: cancelled, partial file gone. */
  const drop = (tracked: Tracked) => {
    tracked.detach()
    handling.delete(tracked)
    reserved.delete(tracked.path)
    if (tracked.ended === null) tracked.item.cancel()
    void rm(tracked.partialPath, { force: true }).catch((error: unknown) => {
      log.warn('could not remove a partial download file', { error })
    })
  }

  /** Ask mode: the user picks the location while the download runs. */
  const askForLocation = (
    tracked: Tracked,
    contentsId: number | undefined,
    windowKey: number,
    name: string,
  ) => {
    const directory = options.directory()
    const choose = async () => {
      const suggestion = uniquePath(directory, name, reserved)
      let chosen: string | null | undefined
      try {
        chosen = await options.chooseSavePath(contentsId, suggestion)
      } catch (error) {
        log.warn('could not ask where to save a download; cancelling it', { error })
        chosen = null
      }
      if (disposed) return
      if (chosen === null) {
        drop(tracked)
        return
      }
      if (chosen === undefined) {
        // The window went away: the usual folder.
        tracked.path = uniquePath(directory, name, reserved)
      } else {
        tracked.path = chosen
        // The OS dialog asked the user to confirm replacing a file that is there now.
        tracked.replaceConfirmed = await exists(chosen)
      }
      tracked.filename = basename(tracked.path)
      tracked.located = true
      reserved.add(tracked.path)
      listOrCancel(tracked)
    }
    const queue = dialogQueues.get(windowKey) ?? { tail: Promise.resolve(), size: 0 }
    queue.size += 1
    queue.tail = queue.tail
      .then(choose)
      .catch((error: unknown) => {
        log.error('download location step failed', { error })
      })
      .finally(() => {
        queue.size -= 1
        if (queue.size === 0) dialogQueues.delete(windowKey)
      })
    dialogQueues.set(windowKey, queue)
  }

  return {
    handle(item, contentsId) {
      if (disposed) return false
      if (!options.allowDownload(contentsId, item.getURLChain()[0] ?? item.getURL())) {
        log.warn('blocked a download the page started without the user', {
          url: urlForLog(item.getURL()),
        })
        return false
      }
      // The suggested name comes from the server (Content-Disposition, URL) and is untrusted.
      const name = sanitizeFilename(item.getFilename())
      const windowKey = options.askWhereToSave() ? options.windowOf(contentsId) : undefined
      if (windowKey !== undefined) {
        if ((dialogQueues.get(windowKey)?.size ?? 0) >= MAX_QUEUED_SAVE_DIALOGS) {
          log.warn('blocked a download: too many save dialogs waiting in its window')
          return false
        }
        // Electron needs a path before this handler returns, and would otherwise show its own
        // dialog (no one-per-window guard, not stubbable). The file goes to a pending path in
        // the profile and is moved once the user has chosen (D-027).
        const partialPath = join(options.pendingDirectory, randomUUID())
        item.setSavePath(partialPath)
        const tracked = track(item, { path: '', partialPath, filename: name, located: false })
        askForLocation(tracked, contentsId, windowKey, name)
        return true
      }
      // Not asking (or no window to ask in): a free name in the downloads folder, written
      // under a partial name until it completes.
      const path = uniquePath(options.directory(), name, reserved)
      const partialPath = `${path}${PARTIAL_SUFFIX}`
      item.setSavePath(partialPath)
      reserved.add(path)
      listOrCancel(track(item, { path, partialPath, filename: basename(path), located: true }))
      return true
    },

    async list() {
      const rows = await repository.list(DOWNLOAD_LIST_LIMIT)
      return Promise.all(
        rows.map(async (row) => {
          const tracked = live.get(row.id)
          if (tracked !== undefined && !tracked.finished) return infoOf(tracked, row.id)
          return {
            ...recordInfo(row),
            fileMissing: row.state === 'completed' && !(await exists(row.path)),
          }
        }),
      )
    },

    cancel(id) {
      const tracked = running(id)
      if (tracked === undefined) return false
      tracked.item.cancel()
      return true
    },

    pause(id) {
      const tracked = running(id)
      if (tracked?.state !== 'progressing') return false
      if (!tracked.item.isPaused()) tracked.item.pause()
      readItem(tracked)
      emit(tracked, true)
      return true
    },

    resume(id) {
      const tracked = running(id)
      if (tracked?.item.canResume() !== true) return false
      tracked.item.resume()
      readItem(tracked)
      tracked.state = 'progressing'
      emit(tracked, true)
      return true
    },

    async showInFolder(id) {
      const record = await repository.get(id)
      if (record?.state !== 'completed') return undefined
      if (!(await exists(record.path))) return 'missing'
      // Only ever the path main stored for this id; pages send an id, never a path.
      options.showItemInFolder(record.path)
      return 'shown'
    },

    async remove(id) {
      if (live.has(id)) return false
      const removed = await repository.remove(id)
      if (removed) send({ kind: 'removed', id })
      return removed
    },

    async clear() {
      await repository.clearFinished()
      send({ kind: 'cleared' })
    },

    summary() {
      let active = 0
      let receivedBytes = 0
      let totalBytes = 0
      let indeterminate = false
      for (const tracked of live.values()) {
        if (tracked.finished) continue
        active += 1
        receivedBytes += tracked.received
        totalBytes += tracked.total
        if (tracked.total === 0) indeterminate = true
      }
      return { active, receivedBytes, totalBytes, indeterminate, started }
    },

    onEvent(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async dispose() {
      if (disposed) return
      disposed = true
      listeners.clear()
      const partials: string[] = []
      for (const tracked of handling) {
        clearTimeout(tracked.emitTimer)
        tracked.detach()
        if (tracked.ended !== null) continue
        tracked.item.cancel()
        partials.push(tracked.partialPath)
        if (tracked.id === null) continue
        // The database closes after this step; node:sqlite writes synchronously.
        repository
          .finish(tracked.id, {
            state: 'cancelled',
            path: tracked.path,
            filename: tracked.filename,
            totalBytes: tracked.total,
            receivedBytes: tracked.received,
            endedAt: now(),
          })
          .catch((error: unknown) => {
            log.error('could not record a download cancelled at quit', { id: tracked.id, error })
          })
      }
      handling.clear()
      live.clear()
      await discardFiles(partials, log)
    },
  }
}

function recordInfo(row: DownloadRecord): Omit<Download, 'fileMissing'> {
  return {
    id: row.id,
    url: row.url,
    filename: row.filename,
    mimeType: row.mimeType,
    receivedBytes: row.receivedBytes,
    totalBytes: row.totalBytes,
    // A row still in progress without a live download was cut off (e.g. a failed write).
    state: row.state === 'progressing' ? 'interrupted' : row.state,
    paused: false,
    canResume: false,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  }
}

/** Deletes files (partial downloads), logging the ones that could not be deleted. */
async function discardFiles(paths: readonly string[], log: Logger): Promise<void> {
  await Promise.all(
    paths.map((path) =>
      rm(path, { force: true }).catch((error: unknown) => {
        log.warn('could not remove a partial download file', { error })
      }),
    ),
  )
}

/**
 * Startup: deletes the partial files of downloads a crash or forced quit cut off
 * (`paths` are their final paths, as recorded; the final names themselves are never
 * touched).
 */
export async function discardInterruptedDownloads(
  paths: readonly string[],
  log: Logger,
): Promise<void> {
  await discardFiles(
    paths.filter((path) => path !== '').map((path) => `${path}${PARTIAL_SUFFIX}`),
    log,
  )
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    // access() rejecting means the file is not there (or not reachable), which is the answer.
    return false
  }
}

interface Placed {
  readonly path: string
  /** The file was copied, not linked or renamed (its extended attributes may be lost). */
  readonly copied: boolean
}

/**
 * Moves a finished download to `target` without ever replacing a file: a hard link fails
 * if the name exists (then `name (n)` is tried); across file systems, or where links are
 * not supported, an exclusive copy. Resolves to the path used.
 */
async function placeFile(source: string, target: string): Promise<Placed> {
  await mkdir(dirname(target), { recursive: true })
  const name = basename(target)
  for (let n = 0; n < 1000; n += 1) {
    const candidate = n === 0 ? target : join(dirname(target), numberedName(name, n))
    try {
      let copied = false
      try {
        await link(source, candidate)
      } catch (error) {
        if (codeOf(error) === 'EEXIST') throw error
        await copyFile(source, candidate, constants.COPYFILE_EXCL)
        copied = true
      }
      await unlink(source)
      return { path: candidate, copied }
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error
    }
  }
  throw new Error('no free file name for the download')
}

/**
 * Moves a finished download to `target`, replacing the file there: only for a path the
 * user chose in the save dialog, which asked them to confirm replacing it (D-027). A rename
 * replaces it atomically; across file systems the copy goes to a temporary name in the
 * target's folder first and is then renamed over it.
 */
async function replaceFile(source: string, target: string): Promise<Placed> {
  try {
    await rename(source, target)
    return { path: target, copied: false }
  } catch (error) {
    if (codeOf(error) !== 'EXDEV') throw error
  }
  const temporary = `${target}.${randomUUID()}${PARTIAL_SUFFIX}`
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL)
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  await unlink(source)
  return { path: target, copied: true }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}
