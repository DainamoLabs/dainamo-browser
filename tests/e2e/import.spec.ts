import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import {
  encodeBplist,
  safariFolder,
  safariLeaf,
} from '../../src/main/import/sandbox/bplist-testing'
import {
  writeChromeHistory,
  writeFirefoxPlaces,
  writeSafariHistory,
} from '../../src/main/import/sandbox/fixtures-testing'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'

// Importing from other browsers (D8, D-069 to D-074). Fixture profiles sit in a temporary
// home folder; the test points main's HOME at it (main looks browsers up from HOME on each
// use, D-074). Pages cannot change main's environment: this override exists only through
// Playwright's access to the main process.

test.skip(process.platform === 'win32', 'browser locations under a fake home: macOS and Linux')

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let scratch: string
let home: string

test.beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'dainamo-e2e-import-')))
  home = join(scratch, 'home')
  await mkdir(home)
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  await app.evaluate((_electron, dir) => {
    process.env.HOME = dir
    delete process.env.XDG_CONFIG_HOME
  }, home)
})

test.afterEach(async () => {
  await launched.close()
  await chmod(scratch, 0o700).catch(() => undefined)
  await rm(scratch, { recursive: true, force: true })
})

const mac = process.platform === 'darwin'
const chromeDir = () =>
  mac
    ? join(home, 'Library', 'Application Support', 'Google', 'Chrome')
    : join(home, '.config', 'google-chrome')
const firefoxDir = () =>
  mac ? join(home, 'Library', 'Application Support', 'Firefox') : join(home, '.mozilla', 'firefox')

const DAY = 24 * 60 * 60 * 1000
const today = () => {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function firefoxProfile(visits = 2): Promise<void> {
  const dir = firefoxDir()
  await mkdir(join(dir, 'Profiles', 'abc.default-release'), { recursive: true })
  await writeFile(
    join(dir, 'profiles.ini'),
    '[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\n',
  )
  const now = Date.now()
  writeFirefoxPlaces(join(dir, 'Profiles', 'abc.default-release', 'places.sqlite'), {
    toolbar: [
      { title: 'Fox news', url: 'https://fox.example/news' },
      { title: '', separator: true },
      { title: 'Recent', url: 'place:sort=8' },
      { title: 'Work', children: [{ title: 'Tracker', url: 'https://tracker.example/' }] },
    ],
    visits: [
      { url: 'https://zebrafox.example/docs', title: 'Zebra fox docs', at: now - DAY, typed: true },
      ...Array.from({ length: visits - 1 }, (_, index) => ({
        url: `https://many${String(index % 1000)}.example/${String(index)}`,
        title: `Visit ${String(index)}`,
        at: now - 2 * DAY - index * 1000,
      })),
    ],
  })
}

async function chromeProfile(): Promise<void> {
  const dir = chromeDir()
  await mkdir(join(dir, 'Default'), { recursive: true })
  await writeFile(
    join(dir, 'Local State'),
    JSON.stringify({ profile: { info_cache: { Default: { name: 'Work person' } } } }),
  )
  await writeFile(
    join(dir, 'Default', 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            { type: 'url', name: 'From Chrome', url: 'https://chrome.example/' },
            { type: 'url', name: 'Script', url: 'javascript:void(0)' },
          ],
        },
      },
    }),
  )
  writeChromeHistory(join(dir, 'Default', 'History'), [
    { url: 'https://chromium.example/page', title: 'Chromium page', at: Date.now() - DAY },
  ])
}

/** Opens Settings → Import (the browsers are looked up when the section opens). */
async function openImport(): Promise<Page> {
  await clickMenuItem(app, 'show-settings')
  const page = await tabPage(app, 'dainamo://settings/')
  await page.getByTestId('settings-nav-import').click()
  await expect(page.getByTestId('import-card')).toBeVisible()
  await expect(page.getByTestId('import-start')).toBeEnabled()
  return page
}

const result = (page: Page) => page.getByTestId('import-result')

test('imports Firefox bookmarks and history; a second import skips what is there', async () => {
  await firefoxProfile()
  await chromeProfile()
  const page = await openImport()
  await expect(page.getByTestId('import-source-chrome')).toBeVisible()
  await expect(page.getByTestId('import-source-safari')).toHaveCount(0)
  await page.getByTestId('import-source-firefox').check()
  await expect(page.getByTestId('import-bookmarks')).toBeChecked()
  await expect(page.getByTestId('import-history')).toBeChecked()
  await page.getByTestId('import-start').click()
  await expect(result(page)).toHaveAttribute('data-tone', 'success')
  await expect(result(page)).toContainText(
    `Imported 2 bookmarks and 2 folders into “Imported from Firefox (${today()})” on the bookmarks bar.`,
  )
  await expect(result(page)).toContainText('Imported 2 history visits.')

  // The same again: nothing new, and no second folder.
  await page.getByTestId('import-start').click()
  await expect(result(page)).toContainText('No new bookmarks: all 2 found were already bookmarked.')
  await expect(result(page)).toContainText(
    'No new history: every visit found was already in your history.',
  )

  // Chrome next (its "javascript:" bookmark is left out).
  await page.getByTestId('import-source-chrome').check()
  await page.getByTestId('import-start').click()
  await expect(result(page)).toContainText('Imported 1 bookmark and 1 folder')
  await expect(result(page)).toContainText('Left out 1 bookmark that was not a web page.')
  await expect(result(page)).toContainText('Imported 1 history visit.')

  // The bookmarks show up in the manager.
  await page.getByTestId('import-show-folder').click()
  await expect(page).toHaveURL(/^dainamo:\/\/bookmarks\/#folder=[0-9]+$/)
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText(
    `Imported from Chrome (${today()})`,
  )

  // History: at the visits' own times, on the history page and in the address bar.
  await clickMenuItem(app, 'show-history')
  const history = await tabPage(app, 'dainamo://history/')
  await expect(history.getByTestId('history-entry-title')).toContainText([
    'Chromium page',
    'Zebra fox docs',
  ])
  await expect(history.getByTestId('history-day').first()).toContainText('Yesterday')

  const bar = ui.getByTestId('address-bar')
  await bar.click()
  await bar.press('ControlOrMeta+a')
  await bar.press('Backspace')
  await bar.pressSequentially('zebrafox')
  await expect
    .poll(() => app.windows().some((window) => window.url() === 'dainamo://ui/suggestions'))
    .toBe(true)
  const overlay = app.windows().find((window) => window.url() === 'dainamo://ui/suggestions')
  if (overlay === undefined) throw new Error('no suggestion overlay')
  await expect(overlay.getByTestId('suggestion-title')).toContainText(['Zebra fox docs'])
})

test('imports a bookmarks file, and Safari on macOS', async () => {
  const file = join(scratch, 'bookmarks.html')
  await writeFile(
    file,
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p><DT><H3>Reading &amp; more</H3><DL><p><DT><A HREF="https://read.example/">Read &lt;this&gt;</A></DL><p><DT><A HREF="file:///etc/passwd">Local</A></DL><p>',
  )
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, file)
  if (mac) {
    const safari = join(home, 'Library', 'Safari')
    await mkdir(safari, { recursive: true })
    await writeFile(
      join(safari, 'Bookmarks.plist'),
      encodeBplist({
        WebBookmarkFileVersion: 1,
        Children: [
          safariFolder('BookmarksBar', [safariLeaf('https://safari.example/', 'Safari site')]),
          safariFolder('com.apple.ReadingList', [safariLeaf('https://later.example/', 'Later')]),
        ],
      }),
    )
    writeSafariHistory(join(safari, 'History.db'), [
      { url: 'https://safari.example/', title: 'Safari site', at: Date.now() - DAY },
    ])
  }

  const page = await openImport()
  await expect(page.getByTestId('import-none')).toHaveCount(mac ? 0 : 1)
  await page.getByTestId('import-source-html').check()
  await expect(page.getByTestId('import-start')).toHaveText('Choose file…')
  await page.getByTestId('import-start').click()
  await expect(result(page)).toContainText(
    `Imported 1 bookmark and 1 folder into “Imported (${today()})” on the bookmarks bar.`,
  )
  await expect(result(page)).toContainText('Left out 1 bookmark that was not a web page.')

  if (!mac) return
  await page.getByTestId('import-source-safari').check()
  await page.getByTestId('import-start').click()
  await expect(result(page)).toContainText(
    `Imported 2 bookmarks and 2 folders into “Imported from Safari (${today()})” on the bookmarks bar.`,
  )
  await expect(result(page)).toContainText('Imported 1 history visit.')
  await page.getByTestId('import-show-folder').click()
  await expect(page.getByTestId('bookmark-entry-title')).toHaveText(['Favorites', 'Reading List'])
})

test('a file the browser keeps locked or unreadable gives a message, not a crash', async () => {
  test.skip(process.getuid?.() === 0, 'root reads any file')
  await chromeProfile()
  await chmod(join(chromeDir(), 'Default', 'History'), 0)
  const page = await openImport()
  await page.getByTestId('import-source-chrome').check()
  await page.getByTestId('import-start').click()
  await expect(result(page)).toContainText('Imported 1 bookmark')
  await expect(result(page)).toContainText(
    'Chrome’s history could not be read. If Chrome is open, quit it and try again.',
  )

  // A database that is not one.
  await writeFile(join(chromeDir(), 'Default', 'Bookmarks'), '{"roots": [')
  await page.getByTestId('import-history').uncheck()
  await page.getByTestId('import-start').click()
  await expect(result(page)).toHaveAttribute('data-tone', 'error')
  await expect(result(page)).toContainText('Chrome’s bookmarks could not be understood')
})

test('cancelling a large history import keeps what was saved, also after a reload', async () => {
  await firefoxProfile(150_000)
  const page = await openImport()
  await page.getByTestId('import-source-firefox').check()
  await page.getByTestId('import-bookmarks').uncheck()
  await page.getByTestId('import-start').click()
  await expect(page.getByTestId('import-progress')).toContainText(/visits saved/)
  // The parsing runs in a hidden renderer of its own: on the sandbox's page, not a tab's,
  // and (where Electron reports it) in an OS-sandboxed process (D-087).
  const sandbox = await app.evaluate(({ app: electronApp, webContents }) => {
    const found = webContents
      .getAllWebContents()
      .filter((contents) => contents.getURL().startsWith('dainamo://import-sandbox/'))
    const pid = found[0]?.getOSProcessId()
    const metric = electronApp.getAppMetrics().find((entry) => entry.pid === pid)
    return { count: found.length, type: metric?.type, sandboxed: metric?.sandboxed }
  })
  expect(sandbox.count).toBe(1)
  expect(sandbox.type).toBe('Tab')
  if (process.platform === 'darwin') expect(sandbox.sandboxed).toBe(true)
  // Reloaded meanwhile, the page finds the running import again, with its progress and
  // Cancel (D-074).
  await page.reload()
  await expect(page.getByTestId('import-progress')).toContainText(/visits saved/)
  await page.getByTestId('import-cancel').click()
  await expect(result(page)).toHaveAttribute('data-tone', 'neutral')
  await expect(result(page)).toContainText('Import cancelled. What was already saved stays.')
  const saved = Number(
    /Imported ([0-9,]+) history visits/
      .exec((await result(page).textContent()) ?? '')?.[1]
      ?.replace(/,/g, ''),
  )
  expect(saved).toBeGreaterThan(0)
  expect(saved).toBeLessThan(150_000)
  // The import sandbox is gone.
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((contents) => contents.getURL().startsWith('dainamo://import-sandbox/')).length,
      ),
    )
    .toBe(0)
})
