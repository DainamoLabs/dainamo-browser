import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, killApp, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

let profile: string
/** The downloads folder the tests point the browser at. */
let folder: string
let fixtures: FixtureServer
const running: LaunchedApp[] = []

const REPORT = 'PDF-ish report bytes'
const SCRIPT = '#!/bin/sh\necho owned\n'

const attachment = (body: string, filename: string) => ({
  body,
  type: 'application/octet-stream',
  headers: { 'Content-Disposition': `attachment; filename="${filename}"` },
})

/** About 8 s at full speed: long enough to pause, resume and cancel. */
const slow = (filename: string) => ({
  body: '',
  type: 'application/octet-stream',
  headers: { 'Content-Disposition': `attachment; filename="${filename}"` },
  stream: { totalBytes: 800 * 1024, chunkBytes: 10 * 1024, intervalMs: 100 },
})

test.beforeEach(async () => {
  profile = await createProfileDir()
  folder = await mkdtemp(join(tmpdir(), 'dainamo-e2e-downloads-'))
  fixtures = await FixtureServer.start({
    '/page': '<!doctype html><title>Page</title><p>page</p>',
    '/files/report': attachment(REPORT, 'report.pdf'),
    '/files/evil': attachment(SCRIPT, '../../evil.sh'),
    '/files/slow': slow('slow.bin'),
    '/files/slower': slow('slower.bin'),
    '/files/con': attachment(REPORT, 'con.txt'),
    // Starts five downloads when it loads, and five more for each click on its button.
    '/burst': `<!doctype html><title>Burst</title>
      <button id="more" style="width:200px;height:80px">more</button>
      <script>
        const five = () => {
          for (let i = 0; i < 5; i += 1) {
            const link = document.createElement('a')
            link.href = '/files/report'
            link.download = ''
            document.body.append(link)
            link.click()
          }
        }
        five()
        document.getElementById('more').addEventListener('click', five)
      </script>`,
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
  await rm(folder, { recursive: true, force: true })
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

/**
 * Points downloads at the test folder the way a user does: the settings page asks main for a
 * folder dialog (stubbed to answer with the folder).
 */
const useFolder = async ({ app, ui }: Session, options: { ask?: boolean } = {}) => {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] })
  }, folder)
  const id = await ui.evaluate(() =>
    window.dainamo.tabs.create({ url: 'dainamo://settings/downloads' }),
  )
  const settings = await tabPage(app, 'dainamo://settings/downloads')
  await settings.getByTestId('downloads-location-change').click()
  await expect(settings.getByTestId('downloads-location')).toHaveText(folder)
  if (options.ask === true) {
    await settings.getByTestId('downloads-ask').click()
    await expect(settings.getByTestId('downloads-ask')).toHaveAttribute('aria-checked', 'true')
  }
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), id)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
}

/** Starts a download the way a link does: the active tab navigates to it. */
const download = async (ui: Page, path: string) => {
  const { activeTabId } = await tabsState(ui)
  if (activeTabId === null) throw new Error('no active tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    activeTabId,
    fixtures.url(path),
  ] as const)
}

const filesIn = async (dir: string) => (await readdir(dir)).sort()

/** Opens dainamo://downloads from the toolbar button and returns its page. */
const openDownloadsPage = async ({ app, ui }: Session) => {
  await ui.getByTestId('downloads-button').click()
  return tabPage(app, 'dainamo://downloads/')
}

test('downloads are saved with safe, unique names, listed, and kept across a restart', async () => {
  const session = await launch()
  const { app, ui } = session
  await useFolder(session)
  // No downloads yet this session: no toolbar button.
  await expect(ui.getByTestId('downloads-button')).toHaveCount(0)

  await download(ui, '/files/evil')
  // The server's "../../evil.sh" never leaves the folder (Chromium suggests "_.._evil.sh";
  // main keeps only a sanitised last path component of whatever it suggests).
  await expect.poll(() => filesIn(folder)).toEqual(['_.._evil.sh'])
  expect(await readFile(join(folder, '_.._evil.sh'), 'utf8')).toBe(SCRIPT)
  expect(await filesIn(join(folder, '..'))).not.toContain('evil.sh')
  await expect(ui.getByTestId('downloads-button')).toBeVisible()

  await download(ui, '/files/report')
  // A second navigation sent before the first one turned into a download replaces it
  // (seen on Windows CI): one download at a time.
  await expect.poll(() => filesIn(folder)).toEqual(['_.._evil.sh', 'report.pdf'])
  await download(ui, '/files/report')
  await expect.poll(() => filesIn(folder)).toEqual(['_.._evil.sh', 'report (1).pdf', 'report.pdf'])
  expect(await readFile(join(folder, 'report (1).pdf'), 'utf8')).toBe(REPORT)
  // Downloading never navigated the tab away from its page.
  expect((await tabsState(ui)).tabs[0]?.error).toBeNull()

  const page = await openDownloadsPage(session)
  const entries = page.getByTestId('download-entry')
  await expect(entries).toHaveCount(3)
  await expect(page.getByTestId('download-entry-name')).toHaveText([
    'report (1).pdf',
    'report.pdf',
    '_.._evil.sh',
  ])
  await expect(entries.first()).toHaveAttribute('data-state', 'completed')
  await expect(entries.first().getByTestId('download-entry-status')).toContainText('127.0.0.1')

  // "Show in folder" reveals the stored path; the page only ever sends an id.
  await app.evaluate(({ shell }) => {
    const shown: string[] = []
    ;(globalThis as { __shown?: string[] }).__shown = shown
    shell.showItemInFolder = (path: string) => {
      shown.push(path)
    }
  })
  await entries.first().hover()
  await entries.first().getByTestId('download-show').click()
  await expect
    .poll(() => app.evaluate(() => (globalThis as { __shown?: string[] }).__shown))
    .toEqual([join(folder, 'report (1).pdf')])

  // A file deleted outside the browser shows as deleted, and cannot be shown.
  await rm(join(folder, 'report.pdf'))
  await page.reload()
  await expect(page.getByTestId('download-entry-status').nth(1)).toContainText('Deleted')
  await expect(entries.nth(1).getByTestId('download-show')).toHaveCount(0)

  // Remove one entry from the list; the file stays.
  await entries.nth(2).hover()
  await entries.nth(2).getByTestId('download-remove').click()
  await expect(entries).toHaveCount(2)
  expect(await filesIn(folder)).toContain('_.._evil.sh')
  await quit(session)

  const again = await launch()
  await again.ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://downloads/' }))
  const restored = await tabPage(again.app, 'dainamo://downloads/')
  await expect(restored.getByTestId('download-entry-name')).toHaveText([
    'report (1).pdf',
    'report.pdf',
  ])
  await restored.getByTestId('downloads-clear').click()
  await expect(restored.getByTestId('downloads-empty')).toBeVisible()
  // The button appears only once this run has downloads.
  await expect(again.ui.getByTestId('downloads-button')).toHaveCount(0)
})

test('a slow download can be paused, resumed and cancelled', async () => {
  const session = await launch()
  const { app, ui } = session
  await useFolder(session)
  await download(ui, '/files/slow')
  await expect(ui.getByTestId('downloads-button')).toHaveAttribute('data-active', 'true')
  await expect(ui.getByTestId('downloads-button')).toHaveAttribute('data-progress', /^0\.\d\d$/)

  // The menu item (Cmd+Shift+J / Ctrl+J) opens the page.
  await clickMenuItem(app, 'show-downloads')
  const page = await tabPage(app, 'dainamo://downloads/')
  const named = (name: string) =>
    page
      .getByTestId('download-entry')
      .filter({ has: page.getByTestId('download-entry-name').getByText(name, { exact: true }) })
  const entry = named('slow.bin')
  await expect(entry).toHaveAttribute('data-state', 'progressing')
  await expect(page.getByRole('progressbar')).toBeVisible()

  await entry.getByTestId('download-pause').click()
  await expect(entry).toHaveAttribute('data-paused', 'true')
  await expect(entry.getByTestId('download-entry-status')).toContainText('Paused')
  const status = await entry.getByTestId('download-entry-status').textContent()
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  await expect(entry.getByTestId('download-entry-status')).toHaveText(status ?? '')

  await entry.getByTestId('download-resume').click()
  await expect(entry).toHaveAttribute('data-paused', 'false')
  await expect(entry.getByTestId('download-entry-status')).not.toContainText('Paused')

  // A second one, cancelled: nothing is left in the folder.
  const { activeTabId } = await tabsState(ui)
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'about:blank' }))
  await download(ui, '/files/slower')
  await expect(page.getByTestId('download-entry')).toHaveCount(2)
  await ui.evaluate((id) => window.dainamo.tabs.activate(id ?? 0), activeTabId)
  const slower = named('slower.bin')
  await slower.getByTestId('download-cancel').click()
  await expect(slower).toHaveAttribute('data-state', 'cancelled')
  await expect(slower.getByTestId('download-entry-status')).toContainText('Cancelled')

  // The first finishes after its pause.
  await expect(entry).toHaveAttribute('data-state', 'completed', { timeout: 30_000 })
  await expect.poll(() => filesIn(folder)).toEqual(['slow.bin'])
  expect((await readFile(join(folder, 'slow.bin'))).byteLength).toBe(800 * 1024)
  await expect(ui.getByTestId('downloads-button')).toHaveAttribute('data-active', 'false')
})

test('"ask where to save" saves where the user chooses; cancelling the dialog cancels', async () => {
  const session = await launch()
  const { app, ui } = session
  await useFolder(session, { ask: true })
  await app.evaluate(
    ({ dialog }, chosen) => {
      const calls: unknown[] = []
      ;(globalThis as { __saveCalls?: unknown[] }).__saveCalls = calls
      dialog.showSaveDialog = (...args: unknown[]) => {
        calls.push(args.at(-1))
        return Promise.resolve({ canceled: false, filePath: chosen })
      }
    },
    join(folder, 'chosen name.pdf'),
  )
  await download(ui, '/files/report')
  await expect.poll(() => filesIn(folder)).toEqual(['chosen name.pdf'])
  expect(await readFile(join(folder, 'chosen name.pdf'), 'utf8')).toBe(REPORT)
  expect(await app.evaluate(() => (globalThis as { __saveCalls?: unknown[] }).__saveCalls)).toEqual(
    [expect.objectContaining({ defaultPath: join(folder, 'report.pdf') })],
  )
  // The file waited in the profile until the user chose; nothing is left there.
  await expect.poll(() => filesIn(join(profile, 'profile', 'downloads-pending'))).toEqual([])

  // Choosing an existing file (the OS dialog confirmed replacing it) replaces it.
  await download(ui, '/files/evil')
  await expect.poll(() => readFile(join(folder, 'chosen name.pdf'), 'utf8')).toBe(SCRIPT)
  expect(await filesIn(folder)).toEqual(['chosen name.pdf'])

  // Cancelling the dialog cancels the download: no file, not listed.
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: true, filePath: '' })
  })
  await download(ui, '/files/evil')
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(await filesIn(folder)).toEqual(['chosen name.pdf'])
  const page = await openDownloadsPage(session)
  await expect(page.getByTestId('download-entry-name')).toHaveText([
    'chosen name.pdf',
    'chosen name.pdf',
  ])
  await expect.poll(() => filesIn(join(profile, 'profile', 'downloads-pending'))).toEqual([])
})

test('only the downloads page can use download channels, and only by id', async () => {
  const session = await launch()
  const { app, ui } = session
  await useFolder(session)
  await download(ui, '/files/report')
  await expect.poll(() => filesIn(folder)).toEqual(['report.pdf'])

  // Web pages have no bridge at all.
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    (await tabsState(ui)).activeTabId ?? 0,
    fixtures.url('/page'),
  ] as const)
  await expect.poll(async () => (await tabsState(ui)).tabs[0]?.title).toBe('Page')
  expect(await runInActiveTab(app, 'typeof window.dainamo')).toBe('undefined')

  const attempts = (page: Page) =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const outcome = (promise: Promise<unknown>) =>
        promise.then(
          () => 'allowed',
          (cause: unknown) =>
            cause instanceof Error
              ? (/^\[[a-z-]+\]/.exec(cause.message)?.[0] ?? cause.message)
              : '',
        )
      return {
        list: await outcome(bridge.downloads.list()),
        show: await outcome(bridge.downloads.showInFolder(1)),
        clear: await outcome(bridge.downloads.clear()),
      }
    })
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/' }))
  const settings = await tabPage(app, 'dainamo://settings/')
  expect(await attempts(settings)).toEqual({
    list: '[forbidden]',
    show: '[forbidden]',
    clear: '[forbidden]',
  })

  // The downloads page itself cannot name a path, or act on an unknown id.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://downloads/' }))
  const downloads = await tabPage(app, 'dainamo://downloads/')
  await expect(downloads.getByTestId('download-entry')).toHaveCount(1)
  const refused = await downloads.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const reason = (promise: Promise<unknown>) =>
      promise.then(
        () => 'allowed',
        (cause: unknown) =>
          cause instanceof Error ? (/^\[[a-z-]+\]/.exec(cause.message)?.[0] ?? cause.message) : '',
      )
    const withPath = (request: unknown) => bridge.downloads.showInFolder(request as number)
    return {
      path: await reason(withPath('/etc/passwd')),
      unknown: await reason(bridge.downloads.showInFolder(999)),
      cancelFinished: await reason(bridge.downloads.cancel(1)),
    }
  })
  expect(refused).toEqual({
    path: '[invalid-request]',
    unknown: '[invalid-request]',
    cancelFinished: '[invalid-request]',
  })
  // The browser UI has the summary only.
  expect(await ui.evaluate(() => Object.keys(window.dainamo.downloads).sort())).toEqual([
    'getSummary',
    'onSummaryChanged',
    'showPage',
  ])
})

test('downloads are marked as from the internet and named safely by main', async () => {
  const session = await launch()
  await useFolder(session)
  // Chromium passes "con.txt" through; main renames the Windows device name on every OS.
  await download(session.ui, '/files/con')
  await expect.poll(() => filesIn(folder)).toEqual(['_con.txt'])
  test.skip(process.platform !== 'darwin', 'the quarantine attribute is macOS only')
  const { stdout } = await promisify(execFile)('/usr/bin/xattr', [
    '-p',
    'com.apple.quarantine',
    join(folder, '_con.txt'),
  ])
  expect(stdout.trim()).toMatch(/^0081;[0-9a-f]+;[^;]+;[0-9A-F-]{36}$/)
})

test('a page cannot start downloads in a loop', async () => {
  const session = await launch()
  const { app, ui } = session
  await useFolder(session)
  // Loaded from the address bar: the page gets one download, not five.
  await download(ui, '/burst')
  const page = await tabPage(app, fixtures.url('/burst'))
  await expect.poll(() => filesIn(folder)).toEqual(['report.pdf'])
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(await filesIn(folder)).toEqual(['report.pdf'])

  // A click in the page allows a few more, not five.
  await page.locator('#more').click()
  await expect
    .poll(() => filesIn(folder))
    .toEqual(['report (1).pdf', 'report (2).pdf', 'report (3).pdf', 'report.pdf'])
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  expect(await filesIn(folder)).toHaveLength(4)
})

test('a download cut off by a crash leaves no file under its final name', async () => {
  const session = await launch()
  await useFolder(session)
  await download(session.ui, '/files/slow')
  // In progress under a partial name only.
  await expect.poll(() => filesIn(folder)).toEqual(['slow.bin.dainamo-partial'])
  // Wait until the download is in the list (its row records the path).
  await session.ui.getByTestId('downloads-button').waitFor()
  running.splice(running.indexOf(session.launched), 1)
  await killApp(session.app)
  expect(await filesIn(folder)).toEqual(['slow.bin.dainamo-partial'])

  const again = await launch()
  await expect.poll(() => filesIn(folder)).toEqual([])
  await again.ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://downloads/' }))
  const page = await tabPage(again.app, 'dainamo://downloads/')
  await expect(page.getByTestId('download-entry')).toHaveAttribute('data-state', 'interrupted')
})
