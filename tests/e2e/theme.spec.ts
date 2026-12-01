import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

/** --surface-0 of each theme (src/renderer/ui/styles/theme.css). */
const DARK_FRAME = '#0b0b0d'
const LIGHT_FRAME = '#e9e6e0'

let profile: string
let fixtures: FixtureServer
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start({
    '/scheme': `<!doctype html><title>Scheme</title><p>page</p>`,
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.app.close().catch(() => undefined)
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

/** A design token as a renderer resolves it now. */
const token = (page: Page, name: string) =>
  page.evaluate(
    (variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(),
    name,
  )

/** The body's painted background, as `rgb(…)`. */
const bodyBackground = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor)

const nativeThemeState = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow, nativeTheme }) => ({
    source: nativeTheme.themeSource,
    dark: nativeTheme.shouldUseDarkColors,
    background: BrowserWindow.getAllWindows()[0]?.getBackgroundColor().toLowerCase(),
  }))

const openAppearance = async ({ app, ui }: Session) => {
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/appearance' }))
  const page = await tabPage(app, 'dainamo://settings/appearance')
  await expect(page.getByTestId('theme-dark')).toBeVisible()
  return page
}

test('Light switches the browser UI, internal pages and web pages live, and persists', async () => {
  const session = await launch()
  const { app, ui } = session
  expect(await token(ui, '--surface-0')).toBe(DARK_FRAME)
  expect(await nativeThemeState(app)).toMatchObject({ source: 'dark', dark: true })

  // A web page in another tab, to see what pages are told.
  await ui.evaluate(
    (url) => window.dainamo.tabs.create({ url, active: false }),
    fixtures.url('/scheme'),
  )
  const web = await tabPage(app, fixtures.url('/scheme'))
  expect(await web.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)

  const settings = await openAppearance(session)
  const settingsBefore = await bodyBackground(settings)
  await settings.getByTestId('theme-light').check()
  await expect(settings.getByTestId('theme-light')).toBeChecked()

  // Every renderer follows at once, without a reload: the browser UI, the settings page
  // itself, and web pages' prefers-color-scheme.
  await expect.poll(() => token(ui, '--surface-0')).toBe(LIGHT_FRAME)
  await expect.poll(() => token(settings, '--surface-1')).toBe('#f6f4f0')
  expect(await bodyBackground(settings)).not.toBe(settingsBefore)
  expect(await web.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)).toBe(true)
  await expect
    .poll(() => nativeThemeState(app))
    .toMatchObject({ source: 'light', dark: false, background: LIGHT_FRAME })
  // The address-bar dropdown overlay is its own renderer (created when the dropdown first
  // opens: typing the visited page's host shows it); it follows the same media query.
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill('127.0.0')
  await expect
    .poll(() =>
      app.evaluate(async ({ webContents }) => {
        const overlay = webContents
          .getAllWebContents()
          .find((contents) => contents.getURL().startsWith('dainamo://ui/suggestions'))
        if (overlay === undefined || overlay.isLoading()) return null
        return (await overlay.executeJavaScript(
          `getComputedStyle(document.documentElement).getPropertyValue('--surface-1').trim()`,
        )) as string
      }),
    )
    .toBe('#f6f4f0')
  await ui.getByTestId('address-bar').press('Escape')

  // A new-tab page opened now is light from its first paint.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://newtab/' }))
  await expect
    .poll(() => app.windows().filter((p) => p.url() === 'dainamo://newtab/').length)
    .toBeGreaterThan(0)
  const newTab = app
    .windows()
    .filter((p) => p.url() === 'dainamo://newtab/')
    .at(-1)
  if (newTab === undefined) throw new Error('no new-tab page')
  expect(await token(newTab, '--accent')).toBe('#a84e00')

  // Persisted: the next launch starts light.
  await quit(session)
  const again = await launch()
  expect(await token(again.ui, '--surface-0')).toBe(LIGHT_FRAME)
  expect(await nativeThemeState(again.app)).toMatchObject({
    source: 'light',
    background: LIGHT_FRAME,
  })
  const reopened = await openAppearance(again)
  await expect(reopened.getByTestId('theme-light')).toBeChecked()
  // Back to dark, live.
  await reopened.getByTestId('theme-dark').check()
  await expect.poll(() => token(again.ui, '--surface-0')).toBe(DARK_FRAME)
})

test('Match system follows the operating system’s appearance', async () => {
  const session = await launch()
  const { app, ui } = session
  const settings = await openAppearance(session)
  await settings.getByTestId('theme-system').check()
  await expect.poll(async () => (await nativeThemeState(app)).source).toBe('system')

  // The renderers follow what Chromium reports for the system (whatever this machine uses).
  const { dark } = await nativeThemeState(app)
  await expect.poll(() => token(ui, '--surface-0')).toBe(dark ? DARK_FRAME : LIGHT_FRAME)
  await expect
    .poll(() => runInActiveTab(app, `getComputedStyle(document.documentElement).colorScheme`))
    .toBe(dark ? 'dark' : 'light')

  // The system switching appearance (stubbed in main: the test cannot change the OS) repaints
  // the native window frame from nativeTheme.shouldUseDarkColors.
  const stubbed = !dark
  await app.evaluate(({ nativeTheme }, value) => {
    Object.defineProperty(nativeTheme, 'shouldUseDarkColors', {
      configurable: true,
      get: () => value,
    })
    nativeTheme.emit('updated')
  }, stubbed)
  await expect
    .poll(async () => (await nativeThemeState(app)).background)
    .toBe(stubbed ? DARK_FRAME : LIGHT_FRAME)
})
