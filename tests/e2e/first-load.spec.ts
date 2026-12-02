import { expect, test } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, readMainLog, waitForMainLog } from './support/launch'
import { readNetLog } from './support/net-log'
import { tabsState } from './support/tabs'

/**
 * The first page load after launch (D-101, D16). Chromium opens a persistent session's cookie
 * database on its first cookie access and holds every request that may carry cookies until
 * it is open; on Windows runners that took 150–650 ms on a new profile, seconds when the
 * runner's disk stalled. On Windows the app starts opening it when it sets the session up.
 */
test('the app opens the cookie database at startup, so the first page load does not wait for it', async () => {
  test.skip(
    process.platform !== 'win32',
    'only the Windows app opens the cookie database at startup (D-101); on macOS and Linux it opens on first use, since opening it may ask the Keychain or keyring',
  )
  const fixtures = await FixtureServer.start({
    '/first': '<!doctype html><title>First</title><p>first</p>',
  })
  const netLog = test.info().outputPath('first-load.net-log.json')
  // No harness wait: this checks what the app's own startup does.
  const launched = await launchApp({
    args: [`--log-net-log=${netLog}`],
    waitForCookieStore: false,
  })
  const target = fixtures.url('/first')
  try {
    const opened = await waitForMainLog(
      launched.userDataDir,
      (entry) => entry.message === 'cookie database opened',
      20_000,
    )
    expect(opened, 'the app logged "cookie database opened"').toBeDefined()
    const ui = await browserUi(launched.app)
    await waitForMainLog(
      launched.userDataDir,
      (entry) => entry.message === 'browser UI loaded',
      10_000,
    )
    // The warm-up starts while the session is set up, before the window's UI has loaded: a
    // warm-up started late (or not at all) fails here.
    const messages = (await readMainLog(launched.userDataDir)).map((entry) => entry.message)
    const opening = messages.indexOf('cookie database opening')
    const uiLoaded = messages.indexOf('browser UI loaded')
    expect(opening, 'the app logged "cookie database opening"').toBeGreaterThanOrEqual(0)
    expect(uiLoaded, 'the app logged "browser UI loaded"').toBeGreaterThanOrEqual(0)
    expect(opening).toBeLessThan(uiLoaded)

    await expect(ui.getByTestId('tab')).toHaveCount(1)
    await ui.evaluate(
      async ([url]) => {
        const state = await window.dainamo.tabs.getState()
        if (state.activeTabId === null) throw new Error('no active tab')
        await window.dainamo.tabs.navigate(state.activeTabId, url)
      },
      [target] as const,
    )
    await expect
      .poll(async () => {
        const state = await tabsState(ui)
        const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
        return tab?.isLoading === false ? tab.url : null
      })
      .toBe(target)
  } finally {
    // Quitting writes the net-log's end.
    await launched.close()
    await fixtures.stop()
  }

  // Chromium's view: the cookie database had been loaded before the page's request existed,
  // so the request neither started a load nor waited for one.
  const events = await readNetLog(netLog)
  const pageRequest = events.find(
    (event) =>
      event.type === 'REQUEST_ALIVE' && event.phase === 'begin' && event.params.url === target,
  )
  if (pageRequest === undefined) throw new Error('the page request is not in the net-log')
  const storeLoads = events.filter((event) => event.type === 'COOKIE_PERSISTENT_STORE_LOAD')
  expect(storeLoads.map((event) => event.phase)).toEqual(['begin', 'end'])
  for (const load of storeLoads) expect(load.time).toBeLessThan(pageRequest.time)
})
