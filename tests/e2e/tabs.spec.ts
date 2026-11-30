import { expect, test, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { attachedViews, runInActiveTab, runInTabWithUrl, tabsState } from './support/tabs'

let launched: LaunchedApp
let ui: Page

test.beforeEach(async () => {
  launched = await launchApp()
  ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
})

const activeTab = () => ui.locator('[data-testid="tab"][data-active="true"]')

test('starts with one new-tab page attached in the content area', async () => {
  await expect(activeTab()).toContainText('New Tab')
  await expect
    .poll(async () => (await attachedViews(launched.app)).map((v) => v.url))
    .toEqual(['dainamo://newtab/'])
})

test('creates, switches and closes tabs', async () => {
  await ui.getByTestId('new-tab-button').click()
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  const { tabs, activeTabId } = await tabsState(ui)
  expect(activeTabId).toBe(tabs[1]?.id)

  // Switching attaches exactly one view: the active tab's.
  const first = ui.getByTestId('tab').first()
  await first.click()
  await expect(first).toHaveAttribute('data-active', 'true')
  const firstId = Number(await first.getAttribute('data-tab-id'))
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(firstId)
  await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(1)

  // Closing the active tab activates its neighbour.
  await first.hover()
  await first.getByTestId('tab-close').click()
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  await expect(activeTab()).toHaveAttribute('data-tab-id', String(tabs[1]?.id))
  await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(1)
})

test('reorders tabs through the bridge', async () => {
  await ui.evaluate(() => window.dainamo.tabs.create({ active: false }))
  await ui.evaluate(() => window.dainamo.tabs.create({ active: false }))
  await expect(ui.getByTestId('tab')).toHaveCount(3)
  const before = (await tabsState(ui)).tabs.map((t) => t.id)
  const [a, b, c] = before
  if (a === undefined || b === undefined || c === undefined) throw new Error('missing tabs')
  await ui.evaluate((id) => window.dainamo.tabs.move(id, 2), a)
  await expect.poll(async () => (await tabsState(ui)).tabs.map((t) => t.id)).toEqual([b, c, a])
  await expect(ui.getByTestId('tab').last()).toHaveAttribute('data-tab-id', String(a))
})

test('closing the last tab closes the window', async () => {
  const closed = launched.app.evaluate(
    ({ BrowserWindow }) =>
      new Promise<void>((resolve) => {
        BrowserWindow.getAllWindows()[0]?.once('closed', () => {
          resolve()
        })
      }),
  )
  await ui.getByTestId('tab-close').click()
  await closed
  expect(
    await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  ).toBe(0)
})

test('the active view fills the content area after window resizes', async () => {
  for (const [width, height] of [
    [900, 600],
    [1400, 900],
    [640, 480],
  ] as const) {
    await launched.app.evaluate(
      ({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height)
      },
      { width, height },
    )
    await expect
      .poll(async () => {
        const [view] = await attachedViews(launched.app)
        const area = await ui.getByTestId('content-area').boundingBox()
        if (view === undefined || area === null) return null
        const [w = 0, h = 0] = view.contentSize
        return {
          // The view's bottom/right edges touch the window's edges: no gaps.
          right: view.bounds.x + view.bounds.width === w,
          bottom: view.bounds.y + view.bounds.height === h,
          // And it starts where the browser UI's content area starts.
          top: Math.abs(view.bounds.y - Math.round(area.y)) <= 1,
          left: view.bounds.x === Math.round(area.x),
        }
      })
      .toEqual({ right: true, bottom: true, top: true, left: true })
  }
})

test.describe('with web pages', () => {
  let fixtures: FixtureServer

  test.beforeEach(async () => {
    fixtures = await FixtureServer.start({
      '/opener': `<!doctype html><title>Opener</title>
        <a id="blank" href="/popup" target="_blank">open</a>
        <button id="open" onclick="window.popup = window.open('/popup')">open</button>`,
      '/popup': '<!doctype html><title>Popup</title><p>popup</p>',
      // Opens two copies of itself on load: an unbounded chain without a shared budget.
      '/chain': `<!doctype html><title>Chain</title><script>
        window.open(location.href); window.open(location.href)</script>`,
      '/iconpage': `<!doctype html><title>Icon page</title>
        <script>document.cookie = 'session=secret; SameSite=Strict'</script>
        <link rel="icon" href="/icon.png">`,
      '/icon.png': {
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          'base64',
        ),
        type: 'image/png',
      },
    })
  })

  test.afterEach(async () => {
    await fixtures.stop()
  })

  const openFixture = async () => {
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/opener'))
    await expect(activeTab()).toContainText('Opener')
  }

  test('window.open opens a tab next to the opener and keeps window.opener', async () => {
    await openFixture()
    await runInActiveTab(launched.app, `document.getElementById('open').click()`)
    await expect(ui.getByTestId('tab')).toHaveCount(3)
    await expect(activeTab()).toContainText('Popup')

    const { tabs, activeTabId } = await tabsState(ui)
    expect(tabs.slice(1).map((t) => t.title)).toEqual(['Opener', 'Popup'])
    expect(tabs.findIndex((t) => t.id === activeTabId)).toBe(2)
    expect(await runInActiveTab<boolean>(launched.app, 'window.opener !== null')).toBe(true)
    expect(
      await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1)

    // Closing the popup returns to the tab that opened it.
    await activeTab().getByTestId('tab-close').click()
    await expect(activeTab()).toContainText('Opener')
  })

  test('target=_blank links open tabs; popup floods are limited', async () => {
    await openFixture()
    await runInActiveTab(launched.app, `document.getElementById('blank').click()`)
    await expect(ui.getByTestId('tab')).toHaveCount(3)

    await ui.getByTestId('tab').nth(1).click()
    await runInActiveTab(launched.app, `for (let i = 0; i < 20; i++) window.open('/popup')`)
    // The burst limit lets at most two more through.
    await expect.poll(async () => (await tabsState(ui)).tabs.length).toBeLessThanOrEqual(5)
    await ui.waitForTimeout(300)
    expect((await tabsState(ui)).tabs.length).toBeLessThanOrEqual(5)
  })

  test('pages that close themselves close their tab, including the last one', async () => {
    await ui.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      fixtures.url('/popup'),
    )
    await expect
      .poll(async () => (await tabsState(ui)).tabs.some((t) => t.title === 'Popup'))
      .toBe(true)
    // A background tab closing itself disappears from the strip.
    await runInTabWithUrl(launched.app, fixtures.url('/popup'), 'window.close()')
    await expect(ui.getByTestId('tab')).toHaveCount(1)

    // The last tab closing itself closes the window.
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/popup'))
    await ui.getByTestId('tab').first().getByTestId('tab-close').click()
    await expect(ui.getByTestId('tab')).toHaveCount(1)
    const closed = launched.app.evaluate(
      ({ BrowserWindow }) =>
        new Promise<void>((resolve) => {
          BrowserWindow.getAllWindows()[0]?.once('closed', () => {
            resolve()
          })
        }),
    )
    await runInActiveTab(launched.app, 'window.close()')
    await closed
  })

  test('popup chains share one budget', async () => {
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/chain'))
    await ui.waitForTimeout(2_500)
    // New tab + the chain's root + at most 6 popups for the whole chain.
    expect((await tabsState(ui)).tabs.length).toBeLessThanOrEqual(8)
  })

  test('popups get the secure webPreferences and internal preload', async () => {
    await openFixture()
    // A hostile features string must not weaken anything.
    await runInActiveTab(
      launched.app,
      `window.open('/popup', '', 'nodeIntegration=yes,sandbox=no,contextIsolation=no,safeDialogs=no'); 0`,
    )
    await expect(activeTab()).toContainText('Popup')
    const popupUrl = fixtures.url('/popup')
    const prefs = await launched.app.evaluate(({ webContents }, url) => {
      const popup = webContents.getAllWebContents().find((wc) => wc.getURL() === url)
      // Not in Electron's public typings, but present at runtime.
      const read = (popup as unknown as { getLastWebPreferences?: () => Record<string, unknown> })
        .getLastWebPreferences
      const prefs = read?.call(popup) ?? {}
      return {
        sandbox: prefs.sandbox,
        contextIsolation: prefs.contextIsolation,
        nodeIntegration: prefs.nodeIntegration,
        safeDialogs: prefs.safeDialogs,
      }
    }, popupUrl)
    expect(prefs).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      safeDialogs: true,
    })
    expect(await runInActiveTab(launched.app, 'typeof require + typeof process')).toBe(
      'undefinedundefined',
    )

    // The popup tab carries the internal preload, so it can later show internal pages.
    await launched.app.evaluate(async ({ webContents }, url) => {
      const popup = webContents.getAllWebContents().find((wc) => wc.getURL() === url)
      await popup?.loadURL('dainamo://newtab/')
    }, popupUrl)
    await expect
      .poll(() => runInActiveTab(launched.app, 'typeof window.dainamo?.app?.getInfo'))
      .toBe('function')
  })

  test('favicons are fetched without cookies and shown as data URLs', async () => {
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/iconpage'))
    await expect
      .poll(async () => (await tabsState(ui)).tabs.find((t) => t.title === 'Icon page')?.favicon)
      .toMatch(/^data:image\/png;base64,/)
    const iconRequests = fixtures.requests.filter((r) => r.path === '/icon.png')
    expect(iconRequests.length).toBeGreaterThan(0)
    for (const request of iconRequests) {
      expect(request.headers.cookie).toBeUndefined()
      expect(request.headers.referer).toBeUndefined()
    }
    await expect(activeTab().locator('img')).toHaveAttribute('src', /^data:image\/png/)
  })

  test('a crashed tab shows the crash panel and recovers on reload', async () => {
    await openFixture()
    await launched.app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0]?.contentView.children.find(
        (child) => 'webContents' in child,
      )
      ;(view as Electron.WebContentsView | undefined)?.webContents.forcefullyCrashRenderer()
    })
    await expect(ui.getByTestId('crashed-panel')).toBeVisible()
    await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(0)

    await ui.getByTestId('crashed-reload').click()
    await expect(ui.getByTestId('crashed-panel')).toBeHidden()
    await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(1)
    await expect(activeTab()).toContainText('Opener')
  })
})

test('50 open/close cycles leave no webContents or listeners behind', async () => {
  const measure = () =>
    launched.app.evaluate(({ BrowserWindow, webContents }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return {
        contents: webContents.getAllWebContents().length,
        resizeListeners: win?.listenerCount('resize') ?? -1,
        closedListeners: win?.listenerCount('closed') ?? -1,
        children: win?.contentView.children.length ?? -1,
      }
    })
  const baseline = await measure()

  for (let i = 0; i < 50; i++) {
    const id = await ui.evaluate(() => window.dainamo.tabs.create())
    await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), id)
  }

  await expect.poll(measure, { timeout: 10_000 }).toEqual(baseline)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})
