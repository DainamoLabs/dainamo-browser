import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem } from './support/pages'
import { makePdf } from './support/pdf'
import { closePrintDialogs, printCalls, stubPrinting } from './support/print-stub'
import { tabsState } from './support/tabs'

const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'
const PDF = makePdf('Hello Dainamo PDF')

let profile: string
let folder: string
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
let otherOrigin: string

test.beforeEach(async () => {
  profile = await createProfileDir()
  folder = await mkdtemp(join(tmpdir(), 'dainamo-e2e-pdf-downloads-'))
  fixtures = await FixtureServer.start({
    '/docs/report.pdf': { body: PDF, type: 'application/pdf' },
    '/docs/attached.pdf': {
      body: PDF,
      type: 'application/pdf',
      headers: { 'Content-Disposition': 'attachment; filename="attached.pdf"' },
    },
    '/plain': '<!doctype html><title>Plain</title><p>plain</p>',
  })
  otherOrigin = fixtures.origin.replace('127.0.0.1', 'localhost')
  // A first run creates the profile; the downloads folder is set before the real run.
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    db.prepare(
      `INSERT INTO settings VALUES ('downloads.directory', ?, 1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(JSON.stringify(folder))
  } finally {
    db.close()
  }
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
  await rm(folder, { recursive: true, force: true })
})

const activeTab = async () => {
  const state = await tabsState(ui)
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return tab
}

const navigate = async (url: string) => {
  const tab = await activeTab()
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    url,
  ] as const)
}

/** Every frame of the tab whose page is `url`: its URL and origin. */
const framesOf = (url: string) =>
  app.evaluate(({ webContents }, pageUrl) => {
    const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === pageUrl)
    return (tab?.mainFrame.framesInSubtree ?? []).map((frame) => ({
      url: frame.url,
      origin: frame.origin,
      parentIsMain: frame.parent === tab?.mainFrame,
    }))
  }, url)

/** Rows of a profile table (read-only, while the app runs). */
const rows = (sql: string, ...params: string[]) => {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'), { readOnly: true })
  try {
    return db
      .prepare(sql)
      .all(...params)
      .map((row) => ({ ...row }))
  } finally {
    db.close()
  }
}

test('a PDF opens in the built-in viewer, in place, with its file name as title', async () => {
  const url = fixtures.url('/docs/report.pdf')
  await navigate(url)
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)

  // The tab stays on the PDF's own URL (not the viewer's extension URL).
  const tab = await activeTab()
  expect(tab.url).toBe(url)
  expect(tab.error).toBeNull()
  await expect.poll(async () => (await activeTab()).title).toBe('report.pdf')
  await expect(ui.getByTestId('address-bar')).toHaveValue(/127\.0\.0\.1:\d+\/docs\/report\.pdf/)

  // The viewer is the document's child frame; the PDF itself renders in the viewer's
  // plugin frame (on the PDF's origin, in another process).
  await expect
    .poll(async () => (await framesOf(url)).map((frame) => frame.origin))
    .toEqual([fixtures.origin, VIEWER, fixtures.origin])
  const frames = await framesOf(url)
  expect(frames[1]).toMatchObject({ url: `${VIEWER}/index.html`, parentIsMain: true })

  // Find in page searches the PDF's text.
  const found = await app.evaluate(async ({ webContents }, pageUrl) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === pageUrl)
    if (contents === undefined) throw new Error('no PDF tab')
    // The viewer reports text only once the document has loaded into the plugin.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const matches = await new Promise<number>((resolve) => {
        contents.once('found-in-page', (_event, result) => {
          if (result.finalUpdate) resolve(result.matches)
        })
        contents.findInPage('Dainamo')
      })
      contents.stopFindInPage('clearSelection')
      if (matches > 0) return matches
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return 0
  }, url)
  expect(found).toBe(1)

  // Nothing was downloaded, and history has the PDF under its own URL and file name.
  expect(await readdir(folder)).toEqual([])
  await expect
    .poll(() => rows('SELECT url, title FROM history_urls WHERE url = ?', url))
    .toEqual([{ url, title: 'report.pdf' }])
  expect(rows('SELECT id FROM downloads')).toEqual([])
})

test('printing a PDF tab prints that tab (the viewer prints the PDF itself)', async () => {
  await stubPrinting(app)
  const url = fixtures.url('/docs/report.pdf')
  await navigate(url)
  await expect.poll(async () => (await framesOf(url)).length).toBe(3)
  await clickMenuItem(app, 'print')
  await expect.poll(() => printCalls(app)).toEqual([url])
  await closePrintDialogs(app)
})

test('the viewer’s download button saves through the download pipeline', async () => {
  const url = fixtures.url('/docs/report.pdf')
  await navigate(url)
  await expect.poll(async () => (await framesOf(url)).length).toBe(3)
  // The viewer's Download button (in nested shadow roots), clicked inside the viewer with a
  // user gesture. Synthetic mouse events (sendInputEvent) do not reach the viewer's
  // out-of-process frame, so a real pointer click cannot be simulated here.
  const clickDownload = `(() => {
    const visit = (root) => {
      for (const element of root.querySelectorAll('*')) {
        if (element.id === 'save' && element.getAttribute('aria-label') === 'Download') {
          element.click()
          return true
        }
        if (element.shadowRoot && visit(element.shadowRoot)) return true
      }
      return false
    }
    return visit(document)
  })()`
  await expect
    .poll(() =>
      app.evaluate(
        async ({ webContents }, { pageUrl, script }) => {
          const tab = webContents.getAllWebContents().find((c) => c.getURL() === pageUrl)
          const viewer = tab?.mainFrame.frames.find((frame) =>
            frame.url.startsWith('chrome-extension:'),
          )
          return (await viewer?.executeJavaScript(script, true)) === true
        },
        { pageUrl: url, script: clickDownload },
      ),
    )
    .toBe(true)
  // Saved by the download pipeline: the configured folder, the server's file name, listed,
  // and marked as downloaded from the internet.
  await expect.poll(() => readdir(folder)).toEqual(['report.pdf'])
  expect(await readFile(join(folder, 'report.pdf'))).toEqual(Buffer.from(PDF))
  await expect
    .poll(() => rows('SELECT url, filename, state FROM downloads'))
    .toEqual([{ url, filename: 'report.pdf', state: 'completed' }])
  if (process.platform === 'darwin') {
    const { stdout } = await promisify(execFile)('/usr/bin/xattr', [
      '-p',
      'com.apple.quarantine',
      join(folder, 'report.pdf'),
    ])
    expect(stdout.trim()).not.toBe('')
  }
  // The tab still shows the PDF.
  expect((await activeTab()).url).toBe(url)

  // A second click saves it again: clicks in the viewer never reach the page's input events,
  // so the viewer's saves of the shown PDF are allowed on their own (D-047).
  await expect
    .poll(() =>
      app.evaluate(
        async ({ webContents }, { pageUrl, script }) => {
          const tab = webContents.getAllWebContents().find((c) => c.getURL() === pageUrl)
          const viewer = tab?.mainFrame.frames.find((frame) =>
            frame.url.startsWith('chrome-extension:'),
          )
          return (await viewer?.executeJavaScript(script, true)) === true
        },
        { pageUrl: url, script: clickDownload },
      ),
    )
    .toBe(true)
  await expect.poll(async () => (await readdir(folder)).length).toBe(2)
  await expect
    .poll(() => rows("SELECT state FROM downloads WHERE state = 'completed'").length)
    .toBe(2)
})

test('a PDF sent as an attachment downloads instead', async () => {
  await navigate(fixtures.url('/plain'))
  await expect.poll(async () => (await activeTab()).url).toBe(fixtures.url('/plain'))
  await navigate(fixtures.url('/docs/attached.pdf'))
  await expect.poll(() => readdir(folder)).toEqual(['attached.pdf'])
  await expect
    .poll(() => rows('SELECT filename FROM downloads'))
    .toEqual([{ filename: 'attached.pdf' }])
  expect(await readFile(join(folder, 'attached.pdf'))).toEqual(Buffer.from(PDF))
  // The tab stays on the page it showed.
  expect((await activeTab()).url).toBe(fixtures.url('/plain'))
})

test('a PDF in a cross-origin iframe shows in the viewer inside that frame', async () => {
  const page = `${otherOrigin}/plain`
  await navigate(page)
  await expect.poll(async () => (await activeTab()).url).toBe(page)
  await app.evaluate(
    async ({ webContents }, { pageUrl, pdfUrl }) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === pageUrl)
      await contents?.executeJavaScript(
        `(() => { const f = document.createElement('iframe'); f.src = ${JSON.stringify(pdfUrl)}; f.width = 600; f.height = 400; document.body.append(f) })()`,
      )
    },
    { pageUrl: page, pdfUrl: fixtures.url('/docs/report.pdf') },
  )
  await expect
    .poll(async () => (await framesOf(page)).map((frame) => frame.origin))
    .toEqual([otherOrigin, fixtures.origin, VIEWER, fixtures.origin])
  // The tab and its title stay the embedding page's.
  expect((await activeTab()).url).toBe(page)
  expect((await activeTab()).title).toBe('Plain')
  expect(await readdir(folder)).toEqual([])
})
