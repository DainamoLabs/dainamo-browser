import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

let profile: string
let files: string
let fixtures: FixtureServer
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
  files = await mkdtemp(join(tmpdir(), 'dainamo-e2e-files-'))
  fixtures = await FixtureServer.start({
    '/one': '<!doctype html><title>First page</title><p>one</p>',
    '/search': '<!doctype html><title>Fixture search</title><p>results</p>',
    '/cookie': {
      body: `<!doctype html><title>Cookie page</title>
        <script>localStorage.setItem('remembered', 'yes')</script>`,
      type: 'text/html; charset=utf-8',
      headers: { 'Set-Cookie': 'session=abc123; Path=/; Max-Age=86400' },
    },
    '/storage': '<!doctype html><title>Storage page</title>',
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
  await rm(files, { recursive: true, force: true })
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
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  return { launched, app: launched.app, ui }
}

const quit = async ({ launched }: Session) => {
  running.splice(running.indexOf(launched), 1)
  await launched.close()
}

/** Reads the profile database (the app must not be running). */
const withDatabase = <T>(run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    return run(db)
  } finally {
    db.close()
  }
}

const storedSetting = (key: string): unknown =>
  withDatabase((db) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string } | undefined
    return row === undefined ? undefined : (JSON.parse(row.value) as unknown)
  })

const activeUrl = async (ui: Page) => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)?.url
}

const typeAddress = async (ui: Page, text: string) => {
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill(text)
  await ui.getByTestId('address-bar').press('Enter')
}

const hintFor = async (ui: Page, text: string) => {
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill(text)
  return ui.getByTestId('address-hint')
}

/** The Playwright page of the tab at exactly `url`. */
const pageAt = async (app: ElectronApplication, url: string): Promise<Page> => {
  await expect.poll(() => app.windows().some((page) => page.url() === url)).toBe(true)
  const page = app.windows().find((candidate) => candidate.url() === url)
  if (page === undefined) throw new Error(`no tab at ${url}`)
  await page.waitForLoadState('domcontentloaded')
  return page
}

/** Opens dainamo://settings from the app menu (Cmd/Ctrl+,) and returns its page. */
const openSettings = async ({ app, ui }: Session): Promise<Page> => {
  await clickMenuItem(app, 'show-settings')
  await expect.poll(() => activeUrl(ui)).toMatch(/^dainamo:\/\/settings\//)
  const page = await tabPage(app, 'dainamo://settings/')
  await expect(page.getByTestId('settings-section-search')).toBeVisible()
  return page
}

const stubOpenDialog = (app: ElectronApplication, path: string | null) =>
  app.evaluate(({ dialog }, chosen) => {
    const calls: unknown[] = []
    ;(globalThis as { __dialogCalls?: unknown[] }).__dialogCalls = calls
    dialog.showOpenDialog = (...args: unknown[]) => {
      calls.push(args.at(-1))
      return Promise.resolve(
        chosen === null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [chosen] },
      )
    }
  }, path)

test('Cmd/Ctrl+, opens settings once; the search engine applies to the address bar at once', async () => {
  const session = await launch()
  const { app, ui } = session
  await expect(await hintFor(ui, 'hello world')).toHaveText('Search DuckDuckGo')

  const settings = await openSettings(session)
  expect((await tabsState(ui)).tabs).toHaveLength(2)
  // The menu item again (Cmd/Ctrl+,) returns to the open settings tab instead of a new one.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'about:blank' }))
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(3)
  await clickMenuItem(app, 'show-settings')
  await expect.poll(() => activeUrl(ui)).toBe('dainamo://settings/')
  expect((await tabsState(ui)).tabs).toHaveLength(3)
  // With two settings tabs, the active one is kept rather than jumping to the first.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/about' }))
  await expect.poll(() => activeUrl(ui)).toBe('dainamo://settings/about')
  await clickMenuItem(app, 'show-settings')
  expect(await activeUrl(ui)).toBe('dainamo://settings/about')
  expect((await tabsState(ui)).tabs).toHaveLength(4)
  await clickMenuItem(app, 'show-settings')
  expect(await activeUrl(ui)).toBe('dainamo://settings/about')
  const { activeTabId: second } = await tabsState(ui)
  if (second === null) throw new Error('no active tab')
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), second)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(3)
  await clickMenuItem(app, 'show-settings')
  await expect.poll(() => activeUrl(ui)).toBe('dainamo://settings/')

  // A preset: the address bar's hint switches without a reload of the browser UI.
  await expect(settings.getByTestId('search-engine-duckduckgo')).toBeChecked()
  await settings.getByTestId('search-engine-google').check()
  await expect(await hintFor(ui, 'hello world')).toHaveText('Search Google')

  // A custom engine is validated by the page...
  await settings.getByTestId('search-engine-custom').check()
  // Nothing is saved yet: Google stays in use, and both rows say so.
  await expect(settings.getByText('In use until a custom engine is saved')).toBeVisible()
  await expect(settings.getByText('Not saved yet')).toBeVisible()
  await expect(await hintFor(ui, 'hello world')).toHaveText('Search Google')
  const name = settings.getByTestId('custom-engine-name')
  const template = settings.getByTestId('custom-engine-template')
  const save = settings.getByTestId('custom-engine-save')
  const error = settings.getByTestId('search-engine-error')
  await save.click()
  await expect(error).toContainText('name')
  await name.fill('Fixture')
  await template.fill(fixtures.url('/search?q=hello'))
  await save.click()
  await expect(error).toContainText('%s')
  await template.fill('ftp://127.0.0.1/search?q=%s')
  await save.click()
  await expect(error).toContainText('http')
  await template.fill('javascript:alert(%s)')
  await save.click()
  await expect(error).toContainText('http')
  // ...and by main, whatever the page sends.
  const refused = await settings.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => 'allowed',
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      )
    return [
      await outcome(
        bridge.settings.set('search.engine', {
          kind: 'custom',
          name: 'Evil',
          template: 'javascript:alert(%s)',
        }),
      ),
      await outcome(
        bridge.settings.set('search.engine', {
          kind: 'custom',
          name: 'File',
          template: 'file:///etc/%s',
        }),
      ),
    ]
  })
  for (const result of refused) expect(result).toContain('[invalid-request]')
  await expect(await hintFor(ui, 'hello world')).toHaveText('Search Google')

  await template.fill(fixtures.url('/search?q=%s'))
  await save.click()
  await expect(error).toHaveCount(0)
  await expect(await hintFor(ui, 'hello world')).toHaveText('Search Fixture')

  // Enter searches with the new engine (the fixture server, never the internet).
  await ui.getByTestId('address-bar').press('Enter')
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/search?q=hello%20world'))
  expect(fixtures.requests.map((request) => request.path)).toContain('/search')

  // A new new-tab page describes the same engine.
  await ui.evaluate(() => window.dainamo.tabs.create())
  await expect
    .poll(() =>
      runInActiveTab(
        app,
        `document.querySelector('[data-testid="newtab-hint-text"]')?.textContent ?? null`,
      ),
    )
    .toBe('Search Fixture or go to an address')
})

test('settings pages stay in sync, and sections have deep links', async () => {
  const session = await launch()
  const { app, ui } = session
  await typeAddress(ui, 'dainamo://settings/privacy')
  const first = await pageAt(app, 'dainamo://settings/privacy')
  await expect(first.getByTestId('settings-section-privacy')).toBeVisible()
  await expect(first.getByTestId('settings-nav-privacy')).toHaveAttribute('aria-current', 'page')

  // Choosing a section changes the path; back returns to the previous one.
  await first.getByTestId('settings-nav-search').click()
  await expect.poll(() => activeUrl(ui)).toBe('dainamo://settings/search')
  await expect(first.getByTestId('settings-section-search')).toBeVisible()
  await ui.getByTestId('back-button').click()
  await expect(first.getByTestId('settings-section-privacy')).toBeVisible()
  await first.getByTestId('settings-nav-search').click()

  // A second settings page (in a background tab) follows changes made in the first one.
  await ui.evaluate(() =>
    window.dainamo.tabs.create({ url: 'dainamo://settings/search/second', active: false }),
  )
  const second = await pageAt(app, 'dainamo://settings/search/second')
  await expect(second.getByTestId('search-engine-duckduckgo')).toBeChecked()
  await first.getByTestId('search-engine-bing').check()
  await expect(second.getByTestId('search-engine-bing')).toBeChecked()

  // A custom engine being typed survives a change made elsewhere: the form stays open with
  // the draft, and the engine now in use says so.
  await first.getByTestId('search-engine-custom').check()
  await first.getByTestId('custom-engine-name').fill('Draft')
  await first.getByTestId('custom-engine-template').fill('https://draft.example/?q=%s')
  await second.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    await bridge.settings.set('search.engine', { kind: 'preset', id: 'duckduckgo' })
  })
  await expect(second.getByTestId('search-engine-duckduckgo')).toBeChecked()
  await expect(first.getByText('In use until a custom engine is saved')).toBeVisible()
  await expect(first.getByTestId('custom-engine-name')).toHaveValue('Draft')
  await expect(first.getByTestId('custom-engine-template')).toHaveValue(
    'https://draft.example/?q=%s',
  )

  // New-tab settings changed here apply to the new-tab page.
  await first.getByTestId('settings-nav-newtab').click()
  await first.getByTestId('settings-toggle-shortcuts').click()
  await expect(first.getByTestId('settings-toggle-shortcuts')).toHaveAttribute(
    'aria-checked',
    'false',
  )
  await ui.evaluate(() => window.dainamo.tabs.create())
  await expect.poll(() => activeUrl(ui)).toBe('dainamo://newtab/')
  const newTab = await pageAt(app, 'dainamo://newtab/')
  await expect(newTab.getByTestId('newtab')).toBeVisible()
  await expect(newTab.getByTestId('shortcut-title')).toHaveCount(0)

  // And the new-tab page's own panel updates the settings page while it is in the background.
  await expect(first.getByTestId('settings-toggle-ai')).toHaveAttribute('aria-checked', 'true')
  await newTab.getByTestId('customize-button').click()
  await newTab.getByTestId('toggle-ai').click()
  await expect(newTab.getByTestId('toggle-ai')).toHaveAttribute('aria-checked', 'false')
  await expect(first.getByTestId('settings-toggle-ai')).toHaveAttribute('aria-checked', 'false')
})

test('one file dialog per window, whichever page or channel asks', async () => {
  const session = await launch()
  const { app, ui } = session
  // A dialog that stays open until the test closes it.
  await app.evaluate(({ dialog }) => {
    const state = globalThis as { __closeDialog?: () => void; __dialogs?: number }
    state.__dialogs = 0
    dialog.showOpenDialog = () =>
      new Promise((resolve) => {
        state.__dialogs = (state.__dialogs ?? 0) + 1
        state.__closeDialog = () => {
          resolve({ canceled: true, filePaths: [] })
        }
      })
  })
  const newTab = await tabPage(app, 'dainamo://newtab/')
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/downloads' }))
  const settings = await pageAt(app, 'dainamo://settings/downloads')

  await settings.evaluate(() => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    ;(window as unknown as { __folder?: Promise<unknown> }).__folder =
      bridge.settings.chooseDownloadDirectory()
  })
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __dialogs?: number }).__dialogs))
    .toBe(1)
  const tryWallpaper = (page: Page) =>
    page.evaluate(() => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return bridge.newTab.chooseWallpaper().then(
        () => 'allowed',
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      )
    })
  // Neither the same page (another channel) nor another tab may stack a second dialog.
  expect(await tryWallpaper(settings)).toContain('[invalid-request]')
  expect(await tryWallpaper(newTab)).toContain('[invalid-request]')
  expect(await app.evaluate(() => (globalThis as { __dialogs?: number }).__dialogs)).toBe(1)

  await app.evaluate(() => {
    ;(globalThis as { __closeDialog?: () => void }).__closeDialog?.()
  })
  expect(
    await settings.evaluate(async () => {
      const result = await (window as unknown as { __folder: Promise<{ outcome: string }> })
        .__folder
      return result.outcome
    }),
  ).toBe('cancelled')
  // Closed: the next one may open.
  const again = newTab.evaluate(() => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    return bridge.newTab.chooseWallpaper().then((result) => result.outcome)
  })
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __dialogs?: number }).__dialogs))
    .toBe(2)
  await app.evaluate(() => {
    ;(globalThis as { __closeDialog?: () => void }).__closeDialog?.()
  })
  expect(await again).toBe('cancelled')
})

test('with no window open (macOS), Settings opens a window showing it', async () => {
  test.skip(process.platform !== 'darwin', 'only macOS keeps running without windows')
  const session = await launch()
  const { app, ui } = session
  const { activeTabId } = await tabsState(ui)
  if (activeTabId === null) throw new Error('no active tab')
  // Closing the last tab closes the window; the app keeps running on macOS.
  // The browser UI page goes away with its window, possibly before the call returns.
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), activeTabId).catch(() => undefined)
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(0)
  await clickMenuItem(app, 'show-settings')
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
    .toBe(1)
  const newUi = await browserUi(app)
  await expect
    .poll(async () => (await tabsState(newUi)).tabs.map((tab) => tab.url))
    .toEqual(['dainamo://settings/'])
})

test('startup and download choices are stored and persist across a restart', async () => {
  const folder = join(files, 'My Downloads')
  const first = await launch()
  await typeAddress(first.ui, 'dainamo://settings/startup')
  const startup = await pageAt(first.app, 'dainamo://settings/startup')
  await expect(startup.getByTestId('startup-new-tab')).toBeChecked()
  // Session restore works since M8: no WIP badge.
  await expect(startup.getByText('WIP')).toHaveCount(0)
  await startup.getByTestId('startup-restore').check()
  await expect(startup.getByTestId('startup-restore')).toBeChecked()

  await startup.getByTestId('settings-nav-search').click()
  await startup.getByTestId('search-engine-custom').check()
  await startup.getByTestId('custom-engine-name').fill('Fixture')
  await startup.getByTestId('custom-engine-template').fill(fixtures.url('/search?q=%s'))
  await startup.getByTestId('custom-engine-save').click()
  await expect(await hintFor(first.ui, 'hello')).toHaveText('Search Fixture')

  await startup.getByTestId('settings-nav-downloads').click()
  await expect(startup.getByText('WIP')).toHaveCount(0)
  await expect(startup.getByTestId('downloads-location')).toHaveText('Your Downloads folder')
  // The folder comes from the native dialog (stubbed here); a cancel changes nothing.
  await stubOpenDialog(first.app, null)
  await startup.getByTestId('downloads-location-change').click()
  await expect(startup.getByTestId('downloads-location')).toHaveText('Your Downloads folder')
  await stubOpenDialog(first.app, folder)
  await startup.getByTestId('downloads-location-change').click()
  await expect(startup.getByTestId('downloads-location')).toHaveText(folder)
  const dialogOptions = await first.app.evaluate(
    () => (globalThis as { __dialogCalls?: unknown[] }).__dialogCalls,
  )
  expect(dialogOptions).toEqual([
    expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] }),
  ])
  await startup.getByTestId('downloads-ask').click()
  await expect(startup.getByTestId('downloads-ask')).toHaveAttribute('aria-checked', 'true')
  // A page can never name the folder itself.
  expect(
    await startup.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return bridge.settings
        .set('downloads.directory' as 'downloads.askWhereToSave', '/etc' as unknown as boolean)
        .then(
          () => 'allowed',
          (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
        )
    }),
  ).toContain('[invalid-request]')
  await quit(first)

  expect(storedSetting('startup.behavior')).toBe('restore')
  expect(storedSetting('downloads.directory')).toBe(folder)
  expect(storedSetting('downloads.askWhereToSave')).toBe(true)

  const second = await launch()
  // "Continue where you left off": the settings tab comes back (session.spec covers restore).
  expect(await activeUrl(second.ui)).toMatch(/^dainamo:\/\/settings\//)
  await expect(await hintFor(second.ui, 'hello')).toHaveText('Search Fixture')
  await typeAddress(second.ui, 'dainamo://settings/downloads')
  const downloads = await pageAt(second.app, 'dainamo://settings/downloads')
  await expect(downloads.getByTestId('downloads-location')).toHaveText(folder)
  await expect(downloads.getByTestId('downloads-ask')).toHaveAttribute('aria-checked', 'true')
  await downloads.getByTestId('downloads-location-reset').click()
  await expect(downloads.getByTestId('downloads-location')).toHaveText('Your Downloads folder')
  await downloads.getByTestId('settings-nav-startup').click()
  await expect(downloads.getByTestId('startup-restore')).toBeChecked()
  await downloads.getByTestId('settings-nav-search').click()
  await expect(downloads.getByTestId('search-engine-custom')).toBeChecked()
  await expect(downloads.getByTestId('custom-engine-template')).toHaveValue(
    fixtures.url('/search?q=%s'),
  )
  await quit(second)
  expect(storedSetting('downloads.directory')).toBeUndefined()
})

test('clearing browsing data removes history, cookies and site data, and keeps the rest', async () => {
  const session = await launch()
  const { app, ui } = session
  const browsingCookies = () =>
    app.evaluate(async ({ session: electronSession }) =>
      (await electronSession.fromPartition('persist:browsing').cookies.get({})).map(
        (cookie) => cookie.name,
      ),
    )
  // The browser UI's own session must never be cleared by this.
  await app.evaluate(({ session: electronSession }) =>
    electronSession.defaultSession.cookies.set({
      url: 'https://ui-session.example/',
      name: 'keep',
      value: '1',
      expirationDate: Date.now() / 1000 + 3600,
    }),
  )

  await typeAddress(ui, fixtures.url('/cookie'))
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/cookie'))
  await expect.poll(browsingCookies).toEqual(['session'])
  expect(await runInActiveTab(app, `localStorage.getItem('remembered')`)).toBe('yes')
  await typeAddress(ui, fixtures.url('/one'))
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/one'))
  const { activeTabId } = await tabsState(ui)
  if (activeTabId === null) throw new Error('no active tab')
  await ui.evaluate(([tabId, url]) => window.dainamo.bookmarks.bookmarkTab(tabId, url), [
    activeTabId,
    fixtures.url('/one'),
  ] as const)

  const settings = await openSettings(session)
  await settings.getByTestId('search-engine-google').check()
  await settings.getByTestId('settings-nav-privacy').click()
  await expect(settings.getByTestId('site-permissions-empty')).toBeVisible()
  await settings.getByTestId('clear-data-open').click()
  const dialog = settings.getByTestId('clear-data-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Always cleared for all time')
  await expect(settings.getByTestId('clear-data-history')).toBeChecked()
  await expect(settings.getByTestId('clear-data-siteData')).toBeChecked()
  await expect(settings.getByTestId('clear-data-cache')).toBeChecked()
  // The time range only applies to history.
  await settings.getByTestId('clear-data-history').uncheck()
  await expect(settings.getByTestId('clear-data-range')).toBeDisabled()
  await settings.getByTestId('clear-data-history').check()
  await expect(settings.getByTestId('clear-data-range')).toBeEnabled()
  await settings.getByTestId('clear-data-range').selectOption('last-hour')
  await settings.getByTestId('clear-data-confirm').click()
  await expect(dialog).toBeHidden()
  await expect(settings.getByTestId('clear-data-done')).toBeVisible()

  await expect.poll(browsingCookies).toEqual([])
  expect(
    await app.evaluate(async ({ session: electronSession }) =>
      (await electronSession.defaultSession.cookies.get({})).map((cookie) => cookie.name),
    ),
  ).toEqual(['keep'])
  // Site storage is gone too.
  await typeAddress(ui, fixtures.url('/storage'))
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/storage'))
  expect(await runInActiveTab(app, `localStorage.getItem('remembered')`)).toBeNull()

  await quit(session)
  withDatabase((db) => {
    // Only the visit made after clearing is left.
    const urls = db.prepare('SELECT url FROM history_urls').all() as { url: string }[]
    expect(urls.map((row) => row.url)).toEqual([fixtures.url('/storage')])
    expect(db.prepare('SELECT url FROM bookmarks WHERE url IS NOT NULL').all()).toEqual([
      { url: fixtures.url('/one') },
    ])
    expect(db.prepare('SELECT COUNT(*) AS n FROM shortcuts').get()).toEqual({ n: 4 })
  })
  expect(storedSetting('search.engine')).toEqual({ kind: 'preset', id: 'google' })
})

test('appearance, AI and About: three themes, no models yet, versions and the license', async () => {
  const session = await launch()
  const { app, ui } = session
  await typeAddress(ui, 'dainamo://settings/appearance')
  const page = await pageAt(app, 'dainamo://settings/appearance')
  // Dark by default; light and "match system" are real choices now (D-059, theme.spec.ts).
  await expect(page.getByTestId('theme-dark')).toBeChecked()
  await expect(page.getByTestId('theme-light')).toBeEnabled()
  await expect(page.getByTestId('theme-system')).toBeEnabled()
  await expect(page.getByTestId('settings-section-appearance').getByText('WIP')).toHaveCount(0)
  // Main still validates the value.
  expect(
    await page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return bridge.settings.set('appearance.theme', 'neon' as 'dark').then(
        () => 'allowed',
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      )
    }),
  ).toContain('[invalid-request]')

  // Model connections work since P2-1 (ai-models.spec.ts): no WIP badge, nothing configured.
  await page.getByTestId('settings-nav-ai').click()
  await expect(page.getByTestId('ai-providers-empty')).toBeVisible()
  await expect(page.getByTestId('ai-default-model-none')).toBeVisible()
  await expect(page.getByTestId('settings-section-ai').getByText('WIP')).toHaveCount(0)

  await page.getByTestId('settings-nav-about').click()
  const versions = await app.evaluate(() => ({
    version: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  }))
  const appVersion = await app.evaluate(({ app: electronApp }) => electronApp.getVersion())
  await expect(page.getByTestId('about-name')).toHaveText('Dainamo Browser')
  await expect(page.getByTestId('about-version')).toHaveText(`Version ${appVersion}`)
  await expect(page.getByTestId('about-electron')).toHaveText(versions.version)
  await expect(page.getByTestId('about-chromium')).toHaveText(versions.chrome)
  await expect(page.getByTestId('about-node')).toHaveText(versions.node)
  await page.getByTestId('about-license-open').click()
  await expect(page.getByTestId('about-license-text')).toContainText('MIT License')
  await expect(page.getByTestId('about-license-text')).toContainText(
    'Permission is hereby granted, free of charge',
  )
  await page.getByTestId('about-license').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('about-license')).toBeHidden()
  await expect(page.getByTestId('about-project-url')).toHaveText(
    'https://github.com/DainamoLabs/dainamo-browser',
  )
})

test('only the settings page can use settings channels; web pages get no bridge', async () => {
  const session = await launch()
  const { app, ui } = session
  await typeAddress(ui, fixtures.url('/one'))
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/one'))
  expect(await runInActiveTab(app, 'typeof window.dainamo')).toBe('undefined')

  const attempts = (page: Page) =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          () => 'allowed',
          (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
        )
      return {
        getAll: await outcome(bridge.settings.getAll()),
        set: await outcome(bridge.settings.set('search.engine', { kind: 'preset', id: 'bing' })),
        reset: await outcome(bridge.settings.reset('search.engine')),
        folder: await outcome(bridge.settings.chooseDownloadDirectory()),
        clear: await outcome(
          bridge.settings.clearBrowsingData({
            range: 'all',
            history: true,
            siteData: true,
            cache: true,
          }),
        ),
      }
    })

  for (const host of ['newtab', 'history', 'bookmarks', 'downloads', 'passwords']) {
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), `dainamo://${host}/`)
    const page = await tabPage(app, `dainamo://${host}/`)
    const results = await attempts(page)
    for (const result of Object.values(results)) expect(result, host).toContain('[forbidden]')
  }
  // The browser UI has no settings façade at all.
  expect(await ui.evaluate(() => 'settings' in window.dainamo)).toBe(false)

  // Nothing changed: the address bar still searches DuckDuckGo, and history is intact.
  await expect(await hintFor(ui, 'hello')).toHaveText('Search DuckDuckGo')
  await quit(session)
  withDatabase((db) => {
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_urls').get()).toEqual({ n: 1 })
  })
  expect(storedSetting('search.engine')).toBeUndefined()
})
