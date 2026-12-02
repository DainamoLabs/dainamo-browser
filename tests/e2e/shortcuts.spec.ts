import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer, type FixtureRoute } from './support/fixture-server'
import { activeTabContentsId, browserUiContentsId, PRIMARY, pressKey } from './support/keyboard'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { runInActiveTab, tabsState } from './support/tabs'

const mac = process.platform === 'darwin'

/**
 * A page with a focused text field that tries to swallow every modified key: it records
 * the keys it sees and calls preventDefault on any with Cmd/Ctrl.
 */
const FORM: FixtureRoute = {
  body: `<!doctype html><title>Form</title><input id="field" autofocus>
<script>
  window.seen = []
  addEventListener('keydown', (event) => {
    seen.push(event.key)
    if (event.metaKey || event.ctrlKey) event.preventDefault()
  }, true)
</script>`,
  type: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}

const page = (title: string): FixtureRoute => ({
  body: `<!doctype html><title>${title}</title><p>${title}</p>`,
  type: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
})

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/form': FORM,
    '/a': page('Page A'),
    '/b': page('Page B'),
  })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

const activeTab = async () => {
  const state = await tabsState(ui)
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return { tab, index: state.tabs.indexOf(tab), count: state.tabs.length }
}

/** Loads `path` in the active tab through the address bar and waits for it. */
const visit = async (path: string) => {
  const { tab } = await activeTab()
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    tab.id,
    fixtures.url(path),
  ] as const)
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url(path))
  await expect.poll(async () => (await activeTab()).tab.isLoading).toBe(false)
}

/** Focuses the form page's text field and returns its webContents id. */
const focusField = async () => {
  await runInActiveTab(app, `document.getElementById('field').focus()`)
  expect(await runInActiveTab(app, 'document.activeElement?.id')).toBe('field')
  return activeTabContentsId(app)
}

const seenByPage = () => runInActiveTab<string[]>(app, 'window.seen')
const addressBarFocused = () =>
  ui.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'address-bar')
const requestsFor = (path: string) => fixtures.requests.filter((r) => r.path === path).length
const zoomOfActiveTab = () =>
  app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    return (child as Electron.WebContentsView | undefined)?.webContents.getZoomFactor()
  })

test('tab shortcuts work while a page input has focus, once per press', async () => {
  await visit('/form')
  let field = await focusField()

  // New tab: exactly one per press. (Keys from sendInputEvent never reach menu
  // accelerators, so this cannot catch a menu double-fire; see D-030.)
  await pressKey(app, field, 'T', [PRIMARY])
  await expect.poll(async () => (await activeTab()).count).toBe(2)
  await settle()
  expect((await activeTab()).count).toBe(2)
  expect((await activeTab()).tab.url).toBe('dainamo://newtab/')
  await expect.poll(addressBarFocused).toBe(true)

  // From the browser UI too (the address bar has focus): exactly one more.
  const uiId = await browserUiContentsId(app)
  await pressKey(app, uiId, 'T', [PRIMARY])
  await expect.poll(async () => (await activeTab()).count).toBe(3)
  await settle()
  expect((await activeTab()).count).toBe(3)

  // Tab N, last tab, next and previous (wrapping), from page content.
  await pressKey(app, await activeTabContentsId(app), '1', [PRIMARY])
  await expect.poll(async () => (await activeTab()).index).toBe(0)
  field = await focusField()
  await pressKey(app, field, '9', [PRIMARY])
  await expect.poll(async () => (await activeTab()).index).toBe(2)
  await pressKey(app, await activeTabContentsId(app), 'Tab', ['control'])
  await expect.poll(async () => (await activeTab()).index).toBe(0)
  field = await focusField()
  await pressKey(app, field, 'Tab', ['control', 'shift'])
  await expect.poll(async () => (await activeTab()).index).toBe(2)
  await pressKey(app, await activeTabContentsId(app), '2', [PRIMARY])
  await expect.poll(async () => (await activeTab()).index).toBe(1)
  if (mac) {
    await pressKey(app, await activeTabContentsId(app), 'Left', ['meta', 'alt'])
    await expect.poll(async () => (await activeTab()).index).toBe(0)
  } else {
    await pressKey(app, await activeTabContentsId(app), 'PageUp', ['control'])
    await expect.poll(async () => (await activeTab()).index).toBe(0)
  }

  // The page saw none of the browser's keys, though it tried to swallow them all.
  field = await focusField()
  expect(await seenByPage()).toEqual([])

  // Close the form tab from inside its field, then reopen it.
  await pressKey(app, field, 'W', [PRIMARY])
  await expect.poll(async () => (await activeTab()).count).toBe(2)
  await settle()
  expect((await activeTab()).count).toBe(2)
  await pressKey(app, await activeTabContentsId(app), 'T', [PRIMARY, 'shift'])
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url('/form'))
  expect((await activeTab()).count).toBe(3)
})

test('navigation, address bar and zoom shortcuts work from page content', async () => {
  await visit('/a')
  await visit('/form')
  let field = await focusField()

  // Focus the address bar.
  await pressKey(app, field, 'L', [PRIMARY])
  await expect.poll(addressBarFocused).toBe(true)
  field = await focusField()
  await pressKey(app, field, 'F6')
  await expect.poll(addressBarFocused).toBe(true)

  // Reload and hard reload.
  field = await focusField()
  const before = requestsFor('/form')
  await pressKey(app, field, 'R', [PRIMARY])
  await expect.poll(() => requestsFor('/form')).toBe(before + 1)
  await expect.poll(async () => (await activeTab()).tab.isLoading).toBe(false)
  field = await focusField()
  await pressKey(app, field, 'R', [PRIMARY, 'shift'])
  await expect.poll(() => requestsFor('/form')).toBe(before + 2)
  await expect.poll(async () => (await activeTab()).tab.isLoading).toBe(false)

  // Back and forward.
  field = await focusField()
  if (mac) await pressKey(app, field, '[', ['meta'])
  else await pressKey(app, field, 'Left', ['alt'])
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url('/a'))
  const pageA = await activeTabContentsId(app)
  if (mac) await pressKey(app, pageA, ']', ['meta'])
  else await pressKey(app, pageA, 'Right', ['alt'])
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url('/form'))
  await expect.poll(async () => (await activeTab()).tab.isLoading).toBe(false)

  // Zoom in, out and back, with the address bar's indicator.
  field = await focusField()
  await pressKey(app, field, '=', [PRIMARY])
  await expect.poll(zoomOfActiveTab).toBeCloseTo(1.1)
  await expect(ui.getByTestId('zoom-indicator')).toHaveText('110%')
  await pressKey(app, field, '=', [PRIMARY, 'shift'])
  await expect.poll(zoomOfActiveTab).toBeCloseTo(1.25)
  await pressKey(app, field, '-', [PRIMARY])
  await pressKey(app, field, '-', [PRIMARY])
  await pressKey(app, field, '-', [PRIMARY])
  await expect.poll(zoomOfActiveTab).toBeCloseTo(0.9)
  await expect(ui.getByTestId('zoom-indicator')).toHaveText('90%')
  await pressKey(app, field, '0', [PRIMARY])
  await expect.poll(zoomOfActiveTab).toBeCloseTo(1)
  await expect(ui.getByTestId('zoom-indicator')).toHaveCount(0)
  // The indicator resets a zoomed page.
  await pressKey(app, field, '=', [PRIMARY])
  await ui.getByTestId('zoom-indicator').click()
  await expect.poll(zoomOfActiveTab).toBeCloseTo(1)

  // None of those keys reached the page.
  await focusField()
  expect(await seenByPage()).toEqual([])
})

test('keys that are not browser shortcuts reach the page', async () => {
  await visit('/form')
  const field = await focusField()
  await pressKey(app, field, 'x')
  // Find goes to the page first on macOS only; Ctrl+F is a reserved shortcut on Windows and
  // Linux (D-037), so it is not one of these keys there.
  if (mac) await pressKey(app, field, 'F', [PRIMARY])
  await pressKey(app, field, 'S', [PRIMARY])
  await pressKey(app, field, 'Escape')
  await expect.poll(seenByPage).toEqual(mac ? ['x', 'f', 's', 'Escape'] : ['x', 's', 'Escape'])
  expect(await runInActiveTab(app, `document.getElementById('field').value`)).toBe('x')
  expect((await activeTab()).count).toBe(1)
})

test('shortcuts work in tabs opened by a page', async () => {
  await visit('/form')
  await runInActiveTab(app, `window.open(${JSON.stringify(fixtures.url('/a'))}); undefined`)
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url('/a'))
  expect((await activeTab()).count).toBe(2)
  await pressKey(app, await activeTabContentsId(app), 'W', [PRIMARY])
  await expect.poll(async () => (await activeTab()).count).toBe(1)
  expect((await activeTab()).tab.url).toBe(fixtures.url('/form'))
})

test('the menu shows the shortcuts', async () => {
  const items = await app.evaluate(({ Menu }) =>
    Object.fromEntries(
      [
        'new-tab',
        'close-tab',
        'reopen-closed-tab',
        'focus-address-bar',
        'toggle-ai-sidebar',
        'zoom-in',
        'next-tab',
      ].map((id) => [id, Menu.getApplicationMenu()?.getMenuItemById(id)?.accelerator ?? null]),
    ),
  )
  expect(items).toEqual({
    'new-tab': 'CmdOrCtrl+T',
    'close-tab': 'CmdOrCtrl+W',
    'reopen-closed-tab': 'CmdOrCtrl+Shift+T',
    'focus-address-bar': 'CmdOrCtrl+L',
    'toggle-ai-sidebar': 'CmdOrCtrl+Shift+.',
    'zoom-in': 'CmdOrCtrl+=',
    'next-tab': 'Ctrl+Tab',
  })
})
