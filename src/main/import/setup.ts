import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { utilityProcess } from 'electron'
import { registerImportHandlers } from '../ipc/handlers/import'
import type { EventTarget, IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { HistoryService } from '../services/history'
import { chooseBookmarkFile } from '../windows/file-dialogs'
import { createBrowserImport, IMPORT_IDLE_TIMEOUT_MS } from './browser-import'
import { browserLocations } from './browser-sources'
import { startImportProcess, type ChildProcessLike } from './import-process'
import type { ImportJob, ToWorker } from './protocol'
import { checkImportProcess } from './self-check'
import { IMPORT_WORKER_PATH } from './worker-path'

export interface BrowserImportFeatureDeps {
  readonly router: IpcRouter
  readonly bookmarks: BookmarkService
  readonly history: HistoryService
  /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
  readonly windowUiOf: (contentsId: number) => number | undefined
  readonly contentsOf: (contentsId: number) => EventTarget | undefined
  /**
   * Where job folders go: a folder of this profile (one Dainamo process per profile), so
   * leftovers can be removed at startup without touching another instance's jobs.
   */
  readonly tempRoot: string
  /**
   * Run the import process once on a file of its own at startup and log the outcome: the
   * `--dainamo-check-import-process` switch with DAINAMO_SMOKE_IMPORT_CHECK=1, for the
   * packaged smoke test (D-071; see `importCheckRequested`).
   */
  readonly selfCheck: boolean
  readonly log: Logger
}

/** Job folders are named with this prefix; leftovers from a crash are removed at startup. */
const TEMP_PREFIX = 'dainamo-import-'

/** Environment variables the import process keeps (no NODE_OPTIONS, no ELECTRON_*). */
const KEPT_ENV = ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'SystemRoot', 'SYSTEMROOT', 'windir']

/** Starts the import process: one Electron utility process per import (D-071). */
function forkImportProcess(): ChildProcessLike {
  const env: Record<string, string> = { DAINAMO_IMPORT_PROCESS: '1' }
  for (const key of KEPT_ENV) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  // stdio ignored: the process reports through messages only. No session: it has no use
  // for the network. No `disclaim`: on macOS it reads Safari's files under Dainamo's Full
  // Disk Access, so it must stay Dainamo's responsibility.
  const child = utilityProcess.fork(IMPORT_WORKER_PATH, [], {
    serviceName: 'Dainamo Import',
    stdio: 'ignore',
    env,
  })
  const adapter: ChildProcessLike = {
    postMessage: (message: ToWorker) => {
      child.postMessage(message)
    },
    kill: () => child.kill(),
    on(event: 'message' | 'exit' | 'spawn', listener: (value: never) => void) {
      child.on(event as 'message', listener as (message: unknown) => void)
      return adapter
    },
  }
  return adapter
}

/** Settings → Import: the handlers and the import service. */
export function setupBrowserImport(deps: BrowserImportFeatureDeps): {
  readonly dispose: () => Promise<void>
} {
  const { log } = deps
  const startProcess = (job: ImportJob) =>
    startImportProcess({ fork: forkImportProcess, job, idleTimeoutMs: IMPORT_IDLE_TIMEOUT_MS, log })
  const makeTempDir = async () => {
    await mkdir(deps.tempRoot, { recursive: true, mode: 0o700 })
    return mkdtemp(join(deps.tempRoot, TEMP_PREFIX))
  }
  const removeTempDir = (dir: string) => rm(dir, { recursive: true, force: true })
  const importer = createBrowserImport({
    bookmarks: deps.bookmarks,
    history: deps.history,
    // HOME is read on each use (os.homedir() follows it), so e2e tests can point main at
    // fixture profiles from the test runner; pages cannot change main's environment.
    locations: () => browserLocations(process.platform, homedir(), process.env),
    chooseHtmlFile: async (contentsId) => {
      const uiId = deps.windowUiOf(contentsId)
      return uiId === undefined ? undefined : chooseBookmarkFile(uiId)
    },
    startProcess,
    makeTempDir,
    removeTempDir,
    log,
  })
  registerImportHandlers(deps.router, { importer, contentsOf: deps.contentsOf })
  removeLeftovers(deps.tempRoot, log)
    .catch((error: unknown) => {
      log.warn('could not remove old import folders', { error })
    })
    .then(async () => {
      if (deps.selfCheck)
        await checkImportProcess({ startProcess, makeTempDir, removeTempDir, log })
    })
    .catch((error: unknown) => {
      log.error('import process check failed', { error })
    })
  return { dispose: () => importer.dispose() }
}

/** Job folders a crash left behind (database copies are private data). */
async function removeLeftovers(tempRoot: string, log: Logger): Promise<void> {
  let names: string[]
  try {
    names = await readdir(tempRoot)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return
    throw error
  }
  const leftovers = names.filter((name) => name.startsWith(TEMP_PREFIX))
  for (const name of leftovers) await rm(join(tempRoot, name), { recursive: true, force: true })
  if (leftovers.length > 0) log.info('removed old import folders', { count: leftovers.length })
}
