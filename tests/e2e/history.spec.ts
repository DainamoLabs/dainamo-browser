import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let launched: LaunchedApp
let ui: Page
let fixtures: FixtureServer
let profile: string | undefined

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/one': '<!doctype html><title>First page</title><p>one</p>',
    '/two': '<!doctype html><title>Second page</title><p id="section">two</p>',
    '/three': '<!doctype html><title>Third page</title><p>three</p>',
    '/icon-page': '<!doctype html><title>Icon page</title><link rel="icon" href="/icon.png">',
    '/icon.png': { body: PNG, type: 'image/png' },
  })
})

test.afterEach(async () => {
  // Some tests quit the app themselves to inspect the profile.
  await launched.close().catch(() => undefined)
  await fixtures.stop()
  if (profile !== undefined) await rm(profile, { recursive: true, force: true })
  profile = undefined
})

const start = async (userDataDir?: string) => {
  launched = await launchApp(userDataDir === undefined ? {} : { userDataDir })
  ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
}

const activeTab = () => ui.locator('[data-testid="tab"][data-active="true"]')
const activeUrl = async () => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)?.url
}

const typeAddress = async (text: string) => {
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill(text)
  await ui.getByTestId('address-bar').press('Enter')
}

const visit = async (path: string, title: string) => {
  await typeAddress(fixtures.url(path))
  await expect(activeTab()).toContainText(title)
}

const openHistoryPage = async () => {
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://history/' }))
  return tabPage(launched.app, 'dainamo://history/')
}

const titles = (page: Page) => page.getByTestId('history-entry-title')

/** Every recorded visit's URL, newest first, through the history page's own bridge. */
const recordedUrls = (page: Page) =>
  page.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    return (await bridge.history.query({ limit: 100 })).entries.map((entry) => entry.url)
  })

/** The status of this internal page's stored favicon for `pageUrl`. */
const faviconStatus = (page: Page, pageUrl: string) =>
  page.evaluate(
    (url) => fetch(`/_favicon?url=${encodeURIComponent(url)}`).then((r) => r.status),
    pageUrl,
  )

test('visited pages appear in history with titles; internal pages and failed loads do not', async () => {
  await start()
  await visit('/one', 'First page')
  await visit('/two', 'Second page')
  // Same-document navigations: a new fragment is not a new visit, a pushState URL is.
  await runInActiveTab(launched.app, `location.hash = 'section'; null`)
  await runInActiveTab(
    launched.app,
    `history.pushState({}, '', '/two/next'); document.title = 'Second page, next'; null`,
  )
  await expect(activeTab()).toContainText('Second page, next')

  await typeAddress('dainamo://settings')
  await expect.poll(activeUrl).toBe('dainamo://settings/')

  const closed = await FixtureServer.start({})
  const deadUrl = closed.url('/gone')
  await closed.stop()
  await typeAddress(deadUrl)
  await expect(ui.getByTestId('error-panel')).toBeVisible()

  // Credentials in the address are never stored.
  const withCredentials = fixtures.url('/three').replace('http://', 'http://user:secret@')
  await ui.evaluate((url) => window.dainamo.tabs.create({ url }), withCredentials)
  await expect(activeTab()).toContainText('Third page')

  // The History menu opens the page.
  await clickMenuItem(launched.app, 'show-history')
  const page = await tabPage(launched.app, 'dainamo://history/')
  await expect(page.getByTestId('history-day').first()).toContainText('Today')
  await expect(titles(page)).toHaveText([
    'Third page',
    'Second page, next',
    'Second page',
    'First page',
  ])
  const urls = await recordedUrls(page)
  expect(urls).toEqual([
    fixtures.url('/three'),
    fixtures.url('/two/next'),
    fixtures.url('/two'),
    fixtures.url('/one'),
  ])
  expect(JSON.stringify(urls)).not.toContain('secret')
  await expect(page.locator('body')).not.toContainText('secret')
})

test('history can be searched, and entries deleted and opened', async () => {
  await start()
  await visit('/icon-page', 'Icon page')
  await expect
    .poll(async () => (await tabsState(ui)).tabs[0]?.favicon)
    .toMatch(/^data:image\/png;base64,/)
  await visit('/two', 'Second page')
  await visit('/three', 'Third page')

  const page = await openHistoryPage()
  await expect(titles(page)).toHaveText(['Third page', 'Second page', 'Icon page'])
  await expect(page.locator('img[src^="/_favicon"]')).not.toHaveCount(0)
  expect(await faviconStatus(page, fixtures.url('/icon-page'))).toBe(200)

  const search = page.getByTestId('history-search')
  await search.fill('SECOND')
  await expect(titles(page)).toHaveText(['Second page'])
  // LIKE wildcards are literal: "%" matches nothing here.
  await search.fill('%')
  await expect(page.getByTestId('history-empty')).toBeVisible()
  await search.fill('')
  await expect(titles(page)).toHaveCount(3)

  // Deleting an entry removes it for good, together with the page's stored icon.
  const iconRow = page.getByTestId('history-entry').filter({ hasText: 'Icon page' })
  await iconRow.hover()
  await iconRow.getByTestId('history-entry-remove').click()
  await expect(titles(page)).toHaveText(['Third page', 'Second page'])
  await page.reload()
  await expect(titles(page)).toHaveText(['Third page', 'Second page'])
  expect(await faviconStatus(page, fixtures.url('/icon-page'))).toBe(404)

  // A middle click opens a background tab; a click opens the entry in this tab.
  const tabsBefore = (await tabsState(ui)).tabs.length
  await page
    .getByTestId('history-entry-link')
    .filter({ hasText: 'Second page' })
    .click({ button: 'middle' })
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(tabsBefore + 1)
  expect(await activeUrl()).toBe('dainamo://history/')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.some((tab) => tab.url === fixtures.url('/two')))
    .toBe(true)

  await page.getByTestId('history-entry-link').filter({ hasText: 'Third page' }).click()
  await expect.poll(activeUrl).toBe(fixtures.url('/three'))
})

test('history can be cleared by time range', async () => {
  profile = await createProfileDir()
  await start(profile)
  await launched.close()

  // A visit from three days ago, with a stored icon, and one past the 90-day retention.
  const DAY = 24 * 60 * 60 * 1000
  const threeDaysAgo = Date.now() - 3 * DAY
  const expired = Date.now() - 91 * DAY
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    db.prepare(
      "INSERT INTO history_urls (id, url, title, visit_count, last_visit_at) VALUES (1, 'https://old.example/', 'Old page', 1, ?)",
    ).run(threeDaysAgo)
    db.prepare('INSERT INTO history_visits (url_id, visited_at) VALUES (1, ?)').run(threeDaysAgo)
    db.prepare(
      "INSERT INTO favicon_images (id, icon_url, mime_type, data, fetched_at) VALUES (1, 'https://old.example/i.png', 'image/png', ?, 1)",
    ).run(PNG)
    db.prepare("INSERT INTO favicon_pages VALUES ('https://old.example/', 1, 1)").run()
    db.prepare(
      "INSERT INTO history_urls (id, url, title, visit_count, last_visit_at) VALUES (2, 'https://expired.example/', 'Expired page', 1, ?)",
    ).run(expired)
    db.prepare('INSERT INTO history_visits (url_id, visited_at) VALUES (2, ?)').run(expired)
    db.prepare("INSERT INTO favicon_pages VALUES ('https://expired.example/', 1, 1)").run()
  } finally {
    db.close()
  }

  await start(profile)
  await visit('/one', 'First page')
  await visit('/two', 'Second page')
  const page = await openHistoryPage()
  // Startup expired the 91-day-old visit and its icon link.
  await expect(titles(page)).toHaveText(['Second page', 'First page', 'Old page'])
  await expect(page.getByTestId('history-day')).toHaveCount(2)
  expect(await faviconStatus(page, 'https://expired.example/')).toBe(404)
  expect(await faviconStatus(page, 'https://old.example/')).toBe(200)

  const clearWith = async (range: string) => {
    await page.getByTestId('clear-history').click()
    const dialog = page.getByTestId('clear-history-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('clear-history-range').selectOption(range)
    await dialog.getByTestId('clear-history-confirm').click()
    await expect(dialog).toBeHidden()
  }

  // Cancelling clears nothing.
  await page.getByTestId('clear-history').click()
  await page.getByTestId('clear-history-dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(titles(page)).toHaveCount(3)

  await clearWith('last-hour')
  await expect(titles(page)).toHaveText(['Old page'])
  expect(await faviconStatus(page, 'https://old.example/')).toBe(200)

  await clearWith('all')
  await expect(page.getByTestId('history-empty')).toBeVisible()
  expect(await faviconStatus(page, 'https://old.example/')).toBe(404)
  await launched.close()

  const after = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    for (const table of ['history_urls', 'history_visits', 'favicon_pages', 'favicon_images']) {
      expect(after.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 })
    }
  } finally {
    after.close()
  }
})

test('only the history and bookmarks pages can use their APIs; web pages get no bridge', async () => {
  await start()
  await visit('/one', 'First page')
  expect(await runInActiveTab(launched.app, 'typeof window.dainamo')).toBe('undefined')

  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://downloads/' }))
  const downloads = await tabPage(launched.app, 'dainamo://downloads/')
  const bridgeShape = await downloads.evaluate(() => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    return { keys: Object.keys(bridge).sort(), frozen: Object.isFrozen(bridge) }
  })
  expect(bridgeShape).toEqual({
    keys: [
      'adblock',
      'ai',
      'app',
      'bookmarks',
      'downloads',
      'history',
      'import',
      'mutedSites',
      'newTab',
      'pages',
      'passwords',
      'permissions',
      'search',
      'settings',
      'shortcuts',
    ],
    frozen: true,
  })

  const attempts = (page: Page, openUrl: string) =>
    page.evaluate(async (url) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          () => 'allowed',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
      return {
        query: await outcome(bridge.history.query({ limit: 1 })),
        clear: await outcome(bridge.history.clear('all')),
        list: await outcome(bridge.bookmarks.list()),
        remove: await outcome(bridge.bookmarks.remove(1)),
        open: await outcome(bridge.pages.openUrl(url, 'background-tab')),
      }
    }, openUrl)

  const fromDownloads = await attempts(downloads, fixtures.url('/two'))
  for (const result of Object.values(fromDownloads)) expect(result).toContain('[forbidden]')
  // The settings page may open its project link, but not read or clear history this way.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/' }))
  const settings = await tabPage(launched.app, 'dainamo://settings/')
  const fromSettings = await attempts(settings, fixtures.url('/three'))
  expect(fromSettings).toEqual({
    query: expect.stringContaining('[forbidden]'),
    clear: expect.stringContaining('[forbidden]'),
    list: expect.stringContaining('[forbidden]'),
    remove: expect.stringContaining('[forbidden]'),
    open: 'allowed',
  })

  const history = await openHistoryPage()
  // Opens a page in a new background tab, leaving the history page in place.
  const fromHistory = await attempts(history, fixtures.url('/two'))
  expect(fromHistory.list).toContain('[forbidden]')
  expect(fromHistory.remove).toContain('[forbidden]')
  expect(fromHistory.query).toBe('allowed')
  expect(fromHistory.open).toBe('allowed')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.some((tab) => tab.url === fixtures.url('/two')))
    .toBe(true)
  expect(await activeUrl()).toBe('dainamo://history/')

  // Even the history page can only open web pages.
  const refused = await history.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const results: string[] = []
    for (const url of ['javascript:alert(1)', 'dainamo://settings/', 'file:///etc/hosts']) {
      results.push(
        await bridge.pages.openUrl(url, 'new-tab').then(
          () => 'allowed',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      )
    }
    return results
  })
  for (const result of refused) expect(result).toContain('[invalid-request]')
})

test('a page changing its URL in a loop leaves bounded history; URLs over 8 KB are not kept', async () => {
  await start()
  await visit('/one', 'First page')
  // Within Chromium's own limit of 200 history API calls per 10 s.
  await runInActiveTab(
    launched.app,
    `for (let n = 0; n < 120; n += 1) history.pushState({}, '', '/one/pushed-' + n + '?' + 'x'.repeat(4000))
     for (let n = 0; n < 40; n += 1) history.replaceState({}, '', '/one/replaced-' + n)
     history.pushState({}, '', '/one/long?' + 'y'.repeat(9000))
     document.title = 'Flooding page'
     null`,
  )
  await expect(activeTab()).toContainText('Flooding page')
  await visit('/two', 'Second page')

  const page = await openHistoryPage()
  await expect(titles(page)).toHaveCount(3)
  // The page's own visit, one visit for the whole burst, then the next page.
  expect(await recordedUrls(page)).toEqual([
    fixtures.url('/two'),
    fixtures.url('/one/replaced-39'),
    fixtures.url('/one'),
  ])
})

test('a page reloaded after its history was deleted keeps its title', async () => {
  await start()
  await visit('/one', 'First page')
  await visit('/two', 'Second page')
  const page = await openHistoryPage()
  await expect(titles(page)).toHaveCount(2)
  await page.evaluate(() =>
    (window as unknown as { dainamo: InternalBridge }).dainamo.history.clear('all'),
  )

  // Reload commits an entry whose title is already known: no title update follows.
  await ui.getByTestId('tab').first().click()
  await expect.poll(activeUrl).toBe(fixtures.url('/two'))
  // Deleting history also removed the deleted pages from back/forward (D-029).
  await expect(ui.getByTestId('back-button')).toBeDisabled()
  await ui.getByTestId('reload-button').click()
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.history.query({ limit: 10 })).entries.map((entry) => entry.title)
      }),
    )
    .toEqual(['Second page'])
  await page.reload()
  await expect(titles(page)).toHaveText(['Second page'])
})

test('deleting a row deletes every visit it stands for, beyond the loaded page', async () => {
  profile = await createProfileDir()
  await start(profile)
  await launched.close()

  // 250 back-to-back visits to one page (more than the page loads at once), between others.
  const now = Date.now()
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    const url = db.prepare(
      'INSERT INTO history_urls (id, url, title, visit_count, last_visit_at) VALUES (?, ?, ?, 0, 0)',
    )
    url.run(1, 'https://before.example/', 'Before')
    url.run(2, 'https://run.example/', 'Run')
    url.run(3, 'https://after.example/', 'After')
    const visitAt = db.prepare('INSERT INTO history_visits (url_id, visited_at) VALUES (?, ?)')
    visitAt.run(1, now - 1_000)
    for (let n = 250; n > 0; n -= 1) visitAt.run(2, now - 1_000 + n)
    visitAt.run(3, now)
  } finally {
    db.close()
  }

  await start(profile)
  const page = await openHistoryPage()
  await expect(titles(page)).toHaveText(['After', 'Run'])
  await expect(page.getByTestId('history-load-more')).toBeVisible()
  const run = page.getByTestId('history-entry').filter({ hasText: 'Run' })
  await run.hover()
  await run.getByTestId('history-entry-remove').click()
  await expect(titles(page)).toHaveText(['After'])
  await page.reload()
  await expect(titles(page)).toHaveText(['After', 'Before'])
  expect(await recordedUrls(page)).toEqual(['https://after.example/', 'https://before.example/'])
})
