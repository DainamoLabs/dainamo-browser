import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { TabsSnapshot } from '../../src/shared/ipc/contract'
import { FixtureServer } from './support/fixture-server'
import { clickMenuItem } from './support/pages'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabsState } from './support/tabs'
import { browserUis, newBrowserUi, storeSetting } from './support/windows'

/**
 * Tab groups, dragging tabs within and between windows, pin by drag (D7: D-064, D-065).
 * Native menus are recorded instead of shown (they cannot be clicked from Playwright).
 * Drags along a strip use the real (synthesized) mouse; a drag between windows also needs
 * the pointer's screen position, which main reads from `screen.getCursorScreenPoint()`:
 * the tests stub it, since Playwright's mouse never leaves the page it drives.
 */

let profile: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

const SHOTS = process.env.DAINAMO_SHOTS

const captureMenus = (target: ElectronApplication) =>
  target.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })

const menuCount = () =>
  app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0)

/** Runs item `id` (searched in submenus too) of the menu `open` shows. */
const chooseFrom = async (open: () => Promise<void>, id: string) => {
  const before = await menuCount()
  await open()
  await expect.poll(menuCount).toBe(before + 1)
  await app.evaluate((_electron, itemId) => {
    const find = (items: readonly Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.id === itemId) return item
        // `submenu` is null (not undefined) on plain items at run time.
        const children = item.submenu?.items
        const inner = children === undefined ? undefined : find(children)
        if (inner !== undefined) return inner
      }
      return undefined
    }
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    const item = find(menu?.items ?? [])
    if (item === undefined) throw new Error(`no menu item ${itemId}`)
    const click = item.click as () => void
    click()
  }, id)
}

/**
 * Waits until the strip shows what main has: the tabs not hidden in collapsed groups, in
 * order, with their pinned flags, and a chip per group (the snapshot can arrive a frame
 * before the strip is drawn from it).
 */
const drawn = async (page: Page) => {
  const want = async () => {
    const state = await tabsState(page)
    const collapsed = new Set(state.groups.filter((g) => g.collapsed).map((g) => g.id))
    return {
      tabs: state.tabs
        .filter((tab) => tab.groupId === null || !collapsed.has(tab.groupId))
        .map((tab) => `${String(tab.id)}${tab.isPinned ? '^' : ''}`),
      chips: state.groups.length,
    }
  }
  const shown = () =>
    page.evaluate(() => ({
      tabs: [...document.querySelectorAll<HTMLElement>('[data-testid="tab"]')].map(
        (tab) => `${tab.dataset.tabId ?? ''}${tab.dataset.pinned === 'true' ? '^' : ''}`,
      ),
      chips: document.querySelectorAll('[data-testid="tab-group-chip"]').length,
    }))
  await expect
    .poll(async () => JSON.stringify(await shown()) === JSON.stringify(await want()))
    .toBe(true)
}

const tabMenu = async (page: Page, index: number, id: string) => {
  await drawn(page)
  await chooseFrom(() => page.getByTestId('tab').nth(index).click({ button: 'right' }), id)
}
const chipMenu = async (page: Page, id: string, index = 0) => {
  await drawn(page)
  await chooseFrom(
    () => page.getByTestId('tab-group-chip').nth(index).click({ button: 'right' }),
    id,
  )
}

const start = async () => {
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).not.toHaveCount(0)
  await captureMenus(app)
}

/** The strip as main has it: each tab's path, pinned flag and group name. */
const strip = async (page: Page = ui) => {
  const state: TabsSnapshot = await tabsState(page)
  const names = new Map(state.groups.map((group) => [group.id, group.name]))
  return state.tabs.map((tab) => {
    const path = tab.url.startsWith('http') ? new URL(tab.url).pathname : tab.url
    const group = tab.groupId === null ? '' : `@${names.get(tab.groupId) ?? '?'}`
    return `${tab.isPinned ? '^' : ''}${path}${group}`
  })
}

/** Navigates the first tab to /a and opens /b, /c, /d in the background. */
const openTabs = async (paths: readonly string[] = ['/a', '/b', '/c', '/d']) => {
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    first.id,
    fixtures.url(paths[0] ?? '/a'),
  ] as const)
  for (const path of paths.slice(1)) {
    await ui.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      fixtures.url(path),
    )
  }
  await expect.poll(() => strip()).toEqual([...paths])
}

/**
 * Presses the mouse on `from`, drags it in steps through `points`, then releases it. A drag
 * that moves a window's last tabs elsewhere closes that window, which can happen before the
 * release reaches it: the rest of the gesture is then moot, and the callers check the result.
 */
const dragMouse = async (
  page: Page,
  from: { x: number; y: number },
  points: readonly { x: number; y: number }[],
) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  try {
    for (const point of points) await page.mouse.move(point.x, point.y, { steps: 6 })
    await page.mouse.up()
  } catch (error) {
    if (!page.isClosed()) throw error
  }
}

const centreOf = async (page: Page, testId: string, index: number) => {
  await drawn(page)
  const box = await page.getByTestId(testId).nth(index).boundingBox()
  if (box === null) throw new Error(`no ${testId} ${String(index)}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Makes main read the pointer at `point` (screen DIP) until the stub is replaced. */
const stubCursor = (point: { x: number; y: number }) =>
  app.evaluate(({ screen }, at) => {
    screen.getCursorScreenPoint = () => at
  }, point)

/** The webContents id showing `url`, if a tab has a page for it. */
const contentsIdOf = (url: string) =>
  app.evaluate(
    ({ webContents }, target) =>
      webContents.getAllWebContents().find((contents) => contents.getURL() === target)?.id,
    url,
  )

/** Where a point of `page` (client CSS px) is on screen. */
const onScreen = async (page: Page, point: { x: number; y: number }) => {
  const handle = await app.browserWindow(page)
  const content = await handle.evaluate((win) => (win as Electron.BrowserWindow).getContentBounds())
  return { x: content.x + Math.round(point.x), y: content.y + Math.round(point.y) }
}

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start(
    Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e'].map((name) => [
        `/${name}`,
        `<!doctype html><title>Page ${name.toUpperCase()}</title><p>${name}</p>`,
      ]),
    ),
  )
  // Restore the session on start (groups are tested across a restart).
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  storeSetting(profile, 'startup.behavior', 'restore')
  await start()
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
})

test('groups: create, add, rename, colour, collapse, ungroup, close; restored after a restart', async () => {
  await openTabs()
  // A new group from the tab menu; another tab joins it from the "Add Tab to Group" submenu.
  await tabMenu(ui, 1, 'new-group')
  const [group] = (await tabsState(ui)).groups
  if (group === undefined) throw new Error('no group')
  await tabMenu(ui, 3, `add-to-group:${String(group.id)}`)
  // Members stay together: /d moved next to /b.
  await expect.poll(() => strip()).toEqual(['/a', '/b@', '/d@', '/c'])
  const chip = ui.getByTestId('tab-group-chip')
  await expect(chip).toHaveCount(1)
  await expect(ui.getByTestId('tab-group-line')).toHaveCount(2)

  // Rename in the chip's inline editor; recolour from its menu.
  await chipMenu(ui, 'rename')
  const input = ui.getByTestId('tab-group-name-input')
  await expect(input).toBeFocused()
  await input.fill('Trip')
  await input.press('Enter')
  await expect.poll(() => strip()).toEqual(['/a', '/b@Trip', '/d@Trip', '/c'])
  await expect(ui.getByTestId('tab-group-name')).toHaveText('Trip')
  await chipMenu(ui, 'color:red')
  await expect(chip).toHaveAttribute('data-color', 'red')
  // Esc leaves the name as it was.
  await chipMenu(ui, 'rename')
  await input.fill('Nope')
  await input.press('Escape')
  await expect(ui.getByTestId('tab-group-name')).toHaveText('Trip')

  // A pinned tab cannot be grouped: pinning takes it out of its group.
  await tabMenu(ui, 2, 'pin')
  await expect.poll(() => strip()).toEqual(['^/d', '/a', '/b@Trip', '/c'])
  await tabMenu(ui, 0, 'unpin')
  await tabMenu(ui, 0, `add-to-group:${String(group.id)}`)
  await expect.poll(() => strip()).toEqual(['/a', '/b@Trip', '/d@Trip', '/c'])

  // Clicking the chip collapses the group; the active tab is never hidden.
  await drawn(ui)
  await ui.getByTestId('tab').nth(1).click()
  const grouped = (await tabsState(ui)).tabs[1]?.id
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(grouped)
  await chip.click()
  await expect(chip).toHaveAttribute('data-collapsed', 'true')
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await expect(ui.getByTestId('tab-group-count')).toHaveText('2')
  const state = await tabsState(ui)
  const active = state.tabs.find((tab) => tab.id === state.activeTabId)
  expect(active?.groupId).toBeNull()
  if (SHOTS !== undefined) await ui.screenshot({ path: `${SHOTS}/group-collapsed.png` })
  // Keyboard: the chip is focusable and Enter toggles it.
  await chip.focus()
  await chip.press('Enter')
  await expect(chip).toHaveAttribute('data-collapsed', 'false')
  await expect(ui.getByTestId('tab')).toHaveCount(4)
  if (SHOTS !== undefined) await ui.screenshot({ path: `${SHOTS}/group-expanded.png` })

  // Closing a grouped tab and reopening it puts it back in its group.
  await tabMenu(ui, 2, 'close')
  await expect.poll(() => strip()).toEqual(['/a', '/b@Trip', '/c'])
  await tabMenu(ui, 0, 'reopen-closed')
  await expect.poll(() => strip()).toEqual(['/a', '/b@Trip', '/d@Trip', '/c'])

  // Collapsed, renamed, recoloured: all restored after a restart.
  await drawn(ui)
  await ui.getByTestId('tab').nth(0).click()
  await chip.click()
  await expect(chip).toHaveAttribute('data-collapsed', 'true')
  await launched.close()
  await start()
  await expect.poll(() => strip()).toEqual(['/a', '/b@Trip', '/d@Trip', '/c'])
  const restored = (await tabsState(ui)).groups
  expect(restored.map(({ name, color, collapsed }) => ({ name, color, collapsed }))).toEqual([
    { name: 'Trip', color: 'red', collapsed: true },
  ])
  await expect(ui.getByTestId('tab-group-chip')).toHaveAttribute('data-collapsed', 'true')

  // Ungroup keeps the tabs; close group closes them.
  await chipMenu(ui, 'ungroup')
  await expect.poll(() => strip()).toEqual(['/a', '/b', '/d', '/c'])
  await expect(ui.getByTestId('tab-group-chip')).toHaveCount(0)
  await tabMenu(ui, 2, 'new-group')
  await tabMenu(ui, 3, `add-to-group:${String((await tabsState(ui)).groups[0]?.id ?? 0)}`)
  await expect.poll(() => strip()).toEqual(['/a', '/b', '/d@', '/c@'])
  await chipMenu(ui, 'close-group')
  await expect.poll(() => strip()).toEqual(['/a', '/b'])
  expect((await tabsState(ui)).groups).toEqual([])
  // Reopened, the closed group's tabs come back together, in one group.
  await tabMenu(ui, 0, 'reopen-closed')
  await tabMenu(ui, 0, 'reopen-closed')
  await expect.poll(() => strip()).toEqual(['/a', '/b', '/d@', '/c@'])
  expect((await tabsState(ui)).groups).toHaveLength(1)
})

test('a group moves to a new window with its name, colour and tabs', async () => {
  await openTabs()
  await tabMenu(ui, 1, 'new-group')
  await tabMenu(ui, 2, `add-to-group:${String((await tabsState(ui)).groups[0]?.id ?? 0)}`)
  await chipMenu(ui, 'rename')
  await ui.getByTestId('tab-group-name-input').fill('Move me')
  await ui.getByTestId('tab-group-name-input').press('Enter')
  await chipMenu(ui, 'color:green')
  const pageIds = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((contents) => /\/(b|c)$/.test(contents.getURL()))
      .map((contents) => contents.id)
      .sort(),
  )
  await chipMenu(ui, 'move-group-to-new-window')
  const moved = await newBrowserUi(app, [ui])
  await expect.poll(() => strip(moved)).toEqual(['/b@Move me', '/c@Move me'])
  expect((await tabsState(moved)).groups.map(({ color }) => color)).toEqual(['green'])
  await expect.poll(() => strip()).toEqual(['/a', '/d'])
  // Moved without reloading: the same webContents (D-048).
  const after = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .filter((contents) => /\/(b|c)$/.test(contents.getURL()))
      .map((contents) => contents.id)
      .sort(),
  )
  expect(after).toEqual(pageIds)
})

test('drag along the strip: pin by drag, and a group chip drags its whole group', async () => {
  await openTabs()
  await tabMenu(ui, 0, 'pin')
  await expect.poll(() => strip()).toEqual(['^/a', '/b', '/c', '/d'])

  // /d dragged to the far left, before the pinned tab: it is pinned.
  const d = await centreOf(ui, 'tab', 3)
  const a = await centreOf(ui, 'tab', 0)
  await dragMouse(ui, d, [
    { x: d.x - 20, y: d.y },
    { x: a.x - 18, y: a.y },
  ])
  await expect.poll(() => strip()).toEqual(['^/d', '^/a', '/b', '/c'])
  // And dragged back after an unpinned tab, it is unpinned.
  const first = await centreOf(ui, 'tab', 0)
  const last = await centreOf(ui, 'tab', 3)
  await dragMouse(ui, first, [
    { x: first.x + 20, y: first.y },
    { x: last.x + 60, y: last.y },
  ])
  await expect.poll(() => strip()).toEqual(['^/a', '/b', '/c', '/d'])

  // A group's chip drags the whole group past /d.
  await tabMenu(ui, 1, 'new-group')
  await tabMenu(ui, 2, `add-to-group:${String((await tabsState(ui)).groups[0]?.id ?? 0)}`)
  await expect.poll(() => strip()).toEqual(['^/a', '/b@', '/c@', '/d'])
  const chip = await centreOf(ui, 'tab-group-chip', 0)
  const dTab = await centreOf(ui, 'tab', 3)
  await ui.mouse.move(chip.x, chip.y)
  await ui.mouse.down()
  await ui.mouse.move(chip.x + 30, chip.y, { steps: 4 })
  await ui.mouse.move(dTab.x + 80, dTab.y, { steps: 8 })
  await expect(ui.getByTestId('tab-drop-marker')).toBeVisible()
  if (SHOTS !== undefined) await ui.screenshot({ path: `${SHOTS}/drag-marker.png` })
  await ui.mouse.up()
  await expect.poll(() => strip()).toEqual(['^/a', '/d', '/b@', '/c@'])
  // Not a click: the group did not collapse.
  expect((await tabsState(ui)).groups[0]?.collapsed).toBe(false)

  // Esc cancels a drag.
  const b = await centreOf(ui, 'tab', 2)
  await ui.mouse.move(b.x, b.y)
  await ui.mouse.down()
  await ui.mouse.move(b.x - 200, b.y, { steps: 6 })
  await ui.keyboard.press('Escape')
  await ui.mouse.up()
  await expect.poll(() => strip()).toEqual(['^/a', '/d', '/b@', '/c@'])
})

test('drag a tab out to a new window, onto another window, and a whole group across', async () => {
  await openTabs(['/a', '/b', '/c'])
  // Out of the strip, released away from any strip: a new window at the pointer.
  const c = await centreOf(ui, 'tab', 2)
  await stubCursor(await onScreen(ui, { x: c.x + 40, y: 420 }))
  await dragMouse(ui, c, [
    { x: c.x + 10, y: c.y },
    { x: c.x + 40, y: 420 },
  ])
  const second = await newBrowserUi(app, [ui])
  await expect.poll(() => strip(second)).toEqual(['/c'])
  await expect.poll(() => strip()).toEqual(['/a', '/b'])

  // Onto the other window's strip, before its tab: it lands there, without reloading.
  const bId = await app.evaluate(
    ({ webContents }) =>
      webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/b'))?.id,
  )
  const target = await centreOf(second, 'tab', 0)
  await stubCursor(await onScreen(second, { x: target.x - 30, y: target.y }))
  const b = await centreOf(ui, 'tab', 1)
  await dragMouse(ui, b, [
    { x: b.x + 10, y: b.y },
    { x: b.x, y: 300 },
  ])
  await expect.poll(() => strip(second)).toEqual(['/b', '/c'])
  await expect.poll(() => strip()).toEqual(['/a'])
  expect(
    await app.evaluate(
      ({ webContents }) =>
        webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/b'))?.id,
    ),
  ).toBe(bId)

  // A group dragged by its chip onto the first window's strip, after its tab. The pointer
  // finds the topmost window under it, so the second window is first moved below the first
  // one's tab strip (on a small display, such as a CI runner's, it opens over it).
  const firstContent = await (
    await app.browserWindow(ui)
  ).evaluate((win) => (win as Electron.BrowserWindow).getContentBounds())
  const secondWindow = await app.browserWindow(second)
  const below = firstContent.y + 160
  await secondWindow.evaluate((win, y) => {
    const bounds = (win as Electron.BrowserWindow).getBounds()
    ;(win as Electron.BrowserWindow).setPosition(bounds.x, y)
  }, below)
  await expect
    .poll(() => secondWindow.evaluate((win) => (win as Electron.BrowserWindow).getBounds().y))
    .toBe(below)
  await tabMenu(second, 0, 'new-group')
  await tabMenu(second, 1, `add-to-group:${String((await tabsState(second)).groups[0]?.id ?? 0)}`)
  const chip = await centreOf(second, 'tab-group-chip', 0)
  const a = await centreOf(ui, 'tab', 0)
  await stubCursor(await onScreen(ui, { x: a.x + 140, y: a.y }))
  const windowsBefore = browserUis(app).length
  await dragMouse(second, chip, [
    { x: chip.x + 10, y: chip.y },
    { x: chip.x, y: 300 },
  ])
  await expect.poll(() => strip()).toEqual(['/a', '/b@', '/c@'])
  // That was all of the second window's tabs: it closed.
  await expect.poll(() => browserUis(app).length).toBe(windowsBefore - 1)
})

test('dragged out and dropped back on its own strip, a tab moves within it; drops elsewhere pin by place', async () => {
  await openTabs(['/a', '/b', '/c'])
  await tabMenu(ui, 0, 'pin')
  await expect.poll(() => strip()).toEqual(['^/a', '/b', '/c'])
  const before = await tabsState(ui)
  const cPage = await contentsIdOf(fixtures.url('/c'))

  // Out of the strip, then back over it before the pinned tab: pinned there, the same tab.
  const c = await centreOf(ui, 'tab', 2)
  const a = await centreOf(ui, 'tab', 0)
  await stubCursor(await onScreen(ui, { x: a.x - 18, y: a.y }))
  await dragMouse(ui, c, [
    { x: c.x + 10, y: c.y },
    { x: c.x, y: 300 },
  ])
  await expect.poll(() => strip()).toEqual(['^/c', '^/a', '/b'])
  expect(browserUis(app)).toHaveLength(1)
  expect(await contentsIdOf(fixtures.url('/c'))).toBe(cPage)
  expect((await tabsState(ui)).tabs.map((tab) => tab.id).sort()).toEqual(
    before.tabs.map((tab) => tab.id).sort(),
  )

  // A grouped tab dropped back at its place stays in its group (the same group).
  await tabMenu(ui, 2, 'new-group')
  const [group] = (await tabsState(ui)).groups
  if (group === undefined) throw new Error('no group')
  const b = await centreOf(ui, 'tab', 2)
  await stubCursor(await onScreen(ui, b))
  await dragMouse(ui, b, [
    { x: b.x + 10, y: b.y },
    { x: b.x, y: 300 },
  ])
  // The drop is handled before this later request from the same UI.
  await expect.poll(() => strip()).toEqual(['^/c', '^/a', '/b@'])
  expect((await tabsState(ui)).groups.map(({ id }) => id)).toEqual([group.id])

  // Onto another window's strip before its pinned tab: pinned there, where the marker was.
  await clickMenuItem(app, 'new-window')
  const second = await newBrowserUi(app, [ui])
  await expect(second.getByTestId('tab')).toHaveCount(1)
  await tabMenu(second, 0, 'pin')
  const [newTab] = await strip(second)
  expect(newTab?.startsWith('^')).toBe(true)
  const target = await centreOf(second, 'tab', 0)
  await stubCursor(await onScreen(second, { x: target.x - 12, y: target.y }))
  const dragged = await centreOf(ui, 'tab', 2)
  await dragMouse(ui, dragged, [
    { x: dragged.x + 10, y: dragged.y },
    { x: dragged.x, y: 300 },
  ])
  await expect.poll(() => strip(second)).toEqual(['^/b', newTab])
  await expect.poll(() => strip()).toEqual(['^/c', '^/a'])
})

test('closing or dragging a group that holds every tab of its window loads none of its tabs', async () => {
  await openTabs(['/a', '/b', '/c'])
  await tabMenu(ui, 0, 'new-group')
  const id = String((await tabsState(ui)).groups[0]?.id ?? 0)
  await tabMenu(ui, 1, `add-to-group:${id}`)
  await tabMenu(ui, 2, `add-to-group:${id}`)
  await expect.poll(() => strip()).toEqual(['/a@', '/b@', '/c@'])
  // Restored after a restart, only the active tab (/a) has a page.
  await launched.close()
  await start()
  await expect.poll(() => strip()).toEqual(['/a@', '/b@', '/c@'])
  await app.evaluate(({ app: electronApp }) => {
    const started: string[] = []
    ;(globalThis as { __started?: string[] }).__started = started
    electronApp.on('web-contents-created', (_event, contents) => {
      contents.on('did-start-navigation', (details) => {
        started.push(details.url)
      })
    })
  })
  const started = () => app.evaluate(() => (globalThis as { __started?: string[] }).__started ?? [])
  const unloaded = [fixtures.url('/b'), fixtures.url('/c')]
  expect(await contentsIdOf(fixtures.url('/b'))).toBeUndefined()

  // The whole group dragged onto another window: the first window closes; /b and /c move
  // without loading.
  await clickMenuItem(app, 'new-window')
  const second = await newBrowserUi(app, [ui])
  await expect(second.getByTestId('tab')).toHaveCount(1)
  const [newTab] = await strip(second)
  const target = await centreOf(second, 'tab', 0)
  await stubCursor(await onScreen(second, { x: target.x + 80, y: target.y }))
  const chip = await centreOf(ui, 'tab-group-chip', 0)
  await dragMouse(ui, chip, [
    { x: chip.x + 10, y: chip.y },
    { x: chip.x, y: 300 },
  ])
  await expect.poll(() => strip(second)).toEqual([newTab, '/a@', '/b@', '/c@'])
  await expect.poll(() => browserUis(app).length).toBe(1)
  expect(await contentsIdOf(fixtures.url('/b'))).toBeUndefined()

  // Now the group is all of the second window: closing it closes the window, loading none.
  await tabMenu(second, 0, 'close')
  await expect.poll(() => strip(second)).toEqual(['/a@', '/b@', '/c@'])
  await clickMenuItem(app, 'new-window')
  const third = await newBrowserUi(app, [second])
  await expect(third.getByTestId('tab')).toHaveCount(1)
  await chipMenu(second, 'close-group')
  await expect.poll(() => browserUis(app).length).toBe(1)
  expect((await started()).filter((url) => unloaded.includes(url))).toEqual([])
})

test('the last tab dragged out moves its window; private and regular windows never trade tabs', async () => {
  const handle = await app.browserWindow(ui)
  const before = await handle.evaluate((win) => (win as Electron.BrowserWindow).getPosition())
  const only = await centreOf(ui, 'tab', 0)
  const point = await onScreen(ui, { x: only.x + 60, y: 500 })
  await stubCursor({ x: point.x + 100, y: point.y + 50 })
  await dragMouse(ui, only, [
    { x: only.x + 10, y: only.y },
    { x: only.x + 60, y: 500 },
  ])
  await expect
    .poll(() => handle.evaluate((win) => (win as Electron.BrowserWindow).getPosition()))
    .not.toEqual(before)
  expect(browserUis(app)).toHaveLength(1)

  // A private window's strip is no target for a regular tab: it gets its own window.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://newtab/' }))
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, [ui])
  const privateTab = await centreOf(privateUi, 'tab', 0)
  await stubCursor(await onScreen(privateUi, privateTab))
  const tab = await centreOf(ui, 'tab', 1)
  await dragMouse(ui, tab, [
    { x: tab.x + 10, y: tab.y },
    { x: tab.x, y: 300 },
  ])
  const third = await newBrowserUi(app, [ui, privateUi])
  expect(await third.evaluate(async () => (await window.dainamo.window.getState()).isPrivate)).toBe(
    false,
  )
  expect((await tabsState(privateUi)).tabs).toHaveLength(1)
})
