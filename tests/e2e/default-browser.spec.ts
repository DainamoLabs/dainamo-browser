import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { browserUis, newBrowserUi, tabUrls } from './support/windows'

let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/a': '<!doctype html><title>A</title><p>A</p>',
    '/b': '<!doctype html><title>B</title><p>B</p>',
  })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  // Registering would make this Electron binary the system's browser: never in a test.
  await app.evaluate(({ app: electronApp }) => {
    const calls: string[] = []
    ;(globalThis as { __registered?: string[] }).__registered = calls
    electronApp.setAsDefaultProtocolClient = (scheme: string) => {
      calls.push(scheme)
      return false
    }
  })
})

test.afterEach(async () => {
  const registered = await app.evaluate(
    () => (globalThis as { __registered?: string[] }).__registered ?? [],
  )
  expect(registered).toEqual([])
  await launched.close()
  await fixtures.stop()
})

/** Delivers a link the way macOS does when another app opens one. */
const openUrl = (url: string) =>
  app.evaluate(({ app: electronApp }, target) => {
    electronApp.emit('open-url', { preventDefault: () => undefined }, target)
  }, url)

/** Delivers a command line the way a second launch on Windows or Linux does. */
const secondInstance = (argv: readonly string[]) =>
  app.evaluate(
    ({ app: electronApp }, args) => {
      electronApp.emit('second-instance', { preventDefault: () => undefined }, args, process.cwd())
    },
    [...argv],
  )

const settle = () => new Promise((resolve) => setTimeout(resolve, 400))

test('the default-browser card cannot register a development run', async () => {
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/startup' }))
  const settings = await tabPage(app, 'dainamo://settings/startup')
  const card = settings.getByTestId('default-browser-card')
  await expect(card).toBeVisible()
  await expect(settings.getByTestId('default-browser-make')).toBeDisabled()
  await expect(settings.getByTestId('default-browser-dev')).toContainText('development')
  await expect(settings.getByTestId('default-browser-status')).not.toHaveText('Checking…')
  // The channel refuses too, whatever the page does.
  const outcome = await settings.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    try {
      await bridge.settings.makeDefaultBrowser()
      return 'registered'
    } catch {
      return 'refused'
    }
  })
  expect(outcome).toBe('refused')
})

test('links from other apps open in the most recent regular window, never a private one', async () => {
  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)

  await openUrl(fixtures.url('/a'))
  await expect.poll(() => tabUrls(ui)).toEqual(['dainamo://newtab/', fixtures.url('/a')])
  const state = await ui.evaluate(() => window.dainamo.tabs.getState())
  expect(state.tabs.find((tab) => tab.id === state.activeTabId)?.url).toBe(fixtures.url('/a'))

  // Windows and Linux: the link is in the second launch's command line, among switches.
  await secondInstance([
    process.execPath,
    '--user-data-dir=/tmp/elsewhere',
    '.',
    fixtures.url('/b'),
    'javascript:alert(1)',
    'file:///etc/passwd',
  ])
  await expect
    .poll(() => tabUrls(ui))
    .toEqual(['dainamo://newtab/', fixtures.url('/a'), fixtures.url('/b')])
  expect(await tabUrls(privateUi)).toEqual(['dainamo://newtab/'])
})

test('only http and https links from other apps are opened', async () => {
  for (const refused of [
    'javascript:alert(document.cookie)',
    'file:///etc/passwd',
    'dainamo://settings/',
    'data:text/html,<script>alert(1)</script>',
    `https://user:secret@127.0.0.1/`,
    `https://a.test/${'x'.repeat(9000)}`,
  ]) {
    await openUrl(refused)
  }
  await secondInstance([process.execPath, 'dainamo://history/', 'about:blank'])
  await settle()
  expect(await tabUrls(ui)).toEqual(['dainamo://newtab/'])
  expect(browserUis(app)).toHaveLength(1)
})

test('with no window open (macOS), a link opens one', async () => {
  test.skip(process.platform !== 'darwin', 'closing the last window quits on Windows and Linux')
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.close()
  })
  await expect.poll(() => browserUis(app).length).toBe(0)
  await openUrl(fixtures.url('/a'))
  const opened = await newBrowserUi(app, [])
  await expect.poll(() => tabUrls(opened)).toEqual([fixtures.url('/a')])
})
