import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { PRIMARY, pressKey } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem } from './support/pages'
import { runInTabWithUrl } from './support/tabs'
import {
  activeTabContentsIdIn,
  browserUis,
  newBrowserUi,
  readProfile,
  storeSetting,
  tabUrls,
  uiContentsIdOf,
  visitIn,
  windowIdOf,
} from './support/windows'

let fixtures: FixtureServer
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/a': '<!doctype html><title>Page A</title><p>A</p>',
    '/b': '<!doctype html><title>Page B</title><p>B</p>',
    '/c': '<!doctype html><title>Page C</title><p>C</p>',
    '/stateful': `<!doctype html><title>Stateful</title><input id="field">
      <script>window.loadedAt = Math.random()</script>`,
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await fixtures.stop()
})

const launch = async (userDataDir?: string) => {
  const launched = await launchApp(userDataDir === undefined ? {} : { userDataDir })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  return { launched, app: launched.app, ui }
}

/** Opens a regular window from the File menu and returns its browser UI. */
const openWindow = async (app: ElectronApplication): Promise<Page> => {
  const known = browserUis(app)
  await clickMenuItem(app, 'new-window')
  const ui = await newBrowserUi(app, known)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  return ui
}

/** Records native menus instead of showing them (Playwright cannot click them). */
const recordMenus = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })

const chooseInLastMenu = (app: ElectronApplication, id: string) =>
  app.evaluate((_electron, itemId) => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    const item = menu?.items.find((candidate) => candidate.id === itemId)
    if (item === undefined) throw new Error(`no menu item ${itemId}`)
    const click = item.click as () => void
    click()
  }, id)

test('a new window has its own tabs, and commands act on the window they come from', async () => {
  const { app, ui } = await launch()
  await visitIn(ui, fixtures.url('/a'))
  const second = await openWindow(app)
  expect(await tabUrls(second)).toEqual(['dainamo://newtab/'])
  expect(await tabUrls(ui)).toEqual([fixtures.url('/a')])
  expect(await second.evaluate(() => window.dainamo.window.getState())).toMatchObject({
    isPrivate: false,
  })
  // Cmd/Ctrl+N from the keyboard opens a window too.
  await pressKey(app, await uiContentsIdOf(app, ui), 'N', [PRIMARY])
  const third = await newBrowserUi(app, [ui, second])
  await expect(third.getByTestId('tab')).toHaveCount(1)

  // A shortcut runs in the window whose page or browser UI received it.
  await pressKey(app, await uiContentsIdOf(app, ui), 'T', [PRIMARY])
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await expect(second.getByTestId('tab')).toHaveCount(1)
  await pressKey(app, await activeTabContentsIdIn(app, await windowIdOf(app, second)), 'T', [
    PRIMARY,
  ])
  await expect(second.getByTestId('tab')).toHaveCount(2)
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await expect(third.getByTestId('tab')).toHaveCount(1)

  // Closing one window leaves the others and their tabs alone.
  await app.evaluate(
    ({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.close()
    },
    await windowIdOf(app, third),
  )
  await expect.poll(() => browserUis(app).length).toBe(2)
  expect(await tabUrls(ui)).toEqual([fixtures.url('/a'), 'dainamo://newtab/'])
})

test('a menu command without a window acts on the most recently focused one', async () => {
  const { app, ui } = await launch()
  const second = await openWindow(app)
  // The window opened last is the most recent one. The OS moves the focus to it
  // asynchronously (later on a busy CI machine); until then the first window is still the
  // focused one, which a command without a window rightly goes to.
  const secondId = await windowIdOf(app, second)
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.id))
    .toBe(secondId)
  await clickMenuItem(app, 'new-tab')
  await expect(second.getByTestId('tab')).toHaveCount(2)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test('moving a tab to a new window keeps its page running', async () => {
  const { app, ui } = await launch()
  await recordMenus(app)
  await visitIn(ui, fixtures.url('/a'))
  await ui.evaluate(() => window.dainamo.tabs.create())
  await visitIn(ui, fixtures.url('/stateful'))
  await runInTabWithUrl(
    app,
    fixtures.url('/stateful'),
    `document.getElementById('field').value = 'typed'`,
  )
  const loadedAt = await runInTabWithUrl<number>(app, fixtures.url('/stateful'), 'window.loadedAt')
  const requests = () => fixtures.requests.filter((r) => r.path === '/stateful').length
  const before = requests()

  const destroyedListeners = () =>
    app.evaluate(
      ({ webContents }, url) =>
        webContents
          .getAllWebContents()
          .find((contents) => contents.getURL() === url)
          ?.listenerCount('destroyed') ?? -1,
      fixtures.url('/stateful'),
    )
  const listenersBefore = await destroyedListeners()

  await ui.getByTestId('tab').nth(1).click({ button: 'right' })
  await chooseInLastMenu(app, 'move-to-new-window')
  const moved = await newBrowserUi(app, [ui])
  await expect(moved.getByTestId('tab')).toHaveCount(1)
  expect(await tabUrls(moved)).toEqual([fixtures.url('/stateful')])
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  expect(await tabUrls(ui)).toEqual([fixtures.url('/a')])

  // The same document: not reloaded, its state and typed text kept, no new request.
  const movedWindow = await windowIdOf(app, moved)
  expect(await runInTabWithUrl<number>(app, fixtures.url('/stateful'), 'window.loadedAt')).toBe(
    loadedAt,
  )
  expect(
    await runInTabWithUrl<string>(
      app,
      fixtures.url('/stateful'),
      `document.getElementById('field').value`,
    ),
  ).toBe('typed')
  expect(requests()).toBe(before)
  // The window it left holds no listener on it (and so no reference to the page).
  expect(await destroyedListeners()).toBe(listenersBefore)
  // It is the new window's tab now: its view is attached there, and its shortcuts act there.
  const contentsId = await activeTabContentsIdIn(app, movedWindow)
  await pressKey(app, contentsId, 'T', [PRIMARY])
  await expect(moved.getByTestId('tab')).toHaveCount(2)
  await expect(ui.getByTestId('tab')).toHaveCount(1)

  // A window's only tab has nothing to move away from.
  await ui.getByTestId('tab').nth(0).click({ button: 'right' })
  const items = await app.evaluate(() =>
    ((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)?.items ?? []).map((item) => ({
      id: item.id,
      enabled: item.enabled,
    })),
  )
  expect(items.find((item) => item.id === 'move-to-new-window')?.enabled).toBe(false)
})

test('session restore brings back every regular window, never a private one', async () => {
  const profile = await createProfileDir()
  try {
    // A first run creates the profile; the setting is written before the real run.
    const first = await launch(profile)
    await first.launched.close()
    running.splice(running.indexOf(first.launched), 1)
    storeSetting(profile, 'startup.behavior', 'restore')

    const { launched, app, ui } = await launch(profile)
    await visitIn(ui, fixtures.url('/a'))
    const second = await openWindow(app)
    await visitIn(second, fixtures.url('/b'))
    const known = browserUis(app)
    await clickMenuItem(app, 'new-private-window')
    const privateUi = await newBrowserUi(app, known)
    await visitIn(privateUi, fixtures.url('/c'))
    const saved = () =>
      readProfile(profile, (db) =>
        db
          .prepare('SELECT window_ordinal, entries FROM session_tabs ORDER BY window_ordinal')
          .all()
          .map((row) => `${String(row.window_ordinal)} ${String(row.entries)}`),
      )
    await expect.poll(() => saved().length).toBe(2)
    // Each window's tabs are saved on their own schedule: wait for both pages.
    await expect.poll(() => saved().join('\n')).toContain(fixtures.url('/a'))
    await expect.poll(() => saved().join('\n')).toContain(fixtures.url('/b'))
    expect(saved().join('\n')).not.toContain(fixtures.url('/c'))
    await launched.close()
    running.splice(running.indexOf(launched), 1)

    const restored = await launchApp({ userDataDir: profile })
    running.push(restored)
    await browserUi(restored.app)
    await expect.poll(() => browserUis(restored.app).length).toBe(2)
    const urls = await Promise.all(browserUis(restored.app).map((page) => tabUrls(page)))
    expect(urls.flat().sort()).toEqual([fixtures.url('/a'), fixtures.url('/b')].sort())
    for (const page of browserUis(restored.app)) {
      expect(await page.evaluate(() => window.dainamo.window.getState())).toMatchObject({
        isPrivate: false,
      })
    }
  } finally {
    for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
    await rm(profile, { recursive: true, force: true })
  }
})

/** The tabs of a window's strip: URL, pinned and muted, in order. */
const strip = (ui: Page) =>
  ui.evaluate(async () =>
    (await window.dainamo.tabs.getState()).tabs.map((tab) => ({
      url: tab.url,
      pinned: tab.isPinned,
      muted: tab.isMuted,
    })),
  )

test('a pinned, muted tab moved to a new window stays pinned and muted (D-048, D-055)', async () => {
  const { app, ui } = await launch()
  await recordMenus(app)
  await visitIn(ui, fixtures.url('/a'))
  for (const path of ['/b', '/c']) {
    await ui.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      fixtures.url(path),
    )
  }
  await expect(ui.getByTestId('tab')).toHaveCount(3)
  const [a, b, c] = ['/a', '/b', '/c'].map((path) => fixtures.url(path)) as [string, string, string]
  const urlsOf = async (target: Page) => (await strip(target)).map((tab) => tab.url)
  /** Waits for the strip's DOM to show main's order, then runs tab `index`'s menu item. */
  const menu = async (index: number, id: string) => {
    const ids = (await ui.evaluate(() => window.dainamo.tabs.getState())).tabs.map((t) =>
      String(t.id),
    )
    await expect
      .poll(() =>
        ui
          .getByTestId('tab')
          .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-tab-id'))),
      )
      .toEqual(ids)
    await ui.getByTestId('tab').nth(index).click({ button: 'right' })
    await chooseInLastMenu(app, id)
  }
  await menu(2, 'pin')
  await expect.poll(() => urlsOf(ui)).toEqual([c, a, b])
  await menu(0, 'mute')
  await expect.poll(() => strip(ui).then((tabs) => tabs[0]?.muted)).toBe(true)
  await menu(2, 'pin')
  await expect
    .poll(() => strip(ui))
    .toEqual([
      { url: c, pinned: true, muted: true },
      { url: b, pinned: true, muted: false },
      { url: a, pinned: false, muted: false },
    ])

  // Moving the first pinned tab: the window it left keeps its pinned tabs first.
  await menu(0, 'move-to-new-window')
  const moved = await newBrowserUi(app, [ui])
  await expect.poll(() => strip(moved)).toEqual([{ url: c, pinned: true, muted: true }])
  await expect
    .poll(() => strip(ui))
    .toEqual([
      { url: b, pinned: true, muted: false },
      { url: a, pinned: false, muted: false },
    ])
  const audioMuted = await app.evaluate(
    ({ webContents }, url) =>
      webContents
        .getAllWebContents()
        .find((contents) => contents.getURL() === url)
        ?.isAudioMuted(),
    c,
  )
  expect(audioMuted).toBe(true)
  await expect(moved.getByTestId('tab').nth(0)).toHaveAttribute('data-pinned', 'true')
  // A new tab dropped before the pinned one in the new window is pinned too (pin by drag,
  // D-064): pinned tabs still come first.
  await moved.evaluate(async () => {
    await window.dainamo.tabs.create()
    const state = await window.dainamo.tabs.getState()
    await window.dainamo.tabs.move(state.tabs.at(-1)?.id ?? 0, 0)
  })
  await expect
    .poll(async () => (await strip(moved)).map((tab) => [tab.url, tab.pinned]))
    .toEqual([
      ['dainamo://newtab/', true],
      [c, true],
    ])
})

test('the bookmarks bar works in a private window; its manager opens in a regular one', async () => {
  const { app, ui } = await launch()
  await recordMenus(app)
  await visitIn(ui, fixtures.url('/a'))
  // The star puts a new bookmark on the bar; then the bar is shown (in every window).
  await ui.evaluate(async (url) => {
    const state = await window.dainamo.tabs.getState()
    await window.dainamo.bookmarks.bookmarkTab(state.tabs[0]?.id ?? 0, url)
  }, fixtures.url('/a'))
  await clickMenuItem(app, 'toggle-bookmarks-bar')
  await expect(ui.getByTestId('bookmarks-bar-item')).toHaveCount(1)

  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('bookmarks-bar-item')).toHaveCount(1)

  // Clicking it loads the page in the private window, in its in-memory session.
  await privateUi.getByTestId('bookmarks-bar-item').click()
  await expect.poll(() => tabUrls(privateUi)).toEqual([fixtures.url('/a')])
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

  // "Bookmark Manager" from the private window's bar opens in the regular window (D-050).
  await privateUi.getByTestId('bookmarks-bar-item').click({ button: 'right' })
  await chooseInLastMenu(app, 'bookmark-manager')
  await expect.poll(() => tabUrls(ui)).toEqual([fixtures.url('/a'), 'dainamo://bookmarks/'])
  expect(await tabUrls(privateUi)).toEqual([fixtures.url('/a')])
})
