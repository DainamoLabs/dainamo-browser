import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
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
}

/** A fresh, empty profile directory (realpath: on macOS /var is a symlink to /private/var). */
export async function createProfileDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'dainamo-e2e-')))
}

/** Launches the built app (`out/`), by default with a throwaway profile directory. */
export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  const ownsProfile = options.userDataDir === undefined
  const userDataDir = options.userDataDir ?? (await createProfileDir())
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${userDataDir}`, ...(options.args ?? [])],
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
          await attachLogIfFailed(userDataDir)
        } catch (error) {
          process.stderr.write(`could not attach the app's log: ${String(error)}\n`)
        }
        if (ownsProfile) await rm(userDataDir, { recursive: true, force: true })
      }
    },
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
 * Attaches the app's own log (`<profile>/logs/main.log`) to a failed test, so a failure on
 * CI comes with what main logged (the profile is deleted afterwards).
 */
async function attachLogIfFailed(userDataDir: string): Promise<void> {
  const info = test.info()
  if (info.status === info.expectedStatus) return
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
