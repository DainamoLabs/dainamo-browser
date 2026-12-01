import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { activeTabContentsId, browserUiContentsId, pressKey } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'
import { browserUis, newBrowserUi, windowIdOf } from './support/windows'

/**
 * D9: drag and drop on the bookmarks bar (D-075), its keyboard navigation (D-077) and the
 * bookmarks page's lazy folder tree at scale (D-076). HTML drags inside one page use
 * Playwright's mouse (it intercepts Chromium's drag); a tab dragged out of the strip uses
 * pointer events, as in D7. Native menus are recorded instead of shown.
 */

const SHOTS = process.env.DAINAMO_SHOTS

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer

const captureMenus = () =>
  app.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })

const menuCount = () =>
  app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0)

/** The ids of the last native menu's top-level items. */
const lastMenuIds = () =>
  app.evaluate(() =>
    ((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)?.items ?? []).map((item) =>
      item.type === 'separator' ? '-' : item.id,
    ),
  )

/** Opens dainamo://bookmarks in a new tab and returns its page. */
const openBookmarksPage = async () => {
  await clickMenuItem(app, 'show-bookmarks')
  const page = await tabPage(app, 'dainamo://bookmarks/')
  await expect(page.getByTestId('bookmark-folder-tree')).toBeVisible()
  return page
}

const pageApi = (page: Page) => ({
  roots: () =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const { folders } = await bridge.bookmarks.listSubfolders()
      const id = (root: string) => folders.find((folder) => folder.root === root)?.id ?? 0
      return { bar: id('bar'), other: id('other') }
    }),
  add: (parentId: number, url: string, title: string, index?: number) =>
    page.evaluate(
      async ([parent, href, name, at]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.bookmarks.add(parent, href, name, at ?? undefined)).id
      },
      [parentId, url, title, index ?? null] as const,
    ),
  folder: (parentId: number, title: string) =>
    page.evaluate(
      async ([parent, name]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.bookmarks.createFolder(parent, name)).id
      },
      [parentId, title] as const,
    ),
  remove: (id: number) =>
    page.evaluate(async (node) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      await bridge.bookmarks.remove(node)
    }, id),
  titles: (folderId: number) =>
    page.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.listFolder(id)).children.map((node) => node.title)
    }, folderId),
  urls: (folderId: number) =>
    page.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.listFolder(id)).children.map((node) => node.url)
    }, folderId),
})

/** The bar's item titles, in order. */
const barTitles = () => ui.getByTestId('bookmarks-bar-item').allTextContents()

const centerOf = async (page: Page, target: string | Locator) => {
  const locator = typeof target === 'string' ? page.locator(target) : target
  const box = await locator.boundingBox()
  if (box === null) throw new Error('no box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
}

/**
 * Playwright's intercepted HTML drag sends one `dragover` when the drag starts and the drop
 * where the mouse is released, none in between (observed): while a real drag is held, this
 * sends the `dragover` the pointer would bring at a point, so the marker can be checked.
 */
const dragOverAt = (x: number, y: number) =>
  ui.evaluate(
    ([clientX, clientY]) => {
      const target = document.elementFromPoint(clientX, clientY)
      if (target === null) throw new Error('nothing there')
      // The drag's own types (its per-drag type among them), as a real dragover has them.
      const data = new DataTransfer()
      for (const type of (window as { __dragTypes?: string[] }).__dragTypes ?? []) {
        data.setData(type, '1')
      }
      target.dispatchEvent(
        new DragEvent('dragover', {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          dataTransfer: data,
        }),
      )
    },
    [x, y] as const,
  )

/** The bar item titled exactly `title`. */
const barItem = (title: string) =>
  ui.getByTestId('bookmarks-bar-item').filter({ hasText: new RegExp(`^${title}$`) })

test.describe('bookmarks bar', () => {
  test.beforeEach(async () => {
    fixtures = await FixtureServer.start({
      '/a': '<!doctype html><title>Page A</title><p>a</p>',
      '/b': '<!doctype html><title>Page B</title><p>b</p>',
      '/c': '<!doctype html><title>Page C</title><p>c</p>',
      '/tab': '<!doctype html><title>Dragged tab</title><p>tab</p>',
      '/input': '<!doctype html><title>Input</title><input id="q">',
    })
    launched = await launchApp()
    app = launched.app
    ui = await browserUi(app)
    await expect(ui.getByTestId('tab')).toHaveCount(1)
    await captureMenus()
    // Records the types each drag starts with (after the bar's handler set them).
    await ui.evaluate(() => {
      window.addEventListener('dragstart', (event) => {
        ;(window as { __dragTypes?: string[] }).__dragTypes = [...(event.dataTransfer?.types ?? [])]
      })
    })
    await clickMenuItem(app, 'toggle-bookmarks-bar')
    await expect(ui.getByTestId('bookmarks-bar')).toBeVisible()
  })

  test.afterEach(async () => {
    await launched.close()
    await fixtures.stop()
  })

  /** Seeds the bar with A, B, C and a folder F; returns the ids and the page's API. */
  const seed = async () => {
    const page = await openBookmarksPage()
    const bookmarks = pageApi(page)
    const { bar } = await bookmarks.roots()
    const a = await bookmarks.add(bar, fixtures.url('/a'), 'A')
    const b = await bookmarks.add(bar, fixtures.url('/b'), 'B')
    const c = await bookmarks.add(bar, fixtures.url('/c'), 'C')
    const f = await bookmarks.folder(bar, 'F')
    await ui.getByTestId('tab').first().click()
    await expect.poll(barTitles).toEqual(['A', 'B', 'C', 'F'])
    return { bookmarks, bar, a, b, c, f }
  }

  test('reorders by drag, drops into a folder, and bookmarks the page icon, a tab and links', async () => {
    const { bookmarks, bar, f } = await seed()

    // Drag A past C: a marker shows the gap, the drop moves A there.
    const a = await centerOf(ui, barItem('A'))
    const c = await centerOf(ui, barItem('C'))
    await ui.mouse.move(a.x, a.y)
    await ui.mouse.down()
    await ui.mouse.move(a.x + 10, a.y, { steps: 3 })
    await ui.mouse.move(c.box.x + c.box.width - 3, c.y, { steps: 8 })
    await dragOverAt(c.box.x + c.box.width - 3, c.y)
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toBeVisible()
    if (SHOTS !== undefined) {
      await ui.screenshot({
        path: `${SHOTS}/bar-drop-marker.png`,
        clip: { x: 0, y: 0, width: 900, height: 130 },
      })
    }
    await ui.mouse.up()
    await expect.poll(barTitles).toEqual(['B', 'C', 'A', 'F'])
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toHaveCount(0)

    // B dropped on the middle of folder F goes into it (at its end).
    const b = await centerOf(ui, barItem('B'))
    const folder = await centerOf(ui, barItem('F'))
    await ui.mouse.move(b.x, b.y)
    await ui.mouse.down()
    await ui.mouse.move(b.x + 10, b.y, { steps: 3 })
    await ui.mouse.move(folder.x, folder.y, { steps: 8 })
    await dragOverAt(folder.x, folder.y)
    await expect(barItem('F').and(ui.locator('[data-drop-into]'))).toHaveCount(1)
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toHaveCount(0)
    if (SHOTS !== undefined) {
      await ui.screenshot({
        path: `${SHOTS}/bar-drop-into-folder.png`,
        clip: { x: 0, y: 0, width: 900, height: 130 },
      })
    }
    await ui.mouse.up()
    await expect.poll(barTitles).toEqual(['C', 'A', 'F'])
    expect(await bookmarks.titles(f)).toEqual(['B'])

    // The address bar's page icon: the active tab's page is bookmarked where it is dropped.
    const state = await tabsState(ui)
    const activeId = state.activeTabId
    if (activeId === null) throw new Error('no active tab')
    await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
      activeId,
      fixtures.url('/tab'),
    ] as const)
    await expect(ui.getByTestId('page-icon-drag')).toBeVisible()
    await expect
      .poll(async () => (await tabsState(ui)).tabs.find((tab) => tab.id === activeId)?.title)
      .toBe('Dragged tab')
    await ui.getByTestId('page-icon-drag').dragTo(barItem('C'), {
      targetPosition: { x: 3, y: 10 },
    })
    await expect.poll(barTitles).toEqual(['Dragged tab', 'C', 'A', 'F'])
    const tabCount = (await tabsState(ui)).tabs.length

    // A tab dragged out of the strip onto the bar is bookmarked there and stays in its place.
    const tabId = (await tabsState(ui)).tabs[0]?.id
    const tabBox = await centerOf(ui, ui.getByTestId('tab').first())
    const target = await centerOf(ui, barItem('A'))
    // Main follows the pointer once a tab leaves the strip (D-065), and a drop on the bar
    // counts only if this window is the one under the pointer: the stubbed pointer is on the
    // bar (off every strip).
    const pointOnBar = { x: target.box.x + target.box.width - 2, y: target.y }
    await app.evaluate(({ BrowserWindow, screen }, point) => {
      const content = BrowserWindow.getAllWindows()[0]?.getContentBounds()
      if (content === undefined) throw new Error('no window')
      screen.getCursorScreenPoint = () => ({ x: content.x + point.x, y: content.y + point.y })
    }, pointOnBar)
    await ui.mouse.move(tabBox.x, tabBox.y)
    await ui.mouse.down()
    await ui.mouse.move(tabBox.x + 10, tabBox.y + 10, { steps: 3 })
    await ui.mouse.move(target.box.x + target.box.width - 2, target.y, { steps: 10 })
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toBeVisible()
    await ui.mouse.up()
    await expect.poll(barTitles).toEqual(['Dragged tab', 'C', 'A', 'Dragged tab', 'F'])
    const after = await tabsState(ui)
    expect(after.tabs).toHaveLength(tabCount)
    expect(after.tabs[0]?.id).toBe(tabId)
    expect(after.tabs[0]?.url).toBe(fixtures.url('/tab'))

    // Esc cancels a tab drag over the bar: no bookmark, no marker left behind.
    await ui.mouse.move(tabBox.x, tabBox.y)
    await ui.mouse.down()
    await ui.mouse.move(tabBox.x + 10, tabBox.y + 10, { steps: 3 })
    await ui.mouse.move(target.x, target.y + 2, { steps: 10 })
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toBeVisible()
    await ui.keyboard.press('Escape')
    await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toHaveCount(0)
    await ui.mouse.up()
    expect(await barTitles()).toHaveLength(5)

    // A link dragged from a web page (or another app): Playwright cannot drag between two
    // webContents, so the drop events a page link brings are dispatched on the bar. Only web
    // URLs are taken; the title is the link's text, as plain text.
    const dropLink = (uriList: string, html: string, target: Page = ui) =>
      target.evaluate(
        ([list, markup]) => {
          const bar = document.querySelector('[data-testid="bookmarks-bar"]')
          const first = document.querySelector('[data-testid="bookmarks-bar-item"]')
          if (bar === null || first === null) throw new Error('no bar')
          const rect = first.getBoundingClientRect()
          const data = new DataTransfer()
          data.setData('text/uri-list', list)
          data.setData('text/html', markup)
          // A page can name our types too: they must not count.
          data.setData('application/x-dainamo-drag-00000000-0000-4000-8000-000000000000', '1')
          data.setData('application/x-dainamo-bookmark', '1')
          const init = {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 2,
            clientY: rect.top + rect.height / 2,
            dataTransfer: data,
          }
          first.dispatchEvent(new DragEvent('dragenter', init))
          const accepted = !first.dispatchEvent(new DragEvent('dragover', init))
          first.dispatchEvent(new DragEvent('drop', init))
          return accepted
        },
        [uriList, html] as const,
      )
    // The page icon's drag starts but never ends (its source could go away mid-drag): the
    // remembered tab drag must not be taken for the next, unrelated drop.
    await ui.evaluate(() => {
      const icon = document.querySelector('[data-testid="page-icon-drag"]')
      if (icon === null) throw new Error('no page icon')
      icon.dispatchEvent(
        new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }),
      )
    })
    const link = fixtures.url('/b')
    expect(
      await dropLink(link, `<meta charset="utf-8"><a href="${link}">Linked <b>page</b>‮</a>`),
    ).toBe(true)
    await expect
      .poll(barTitles)
      .toEqual(['Linked page', 'Dragged tab', 'C', 'A', 'Dragged tab', 'F'])
    for (const bad of ['javascript:alert(1)', 'file:///etc/hosts', 'dainamo://settings/']) {
      await dropLink(bad, `<a href="${bad}">bad</a>`)
    }
    await ui.waitForTimeout(300)
    expect(await barTitles()).toHaveLength(6)
    expect((await bookmarks.urls(bar))[0]).toBe(link)
    // The title was cleaned (the bidi override is gone).
    expect((await bookmarks.titles(bar))[0]).toBe('Linked page')

    // Main checks dropped links itself, whatever the UI sends.
    for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'dainamo://settings/']) {
      const outcome = await ui.evaluate(
        ([href, parentId]) =>
          window.dainamo.bookmarks.drop({ kind: 'link', url: href, title: 'x' }, parentId, 0).then(
            () => 'allowed',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
        [url, bar] as const,
      )
      expect(outcome).toContain('[invalid-request]')
    }
    expect(await barTitles()).toHaveLength(6)

    // Main refuses a bar drop into a folder that is not on the bar, whatever the UI sends.
    const inner = await bookmarks.folder(f, 'Inner')
    const refused = await ui.evaluate(
      (parentId) =>
        window.dainamo.bookmarks
          .drop({ kind: 'link', url: 'https://a.example/', title: 'x' }, parentId, 0)
          .then(
            () => 'allowed',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
      inner,
    )
    expect(refused).toContain('[invalid-request]')

    // A private window's bar takes drops too, and they are real bookmarks (as in Chrome, and
    // as its star already does): bookmarks are the one thing private windows write (D-051).
    const known = browserUis(app)
    await clickMenuItem(app, 'new-private-window')
    const privateUi = await newBrowserUi(app, known)
    await expect(privateUi.getByTestId('bookmarks-bar-item')).toHaveCount(6)
    const privateLink = fixtures.url('/private')
    expect(
      await dropLink(privateLink, `<a href="${privateLink}">From private</a>`, privateUi),
    ).toBe(true)
    await expect.poll(barTitles).toHaveLength(7)
    expect((await bookmarks.urls(bar))[0]).toBe(privateLink)
    await app.evaluate(
      ({ BrowserWindow }, id) => {
        BrowserWindow.fromId(id)?.close()
      },
      await windowIdOf(app, privateUi),
    )
    await expect.poll(() => browserUis(app).length).toBe(1)
  })

  test('the bar is a toolbar: arrow keys, Home and End, menus from the keyboard, focus command', async () => {
    // With nothing to focus (an empty bar, a hidden bar), the command leaves the focus in the
    // page instead of moving it to the browser UI.
    const focusCommand = (contentsId: number) =>
      pressKey(
        app,
        contentsId,
        'B',
        process.platform === 'darwin' ? ['meta', 'alt', 'shift'] : ['alt', 'shift'],
      )
    const activeId = (await tabsState(ui)).activeTabId
    if (activeId === null) throw new Error('no active tab')
    await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
      activeId,
      fixtures.url('/input'),
    ] as const)
    const inputPage = await tabPage(app, fixtures.url('/input'))
    const tabContents = await activeTabContentsId(app)
    await inputPage.focus('#q')
    // Counts the times main focuses the browser UI (the window need not have the OS focus).
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents
      if (contents === undefined) throw new Error('no window')
      const state = globalThis as { __uiFocus?: number }
      state.__uiFocus = 0
      const focus = contents.focus.bind(contents)
      contents.focus = () => {
        state.__uiFocus = (state.__uiFocus ?? 0) + 1
        focus()
      }
    })
    const uiFocusCount = () =>
      app.evaluate(() => (globalThis as { __uiFocus?: number }).__uiFocus ?? 0)
    await expect(ui.getByTestId('bookmarks-bar-item')).toHaveCount(0)
    await focusCommand(tabContents)
    await clickMenuItem(app, 'toggle-bookmarks-bar')
    await expect(ui.getByTestId('bookmarks-bar')).toHaveCount(0)
    await focusCommand(tabContents)
    await ui.waitForTimeout(300)
    expect(await uiFocusCount()).toBe(0)
    expect(await inputPage.evaluate(() => document.activeElement?.id)).toBe('q')
    await clickMenuItem(app, 'toggle-bookmarks-bar')
    await expect(ui.getByTestId('bookmarks-bar')).toBeVisible()

    const { a, bookmarks, bar, b } = await seed()
    // The focus command (Cmd+Option+Shift+B / Alt+Shift+B) focuses the bar's tab stop.
    const uiId = await browserUiContentsId(app)
    await pressKey(
      app,
      uiId,
      'B',
      process.platform === 'darwin' ? ['meta', 'alt', 'shift'] : ['alt', 'shift'],
    )
    const focused = () =>
      ui.evaluate(() => {
        const element = document.activeElement as HTMLElement | null
        return element?.dataset.testid === 'bookmarks-bar-item' ? element.textContent : null
      })
    await expect.poll(focused).toBe('A')
    // With something on the bar, main focuses the browser UI (the count proves the spy works).
    expect(await uiFocusCount()).toBe(1)
    // One tab stop (roving tabindex).
    await expect(ui.locator('[data-testid="bookmarks-bar"] [tabindex="0"]')).toHaveCount(1)

    await ui.keyboard.press('ArrowRight')
    await expect.poll(focused).toBe('B')
    if (SHOTS !== undefined) {
      // The focus ring is drawn only while the window has the OS focus.
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.focus()
      })
      await ui.screenshot({
        path: `${SHOTS}/bar-focused-item.png`,
        clip: { x: 0, y: 0, width: 900, height: 130 },
      })
    }
    await ui.keyboard.press('End')
    await expect.poll(focused).toBe('F')
    await ui.keyboard.press('ArrowRight')
    await expect.poll(focused).toBe('F')
    await ui.keyboard.press('Home')
    await expect.poll(focused).toBe('A')
    await ui.keyboard.press('ArrowLeft')
    await expect.poll(focused).toBe('A')
    await expect(barItem('A').and(ui.locator('[tabindex="0"]'))).toHaveCount(1)

    // Down on a folder opens its menu; on a bookmark nothing happens.
    let shown = await menuCount()
    await ui.keyboard.press('ArrowDown')
    await ui.waitForTimeout(200)
    expect(await menuCount()).toBe(shown)
    await ui.keyboard.press('End')
    await ui.keyboard.press('ArrowDown')
    await expect.poll(menuCount).toBe(shown + 1)
    expect(await lastMenuIds()).toEqual(['empty'])

    // Shift+F10 opens the item's context menu.
    shown = await menuCount()
    await ui.keyboard.press('Home')
    await ui.keyboard.press('Shift+F10')
    await expect.poll(menuCount).toBe(shown + 1)
    expect(await lastMenuIds()).toEqual([
      'bookmark-open',
      'bookmark-open-new-tab',
      '-',
      'bookmark-edit',
      'bookmark-delete',
      '-',
      'bookmark-manager',
      'bookmarks-bar-hide',
    ])

    // The tab stop and the focus follow their item when the bar changes around it; a deleted
    // focused item hands the focus to its neighbour.
    await ui.keyboard.press('ArrowRight')
    await expect.poll(focused).toBe('B')
    await bookmarks.add(bar, fixtures.url('/a'), 'New', 0)
    await expect.poll(barTitles).toEqual(['New', 'A', 'B', 'C', 'F'])
    expect(await focused()).toBe('B')
    await expect(barItem('B').and(ui.locator('[tabindex="0"]'))).toHaveCount(1)
    await bookmarks.remove(b)
    await expect.poll(barTitles).toEqual(['New', 'A', 'C', 'F'])
    await expect.poll(focused).toBe('C')
    await expect(barItem('C').and(ui.locator('[tabindex="0"]'))).toHaveCount(1)

    // Enter opens the focused bookmark in this tab.
    await ui.keyboard.press('Enter')
    await expect
      .poll(async () => {
        const state = await tabsState(ui)
        return state.tabs.find((tab) => tab.id === state.activeTabId)?.url
      })
      .toBe(fixtures.url('/c'))
    expect(a).toBeGreaterThan(0)
  })
})

test('the bookmarks page with 5,000 folders and 95,000 bookmarks: lazy tree, keys, drag and drop', async () => {
  test.setTimeout(180_000)
  // A profile with the most nodes a profile may hold (MAX_BOOKMARK_NODES = 100,000), written
  // straight into the database: "Wide" has 1,199 subfolders; 38 groups have 99 each; every
  // folder holds 19 bookmarks.
  const profile = await createProfileDir()
  const first = await launchApp({ userDataDir: profile })
  await first.close()
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  const other = (
    db.prepare("SELECT id FROM bookmarks WHERE root = 'other'").get() as { id: number }
  ).id
  const insert = db.prepare(
    'INSERT INTO bookmarks (parent_id, url, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1) RETURNING id',
  )
  const folders: number[] = []
  const addFolder = (parent: number, title: string, position: number) => {
    const { id } = insert.get(parent, null, title, position) as { id: number }
    folders.push(id)
    return id
  }
  db.exec('BEGIN')
  const wide = addFolder(other, 'Wide', 0)
  for (let index = 0; index < 1_199; index += 1) {
    addFolder(wide, `Wide ${String(index).padStart(4, '0')}`, index)
  }
  const groups: number[] = []
  for (let group = 0; group < 38; group += 1) {
    const id = addFolder(other, `Group ${String(group).padStart(2, '0')}`, group + 1)
    groups.push(id)
    for (let index = 0; index < 99; index += 1) {
      addFolder(
        id,
        `Group ${String(group).padStart(2, '0')} / ${String(index).padStart(2, '0')}`,
        index,
      )
    }
  }
  const childCount = db.prepare('SELECT count(*) AS n FROM bookmarks WHERE parent_id = ?')
  let n = 0
  for (const folder of folders) {
    const start = (childCount.get(folder) as { n: number }).n
    for (let index = 0; index < 19; index += 1) {
      insert.get(
        folder,
        `https://bookmarks.test/${String(n)}`,
        `Bookmark ${String(n)}`,
        start + index,
      )
      n += 1
    }
  }
  db.exec('COMMIT')
  const totals = db
    .prepare('SELECT count(*) AS nodes, count(url) AS urls FROM bookmarks WHERE root IS NULL')
    .get() as { nodes: number; urls: number }
  db.close()
  expect(totals).toEqual({ nodes: 100_000, urls: 95_000 })

  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  try {
    const timings: string[] = []
    const time = async (label: string, run: () => Promise<unknown>) => {
      const started = performance.now()
      await run()
      timings.push(`${label}: ${String(Math.round(performance.now() - started))} ms`)
    }

    let page: Page | undefined
    const treeItem = (id: number) =>
      `[data-testid="bookmark-folder-tree-item"][data-folder-id="${String(id)}"]`
    await time('open the page (tree and bar listing shown)', async () => {
      await clickMenuItem(app, 'show-bookmarks')
      page = await tabPage(app, 'dainamo://bookmarks/')
      await expect(page.getByTestId('bookmark-folder-title')).toHaveText('Bookmarks bar')
      await expect(page.locator(treeItem(wide))).toBeVisible()
    })
    if (page === undefined) throw new Error('no bookmarks page')
    const p = page
    // "Other bookmarks" is open: its 39 subfolders; nothing deeper is loaded.
    const tree = p.getByTestId('bookmark-folder-tree')
    await expect(tree).toHaveAttribute('data-rows', String(2 + 39))

    // Expanding "Wide" loads its first 500 subfolders; only the rows in view are drawn.
    await time('expand a folder with 1,199 subfolders', async () => {
      await p.locator(`${treeItem(wide)} [data-testid="bookmark-folder-tree-toggle"]`).click()
      await expect(tree).toHaveAttribute('data-rows', String(2 + 39 + 500 + 1))
    })
    const drawn = await p.getByTestId('bookmark-folder-tree-item').count()
    expect(drawn).toBeLessThan(120)
    await time('show 500 more folders', async () => {
      // Virtualized: the row is drawn once the tree is scrolled to it.
      // Its row comes after Bookmarks bar, Other bookmarks, Wide and Wide's 500 subfolders.
      await p.getByTestId('bookmark-folder-tree-scroll').evaluate((element) => {
        element.scrollTop = 503 * 30 - 200
      })
      await p.getByTestId('bookmark-folder-tree-more').click()
      await expect(tree).toHaveAttribute('data-rows', String(2 + 39 + 1_000 + 1))
    })
    await time('select a folder with 99 subfolders and 19 bookmarks', async () => {
      await p.getByTestId('bookmark-folder-tree-scroll').evaluate((element) => {
        element.scrollTop = 0
      })
      await p.locator(`${treeItem(wide)} [data-testid="bookmark-folder-tree-toggle"]`).click()
      await expect(tree).toHaveAttribute('data-rows', String(2 + 39))
      const group = groups[0] ?? 0
      await p.locator(treeItem(group)).click()
      await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 00')
      await expect(p.getByTestId('bookmark-entry')).toHaveCount(99 + 19)
    })

    // Keyboard: the ARIA tree pattern.
    const focusedTree = () =>
      p.evaluate(() => {
        const element = document.activeElement as HTMLElement | null
        return element?.getAttribute('role') === 'treeitem' ? element.textContent : null
      })
    await p.locator(treeItem(groups[0] ?? 0)).focus()
    await p.keyboard.press('ArrowRight')
    await expect(p.locator(treeItem(groups[0] ?? 0))).toHaveAttribute('aria-expanded', 'true')
    await expect(p.getByRole('treeitem', { name: 'Group 00 / 00' })).toBeVisible()
    await p.keyboard.press('ArrowRight')
    await expect.poll(focusedTree).toBe('Group 00 / 00')
    await p.keyboard.press('ArrowDown')
    await expect.poll(focusedTree).toBe('Group 00 / 01')
    await p.keyboard.press('ArrowLeft')
    await expect.poll(focusedTree).toBe('Group 00')
    await p.keyboard.press('ArrowLeft')
    await expect(p.locator(treeItem(groups[0] ?? 0))).toHaveAttribute('aria-expanded', 'false')
    await p.keyboard.press('End')
    await expect.poll(focusedTree).toBe('Group 37')
    await p.keyboard.press('Home')
    await expect.poll(focusedTree).toBe('Bookmarks bar')
    await p.keyboard.press('g')
    await expect.poll(focusedTree).toBe('Group 00')
    await p.keyboard.press('Enter')
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 00')

    // Drag a bookmark row into a folder of the tree.
    await p.locator(treeItem(groups[1] ?? 0)).scrollIntoViewIfNeeded()
    const row = p.getByTestId('bookmark-entry').filter({ hasText: 'Bookmark ' }).first()
    const title = await row.getByTestId('bookmark-entry-title').textContent()
    await row.dragTo(p.locator(treeItem(groups[1] ?? 0)))
    await expect(p.getByTestId('bookmark-entry')).toHaveCount(99 + 18)
    const moved = await p.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const listing = await bridge.bookmarks.listFolder(id, 99)
      return listing.children.map((node) => node.title)
    }, groups[1] ?? 0)
    expect(moved.at(-1)).toBe(title)

    // A folder cannot go into its own subfolder: refused, and nothing moves.
    await p.locator(treeItem(groups[2] ?? 0)).click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 02')
    await p
      .locator(`${treeItem(groups[2] ?? 0)} [data-testid="bookmark-folder-tree-toggle"]`)
      .click()
    const child = p.getByTestId('bookmark-folder-tree-item').filter({ hasText: 'Group 02 / 05' })
    await expect(child).toBeVisible()
    if (SHOTS !== undefined) await p.screenshot({ path: `${SHOTS}/bookmarks-page-tree.png` })
    // Group 02 itself, dragged from Other bookmarks' listing into Group 02 / 05.
    await p.locator(treeItem(other)).click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Other bookmarks')
    const groupRow = p
      .getByTestId('bookmark-entry')
      .filter({ has: p.getByTestId('bookmark-entry-title').getByText('Group 02', { exact: true }) })
    await groupRow.dragTo(child)
    await expect(p.getByTestId('bookmarks-notice')).toHaveText('That could not be moved there.')
    await expect(groupRow).toHaveCount(1)
    await expect(child).toBeVisible()
    // The path to a chosen folder opens once: an ancestor collapsed afterwards stays collapsed
    // when the page refreshes (here: after deleting a bookmark on the page).
    const group0 = groups[0] ?? 0
    const group0Toggle = p.locator(
      `${treeItem(group0)} [data-testid="bookmark-folder-tree-toggle"]`,
    )
    await group0Toggle.click()
    const group0Child = p.getByRole('treeitem', { name: 'Group 00 / 00', exact: true })
    await group0Child.click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 00 / 00')
    const entries = await p.getByTestId('bookmark-entry').count()
    await group0Toggle.click()
    await expect(p.locator(treeItem(group0))).toHaveAttribute('aria-expanded', 'false')
    await p.getByTestId('bookmark-entry').first().getByTestId('bookmark-entry-delete').click()
    await expect(p.getByTestId('bookmark-entry')).toHaveCount(entries - 1)
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 00 / 00')
    await expect(p.locator(treeItem(group0))).toHaveAttribute('aria-expanded', 'false')

    // "Show more" after the branch changed elsewhere: it loads again, so no folder is skipped
    // or shown twice (positions shift when folders are removed or added).
    const wideToggle = p.locator(`${treeItem(wide)} [data-testid="bookmark-folder-tree-toggle"]`)
    const rowsNow = Number(await tree.getAttribute('data-rows'))
    await wideToggle.click()
    await expect(tree).toHaveAttribute('data-rows', String(rowsNow + 500 + 1))
    const treeRow = (name: string) => p.getByRole('treeitem', { name, exact: true })
    /** Scrolls the tree to its `index`th row (0: Bookmarks bar). */
    const scrollToRow = (index: number) =>
      p.getByTestId('bookmark-folder-tree-scroll').evaluate((element, at) => {
        element.scrollTop = Math.max(0, at * 30 - 100)
      }, index)
    // Wide is the third row; its subfolders follow it.
    const wideChild = (index: number) => 3 + index
    // Another window deletes "Wide 0010".
    await p.evaluate(
      async (id) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        await bridge.bookmarks.remove(id)
      },
      folders[1 + 10] ?? 0,
    )
    await scrollToRow(wideChild(500))
    await p.getByTestId('bookmark-folder-tree-more').click()
    await expect(tree).toHaveAttribute('data-rows', String(rowsNow + 1_000 + 1))
    await expect(p.getByTestId('bookmark-folder-tree-more')).toHaveText(/198 more/)
    // "Wide 0500" moved up to the 500th place: it is there, once.
    await scrollToRow(wideChild(499))
    await expect(treeRow('Wide 0500')).toHaveCount(1)
    await scrollToRow(wideChild(10))
    await expect(treeRow('Wide 0011')).toBeVisible()
    await expect(treeRow('Wide 0010')).toHaveCount(0)
    // Another window adds a folder at the top of Wide.
    await p.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      await bridge.bookmarks.createFolder(id, 'Wide new', 0)
    }, wide)
    await scrollToRow(wideChild(1_000))
    await p.getByTestId('bookmark-folder-tree-more').click()
    // All 1,199 are loaded now: the new one first, the last one once.
    await expect(tree).toHaveAttribute('data-rows', String(rowsNow + 1_199))
    await expect(p.getByTestId('bookmark-folder-tree-more')).toHaveCount(0)
    await scrollToRow(wideChild(0))
    await expect(treeRow('Wide new')).toBeVisible()
    await scrollToRow(wideChild(1_198))
    await expect(treeRow('Wide 1198')).toHaveCount(1)
    await scrollToRow(0)
    await wideToggle.click()

    // "Move to…" uses the lazy tree too (D-085): it loads the roots and the way down to the
    // bookmark's folder, not every folder.
    const group6 = groups[6] ?? 0
    // (Group 02 is still open from above: closed, Group 06 is in view.)
    await p
      .locator(`${treeItem(groups[2] ?? 0)} [data-testid="bookmark-folder-tree-toggle"]`)
      .click()
    await p.locator(treeItem(group6)).click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Group 06')
    const moving = p.getByTestId('bookmark-entry').filter({ hasText: 'Bookmark ' }).first()
    const movingTitle = await moving.getByTestId('bookmark-entry-title').textContent()
    await time('open "Move to…"', async () => {
      await moving.hover()
      await moving.getByTestId('bookmark-entry-move').click()
      await expect(p.getByTestId('move-target')).toHaveText('Into “Group 06”')
    })
    const moveTree = p.getByTestId('move-folder-tree')
    const moveItem = (id: number) =>
      `[data-testid="move-folder-tree-item"][data-folder-id="${String(id)}"]`
    // The two roots and Other's 39 subfolders; the chosen folder has the focus.
    await expect(moveTree).toHaveAttribute('data-rows', String(2 + 39))
    const activeFolder = () =>
      p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.folderId ?? null)
    await expect.poll(activeFolder).toBe(String(group6))
    await expect(p.locator(moveItem(group6))).toHaveAttribute('aria-selected', 'true')
    // Keyboard: Home, type-ahead to Wide, Right expands it (500 of its 1,199 subfolders and a
    // "Show more" row), Down twice, Enter chooses.
    await p.keyboard.press('Home')
    await p.keyboard.press('w')
    await expect.poll(activeFolder).toBe(String(wide))
    await time('expand a folder with 1,199 subfolders in "Move to…"', async () => {
      await p.keyboard.press('ArrowRight')
      await expect(moveTree).toHaveAttribute('data-rows', String(2 + 39 + 500 + 1))
    })
    expect(await p.getByTestId('move-folder-tree-item').count()).toBeLessThan(60)
    await p.keyboard.press('ArrowRight')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    // "Wide new" was added at the top of Wide above; the next one is Wide 0000.
    await expect(p.getByTestId('move-target')).toHaveText('Into “Wide 0000”')
    if (SHOTS !== undefined) await p.screenshot({ path: `${SHOTS}/bookmarks-move-dialog.png` })
    await p.getByTestId('move-confirm').click()
    await expect(p.getByTestId('move-dialog')).toHaveCount(0)
    const wide0 = folders[1] ?? 0
    const inWide0 = await p.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.listFolder(id)).children.map((node) => node.title)
    }, wide0)
    expect(inWide0.at(-1)).toBe(movingTitle)
    // A folder cannot be chosen as its own destination, nor opened to reach its subfolders.
    await p.locator(treeItem(other)).click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Other bookmarks')
    const group7 = groups[7] ?? 0
    const group7Row = p.locator(
      `[data-testid="bookmark-entry"][data-bookmark-id="${String(group7)}"]`,
    )
    await group7Row.hover()
    await group7Row.getByTestId('bookmark-entry-move').click()
    await expect(p.getByTestId('move-target')).toHaveText('Into “Other bookmarks”')
    await expect(p.locator(moveItem(group7))).toHaveAttribute('aria-disabled', 'true')
    await expect(
      p.locator(`${moveItem(group7)} [data-testid="move-folder-tree-toggle"]`),
    ).toHaveCount(0)
    await p.locator(moveItem(group7)).click({ force: true })
    await expect(p.getByTestId('move-target')).toHaveText('Into “Other bookmarks”')
    await expect(p.getByTestId('move-confirm')).toBeDisabled()
    await p.keyboard.press('Escape')
    await expect(p.getByTestId('move-dialog')).toHaveCount(0)

    // A drop carrying the page's old drag type (as a page in another window could forge it)
    // moves nothing, even while a drag of this page whose source never ended is remembered.
    await p.locator(treeItem(other)).click()
    await expect(p.getByTestId('bookmark-folder-title')).toHaveText('Other bookmarks')
    const forged = await p.evaluate(
      ([moving, target, stale]) => {
        const rowOf = (id: number) =>
          document.querySelector(`[data-testid="bookmark-entry"][data-bookmark-id="${String(id)}"]`)
        const staleRow = rowOf(stale)
        const targetRow = rowOf(target)
        if (staleRow === null || targetRow === null) throw new Error('no rows')
        staleRow.dispatchEvent(
          new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }),
        )
        const data = new DataTransfer()
        data.setData('application/x-dainamo-bookmark', String(moving))
        data.setData('application/x-dainamo-drag-00000000-0000-4000-8000-000000000000', '1')
        const rect = targetRow.getBoundingClientRect()
        const init = {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 20,
          clientY: rect.top + rect.height / 2,
          dataTransfer: data,
        }
        const accepted = !targetRow.dispatchEvent(new DragEvent('dragover', init))
        targetRow.dispatchEvent(new DragEvent('drop', init))
        return accepted
      },
      [groups[4] ?? 0, groups[3] ?? 0, groups[5] ?? 0] as const,
    )
    expect(forged).toBe(false)
    await p.waitForTimeout(300)
    await expect(
      p.getByTestId('bookmark-entry').filter({
        has: p.getByTestId('bookmark-entry-title').getByText('Group 04', { exact: true }),
      }),
    ).toHaveCount(1)

    test.info().annotations.push({ type: 'timings', description: timings.join('; ') })
    console.log(`[D9 timings] ${timings.join('; ')}`)
  } finally {
    await launched.close()
    await rm(profile, { recursive: true, force: true })
  }
})
