import { expect, test } from '@playwright/test'
import { launchApp, type LaunchedApp } from './support/launch'

let launched: LaunchedApp

test.beforeEach(async () => {
  launched = await launchApp()
})

test.afterEach(async () => {
  await launched.close()
})

test('opens the browser window with the UI loaded', async () => {
  const page = await launched.app.firstWindow()
  await expect(page).toHaveTitle('Dainamo Browser')
  await expect(page.getByTestId('build-info')).toContainText('Electron')
})

test('uses the isolated profile directory', async () => {
  const userData = await launched.app.evaluate(({ app }) => app.getPath('userData'))
  expect(userData).toBe(launched.userDataDir)
})

test('browser UI is context-isolated with no Node access', async () => {
  const page = await launched.app.firstWindow()
  const globals = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>).require,
    process: typeof (globalThis as Record<string, unknown>).process,
    // contextBridge throws unless contextIsolation is on, so a bridge proves isolation.
    bridgeFrozen: Object.isFrozen(window.dainamo),
    bridgeKeys: Object.keys(window.dainamo).sort(),
  }))
  expect(globals).toEqual({
    require: 'undefined',
    process: 'undefined',
    bridgeFrozen: true,
    bridgeKeys: ['platform', 'versions'],
  })
})

test('renderer processes are sandboxed by the OS', async () => {
  test.skip(
    process.platform === 'linux',
    'ProcessMetric.sandboxed is only reported on macOS/Windows',
  )
  await launched.app.firstWindow()
  const renderers = await launched.app.evaluate(({ app }) =>
    app.getAppMetrics().filter((metric) => metric.type === 'Tab'),
  )
  expect(renderers.length).toBeGreaterThan(0)
  for (const renderer of renderers) expect(renderer.sandboxed).toBe(true)
})

test('browser UI carries the production Content-Security-Policy', async () => {
  const page = await launched.app.firstWindow()
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content')
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("script-src 'self'")
})
