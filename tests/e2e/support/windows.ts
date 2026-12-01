import { expect, type ElectronApplication, type JSHandle, type Page } from '@playwright/test'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Where the browser UI is served from in built runs. */
const BROWSER_UI_URL = 'dainamo://ui/'

/** Every browser UI page (one per window), in no particular order. */
export function browserUis(app: ElectronApplication): Page[] {
  return app.windows().filter((page) => page.url() === BROWSER_UI_URL)
}

/** Waits for a browser UI that is not one of `known` (a window just opened) and returns it. */
export async function newBrowserUi(
  app: ElectronApplication,
  known: readonly Page[],
): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = browserUis(app).find((page) => !known.includes(page))
      return found !== undefined
    })
    .toBe(true)
  if (found === undefined) throw new Error('no new browser UI')
  await found.waitForLoadState('domcontentloaded')
  return found
}

/** The BrowserWindow id of a browser UI page. */
export async function windowIdOf(app: ElectronApplication, ui: Page): Promise<number> {
  const handle = (await app.browserWindow(ui)) as JSHandle<Electron.BrowserWindow>
  return handle.evaluate((win) => win.id)
}

/** The webContents id of a browser UI page. */
export async function uiContentsIdOf(app: ElectronApplication, ui: Page): Promise<number> {
  const handle = (await app.browserWindow(ui)) as JSHandle<Electron.BrowserWindow>
  return handle.evaluate((win) => win.webContents.id)
}

/** The webContents id of the active (attached) tab view of window `windowId`. */
export function activeTabContentsIdIn(app: ElectronApplication, windowId: number): Promise<number> {
  return app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id)
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    if (child === undefined) throw new Error(`no attached tab view in window ${id}`)
    return (child as Electron.WebContentsView).webContents.id
  }, windowId)
}

/** Runs a script in the active tab of window `windowId`, as if the user did it. */
export function runInWindow<T>(
  app: ElectronApplication,
  windowId: number,
  script: string,
): Promise<T> {
  return app.evaluate(
    async ({ BrowserWindow }, { id, code }) => {
      const win = BrowserWindow.fromId(id)
      const child = win?.contentView.children.find((view) => 'webContents' in view)
      if (child === undefined) throw new Error(`no attached tab view in window ${id}`)
      const contents = (child as Electron.WebContentsView).webContents
      return (await contents.executeJavaScript(code, true)) as T
    },
    { id: windowId, code: script },
  )
}

/** Navigates the active tab of the window showing `ui` as if typed, and waits for the load. */
export async function visitIn(ui: Page, url: string): Promise<void> {
  const tabId = await ui.evaluate(async () => (await window.dainamo.tabs.getState()).activeTabId)
  if (tabId === null) throw new Error('no active tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tabId,
    url,
  ] as const)
  await expect
    .poll(() =>
      ui.evaluate(async () => {
        const state = await window.dainamo.tabs.getState()
        const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
        return tab === undefined ? null : { url: tab.url, loading: tab.isLoading }
      }),
    )
    .toEqual({ url, loading: false })
}

/** The URLs of the tabs of the window showing `ui`, in strip order. */
export function tabUrls(ui: Page): Promise<string[]> {
  return ui.evaluate(async () => (await window.dainamo.tabs.getState()).tabs.map((tab) => tab.url))
}

/** Runs `query` on the profile database read-only (the app may be running). */
export function readProfile<T>(userDataDir: string, query: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(userDataDir, 'profile', 'dainamo.db'), { readOnly: true })
  try {
    return query(db)
  } finally {
    db.close()
  }
}

/** Writes a setting into the profile database (the app must not be running). */
export function storeSetting(userDataDir: string, key: string, value: unknown): void {
  const db = new DatabaseSync(join(userDataDir, 'profile', 'dainamo.db'))
  try {
    db.prepare(
      `INSERT INTO settings VALUES (?, ?, 1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(key, JSON.stringify(value))
  } finally {
    db.close()
  }
}
