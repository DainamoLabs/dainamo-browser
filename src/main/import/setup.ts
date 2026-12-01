import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { MAX_IMPORT_BYTES, MAX_IMPORT_DATABASE_BYTES } from '@shared/import'
import type { ContentsRole } from '../app/contents-registry'
import { registerImportHandlers } from '../ipc/handlers/import'
import type { EventTarget, IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { BookmarkService } from '../services/bookmarks'
import type { HistoryService } from '../services/history'
import { chooseBookmarkFile } from '../windows/file-dialogs'
import { createBrowserImport, IMPORT_IDLE_TIMEOUT_MS } from './browser-import'
import { browserLocations } from './browser-sources'
import { startImportProcess } from './import-process'
import type { ImportJob } from './protocol'
import { IMPORT_SANDBOX_SCRIPT_PATH } from './sandbox-path'
import { importSandboxSession, openImportSandbox, type SandboxView } from './sandbox-view'
import { checkImportProcess, checkSandboxIsolation } from './self-check'
import { copyDatabase, openFileSource } from './source-files'

export interface BrowserImportFeatureDeps {
  readonly router: IpcRouter
  readonly bookmarks: BookmarkService
  readonly history: HistoryService
  /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
  readonly windowUiOf: (contentsId: number) => number | undefined
  readonly contentsOf: (contentsId: number) => EventTarget | undefined
  /** Registers the sandbox's webContents (its role keeps it from ever navigating). */
  readonly registerContents: (contents: WebContents, role: ContentsRole) => void
  /** The import sandbox's preload (it only hands the page its port). */
  readonly sandboxPreload: string
  /**
   * Where job folders go: a folder of this profile (one Dainamo process per profile), so
   * leftovers can be removed at startup without touching another instance's jobs.
   */
  readonly tempRoot: string
  /**
   * Run the import sandbox once on files of its own at startup, and its isolation check,
   * and log the outcomes: the `--dainamo-check-import-process` switch with
   * DAINAMO_SMOKE_IMPORT_CHECK=1, for the smoke and e2e tests (D-071, D-087; see
   * `importCheckRequested`).
   */
  readonly selfCheck: boolean
  readonly log: Logger
}

/** Job folders are named with this prefix; leftovers from a crash are removed at startup. */
const TEMP_PREFIX = 'dainamo-import-'

/**
 * Longest wait for the import sandbox's page to load and take its port (D-087). It loads
 * from the app's own files in well under a second; a renderer that cannot start fails the
 * import after this instead of leaving it "reading".
 */
const IMPORT_START_TIMEOUT_MS = 30_000

/** Settings → Import: the handlers and the import service. */
export function setupBrowserImport(deps: BrowserImportFeatureDeps): {
  readonly dispose: () => Promise<void>
} {
  const { log } = deps
  const openSandbox = () =>
    openImportSandbox({
      scriptPath: IMPORT_SANDBOX_SCRIPT_PATH,
      preloadPath: deps.sandboxPreload,
      register: deps.registerContents,
      log,
    })
  const startProcess = (job: ImportJob) =>
    startImportProcess({
      open: openSandbox,
      job,
      // Main reads every file; the sandbox only ever gets bytes (D-087).
      openSource: (source) =>
        source.database
          ? copyDatabase(source.path, job.tempDir, MAX_IMPORT_DATABASE_BYTES)
          : openFileSource(source.path, MAX_IMPORT_BYTES),
      idleTimeoutMs: IMPORT_IDLE_TIMEOUT_MS,
      startTimeoutMs: IMPORT_START_TIMEOUT_MS,
      log,
    })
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
      if (!deps.selfCheck) return
      await checkImportProcess({ startProcess, makeTempDir, removeTempDir, log })
      await checkSandboxIsolation({
        openProbe: () => openProbe(openSandbox, log),
        makeTempDir,
        removeTempDir,
        log,
      })
    })
    .catch((error: unknown) => {
      log.error('import process check failed', { error })
    })
  return { dispose: () => importer.dispose() }
}

/** A sandbox opened for the isolation check only: its page, loaded, and its session. */
async function openProbe(open: () => SandboxView, log: Logger) {
  const sandbox = open()
  await new Promise<void>((resolve, reject) => {
    sandbox.on('spawn', resolve)
    sandbox.on('exit', (reason) => {
      reject(new Error(`the import sandbox stopped: ${reason}`))
    })
  })
  const target = await importSandboxSession(IMPORT_SANDBOX_SCRIPT_PATH, log)
  return {
    executeJavaScript: (code: string) => sandbox.contents.executeJavaScript(code),
    sessionFetch: (url: string) => target.fetch(url),
    close: () => {
      sandbox.kill()
    },
  }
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
