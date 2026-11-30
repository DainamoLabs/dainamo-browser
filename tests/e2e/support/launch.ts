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

/** Launches the built app (`out/`) with a throwaway profile directory. */
export async function launchApp(): Promise<LaunchedApp> {
  // realpath: on macOS the temp dir is a symlink (/var → /private/var).
  const userDataDir = await realpath(await mkdtemp(join(tmpdir(), 'dainamo-e2e-')))
  const app = await electron.launch({
    args: [projectRoot, `--user-data-dir=${userDataDir}`],
    cwd: projectRoot,
  })
  return {
    app,
    userDataDir,
    async close() {
      await app.close()
      await rm(userDataDir, { recursive: true, force: true })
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
    const page = app.windows().find((candidate) => candidate.url().startsWith('dainamo://ui/'))
    if (page !== undefined) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('browser UI page did not appear')
}
