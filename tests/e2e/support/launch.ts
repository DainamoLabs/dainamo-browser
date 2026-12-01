import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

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
        // Also after a failed close, so failing tests don't leave profiles in the temp dir.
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
