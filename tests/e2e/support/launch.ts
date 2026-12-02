import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test'

export const projectRoot = join(import.meta.dirname, '..', '..', '..')

export interface LaunchedApp {
  readonly app: ElectronApplication
  readonly userDataDir: string
  close(): Promise<void>
}

export interface LaunchOptions {
  /**
   * An existing profile directory to launch with, e.g. to relaunch with the same profile.
   * The caller owns it: close() leaves it in place.
   */
  readonly userDataDir?: string
  /** Extra environment variables for the app (e.g. `DAINAMO_E2E_PUBLIC_ORIGINS`). */
  readonly env?: Readonly<Record<string, string>>
  /**
   * Extra command-line switches: Chromium's (e.g. `--host-resolver-rules=…` to map test host
   * names) or the app's (e.g. `--dainamo-check-import-process`).
   */
  readonly args?: readonly string[]
  /**
   * `false`: on Windows, return as soon as the app has started, without waiting for the app
   * to open the browsing session's cookie database (see `cookieDatabaseOpened`), e.g. to see
   * what the app's own startup does. Elsewhere the launch never waits for it.
   */
  readonly waitForCookieStore?: boolean
}

/** A fresh, empty profile directory (realpath: on macOS /var is a symlink to /private/var). */
export async function createProfileDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'dainamo-e2e-')))
}

/** Launches the built app (`out/`), by default with a throwaway profile directory. */
export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  const ownsProfile = options.userDataDir === undefined
  const userDataDir = options.userDataDir ?? (await createProfileDir())
  // A test that writes its own net-log (first-load.spec.ts) keeps it: one switch only.
  const ownNetLog = options.args?.some((arg) => arg.startsWith('--log-net-log=')) === true
  const netLog =
    process.env.DAINAMO_E2E_NET_LOG === '1' && !ownNetLog ? await netLogPath() : undefined
  const app = await electron.launch({
    args: [
      projectRoot,
      `--user-data-dir=${userDataDir}`,
      ...(netLog !== undefined ? [`--log-net-log=${netLog}`] : []),
      ...(options.args ?? []),
    ],
    cwd: projectRoot,
    // Playwright adds --no-sandbox on Linux unless told not to: Chromium's sandbox stays on
    // in every test, as in the product (D-091).
    chromiumSandbox: true,
    // Playwright emulates `prefers-color-scheme: light` by default, which would override the
    // theme main sets through nativeTheme (D-059); the app's own color scheme applies.
    colorScheme: null,
    ...(options.env !== undefined && {
      env: { ...(process.env as Record<string, string>), ...options.env },
    }),
  })
  // Only the Windows app opens the database at startup (D-101); elsewhere it takes ~2 ms on
  // first use, and the harness must not open it in an order the product never does.
  if (process.platform === 'win32' && options.waitForCookieStore !== false) {
    try {
      await cookieDatabaseOpened(userDataDir)
    } catch (error) {
      // The caller gets no LaunchedApp to close: clean up here, keeping this error.
      await cleanUpFailedLaunch(app, { userDataDir, ownsProfile, netLog })
      throw error
    }
  }
  return {
    app,
    userDataDir,
    async close() {
      try {
        await app.close()
      } finally {
        // Neither step may replace a close error, and the profile is always removed (also
        // after a failed close, so failing tests don't leave profiles in the temp dir).
        try {
          if (failing()) {
            await attachLog(userDataDir)
            if (netLog !== undefined) await attachNetLog(netLog)
          } else if (netLog !== undefined) {
            await rm(netLog, { force: true })
          }
        } catch (error) {
          process.stderr.write(`could not attach the app's logs: ${String(error)}\n`)
        }
        if (ownsProfile) await rm(userDataDir, { recursive: true, force: true })
      }
    },
  }
}

/** How long a launch waits for the cookie database (stalled Windows runners took 8 s+). */
const COOKIE_DATABASE_WAIT_MS = 20_000
/** How long a failed launch waits for the app to close before killing it. */
const FAILED_LAUNCH_CLOSE_MS = 10_000

/**
 * Waits until the Windows app has opened the browsing session's cookie database (D-102): its
 * `cookie database opened` log line (`warmCookieStore()`, D-101). Until then every page load
 * that may send cookies waits before its request is sent; on a new profile on Windows runners
 * the open took 150–650 ms, and seconds when the runner's disk stalled, and a test's first
 * navigation then got no response within its 5 s wait. Tests check what a navigation does,
 * not how fast a new profile's disk setup is, so a launch is ready once the database is open.
 * This waits for that readiness condition, not with a longer navigation timeout, and only
 * reads the app's log: the app alone opens the store, as in the product.
 *
 * Bounded, well inside the 30 s test timeout: a database that never opens fails the launch
 * with this message instead of a test timeout.
 */
async function cookieDatabaseOpened(userDataDir: string): Promise<void> {
  const entry = await waitForMainLog(
    userDataDir,
    (candidate) =>
      candidate.message === 'cookie database opened' ||
      candidate.message === 'could not open the cookie database at startup',
    COOKIE_DATABASE_WAIT_MS,
  )
  if (entry === undefined) {
    throw new Error(
      `the app did not open the cookie database within ${String(COOKIE_DATABASE_WAIT_MS)} ms`,
    )
  }
  if (entry.message !== 'cookie database opened') {
    throw new Error(`the app could not open the cookie database: ${JSON.stringify(entry)}`)
  }
}

/** One line of the app's JSON Lines log (`src/main/logging`). */
export interface MainLogEntry {
  readonly scope?: string
  readonly level?: string
  readonly message?: string
  readonly context?: unknown
}

/** The app's log so far (`<profile>/logs/main.log`), oldest first; empty before it exists. */
export async function readMainLog(userDataDir: string): Promise<MainLogEntry[]> {
  let text: string
  try {
    text = await readFile(join(userDataDir, 'logs', 'main.log'), 'utf8')
  } catch (error) {
    // The file appears with the app's first write.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  // Complete lines only: the last one may still be being written.
  return text
    .split('\n')
    .slice(0, -1)
    .map((line) => JSON.parse(line) as MainLogEntry)
}

/**
 * The first entry of the app's log that `matches`, once it appears; `undefined` if none did
 * within `timeoutMs`.
 */
export async function waitForMainLog(
  userDataDir: string,
  matches: (entry: MainLogEntry) => boolean,
  timeoutMs: number,
): Promise<MainLogEntry | undefined> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = (await readMainLog(userDataDir)).find(matches)
    if (found !== undefined || Date.now() >= deadline) return found
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/**
 * Closes the app of a launch that failed (bounded: killed if it does not close), attaches its
 * logs and removes a profile the launch created. Problems are reported on stderr, never
 * thrown, so the launch's own error is the one the test reports.
 */
async function cleanUpFailedLaunch(
  app: ElectronApplication,
  launch: { userDataDir: string; ownsProfile: boolean; netLog: string | undefined },
): Promise<void> {
  const report = (what: string, error: unknown) => {
    process.stderr.write(`after a failed launch, ${what}: ${String(error)}\n`)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const closed = await Promise.race([
      app.close().then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          resolve(false)
        }, FAILED_LAUNCH_CLOSE_MS)
      }),
    ])
    if (!closed) {
      report('the app did not close', `within ${String(FAILED_LAUNCH_CLOSE_MS)} ms; killing it`)
      await killApp(app)
    }
  } catch (error) {
    report('could not close the app', error)
  } finally {
    clearTimeout(timer)
  }
  try {
    await attachLog(launch.userDataDir)
    if (launch.netLog !== undefined) await attachNetLog(launch.netLog)
  } catch (error) {
    report("could not attach the app's logs", error)
  }
  try {
    if (launch.ownsProfile) await rm(launch.userDataDir, { recursive: true, force: true })
  } catch (error) {
    report('could not remove the profile', error)
  }
}

/**
 * The browser UI page. Playwright also sees each tab's webContents as a page, and the first
 * tab may report before the UI does, so `firstWindow()` is not reliable.
 */
export async function browserUi(app: ElectronApplication, timeoutMs = 10_000): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // The address-bar dropdown overlay (dainamo://ui/suggestions) is on the same origin.
    const page = app.windows().find((candidate) => candidate.url() === 'dainamo://ui/')
    if (page !== undefined) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('browser UI page did not appear')
}

/**
 * With `DAINAMO_E2E_NET_LOG=1`, each launch writes Chromium's net-log (requests, proxy and
 * host resolution, connections, the cookie store) into the test's output folder; it is kept
 * and attached for failed tests only (docs/development.md, "e2e tests").
 */
let netLogCount = 0
async function netLogPath(): Promise<string> {
  netLogCount += 1
  const path = test.info().outputPath(`net-log-${String(netLogCount)}.json`)
  await mkdir(dirname(path), { recursive: true })
  return path
}

/** Whether the current test is failing (its status differs from the expected one). */
function failing(): boolean {
  const info = test.info()
  return info.status !== info.expectedStatus
}

async function attachNetLog(path: string): Promise<void> {
  await test.info().attach('net-log', { path, contentType: 'application/json' })
}

/**
 * Attaches the app's own log (`<profile>/logs/main.log`) to the test, for failures: a failure
 * on CI then comes with what main logged (the profile is deleted afterwards).
 */
async function attachLog(userDataDir: string): Promise<void> {
  const info = test.info()
  try {
    // Copied into the test's output folder (test-results/, which CI uploads).
    const copy = info.outputPath(`main-${String(info.attachments.length)}.log`)
    await mkdir(dirname(copy), { recursive: true })
    await copyFile(join(userDataDir, 'logs', 'main.log'), copy)
    await info.attach('main.log', { path: copy, contentType: 'text/plain' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/**
 * Whether the app's process `pid` is still running. The app's processes all run the same
 * executable as the test's user, so a pid now held by another executable (Windows reuses
 * pids quickly) or by another user (EPERM) belongs to a process that replaced it.
 */
async function isRunning(pid: number, image: string): Promise<boolean> {
  if (process.platform === 'win32') {
    const { stdout } = await promisify(execFile)('tasklist', [
      '/FI',
      `PID eq ${String(pid)}`,
      '/FO',
      'CSV',
      '/NH',
    ])
    // `"electron.exe","1234",…` for a running process; an "INFO: No tasks…" line otherwise.
    return stdout.toLowerCase().startsWith(`"${image.toLowerCase()}","${String(pid)}"`)
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH' || code === 'EPERM') return false
    throw error
  }
}

/**
 * Kills the app as a crash would and waits until every process it had started has exited.
 * On Windows, killing only the browser process (TerminateProcess) leaves its child
 * processes running with its stdio handles and the profile in use, so the next launch on
 * that profile quits as a second instance and Playwright never sees the app close
 * (observed on CI): there the whole process tree is killed (`taskkill /T /F`).
 */
export async function killApp(app: ElectronApplication): Promise<void> {
  const pids = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((metric) => metric.pid),
  )
  const closed = app.waitForEvent('close')
  const child = app.process()
  if (process.platform === 'win32') {
    if (child.pid === undefined) throw new Error('the app has no process id')
    await promisify(execFile)('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  } else {
    child.kill('SIGKILL')
  }
  await closed
  const image = basename(child.spawnfile)
  await expect
    .poll(
      async () => {
        const running = await Promise.all(pids.map((pid) => isRunning(pid, image)))
        return pids.filter((_, index) => running[index])
      },
      { timeout: 15_000 },
    )
    .toEqual([])
}
