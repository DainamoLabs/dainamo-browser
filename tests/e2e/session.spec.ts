import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import type { TabsSnapshot } from '../../src/shared/ipc/contract'
import { FixtureServer, type FixtureRoute } from './support/fixture-server'
import { browserUi, createProfileDir, killApp, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'

let profile: string
let fixtures: FixtureServer
const running: LaunchedApp[] = []

/** A page that must be fetched again on every load, so requests show what was loaded. */
const page = (title: string): FixtureRoute => ({
  body: `<!doctype html><title>${title}</title><p>${title}</p>`,
  type: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
})

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start({
    '/a': page('Page A'),
    '/b': page('Page B'),
    '/c': page('Page C'),
    '/d': page('Page D'),
    '/slow': {
      body: '<!doctype html><title>Slow page</title>',
      type: 'text/html; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
      delayMs: 2_500,
    },
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await fixtures.stop()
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

const activeTab = (snapshot: TabsSnapshot) =>
  snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId)

/** Navigates tab `tabId` to `url` and waits until it has loaded there. */
const navigate = async (ui: Page, tabId: number, url: string) => {
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tabId,
    url,
  ] as const)
  await expect
    .poll(async () => {
      const tab = (await tabsState(ui)).tabs.find((candidate) => candidate.id === tabId)
      return tab?.isLoading === false ? tab.url : null
    })
    .toBe(url)
}

/** Opens a tab at `url` and waits for it to load; resolves to its id. */
const openTab = async (ui: Page, url: string, active = true) => {
  const id = await ui.evaluate(
    ([target, activate]) => window.dainamo.tabs.create({ url: target, active: activate }),
    [url, active] as const,
  )
  await expect
    .poll(async () => {
      const tab = (await tabsState(ui)).tabs.find((candidate) => candidate.id === id)
      return tab?.isLoading === false ? tab.url : null
    })
    .toBe(url)
  return id
}

/** Turns on "Continue where you left off" from the settings page, then closes that tab. */
const chooseRestore = async ({ app, ui }: Session) => {
  const id = await ui.evaluate(() =>
    window.dainamo.tabs.create({ url: 'dainamo://settings/startup' }),
  )
  const settings = await tabPage(app, 'dainamo://settings/startup')
  await settings.getByTestId('startup-restore').check()
  await expect(settings.getByTestId('startup-restore')).toBeChecked()
  await expect
    .poll(() =>
      settings.evaluate(async () => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.settings.getAll())['startup.behavior']
      }),
    )
    .toBe('restore')
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), id)
}

/** History visits recorded for `url` (the app must not be running). */
const visits = (url: string) =>
  withDatabase(
    (db) =>
      (
        db
          .prepare(
            'SELECT COUNT(*) AS n FROM history_visits v JOIN history_urls u ON u.id = v.url_id WHERE u.url = ?',
          )
          .get(url) as { n: number }
      ).n,
  )

/** The saved session's tabs: each one's entry URLs. */
const savedEntries = () =>
  withDatabase((db) =>
    (
      db.prepare('SELECT entries FROM session_tabs ORDER BY window_ordinal, position').all() as {
        entries: string
      }[]
    ).map((row) => (JSON.parse(row.entries) as { url: string }[]).map((entry) => entry.url)),
  )

const requestsFor = (path: string) => fixtures.requests.filter((r) => r.path === path).length

/** Three tabs: A → B (back history), C, D; C is active. Resolves to their ids. */
const openThreeTabs = async (session: Session) => {
  const { ui } = session
  const first = (await tabsState(ui)).tabs[0]?.id ?? 0
  await navigate(ui, first, fixtures.url('/a'))
  await navigate(ui, first, fixtures.url('/b'))
  const second = await openTab(ui, fixtures.url('/c'))
  await openTab(ui, fixtures.url('/d'))
  await ui.evaluate((id) => window.dainamo.tabs.activate(id), second)
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(second)
}

test('restores tabs, their order, the active tab and back history after a restart', async () => {
  const first = await launch()
  await chooseRestore(first)
  await openThreeTabs(first)
  await quit(first)

  // Saved without page state, credentials or the closed settings tab.
  const rows = withDatabase((db) =>
    db.prepare('SELECT position, active, entries, entry_index FROM session_tabs').all(),
  )
  expect(rows).toHaveLength(3)

  const before = { a: requestsFor('/a'), b: requestsFor('/b'), d: requestsFor('/d') }
  const second = await launch()
  const { ui } = second
  await expect
    .poll(async () => {
      const snapshot = await tabsState(ui)
      return {
        urls: snapshot.tabs.map((tab) => tab.url),
        titles: snapshot.tabs.map((tab) => tab.title),
        active: activeTab(snapshot)?.url,
        loading: activeTab(snapshot)?.isLoading,
      }
    })
    .toEqual({
      urls: [fixtures.url('/b'), fixtures.url('/c'), fixtures.url('/d')],
      titles: ['Page B', 'Page C', 'Page D'],
      active: fixtures.url('/c'),
      loading: false,
    })
  await expect(ui.getByTestId('tab')).toHaveCount(3)

  // Only the active tab loaded: the others have no webContents until they are activated.
  expect({ a: requestsFor('/a'), b: requestsFor('/b'), d: requestsFor('/d') }).toEqual(before)
  const tabContents = await second.app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .map((contents) => contents.getURL())
      .filter((url) => url.startsWith('http')),
  )
  expect(tabContents).toEqual([fixtures.url('/c')])

  // The unloaded tab shows its saved back history, and gets it on activation.
  const restoredB = (await tabsState(ui)).tabs[0]
  expect(restoredB).toMatchObject({ canGoBack: true, canGoForward: false, isLoading: false })
  await ui.getByTestId('tab').first().click()
  await expect
    .poll(async () => {
      const tab = activeTab(await tabsState(ui))
      return tab?.isLoading === false ? tab.url : null
    })
    .toBe(fixtures.url('/b'))
  expect(requestsFor('/b')).toBe(before.b + 1)
  await expect(ui.getByTestId('back-button')).toBeEnabled()
  await ui.getByTestId('back-button').click()
  await expect
    .poll(async () => {
      const tab = activeTab(await tabsState(ui))
      return tab?.isLoading === false ? { url: tab.url, title: tab.title } : null
    })
    .toEqual({ url: fixtures.url('/a'), title: 'Page A' })
  await ui.getByTestId('back-button').click()
  await expect.poll(async () => activeTab(await tabsState(ui))?.url).toBe('dainamo://newtab/')
  await expect(ui.getByTestId('back-button')).toBeDisabled()
  await expect(ui.getByTestId('forward-button')).toBeEnabled()

  // Closing an unloaded tab works like closing any other.
  const lastId = (await tabsState(ui)).tabs[2]?.id ?? 0
  await ui.evaluate((id) => window.dainamo.tabs.close(id), lastId)
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  expect(requestsFor('/d')).toBe(before.d)
  await quit(second)

  // Restoring a page is not a new history visit (going back to A is).
  expect(visits(fixtures.url('/b'))).toBe(1)
  expect(visits(fixtures.url('/a'))).toBe(2)
})

test('a crash still restores the last save', async () => {
  const first = await launch()
  await chooseRestore(first)
  await openThreeTabs(first)
  // Saves are throttled to one a second; wait for this state to be written, the active tab
  // included (a save of three tabs can still hold the last opened one as active).
  await expect
    .poll(
      () =>
        withDatabase((db) =>
          (
            db.prepare('SELECT active FROM session_tabs ORDER BY position').all() as {
              active: number
            }[]
          ).map((row) => row.active),
        ),
      { timeout: 5_000 },
    )
    .toEqual([0, 1, 0])
  running.splice(running.indexOf(first.launched), 1)
  await killApp(first.app)

  const second = await launch()
  await expect
    .poll(async () => (await tabsState(second.ui)).tabs.map((tab) => tab.url))
    .toEqual([fixtures.url('/b'), fixtures.url('/c'), fixtures.url('/d')])
  expect(activeTab(await tabsState(second.ui))?.url).toBe(fixtures.url('/c'))
})

test('by default a launch opens a single new tab and keeps no session', async () => {
  const first = await launch()
  await openThreeTabs(first)
  await quit(first)
  expect(withDatabase((db) => db.prepare('SELECT * FROM session_tabs').all())).toEqual([])

  const second = await launch()
  const snapshot = await tabsState(second.ui)
  expect(snapshot.tabs.map((tab) => tab.url)).toEqual(['dainamo://newtab/'])

  // Turning restore off deletes a saved session.
  await chooseRestore(second)
  await openTab(second.ui, fixtures.url('/a'))
  await expect
    .poll(
      () =>
        withDatabase(
          (db) => (db.prepare('SELECT COUNT(*) AS n FROM session_tabs').get() as { n: number }).n,
        ),
      { timeout: 5_000 },
    )
    .toBe(2)
  const settingsId = await second.ui.evaluate(() =>
    window.dainamo.tabs.create({ url: 'dainamo://settings/startup' }),
  )
  const settings = await tabPage(second.app, 'dainamo://settings/startup')
  await settings.getByTestId('startup-new-tab').check()
  await expect
    .poll(() => withDatabase((db) => db.prepare('SELECT * FROM session_tabs').all()))
    .toEqual([])
  await second.ui.evaluate((id) => window.dainamo.tabs.close(id), settingsId)
  await quit(second)
  expect(withDatabase((db) => db.prepare('SELECT * FROM session_tabs').all())).toEqual([])
})

test('reopen closed tab brings back the URL, position and back history', async () => {
  const { app, ui } = await launch()
  const first = (await tabsState(ui)).tabs[0]?.id ?? 0
  // Its history entry (2) differs from its strip position (1).
  const middle = await openTab(ui, fixtures.url('/a'))
  await navigate(ui, middle, fixtures.url('/b'))
  await navigate(ui, middle, fixtures.url('/d'))
  await openTab(ui, fixtures.url('/c'))
  await ui.evaluate((id) => window.dainamo.tabs.close(id), middle)
  await expect(ui.getByTestId('tab')).toHaveCount(2)

  // Cmd/Ctrl+Shift+T is this menu item's accelerator, so it works while a page has focus.
  await clickMenuItem(app, 'reopen-closed-tab')
  await expect
    .poll(async () => {
      const snapshot = await tabsState(ui)
      const tab = activeTab(snapshot)
      return {
        urls: snapshot.tabs.map((candidate) => candidate.url),
        active: tab?.isLoading === false ? tab.url : null,
        canGoBack: tab?.canGoBack,
      }
    })
    .toEqual({
      urls: ['dainamo://newtab/', fixtures.url('/d'), fixtures.url('/c')],
      active: fixtures.url('/d'),
      canGoBack: true,
    })
  await ui.getByTestId('back-button').click()
  await expect
    .poll(async () => {
      const tab = activeTab(await tabsState(ui))
      return tab?.isLoading === false ? tab.url : null
    })
    .toBe(fixtures.url('/b'))

  // Nothing left to reopen: the menu item does nothing.
  await clickMenuItem(app, 'reopen-closed-tab')
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect((await tabsState(ui)).tabs).toHaveLength(3)
  expect((await tabsState(ui)).tabs[0]?.id).toBe(first)
})

test('reopening the tab whose closing closed the window opens a window (macOS)', async () => {
  test.skip(process.platform !== 'darwin', 'the app quits with its last window off macOS')
  const { app, ui } = await launch()
  const only = (await tabsState(ui)).tabs[0]?.id ?? 0
  await navigate(ui, only, fixtures.url('/a'))
  await navigate(ui, only, fixtures.url('/b'))
  // The window closes while this call is answered, so its reply may never arrive.
  await ui.evaluate((id) => window.dainamo.tabs.close(id), only).catch(() => undefined)
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(0)

  await clickMenuItem(app, 'reopen-closed-tab')
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(1)
  const newUi = await browserUi(app)
  await expect
    .poll(async () => {
      const tab = activeTab(await tabsState(newUi))
      return tab?.isLoading === false ? { url: tab.url, canGoBack: tab.canGoBack } : null
    })
    .toEqual({ url: fixtures.url('/b'), canGoBack: true })
})

test('a restored tab the user navigates away from before it loads records the next visit', async () => {
  const first = await launch()
  await chooseRestore(first)
  const only = (await tabsState(first.ui)).tabs[0]?.id ?? 0
  await navigate(first.ui, only, fixtures.url('/slow'))
  await quit(first)
  const before = visits(fixtures.url('/d'))

  const second = await launch()
  const restored = (await tabsState(second.ui)).tabs[0]?.id ?? 0
  // The restored page is still loading (the server waits 2.5 s); the user goes elsewhere.
  await navigate(second.ui, restored, fixtures.url('/d'))
  await quit(second)
  expect(visits(fixtures.url('/d'))).toBe(before + 1)
})

test('clearing history removes its pages from the saved back/forward lists', async () => {
  const session = await launch()
  await chooseRestore(session)
  const only = (await tabsState(session.ui)).tabs[0]?.id ?? 0
  await navigate(session.ui, only, fixtures.url('/a'))
  await navigate(session.ui, only, fixtures.url('/b'))
  await openTab(session.ui, fixtures.url('/c'))
  await expect
    .poll(savedEntries, { timeout: 5_000 })
    .toEqual([['dainamo://newtab/', fixtures.url('/a'), fixtures.url('/b')], [fixtures.url('/c')]])

  await session.ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://history/' }))
  const historyPage = await tabPage(session.app, 'dainamo://history/')
  await historyPage.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    await bridge.history.clear('all')
  })
  // Written at once, not at the next throttled save: only the pages still open are left.
  expect(savedEntries().slice(0, 2)).toEqual([[fixtures.url('/b')], [fixtures.url('/c')]])
  await session.ui.evaluate((id) => window.dainamo.tabs.activate(id), only)
  await expect(session.ui.getByTestId('back-button')).toBeDisabled()
})
