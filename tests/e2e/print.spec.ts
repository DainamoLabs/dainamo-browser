import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { activeTabContentsId, pressKey, PRIMARY } from './support/keyboard'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem } from './support/pages'
import { closePrintDialogs, printCalls, stubPrinting } from './support/print-stub'
import { runInActiveTab, tabsState } from './support/tabs'

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer

const PAGE = (title: string) => `<!doctype html><title>${title}</title>
  <style>body { margin: 0 } main { height: 600px; font: 16px sans-serif }</style>
  <main>${title}</main>
  <script>
    window.seen = []
    addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey) {
        window.seen.push((event.metaKey ? 'Meta' : 'Control') + '+' + event.key.toLowerCase())
      }
    })
  </script>`

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({ '/one': PAGE('One'), '/two': PAGE('Two') })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  await stubPrinting(app)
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

const visit = async (url: string) => {
  const tab = await activeTab()
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    url,
  ] as const)
  await expect.poll(async () => (await activeTab()).url).toBe(url)
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)
}

/** Lets anything queued run before checking that nothing happened. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

test('File → Print prints the active tab, one dialog per window at a time', async () => {
  await visit(fixtures.url('/one'))
  await clickMenuItem(app, 'print')
  await expect.poll(() => printCalls(app)).toEqual([fixtures.url('/one')])

  // While its dialog is open, more presses (this tab or another) open nothing.
  await clickMenuItem(app, 'print')
  await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/two'))
  await expect.poll(async () => (await activeTab()).url).toBe(fixtures.url('/two'))
  await clickMenuItem(app, 'print')
  await settle()
  expect(await printCalls(app)).toEqual([fixtures.url('/one')])

  // Once it closes, the active tab (now the second) prints.
  await closePrintDialogs(app)
  await clickMenuItem(app, 'print')
  await expect.poll(() => printCalls(app)).toEqual([fixtures.url('/one'), fixtures.url('/two')])

  // Closing the tab whose dialog is open frees the window's print slot too.
  const second = await activeTab()
  await ui.evaluate((id) => window.dainamo.tabs.close(id), second.id)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  await clickMenuItem(app, 'print')
  await expect.poll(async () => (await printCalls(app)).length).toBe(3)

  // So does the page going away under its dialog (a navigation), in case Chromium never
  // calls back.
  await visit(fixtures.url('/two'))
  await clickMenuItem(app, 'print')
  await expect.poll(async () => (await printCalls(app)).at(-1)).toBe(fixtures.url('/two'))
  expect(await printCalls(app)).toHaveLength(4)

  const accelerator = await app.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('print')?.accelerator ?? null,
  )
  expect(accelerator).toBe('CmdOrCtrl+P')
})

test('the page context menu prints; the new-tab page and the error panel do not', async () => {
  // Native menus cannot be clicked from Playwright: record them instead of showing them.
  await app.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })
  const menuItemIds = () =>
    app.evaluate(() =>
      ((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)?.items ?? []).map(
        (item) => item.id,
      ),
    )
  const rightClick = async () => {
    const id = await activeTabContentsId(app)
    await app.evaluate(({ webContents }, contentsId) => {
      const contents = webContents.fromId(contentsId)
      if (contents === undefined) throw new Error('no tab')
      contents.sendInputEvent({ type: 'mouseDown', x: 300, y: 300, button: 'right', clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', x: 300, y: 300, button: 'right', clickCount: 1 })
    }, id)
  }

  // The new-tab page: no Print item, and the command does nothing.
  await rightClick()
  await expect.poll(menuItemIds).toContain('reload')
  expect(await menuItemIds()).not.toContain('print')
  await clickMenuItem(app, 'print')

  await visit(fixtures.url('/one'))
  await rightClick()
  await expect.poll(menuItemIds).toContain('print')
  await app.evaluate(() => {
    const item = (globalThis as { __menus?: Electron.Menu[] }).__menus
      ?.at(-1)
      ?.items.find((candidate) => candidate.id === 'print')
    if (item === undefined) throw new Error('no Print item')
    const click = item.click as () => void
    click()
  })
  await expect.poll(() => printCalls(app)).toEqual([fixtures.url('/one')])
  await closePrintDialogs(app)

  // A failed load shows the error panel instead of the page: nothing to print.
  const closed = fixtures.url('/one').replace(/:\d+/, ':9')
  const tab = await activeTab()
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    closed,
  ] as const)
  await expect.poll(async () => (await activeTab()).error).not.toBeNull()
  await clickMenuItem(app, 'print')
  await settle()
  expect(await printCalls(app)).toEqual([fixtures.url('/one')])
})

test('print key: the page has it first on macOS; Windows and Linux keep it', async () => {
  await visit(fixtures.url('/one'))
  const page = await activeTabContentsId(app)
  await pressKey(app, page, 'P', [PRIMARY])
  const mod = PRIMARY === 'meta' ? 'Meta' : 'Control'
  if (process.platform === 'darwin') {
    // Left to the page (an online editor may print its own way); the menu accelerator prints
    // only keys the page did not handle, and synthetic keys never reach it (D-037, D-045).
    await expect.poll(() => runInActiveTab<string[]>(app, 'window.seen')).toEqual([`${mod}+p`])
    await settle()
    expect(await printCalls(app)).toEqual([])
  } else {
    // Reserved like other shortcuts (not run on these platforms so far).
    await expect.poll(() => printCalls(app)).toEqual([fixtures.url('/one')])
    expect(await runInActiveTab<string[]>(app, 'window.seen')).toEqual([])
  }
})

test('internal pages print', async () => {
  await visit('dainamo://settings/')
  await clickMenuItem(app, 'print')
  await expect.poll(() => printCalls(app)).toEqual(['dainamo://settings/'])
})
