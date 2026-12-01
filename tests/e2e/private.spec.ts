import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { PRIMARY, pressKey } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import {
  activeTabContentsIdIn,
  browserUis,
  newBrowserUi,
  readProfile,
  runInWindow,
  storeSetting,
  tabUrls,
  uiContentsIdOf,
  visitIn,
  windowIdOf,
} from './support/windows'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** A page with an icon that asks for the location when told to. */
const PAGE = `<!doctype html><title>Private page</title>
<link rel="icon" href="/icon.png"><p>Private page</p>
<script>
  window.geo = null
  window.askGeo = () => {
    window.geo = 'pending'
    navigator.geolocation.getCurrentPosition(
      () => { window.geo = 'ok' },
      (error) => { window.geo = 'error ' + error.code },
    )
  }
</script>`

let profile: string
let folder: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  profile = await createProfileDir()
  folder = await mkdtemp(join(tmpdir(), 'dainamo-e2e-private-downloads-'))
  fixtures = await FixtureServer.start({
    '/page': { body: PAGE, type: 'text/html; charset=utf-8' },
    '/other': '<!doctype html><title>Other</title><p>Other</p>',
    '/icon.png': { body: PNG, type: 'image/png' },
    '/files/secret.txt': {
      body: 'private file',
      type: 'application/octet-stream',
      headers: { 'Content-Disposition': 'attachment; filename="secret.txt"' },
    },
  })
  // A first run creates the profile; settings are written before the real run.
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  storeSetting(profile, 'startup.behavior', 'restore')
  storeSetting(profile, 'downloads.directory', folder)
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
  await rm(folder, { recursive: true, force: true })
})

/** A port nothing listens on: loads from it fail at once (no internet involved). */
const closedPort = async (): Promise<number> => {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise((resolve) => server.close(resolve))
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

/** Loads `url` in the active tab of the window showing `target` and waits for its error panel. */
const failToLoad = async (target: Page, url: string) => {
  const tabId = await target.evaluate(
    async () => (await window.dainamo.tabs.getState()).activeTabId,
  )
  await target.evaluate(([id, address]) => window.dainamo.tabs.navigate(id ?? 0, address), [
    tabId,
    url,
  ] as const)
  await expect(target.getByTestId('error-panel')).toBeVisible()
}

/** The log file so far (entries are written asynchronously: poll on it). */
const logText = async () => {
  try {
    return await readFile(join(profile, 'logs', 'main.log'), 'utf8')
  } catch {
    return ''
  }
}

const openPrivateWindow = async (): Promise<Page> => {
  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  return privateUi
}

const cookiesIn = async (target: Page) =>
  runInWindow<string>(app, await windowIdOf(app, target), 'document.cookie')

const setCookieIn = async (target: Page, cookie: string) =>
  runInWindow(app, await windowIdOf(app, target), `document.cookie = ${JSON.stringify(cookie)}`)

/** Rows the profile holds about the fixture server's pages. */
const profileTraces = () =>
  readProfile(profile, (db) => {
    const like = `${fixtures.origin}%`
    const count = (sql: string) => (db.prepare(sql).get(like) as { n: number }).n
    return {
      history: count('SELECT COUNT(*) AS n FROM history_urls WHERE url LIKE ?'),
      faviconPages: count('SELECT COUNT(*) AS n FROM favicon_pages WHERE page_url LIKE ?'),
      faviconImages: count('SELECT COUNT(*) AS n FROM favicon_images WHERE icon_url LIKE ?'),
      downloads: count('SELECT COUNT(*) AS n FROM downloads WHERE url LIKE ?'),
      permissions: count('SELECT COUNT(*) AS n FROM site_permissions WHERE origin LIKE ?'),
    }
  })

test('a private window is marked, explains itself and keeps its cookies apart', async () => {
  await visitIn(ui, fixtures.url('/other'))
  await setCookieIn(ui, 'who=regular')
  const privateUi = await openPrivateWindow()

  await expect(privateUi.getByTestId('private-badge')).toBeVisible()
  await expect(ui.getByTestId('private-badge')).toHaveCount(0)
  expect(await privateUi.evaluate(() => window.dainamo.window.getState())).toMatchObject({
    isPrivate: true,
  })
  const newTab = await tabPage(app, 'dainamo://newtab/')
  await expect(newTab.getByTestId('private-explainer')).toBeVisible()
  await expect(newTab.getByTestId('private-explainer')).toContainText('It doesn’t hide')
  await expect(newTab.getByTestId('customize-button')).toHaveCount(0)
  // The window title (and so the Window menu) says it is private.
  expect(
    await app.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.getTitle(),
      await windowIdOf(app, privateUi),
    ),
  ).toContain('Private')

  // Its tabs live in an in-memory session of their own.
  const sessionOfTab = await app.evaluate(
    ({ webContents, session }, id) => {
      const contents = webContents.fromId(id)
      return {
        persistent: contents?.session.isPersistent(),
        browsing: contents?.session === session.fromPartition('persist:browsing'),
      }
    },
    await activeTabContentsIdIn(app, await windowIdOf(app, privateUi)),
  )
  expect(sessionOfTab).toEqual({ persistent: false, browsing: false })

  await visitIn(privateUi, fixtures.url('/other'))
  expect(await cookiesIn(privateUi)).toBe('')
  await setCookieIn(privateUi, 'who=private')
  expect(await cookiesIn(privateUi)).toBe('who=private')
  expect(await cookiesIn(ui)).toBe('who=regular')
})

test('nothing a private window does reaches the profile, except the downloaded file', async () => {
  const privateUi = await openPrivateWindow()
  // Typed (an address-bar visit), with an icon, and a download.
  await visitIn(privateUi, fixtures.url('/page'))
  await expect
    .poll(
      async () => (await privateUi.evaluate(() => window.dainamo.tabs.getState())).tabs[0]?.favicon,
    )
    .toMatch(/^data:image\/png/)
  await visitIn(privateUi, fixtures.url('/other'))
  const tabId = await privateUi.evaluate(
    async () => (await window.dainamo.tabs.getState()).activeTabId,
  )
  await privateUi.evaluate(([id, url]) => window.dainamo.tabs.navigate(id ?? 0, url), [
    tabId,
    fixtures.url('/files/secret.txt'),
  ] as const)
  await expect.poll(() => readdir(folder)).toEqual(['secret.txt'])

  // The private downloads page lists it; the regular one does not.
  await pressKey(
    app,
    await uiContentsIdOf(app, privateUi),
    'J',
    process.platform === 'darwin' ? [PRIMARY, 'shift'] : [PRIMARY],
  )
  await expect.poll(() => tabUrls(privateUi)).toContain('dainamo://downloads/')
  const privateDownloads = await tabPage(app, 'dainamo://downloads/')
  await expect(privateDownloads.getByTestId('downloads-private')).toBeVisible()
  await expect(privateDownloads.getByTestId('download-entry')).toHaveCount(1)
  expect(await tabUrls(ui)).toEqual(['dainamo://newtab/'])
  const regularList = await ui.evaluate(() => window.dainamo.downloads.getSummary())
  expect(regularList.started).toBe(0)

  // The file's marks name no source (macOS: the quarantine flag only, no "where from").
  if (process.platform === 'darwin') {
    const attributes = execFileSync('/usr/bin/xattr', ['-l', join(folder, 'secret.txt')], {
      encoding: 'utf8',
    })
    expect(attributes).toContain('com.apple.quarantine')
    expect(attributes).not.toContain('kMDItemWhereFroms')
    expect(attributes).not.toContain('127.0.0.1')
  }

  // A page that fails to load, with personal data in its address: logged as a failure only.
  const port = await closedPort()
  await failToLoad(privateUi, `http://secret-clinic.localhost:${String(port)}/search?q=diagnosis`)
  // The regular window's failures are logged with their site, never their query.
  await failToLoad(ui, `http://regular-site.localhost:${String(port)}/find?q=topsecretquery`)
  await expect.poll(logText).toContain('regular-site.localhost')
  const log = await logText()
  expect(log).toContain('[private]')
  for (const secret of [
    'secret-clinic',
    'diagnosis',
    'topsecretquery',
    `${fixtures.origin}/page`,
    'secret.txt',
  ]) {
    expect(log, secret).not.toContain(secret)
  }

  // Let a session save (and anything else) happen, then read the profile.
  await visitIn(ui, fixtures.url('/other'))
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const traces = profileTraces()
  // The regular window's own visit is recorded; nothing of the private window's.
  expect(traces.history).toBe(1)
  expect(
    readProfile(profile, (db) =>
      db
        .prepare('SELECT url FROM history_urls')
        .all()
        .map((row) => String(row.url)),
    ),
  ).toEqual([fixtures.url('/other')])
  expect(traces).toMatchObject({ faviconPages: 0, faviconImages: 0, downloads: 0, permissions: 0 })
  expect(
    readProfile(profile, (db) =>
      db
        .prepare('SELECT entries FROM session_tabs')
        .all()
        .map((row) => String(row.entries)),
    ).join(' '),
  ).not.toContain('/page')
})

test('a private window never uses the icons the regular profile stored', async () => {
  const iconRequests = () => fixtures.requests.filter((r) => r.path === '/icon.png').length
  const iconOf = (target: Page) => async () =>
    (await target.evaluate(() => window.dainamo.tabs.getState())).tabs[0]?.favicon ?? null
  await visitIn(ui, fixtures.url('/page'))
  await expect.poll(iconOf(ui)).toMatch(/^data:image\/png/)
  const fetched = iconRequests()
  expect(fetched).toBeGreaterThan(0)
  // Stored now: the regular window reuses it without asking the site again.
  await visitIn(ui, fixtures.url('/other'))
  await visitIn(ui, fixtures.url('/page'))
  await expect.poll(iconOf(ui)).toMatch(/^data:image\/png/)
  expect(iconRequests()).toBe(fetched)

  // The private window asks the site itself, as a visitor with no history would.
  const privateUi = await openPrivateWindow()
  await visitIn(privateUi, fixtures.url('/page'))
  await expect.poll(iconOf(privateUi)).toMatch(/^data:image\/png/)
  expect(iconRequests()).toBe(fetched + 1)
})

test('site permissions in a private window are asked there and never stored', async () => {
  const privateUi = await openPrivateWindow()
  const privateWindow = await windowIdOf(app, privateUi)
  await visitIn(privateUi, fixtures.url('/page'))
  await app.evaluate(
    async ({ webContents }, id) => {
      const contents = webContents.fromId(id)
      if (contents === undefined) throw new Error('no tab')
      contents.debugger.attach('1.3')
      await contents.debugger.sendCommand('Emulation.setGeolocationOverride', {
        latitude: 51.5,
        longitude: -0.12,
        accuracy: 10,
      })
    },
    await activeTabContentsIdIn(app, privateWindow),
  )
  await runInWindow(app, privateWindow, 'window.askGeo()')
  await expect(privateUi.getByTestId('permission-prompt')).toBeVisible()
  await privateUi.getByTestId('permission-allow').click()
  await expect.poll(() => runInWindow(app, privateWindow, 'window.geo')).toBe('ok')
  expect(profileTraces().permissions).toBe(0)

  // The regular window does not inherit the private answer.
  await visitIn(ui, fixtures.url('/page'))
  await runInWindow(app, await windowIdOf(app, ui), 'window.askGeo()')
  await expect(ui.getByTestId('permission-prompt')).toBeVisible()
  await ui.getByTestId('permission-block').click()
})

test('certificate errors are never bypassed in a private window', async () => {
  const https = await FixtureServer.startHttps({ '/': '<!doctype html><title>Self-signed</title>' })
  try {
    const privateUi = await openPrivateWindow()
    const tabId = await privateUi.evaluate(
      async () => (await window.dainamo.tabs.getState()).activeTabId,
    )
    await privateUi.evaluate(([id, url]) => window.dainamo.tabs.navigate(id ?? 0, url), [
      tabId,
      https.url('/'),
    ] as const)
    await expect(privateUi.getByTestId('error-panel')).toHaveAttribute(
      'data-error-kind',
      'certificate',
    )
    expect(https.requests.filter((r) => r.path === '/')).toHaveLength(0)
  } finally {
    await https.stop()
  }
})

test('closing the last private window clears its session; reopen never crosses kinds', async () => {
  let privateUi = await openPrivateWindow()
  await visitIn(privateUi, fixtures.url('/other'))
  await setCookieIn(privateUi, 'who=private')
  // A second tab, closed: reopen brings it back in the private window only.
  await privateUi.evaluate(() => window.dainamo.tabs.create())
  await visitIn(privateUi, fixtures.url('/page'))
  await pressKey(app, await uiContentsIdOf(app, privateUi), 'W', [PRIMARY])
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  // The regular window has nothing to reopen: the private tab never comes back there.
  await pressKey(app, await uiContentsIdOf(app, ui), 'T', [PRIMARY, 'shift'])
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(await tabUrls(ui)).toEqual(['dainamo://newtab/'])
  await pressKey(app, await uiContentsIdOf(app, privateUi), 'T', [PRIMARY, 'shift'])
  await expect
    .poll(() => tabUrls(privateUi))
    .toEqual([fixtures.url('/other'), fixtures.url('/page')])

  const partition = await app.evaluate(
    ({ webContents }, id) => {
      const contents = webContents.fromId(id)
      return contents?.session.getStoragePath() ?? 'in memory'
    },
    await activeTabContentsIdIn(app, await windowIdOf(app, privateUi)),
  )
  expect(partition).toBe('in memory')

  // Close the private window: its session's cookies are gone.
  await app.evaluate(
    ({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.close()
    },
    await windowIdOf(app, privateUi),
  )
  await expect.poll(() => browserUis(app).length).toBe(1)
  await expect
    .poll(() =>
      app.evaluate(
        async ({ session }) =>
          (await session.fromPartition('dainamo-private-1').cookies.get({})).length,
      ),
    )
    .toBe(0)
  await pressKey(app, await uiContentsIdOf(app, ui), 'T', [PRIMARY, 'shift'])
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(await tabUrls(ui)).toEqual(['dainamo://newtab/'])

  // A new private window starts empty.
  privateUi = await openPrivateWindow()
  await visitIn(privateUi, fixtures.url('/other'))
  expect(await cookiesIn(privateUi)).toBe('')
})

test('settings, history and bookmarks from a private window open in a regular window', async () => {
  const privateUi = await openPrivateWindow()
  await pressKey(app, await uiContentsIdOf(app, privateUi), ',', [PRIMARY])
  await expect.poll(() => tabUrls(ui)).toContain('dainamo://settings/')
  expect(await tabUrls(privateUi)).toEqual(['dainamo://newtab/'])

  // Typed in the private address bar: the same.
  const tabId = await privateUi.evaluate(
    async () => (await window.dainamo.tabs.getState()).activeTabId,
  )
  await privateUi.evaluate(
    (id) => window.dainamo.tabs.navigate(id ?? 0, 'dainamo://history/'),
    tabId,
  )
  await expect.poll(() => tabUrls(ui)).toContain('dainamo://history/')
  expect(await tabUrls(privateUi)).toEqual(['dainamo://newtab/'])

  // The private session does not even serve them.
  // (A page load, as a tab would do it: the request gate refuses requests without a frame.)
  const statuses = await app.evaluate(async ({ BrowserWindow }) => {
    const shows = async (url: string) => {
      const win = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, partition: 'dainamo-private-1' },
      })
      try {
        await win.loadURL(url).catch(() => undefined)
        const body = (await win.webContents.executeJavaScript(
          'document.body ? document.body.innerText.slice(0, 200) : ""',
        )) as string
        return body.includes('Not found') ? 404 : 200
      } finally {
        win.destroy()
      }
    }
    return {
      newtab: await shows('dainamo://newtab/'),
      downloads: await shows('dainamo://downloads/'),
      settings: await shows('dainamo://settings/'),
      history: await shows('dainamo://history/'),
      bookmarks: await shows('dainamo://bookmarks/'),
    }
  })
  expect(statuses).toEqual({
    newtab: 200,
    downloads: 200,
    settings: 404,
    history: 404,
    bookmarks: 404,
  })

  // With no regular window left, one opens for them.
  await app.evaluate(
    ({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.close()
    },
    await windowIdOf(app, ui),
  )
  await expect.poll(() => browserUis(app).length).toBe(1)
  await pressKey(app, await uiContentsIdOf(app, privateUi), ',', [PRIMARY])
  const regular = await newBrowserUi(app, [privateUi])
  await expect.poll(() => tabUrls(regular)).toEqual(['dainamo://settings/'])
  expect(await regular.evaluate(() => window.dainamo.window.getState())).toMatchObject({
    isPrivate: false,
  })
})
