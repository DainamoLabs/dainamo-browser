import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'

let profile: string
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await rm(profile, { recursive: true, force: true })
})

interface Session {
  readonly launched: LaunchedApp
  readonly app: ElectronApplication
  readonly ui: Page
}

const launch = async (): Promise<Session> => {
  const launched = await launchApp({ userDataDir: profile })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBeGreaterThan(0)
  return { launched, app: launched.app, ui }
}

const quit = async ({ launched }: Session) => {
  running.splice(running.indexOf(launched), 1)
  await launched.close()
}

const withDatabase = <T>(run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    return run(db)
  } finally {
    db.close()
  }
}

/** Turns on "Continue where you left off", then closes the settings tab. */
const chooseRestore = async ({ app, ui }: Session) => {
  const id = await ui.evaluate(() =>
    window.dainamo.tabs.create({ url: 'dainamo://settings/startup' }),
  )
  const settings = await tabPage(app, 'dainamo://settings/startup')
  await settings.getByTestId('startup-restore').check()
  await expect(settings.getByTestId('startup-restore')).toBeChecked()
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), id)
}

/** The primary display's work area, where the test puts its windows. */
const workArea = (app: ElectronApplication) =>
  app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)

interface WindowFacts {
  readonly bounds: { x: number; y: number; width: number; height: number }
  readonly normal: { x: number; y: number; width: number; height: number }
  readonly maximized: boolean
}

const windows = (app: ElectronApplication): Promise<WindowFacts[]> =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .sort((a, b) => a.id - b.id)
      .map((win) => ({
        bounds: win.getBounds(),
        normal: win.getNormalBounds(),
        maximized: win.isMaximized(),
      })),
  )

test('window size and position, and maximized state, are restored with the session', async () => {
  const first = await launch()
  await chooseRestore(first)
  const area = await workArea(first.app)
  const placed = {
    x: area.x + 40,
    y: area.y + 30,
    width: Math.min(900, area.width - 80),
    height: Math.min(620, area.height - 60),
  }
  await first.app.evaluate(({ BrowserWindow }, bounds) => {
    BrowserWindow.getAllWindows()[0]?.setBounds(bounds)
  }, placed)
  await expect.poll(async () => (await windows(first.app))[0]?.bounds).toEqual(placed)

  // A second window, maximized (its normal bounds are kept for un-maximizing). On X11,
  // maximizing is a request to the window manager, and CI's Xvfb runs none, so the window
  // never becomes maximized there: on Linux the second window stays normal (D-093).
  const maximize = process.platform !== 'linux'
  await clickMenuItem(first.app, 'new-window')
  await expect.poll(async () => (await windows(first.app)).length).toBe(2)
  const second = {
    x: area.x + 120,
    y: area.y + 80,
    width: Math.min(700, area.width - 200),
    height: Math.min(500, area.height - 120),
  }
  await first.app.evaluate(
    ({ BrowserWindow }, { bounds, max }) => {
      const win = BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0]
      win?.setBounds(bounds)
      if (max) win?.maximize()
    },
    { bounds: second, max: maximize },
  )
  if (maximize) await expect.poll(async () => (await windows(first.app))[1]?.maximized).toBe(true)
  else await expect.poll(async () => (await windows(first.app))[1]?.bounds).toEqual(second)
  await quit(first)

  expect(
    withDatabase((db) =>
      db
        .prepare(
          'SELECT window_ordinal, x, y, width, height, state FROM session_windows ORDER BY window_ordinal',
        )
        .all()
        .map((row) => ({ ...row })),
    ),
  ).toEqual([
    { window_ordinal: 0, ...placed, state: 'normal' },
    { window_ordinal: 1, ...second, state: maximize ? 'maximized' : 'normal' },
  ])

  const restored = await launch()
  await expect.poll(async () => (await windows(restored.app)).length).toBe(2)
  const [one, two] = await windows(restored.app)
  expect(one?.bounds).toEqual(placed)
  expect(one?.maximized).toBe(false)
  if (maximize)
    await expect.poll(async () => (await windows(restored.app))[1]?.maximized).toBe(true)
  else expect(two?.bounds).toEqual(second)
  expect(two?.normal).toEqual(second)
  await quit(restored)
})

test('a window saved off-screen comes back onto a display, at least the minimum size', async () => {
  const first = await launch()
  await chooseRestore(first)
  await quit(first)
  // As if saved on a display that is no longer connected, and squashed.
  withDatabase((db) => {
    db.prepare('UPDATE session_windows SET x = -30000, y = -30000, width = 50, height = 40').run()
  })
  const restored = await launch()
  const area = await workArea(restored.app)
  const [win] = await windows(restored.app)
  if (win === undefined) throw new Error('no window')
  expect(win.bounds.width).toBeGreaterThanOrEqual(480)
  expect(win.bounds.height).toBeGreaterThanOrEqual(360)
  // On the nearest display (the primary one here): fully inside its work area.
  const displays = await restored.app.evaluate(({ screen }) =>
    screen.getAllDisplays().map((display) => display.workArea),
  )
  expect(
    displays.some(
      (work) =>
        win.bounds.x >= work.x &&
        win.bounds.y >= work.y &&
        win.bounds.x + win.bounds.width <= work.x + work.width &&
        win.bounds.y + win.bounds.height <= work.y + work.height,
    ),
  ).toBe(true)
  expect(area.width).toBeGreaterThan(0)
  await quit(restored)
})

test('a new window cascades from the focused one; private windows are never saved', async () => {
  const first = await launch()
  await chooseRestore(first)
  const area = await workArea(first.app)
  const placed = { x: area.x + 20, y: area.y + 20, width: 800, height: 560 }
  await first.app.evaluate(({ BrowserWindow }, bounds) => {
    const win = BrowserWindow.getAllWindows()[0]
    win?.setBounds(bounds)
    win?.focus()
  }, placed)
  await expect.poll(async () => (await windows(first.app))[0]?.bounds).toEqual(placed)
  await clickMenuItem(first.app, 'new-window')
  await expect.poll(async () => (await windows(first.app)).length).toBe(2)
  expect((await windows(first.app))[1]?.bounds).toEqual({
    ...placed,
    x: placed.x + 24,
    y: placed.y + 24,
  })
  await clickMenuItem(first.app, 'new-private-window')
  await expect.poll(async () => (await windows(first.app)).length).toBe(3)
  await quit(first)
  expect(
    withDatabase(
      (db) => db.prepare('SELECT COUNT(*) AS n FROM session_windows').get() as { n: number },
    ).n,
  ).toBe(2)
})

test('the browser UI can show the application menu (the Windows/Linux menu button)', async () => {
  const session = await launch()
  const { app, ui } = session
  // macOS has its own menu bar; elsewhere the title bar hides the native one (D-063).
  await expect(ui.getByTestId('app-menu-button')).toHaveCount(process.platform === 'darwin' ? 0 : 1)
  // Native menus cannot be captured on screen: record the popup instead.
  await app.evaluate(({ Menu }) => {
    const calls: unknown[] = []
    ;(globalThis as { __menuPopups?: unknown[] }).__menuPopups = calls
    Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
      calls.push({
        isAppMenu: this === Menu.getApplicationMenu(),
        x: options?.x,
        y: options?.y,
        hasWindow: options?.window !== undefined,
      })
    }
  })
  await ui.evaluate(() => window.dainamo.window.showAppMenu({ x: 1200, y: 40 }))
  expect(
    await app.evaluate(() => (globalThis as { __menuPopups?: unknown[] }).__menuPopups),
  ).toEqual([{ isAppMenu: true, x: 1200, y: 40, hasWindow: true }])
  await quit(session)
})
