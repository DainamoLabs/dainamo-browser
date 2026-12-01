import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer, type FixtureResponse } from './support/fixture-server'
import { activeTabContentsId, PRIMARY, pressKey } from './support/keyboard'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

const html = (body: string): FixtureResponse => ({
  body: `<!doctype html>${body}`,
  type: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
})

/** Records the keys it sees; with ?keep it keeps Cmd/Ctrl+F for itself, like an editor. */
const RECORDER = `<script>
  window.seen = []
  addEventListener('keydown', (event) => {
    seen.push((event.metaKey ? 'Meta+' : '') + (event.ctrlKey ? 'Control+' : '') + event.key)
    if (location.search === '?keep' && (event.metaKey || event.ctrlKey) && event.key === 'f') {
      event.preventDefault()
    }
  }, true)
</script>`

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/fruit': html(
      `<title>Fruit</title><p>apple banana apple cherry apple</p><p>APPLE apricot</p>
       <input id="field">${RECORDER}`,
    ),
    '/more': html('<title>More</title><p>apple and apple only twice</p>'),
    '/veg': html('<title>Veg</title><p>banana carrot</p>'),
    '/slow': { ...html('<title>Slow</title><p>slow</p>'), delayMs: 5_000 },
  })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

const activeTab = async () => {
  const state = await tabsState(ui)
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return tab
}

/** Loads `path` in the active tab and waits for it. */
const visit = async (path: string) => {
  const tab = await activeTab()
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    tab.id,
    fixtures.url(path),
  ] as const)
  await expect.poll(async () => (await activeTab()).url).toBe(fixtures.url(path))
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)
}

const bar = () => ui.getByTestId('find-bar')
const input = () => ui.getByTestId('find-input')
const count = () => ui.getByTestId('find-count')
const focusedTestId = () =>
  ui.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)
/**
 * Counts `focus()` calls on the active tab's webContents: the e2e window may not have the OS
 * focus, so `isFocused()` cannot tell whether main gave the page the keyboard focus.
 */
const watchPageFocus = async () => {
  await app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    const contents = (child as Electron.WebContentsView | undefined)?.webContents
    if (contents === undefined) throw new Error('no attached tab view')
    const state = globalThis as { __pageFocusCalls?: number }
    state.__pageFocusCalls = 0
    const focus = contents.focus.bind(contents)
    contents.focus = () => {
      state.__pageFocusCalls = (state.__pageFocusCalls ?? 0) + 1
      focus()
    }
  })
  return () => app.evaluate(() => (globalThis as { __pageFocusCalls?: number }).__pageFocusCalls)
}

/** Cmd/Ctrl+F as the app menu runs it (keys from sendInputEvent never reach the menu). */
const openFind = () => clickMenuItem(app, 'find')

test('find opens focused, counts matches, steps both ways and closes back to the page', async () => {
  await visit('/fruit')
  await expect(bar()).toHaveCount(0)
  await openFind()
  await expect(bar()).toBeVisible()
  await expect.poll(focusedTestId).toBe('find-input')
  await expect(count()).toHaveText('')

  // Typing searches incrementally (case-insensitive, as in Chrome).
  await input().pressSequentially('appl')
  await expect(count()).toHaveText('1/4')
  expect((await activeTab()).find).toEqual({
    query: 'appl',
    activeMatch: 1,
    matches: 4,
    status: 'done',
  })

  await input().press('Enter')
  await expect(count()).toHaveText('2/4')
  await input().press('Enter')
  await expect(count()).toHaveText('3/4')
  await input().press('Shift+Enter')
  await expect(count()).toHaveText('2/4')
  await ui.getByTestId('find-next').click()
  await expect(count()).toHaveText('3/4')
  await ui.getByTestId('find-previous').click()
  await ui.getByTestId('find-previous').click()
  await expect(count()).toHaveText('1/4')
  // Wraps around.
  await ui.getByTestId('find-previous').click()
  await expect(count()).toHaveText('4/4')
  // Cmd/Ctrl+G and Shift+Cmd/Ctrl+G, through their menu items.
  await clickMenuItem(app, 'find-next')
  await expect(count()).toHaveText('1/4')
  await clickMenuItem(app, 'find-previous')
  await expect(count()).toHaveText('4/4')

  // Changing the query re-searches; a query with no match says so.
  await input().press('End')
  await input().pressSequentially('zz')
  await expect(count()).toHaveText('No results')
  await expect(count()).toHaveAttribute('data-state', 'none')
  await expect(input()).toHaveAttribute('aria-invalid', 'true')
  await expect(ui.getByTestId('find-next')).toBeDisabled()
  await input().press('Backspace')
  await input().press('Backspace')
  await input().press('e')
  await expect(count()).toHaveText(/^\d\/4$/)

  // Cmd/Ctrl+F again re-selects the query; emptying it clears the results.
  await openFind()
  await expect.poll(() => input().evaluate((el: HTMLInputElement) => el.selectionEnd)).toBe(5)
  expect(await input().evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(0)
  await input().press('Backspace')
  await expect(count()).toHaveText('')
  await expect.poll(async () => (await activeTab()).find?.status).toBe('idle')

  // Esc closes: the active match stays selected and the page has the focus again.
  await input().pressSequentially('cherry')
  await expect(count()).toHaveText('1/1')
  const pageFocusCalls = await watchPageFocus()
  await input().press('Escape')
  await expect(bar()).toHaveCount(0)
  expect((await activeTab()).find).toBeNull()
  expect(await runInActiveTab<string>(app, 'String(getSelection())')).toBe('cherry')
  await expect.poll(pageFocusCalls).toBe(1)

  // Reopening shows the query again; the close button closes too.
  await openFind()
  await expect(input()).toHaveValue('cherry')
  await expect(count()).toHaveText('1/1')
  await ui.getByTestId('find-close').click()
  await expect(bar()).toHaveCount(0)
})

test('each tab keeps its own find bar', async () => {
  await visit('/fruit')
  await openFind()
  await input().pressSequentially('apple')
  await expect(count()).toHaveText('1/4')
  await input().press('Enter')
  await expect(count()).toHaveText('2/4')
  const first = (await activeTab()).id

  await ui.evaluate(() => window.dainamo.tabs.create())
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await visit('/veg')
  await expect(bar()).toHaveCount(0)
  await openFind()
  await input().pressSequentially('banana')
  await expect(count()).toHaveText('1/1')
  const second = (await activeTab()).id

  await ui.evaluate((id) => window.dainamo.tabs.activate(id), first)
  await expect(input()).toHaveValue('apple')
  await expect(count()).toHaveText('2/4')
  await ui.evaluate((id) => window.dainamo.tabs.activate(id), second)
  await expect(input()).toHaveValue('banana')
  await expect(count()).toHaveText('1/1')

  // Closing a tab with an open find bar breaks nothing.
  await ui.evaluate((id) => window.dainamo.tabs.close(id), second)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  await expect(input()).toHaveValue('apple')
  await input().press('Enter')
  await expect(count()).toHaveText('3/4')
})

test('a new document keeps the bar and its query but clears the results', async () => {
  await visit('/fruit')
  await openFind()
  await input().pressSequentially('apple')
  await expect(count()).toHaveText('1/4')

  // Same-document navigation (pushState) keeps the results.
  await runInActiveTab(app, `history.pushState({}, '', '#moved')`)
  await expect.poll(async () => (await activeTab()).url).toBe(fixtures.url('/fruit#moved'))
  await input().press('Enter')
  await expect(count()).toHaveText('2/4')

  // A navigation that never commits (stopped here; a 204 or a download alike) keeps them.
  await runInActiveTab(app, `location.href = '/slow'`)
  await expect.poll(async () => (await activeTab()).isLoading).toBe(true)
  await ui.evaluate((id) => window.dainamo.tabs.stop(id), (await activeTab()).id)
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)
  await expect(count()).toHaveText('2/4')
  await input().press('Enter')
  await expect(count()).toHaveText('3/4')

  // Another document: the bar stays with its query, its count clears.
  await visit('/more')
  await expect(bar()).toBeVisible()
  await expect(input()).toHaveValue('apple')
  await expect(count()).toHaveText('')
  expect((await activeTab()).find).toMatchObject({ query: 'apple', status: 'idle', matches: 0 })
  // Searching again counts the new page, from its first match.
  await input().press('Enter')
  await expect(count()).toHaveText('1/2')
})

test('find keys: the page has them first on macOS; Windows and Linux keep them', async () => {
  await visit('/fruit?keep')
  await runInActiveTab(app, `document.getElementById('field').focus()`)
  const page = await activeTabContentsId(app)
  await pressKey(app, page, 'F', [PRIMARY])
  await pressKey(app, page, 'G', [PRIMARY])
  const mod = PRIMARY === 'meta' ? 'Meta' : 'Control'
  if (process.platform === 'darwin') {
    // The dispatcher leaves the keys to the page (it may keep them, e.g. an online editor);
    // the menu accelerator runs Find only for keys the page did not handle. Keys from
    // sendInputEvent never reach menu accelerators (D-030), so here they open nothing.
    await expect
      .poll(() => runInActiveTab<string[]>(app, 'window.seen'))
      .toEqual([`${mod}+f`, `${mod}+g`])
    await new Promise((resolve) => setTimeout(resolve, 300))
    await expect(bar()).toHaveCount(0)
  } else {
    // Reserved like other shortcuts (D-037; not run on these platforms so far).
    await expect(bar()).toBeVisible()
    expect(await runInActiveTab<string[]>(app, 'window.seen')).toEqual([])
  }

  const accelerators = await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    return ['find', 'find-next', 'find-previous'].map(
      (id) => menu?.getMenuItemById(id)?.accelerator ?? null,
    )
  })
  expect(accelerators).toEqual(['CmdOrCtrl+F', 'CmdOrCtrl+G', 'CmdOrCtrl+Shift+G'])
})

test('find works on internal pages, and not over an error panel', async () => {
  const tab = await activeTab()
  await ui.evaluate((id) => window.dainamo.tabs.navigate(id, 'dainamo://settings/about'), tab.id)
  await expect.poll(async () => (await activeTab()).url).toBe('dainamo://settings/about')
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)
  await openFind()
  await input().pressSequentially('Electron')
  await expect(count()).toHaveText(/^1\/\d+$/)
  await input().press('Escape')
  await expect(bar()).toHaveCount(0)

  // A refused connection shows the error panel: nothing to search.
  const closed = await FixtureServer.start({})
  const url = closed.url('/gone')
  await closed.stop()
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    url,
  ] as const)
  await expect(ui.getByTestId('error-panel')).toBeVisible()
  await openFind()
  await new Promise((resolve) => setTimeout(resolve, 300))
  await expect(bar()).toHaveCount(0)
  expect((await activeTab()).find).toBeNull()
})
