import { mkdir, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import {
  browserUi,
  createProfileDir,
  launchApp,
  projectRoot,
  type LaunchedApp,
} from './support/launch'
import { urlMatchKey } from '../../src/shared/suggestions/match'
import { tabsState } from './support/tabs'

// Address-bar suggestions (D2, D-040…D-044): local history, bookmarks and open tabs in a
// dropdown drawn by an overlay view above the page. Everything here is local: the fixture
// server stands in for the web, and no suggestion source touches the network.

/** Where screenshots of the open dropdown go, when set (manual review, not assertions). */
const SHOTS = process.env.DAINAMO_E2E_SHOTS

let profile: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

const page = (title: string, body = '') =>
  `<!doctype html><title>${title}</title><p>${title}</p>${body}`

const database = () => new DatabaseSync(join(profile, 'profile', 'dainamo.db'))

/** Writes into the profile database (the app must not be running). */
const seedProfile = (write: (db: DatabaseSync) => void) => {
  const db = database()
  try {
    write(db)
  } finally {
    db.close()
  }
}

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start({
    '/': page('Fixture home'),
    '/alpha': page('Alpha fixture page'),
    '/beta': page('Beta fixture page'),
    '/gamma': page('Gamma notes'),
    '/org': page('Notes about example.org'),
    '/saved': page('Saved only'),
    '/search': page('Fixture search'),
  })
  // A first run creates the profile; settings and a bookmark are written before the real run.
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  seedProfile((db) => {
    db.prepare(
      `INSERT INTO settings VALUES ('search.engine', ?, 1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(
      JSON.stringify({
        kind: 'custom',
        name: 'Fixture Find',
        template: fixtures.url('/search?q=%s'),
      }),
    )
    db.prepare(
      `INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at)
       VALUES ((SELECT id FROM bookmarks WHERE root = 'other'), ?, 'Kept for later', 0, 1, 1)`,
    ).run(fixtures.url('/saved'))
  })
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
})

const addressBar = () => ui.getByTestId('address-bar')
const fixtureHost = () => new URL(fixtures.url('/')).host

const activeTab = async () => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)
}
const activeUrl = async () => (await activeTab())?.url ?? ''

/** Visits a page by typing its address (a typed visit, as the user would). */
const visit = async (path: string) => {
  await addressBar().click()
  await addressBar().fill(fixtures.url(path))
  await addressBar().press('Enter')
  await expect.poll(activeUrl).toBe(fixtures.url(path))
  await expect.poll(async () => (await activeTab())?.isLoading).toBe(false)
}

/** Types into the address bar key by key, as the user does. */
const typeInBar = async (text: string) => {
  await addressBar().click()
  await addressBar().press('ControlOrMeta+a')
  await addressBar().press('Backspace')
  await addressBar().pressSequentially(text)
}

/** The overlay's page (it is created the first time the dropdown opens). */
const overlay = async (): Promise<Page> => {
  await expect
    .poll(() => app.windows().some((candidate) => candidate.url() === 'dainamo://ui/suggestions'))
    .toBe(true)
  const found = app.windows().find((candidate) => candidate.url() === 'dainamo://ui/suggestions')
  if (found === undefined) throw new Error('no suggestion overlay')
  await found.waitForLoadState('domcontentloaded')
  return found
}

interface ViewInfo {
  readonly url: string
  readonly bounds: { x: number; y: number; width: number; height: number }
}

/** The views attached to the window's content view, bottom to top. */
const attachedViews = (): Promise<ViewInfo[]> =>
  app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    if (win === undefined) return []
    return win.contentView.children.flatMap((child) =>
      'webContents' in child
        ? [
            {
              url: (child as Electron.WebContentsView).webContents.getURL(),
              bounds: child.getBounds(),
            },
          ]
        : [],
    )
  })

/**
 * Clicks in the overlay the way a real mouse does: the overlay's webContents takes the focus
 * (Playwright's own clicks do not move focus between views), then the native events arrive.
 */
const nativeClick = async (target: ReturnType<Page['locator']>) => {
  const box = await target.boundingBox()
  if (box === null) throw new Error('nothing to click')
  await app.evaluate(
    ({ webContents }, { x, y }) => {
      const contents = webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL() === 'dainamo://ui/suggestions')
      if (contents === undefined) throw new Error('no overlay')
      contents.focus()
      contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    },
    { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) },
  )
}

const isOpen = () => expect(addressBar()).toHaveAttribute('data-suggestions', 'open')
const isClosed = () => expect(addressBar()).toHaveAttribute('data-suggestions', 'closed')

const shoot = async (name: string, overlayPage: Page) => {
  if (SHOTS === undefined) return
  await mkdir(SHOTS, { recursive: true })
  await ui.screenshot({ path: join(SHOTS, `${name}-ui.png`) })
  await overlayPage.screenshot({ path: join(SHOTS, `${name}-dropdown.png`), omitBackground: true })
}

test('visited pages appear in a dropdown drawn above the page, gone when it closes', async () => {
  await visit('/alpha')
  await visit('/beta')
  await typeInBar('fixture')
  await isOpen()
  const dropdown = await overlay()
  const rows = dropdown.getByTestId('suggestion-row')
  // What was typed comes first (no completion: "fixture" starts no host), then the pages.
  await expect(rows.first()).toHaveAttribute('data-kind', 'typed-search')
  await expect(dropdown.getByTestId('suggestion-title')).toContainText([
    'fixture',
    /fixture page/,
    /fixture page/,
  ])
  await expect(rows.filter({ hasText: 'Alpha fixture page' })).toHaveAttribute(
    'data-kind',
    'history',
  )
  // The typed word is emphasised, as text.
  await expect(rows.nth(1).getByTestId('suggestion-match').first()).toHaveText(/fixture/i)

  // The overlay is the topmost view, just below the address bar, over the tab's page.
  const views = await attachedViews()
  expect(views.map((view) => view.url)).toEqual([fixtures.url('/beta'), 'dainamo://ui/suggestions'])
  const [tabView, overlayView] = views
  if (tabView === undefined || overlayView === undefined) throw new Error('views missing')
  const field = await addressBar().boundingBox()
  if (field === null) throw new Error('no address bar box')
  expect(overlayView.bounds.y).toBeGreaterThanOrEqual(field.y + field.height)
  expect(overlayView.bounds.y).toBeLessThan(tabView.bounds.y + 40)
  expect(overlayView.bounds.y + overlayView.bounds.height).toBeGreaterThan(tabView.bounds.y)
  expect(overlayView.bounds.height).toBeGreaterThan(3 * 30)
  await shoot('history', dropdown)

  await addressBar().press('Escape')
  await isClosed()
  await expect
    .poll(async () => (await attachedViews()).map((view) => view.url))
    .toEqual([fixtures.url('/beta')])
})

test('completes a typed host inline while typing forward, not after Backspace', async () => {
  await visit('/alpha')
  const host = fixtureHost()
  // An IP address is completed only after it is typed in full (D-042): here, its port.
  await typeInBar('127.0.0.1')
  await expect(addressBar()).toHaveValue(`${host}/`)
  // The completed tail is selected, so typing on replaces it.
  expect(
    await addressBar().evaluate((input: HTMLInputElement) => [
      input.selectionStart,
      input.selectionEnd,
    ]),
  ).toEqual([9, host.length + 1])
  const dropdown = await overlay()
  await expect(dropdown.getByTestId('suggestion-row').first()).toHaveAttribute(
    'data-selected',
    'true',
  )
  await shoot('inline', dropdown)

  // Backspace removes the completion and does not bring it back.
  await addressBar().press('Backspace')
  await expect(addressBar()).toHaveValue('127.0.0.1')
  await addressBar().press('Backspace')
  await expect(addressBar()).toHaveValue('127.0.0.')
  await isOpen()
  await expect(dropdown.getByTestId('suggestion-row').first()).toHaveAttribute('data-kind', /typed/)
  await expect(addressBar()).toHaveValue('127.0.0.')

  // Typing forward again completes again, and Enter accepts the completion.
  await addressBar().pressSequentially('1')
  await expect(addressBar()).toHaveValue(`${host}/`)
  await addressBar().press('Enter')
  await expect.poll(activeUrl).toBe(fixtures.url('/'))
})

test('never completes a typed host into a longer lookalike host', async () => {
  // History (seeded, never loaded: no network): the real site from a link, and a lookalike
  // visited more often, even typed.
  await launched.close()
  seedProfile((db) => {
    const page = db.prepare(
      `INSERT INTO history_urls (url, title, visit_count, last_visit_at, typed_count, match_key)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    const visitOf = db.prepare(
      'INSERT INTO history_visits (url_id, visited_at, typed) VALUES (?, ?, ?)',
    )
    const now = Date.now()
    const seed = (url: string, title: string, visits: number, typed: number) => {
      const { id } = page.get(url, title, visits, now, typed, urlMatchKey(url)) as { id: number }
      for (let n = 0; n < visits; n += 1) visitOf.run(id, now - n, n < typed ? 1 : 0)
    }
    seed('https://paypal.com/', 'PayPal', 2, 0)
    seed('https://paypal.com.evil.io/a', 'Pay Pal', 5, 3)
  })
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)

  for (const text of ['paypal.com', 'paypal']) {
    await typeInBar(text)
    await isOpen()
    // What was typed stays as typed, and it is the row Enter opens.
    await expect(addressBar()).toHaveValue(text)
    const dropdown = await overlay()
    const first = dropdown.getByTestId('suggestion-row').first()
    await expect(first).toHaveAttribute('data-kind', /^typed/)
    await expect(first).toHaveAttribute('data-selected', 'true')
    // The lookalike is listed (below), never completed or preselected.
    const lookalike = dropdown.getByTestId('suggestion-row').filter({ hasText: 'Pay Pal' })
    await expect(lookalike).toHaveAttribute('data-selected', 'false')
  }
  await addressBar().press('Escape')
})

test('Up and Down show the highlighted row in the bar, and Enter opens it', async () => {
  await visit('/alpha')
  await visit('/beta')
  await visit('/')
  await typeInBar('fixture page')
  await isOpen()
  const dropdown = await overlay()
  const rows = dropdown.getByTestId('suggestion-row')
  await expect(rows).toHaveCount(3)

  await addressBar().press('ArrowDown')
  await expect(rows.nth(1)).toHaveAttribute('data-selected', 'true')
  const first = await addressBar().inputValue()
  expect([fixtures.url('/alpha'), fixtures.url('/beta')]).toContain(first)
  await addressBar().press('ArrowDown')
  await expect(rows.nth(2)).toHaveAttribute('data-selected', 'true')
  const second = await addressBar().inputValue()
  expect(second).not.toBe(first)
  await addressBar().press('ArrowUp')
  await expect(addressBar()).toHaveValue(first)

  await addressBar().press('Enter')
  await expect.poll(activeUrl).toBe(first)
  await isClosed()
})

test('Escape first closes the dropdown and restores the text, then the URL', async () => {
  await visit('/alpha')
  await typeInBar('alpha')
  await isOpen()
  await addressBar().press('ArrowDown')
  await expect(addressBar()).not.toHaveValue('alpha')

  await addressBar().press('Escape')
  await isClosed()
  await expect(addressBar()).toHaveValue('alpha')
  await addressBar().press('Escape')
  await expect(addressBar()).toHaveValue(fixtures.url('/alpha').replace('http://', ''))
  expect(await activeUrl()).toBe(fixtures.url('/alpha'))
})

test('bookmarks are suggested even if never visited', async () => {
  await typeInBar('kept')
  await isOpen()
  const dropdown = await overlay()
  const bookmark = dropdown.locator('[data-testid="suggestion-row"][data-kind="bookmark"]')
  await expect(bookmark).toHaveCount(1)
  await expect(bookmark.getByTestId('suggestion-title')).toHaveText('Kept for later')
  // Bookmarks are removed in the bookmarks manager, not from the dropdown.
  await expect(bookmark.getByTestId('suggestion-remove')).toHaveCount(0)
  await shoot('bookmark', dropdown)
  await nativeClick(bookmark)
  await expect.poll(activeUrl).toBe(fixtures.url('/saved'))
})

test('"Switch to tab" activates the open tab without loading it again', async () => {
  const gammaId = await ui.evaluate(
    (url) => window.dainamo.tabs.create({ url, active: false }),
    fixtures.url('/gamma'),
  )
  await expect.poll(() => fixtures.requests.filter((r) => r.path === '/gamma').length).toBe(1)
  await visit('/alpha')
  const startId = (await tabsState(ui)).activeTabId

  await typeInBar('gamma')
  await isOpen()
  const dropdown = await overlay()
  const tabRow = dropdown.locator('[data-testid="suggestion-row"][data-kind="tab"]')
  await expect(tabRow).toHaveCount(1)
  await expect(tabRow.getByTestId('suggestion-title')).toHaveText('Gamma notes')
  await addressBar().press('ArrowDown')
  await expect(tabRow).toHaveAttribute('data-selected', 'true')
  await expect(ui.getByTestId('address-hint')).toHaveText('Switch to tab')
  await shoot('tab', dropdown)

  await addressBar().press('Enter')
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(gammaId)
  const { tabs } = await tabsState(ui)
  expect(tabs).toHaveLength(2)
  expect(tabs.find((tab) => tab.id === startId)?.url).toBe(fixtures.url('/alpha'))
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(fixtures.requests.filter((r) => r.path === '/gamma')).toHaveLength(1)
})

test('removing a history suggestion deletes the page from history', async () => {
  await visit('/alpha')
  await visit('/beta')
  await visit('/')
  await typeInBar('fixture page')
  await isOpen()
  const dropdown = await overlay()
  const rows = dropdown.getByTestId('suggestion-row')
  await expect(rows).toHaveCount(3)

  // Shift+Delete on the highlighted row…
  await addressBar().press('ArrowDown')
  const removed = await addressBar().inputValue()
  await addressBar().press('Shift+Delete')
  await expect(rows).toHaveCount(2)
  await expect(addressBar()).toHaveValue('fixture page')
  // …and the row's x button (the overlay never keeps the focus).
  await rows.nth(1).hover()
  await nativeClick(rows.nth(1).getByTestId('suggestion-remove'))
  // No page is left to suggest: the dropdown closes, the typed text stays.
  await isClosed()
  await expect(addressBar()).toHaveValue('fixture page')
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('address-bar')

  await launched.close()
  const db = database()
  try {
    const left = (
      db.prepare('SELECT url FROM history_urls ORDER BY url').all() as {
        url: string
      }[]
    ).map((row) => row.url)
    expect(left).not.toContain(removed)
    expect(left).toEqual([fixtures.url('/')])
    expect(db.prepare('SELECT COUNT(*) AS n FROM history_visits').get()).toEqual({ n: 1 })
  } finally {
    db.close()
  }
  launched = await launchApp({ userDataDir: profile })
})

test('the search row searches with the custom engine', async () => {
  await visit('/org')
  await typeInBar('example.org')
  await isOpen()
  const dropdown = await overlay()
  const search = dropdown.locator('[data-testid="suggestion-row"][data-kind="search"]')
  await expect(search.getByTestId('suggestion-detail')).toHaveText('— Search Fixture Find')
  // What was typed is an address; the page matched by its title.
  await expect(dropdown.getByTestId('suggestion-row').first()).toHaveAttribute(
    'data-kind',
    'typed-url',
  )
  await shoot('search', dropdown)
  await search.click()
  await expect.poll(activeUrl).toBe(fixtures.url('/search?q=example.org'))
  expect(fixtures.requests.some((r) => r.path === '/search')).toBe(true)
})

test('web content and internal pages cannot use the suggestion channels', async () => {
  // Hidden windows with each bridge preload on a page that is not its surface: main refuses
  // by sender, whatever the preload exposes.
  const outcome = (preload: string, partition: string | null, url: string, script: string) =>
    app.evaluate(
      async ({ BrowserWindow }, options) => {
        const win = new BrowserWindow({
          show: false,
          webPreferences: {
            ...(options.partition === null ? {} : { partition: options.partition }),
            preload: options.preload,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
          },
        })
        try {
          await win.loadURL(options.url)
          return (await win.webContents.executeJavaScript(options.script)) as string
        } finally {
          win.destroy()
        }
      },
      { preload, partition, url, script },
    )
  const preload = (name: string) => join(projectRoot, 'out', 'preload', `${name}.cjs`)
  const call = (expression: string) =>
    `(async () => { try { await ${expression}; return 'allowed' } catch (e) { return String(e.message) } })()`
  const web = fixtures.url('/alpha')

  const query = call(`window.dainamo.suggestions.query(1, 1, 'alpha', true)`)
  const open = call(`window.dainamo.suggestions.open(1, 1, 0)`)
  expect(await outcome(preload('chrome'), 'persist:browsing', web, query)).toContain('[forbidden]')
  expect(await outcome(preload('chrome'), 'persist:browsing', web, open)).toContain('[forbidden]')
  const pointer = call(`window.dainamo.overlay.pointer(1, 0, 'open')`)
  const state = call(`window.dainamo.overlay.getState()`)
  expect(await outcome(preload('suggestions'), 'persist:browsing', web, pointer)).toContain(
    '[forbidden]',
  )
  // The overlay's own document, in a view main did not register as the overlay.
  expect(await outcome(preload('suggestions'), null, 'dainamo://ui/suggestions', state)).toContain(
    '[forbidden]',
  )
  // Internal pages' bridge has nothing for suggestions.
  expect(
    await outcome(
      preload('internal'),
      'persist:browsing',
      'dainamo://settings/',
      `typeof window.dainamo.suggestions + typeof window.dainamo.overlay`,
    ),
  ).toBe('undefinedundefined')
  // A real tab's web page has no bridge at all.
  await visit('/alpha')
  const tabBridge = await app.evaluate(async ({ webContents }, url) => {
    const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
    return (await tab?.executeJavaScript('typeof window.dainamo')) as string | undefined
  }, fixtures.url('/alpha'))
  expect(tabBridge).toBe('undefined')
})
