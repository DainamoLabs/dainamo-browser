import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'
import { newBrowserUi, visitIn, windowIdOf } from './support/windows'

/**
 * D12: bookmarks dragged between windows and between the bar and the bookmarks page are moved
 * (D-084), and a tab dragged over the bar shows a marker only when its window is in front
 * (D-086). Playwright cannot drag between two webContents, so a drag is started on its source
 * (its own `dragstart` handler sets the drag's types and data and registers the token with
 * main) and the drop events a real drag would bring, with that drag's types and data, are
 * dispatched on the target in the other window.
 */

let launched: LaunchedApp
let app: ElectronApplication

/** The fixed type of a bookmark drag; its data is the registry token (D-084). */
const BOOKMARK_TYPE = 'application/x-dainamo-bookmark-drag'
const UNKNOWN_TOKEN = '00000000-0000-4000-8000-000000000000'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

const barItem = (id: number) => `[data-testid="bookmarks-bar-item"][data-bookmark-id="${id}"]`
const pageRow = (id: number) => `[data-testid="bookmark-entry"][data-bookmark-id="${id}"]`
const treeItem = (id: number) =>
  `[data-testid="bookmark-folder-tree-item"][data-folder-id="${String(id)}"]`

/** A drag's types with their data. */
type DragData = Record<string, string>

/** Starts an HTML drag of the element at `selector`; returns what its handler put in it. */
const startDrag = (page: Page, selector: string): Promise<DragData> =>
  page.evaluate((target) => {
    const element = document.querySelector(target)
    if (element === null) throw new Error(`no ${target}`)
    const data = new DataTransfer()
    element.dispatchEvent(
      new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }),
    )
    return Object.fromEntries(data.types.map((type) => [type, data.getData(type)]))
  }, selector)

/** The drag's `dragend` on its source (a synthetic one: no drop effect, as a cancel). */
const endDrag = (page: Page, selector: string) =>
  page.evaluate((target) => {
    const element = document.querySelector(target)
    if (element === null) throw new Error(`no ${target}`)
    element.dispatchEvent(
      new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() }),
    )
  }, selector)

/**
 * Sends the events a drag carrying `drag` brings to the element at `selector`, at `fx` of its
 * width: `dragenter` and `dragover` (and the `drop` unless `drop` is false). Returns whether
 * the target accepted it.
 */
const dragOnto = (
  page: Page,
  selector: string,
  drag: DragData,
  { fx = 0.5, drop = true }: { fx?: number; drop?: boolean } = {},
) =>
  page.evaluate(
    ([target, entries, x, withDrop]) => {
      const element = document.querySelector(target)
      if (element === null) throw new Error(`no ${target}`)
      const rect = element.getBoundingClientRect()
      const data = new DataTransfer()
      for (const [type, value] of Object.entries(entries)) data.setData(type, value)
      const init = {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width * x,
        clientY: rect.top + rect.height / 2,
        dataTransfer: data,
      }
      element.dispatchEvent(new DragEvent('dragenter', init))
      const accepted = !element.dispatchEvent(new DragEvent('dragover', init))
      if (withDrop) element.dispatchEvent(new DragEvent('drop', init))
      return accepted
    },
    [selector, drag, fx, drop] as const,
  )

const bookmarksApi = (page: Page) => ({
  roots: () =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const { folders } = await bridge.bookmarks.listSubfolders()
      const id = (root: string) => folders.find((folder) => folder.root === root)?.id ?? 0
      return { bar: id('bar'), other: id('other') }
    }),
  add: (parentId: number, title: string) =>
    page.evaluate(
      async ([parent, name]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        const url = `https://${name.toLowerCase()}.test/`
        return (await bridge.bookmarks.add(parent, url, name)).id
      },
      [parentId, title] as const,
    ),
  folder: (parentId: number, title: string) =>
    page.evaluate(
      async ([parent, name]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.bookmarks.createFolder(parent, name)).id
      },
      [parentId, title] as const,
    ),
  titles: (folderId: number) =>
    page.evaluate(async (id) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.listFolder(id)).children.map((node) => node.title)
    }, folderId),
  count: () =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.list()).length
    }),
})

const barTitles = (ui: Page) => ui.getByTestId('bookmarks-bar-item').allTextContents()

test.afterEach(async () => {
  await launched.close()
})

test('bookmarks and folders dragged between windows and onto the bookmarks page are moved', async () => {
  launched = await launchApp()
  app = launched.app
  const first = await browserUi(app)
  await expect(first.getByTestId('tab')).toHaveCount(1)
  await clickMenuItem(app, 'toggle-bookmarks-bar')
  await expect(first.getByTestId('bookmarks-bar')).toBeVisible()
  await clickMenuItem(app, 'new-window')
  const second = await newBrowserUi(app, [first])
  await expect(second.getByTestId('bookmarks-bar')).toBeVisible()

  // The bookmarks page in the second window, which seeds the bar: A, B, C and folder F
  // (holding Inner).
  await visitIn(second, 'dainamo://bookmarks/')
  const page = await tabPage(app, 'dainamo://bookmarks/')
  await expect(page.getByTestId('bookmark-folder-tree')).toBeVisible()
  const api = bookmarksApi(page)
  const { bar } = await api.roots()
  const a = await api.add(bar, 'A')
  const b = await api.add(bar, 'B')
  const c = await api.add(bar, 'C')
  const f = await api.folder(bar, 'F')
  const inner = await api.add(f, 'Inner')
  for (const ui of [first, second])
    await expect.poll(() => barTitles(ui)).toEqual(['A', 'B', 'C', 'F'])
  const total = await api.count()

  // A, dragged from the first window's bar onto the second window's, after C: moved, not
  // copied, although the drag also carries A's URL as a link. The token is the drag's data,
  // never part of a type name (types are what a page under the drag can read).
  const aDrag = await startDrag(first, barItem(a))
  const aToken = aDrag[BOOKMARK_TYPE] ?? ''
  expect(aToken).toMatch(UUID)
  expect(aDrag['text/uri-list']).toBe('https://a.test/')
  for (const type of Object.keys(aDrag)) expect(type).not.toContain(aToken)
  const over = await dragOnto(second, barItem(c), aDrag, { fx: 0.9, drop: false })
  expect(over).toBe(true)
  await expect(second.getByTestId('bookmarks-bar-drop-marker')).toBeVisible()
  await dragOnto(second, barItem(c), aDrag, { fx: 0.9 })
  await endDrag(first, barItem(a))
  for (const ui of [first, second])
    await expect.poll(() => barTitles(ui)).toEqual(['B', 'C', 'A', 'F'])
  expect(await api.count()).toBe(total)

  // The same drag cannot move anything again (its token was used up).
  await dragOnto(second, barItem(b), aDrag, { fx: 0.1 })
  await second.waitForTimeout(400)
  expect(await barTitles(second)).toEqual(['B', 'C', 'A', 'F'])

  // A folder, from the second window's bar to the start of the first window's, with its
  // contents.
  const fDrag = await startDrag(second, barItem(f))
  expect(Object.keys(fDrag)).not.toContain('text/uri-list')
  await dragOnto(first, barItem(b), fDrag, { fx: 0.1 })
  await endDrag(second, barItem(f))
  for (const ui of [first, second])
    await expect.poll(() => barTitles(ui)).toEqual(['F', 'B', 'C', 'A'])
  expect(await api.titles(f)).toEqual(['Inner'])

  // A bar item from the first window dropped on folder F in the bookmarks page's tree (in the
  // second window). (The page lists what changed elsewhere when it is shown again.)
  await page.reload()
  await expect(page.locator(treeItem(f))).toBeVisible()
  const cDrag = await startDrag(first, barItem(c))
  const intoTree = await dragOnto(page, treeItem(f), cDrag)
  expect(intoTree).toBe(true)
  await endDrag(first, barItem(c))
  await expect.poll(() => api.titles(f)).toEqual(['Inner', 'C'])
  await expect.poll(() => barTitles(first)).toEqual(['F', 'B', 'A'])

  // A row of the bookmarks page (C, inside F) dropped on the first window's bar, at its end.
  await page.locator(treeItem(f)).click()
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText('F')
  const rowDrag = await startDrag(page, pageRow(c))
  expect(rowDrag[BOOKMARK_TYPE]).toMatch(UUID)
  await dragOnto(first, barItem(a), rowDrag, { fx: 0.9 })
  await endDrag(page, pageRow(c))
  await expect.poll(() => barTitles(first)).toEqual(['F', 'B', 'A', 'C'])
  expect(await api.titles(f)).toEqual(['Inner'])
  expect(await api.count()).toBe(total)

  // A drag dropped in its own window (B moved on its own bar, by id) leaves no usable token:
  // replayed in the other window right away, it moves nothing.
  const ownDrag = await startDrag(first, barItem(b))
  await dragOnto(first, barItem(c), ownDrag, { fx: 0.9 })
  await expect.poll(() => barTitles(first)).toEqual(['F', 'A', 'C', 'B'])
  await dragOnto(second, barItem(f), ownDrag, { fx: 0.1 })
  await second.waitForTimeout(400)
  for (const ui of [first, second]) expect(await barTitles(ui)).toEqual(['F', 'A', 'C', 'B'])

  // A forged token (a page can name the type and make up data, not a live token) moves
  // nothing and adds no link either, through the UI or straight through IPC; the bar says so.
  await expect(first.getByTestId('bookmarks-bar-notice')).toHaveCount(0)
  await dragOnto(
    first,
    barItem(a),
    { [BOOKMARK_TYPE]: UNKNOWN_TOKEN, 'text/uri-list': 'https://forged.test/' },
    { fx: 0.1 },
  )
  await expect(first.getByTestId('bookmarks-bar-notice')).toHaveText(
    'That could not be moved there.',
  )
  // Malformed data: not even sent.
  await dragOnto(
    first,
    barItem(a),
    { [BOOKMARK_TYPE]: 'not-a-token', 'text/uri-list': 'https://forged.test/' },
    { fx: 0.1 },
  )
  const refused = await first.evaluate(
    ([parentId, token]) =>
      window.dainamo.bookmarks.drop({ kind: 'registered', token }, parentId, 0).then(
        () => 'allowed',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    [bar, UNKNOWN_TOKEN] as const,
  )
  expect(refused).toContain('[invalid-request]')

  // A drag cancelled on its source (no drop effect) is forgotten at once: a late drop with
  // its token moves nothing.
  const cancelled = await startDrag(first, barItem(a))
  await endDrag(first, barItem(a))
  await dragOnto(second, barItem(b), cancelled, { fx: 0.9 })
  await second.waitForTimeout(400)
  for (const ui of [first, second]) expect(await barTitles(ui)).toEqual(['F', 'A', 'C', 'B'])
  expect(await api.count()).toBe(total)

  // A bookmarks page that loads another document mid-drag takes its drag with it: no
  // `dragend` ever comes, yet a drop with the token moves nothing.
  await page.locator(treeItem(f)).click()
  await expect(page.locator(pageRow(inner))).toBeVisible()
  const lost = await startDrag(page, pageRow(inner))
  await page.reload()
  await expect(page.getByTestId('bookmark-folder-tree')).toBeVisible()
  await dragOnto(first, barItem(a), lost, { fx: 0.1 })
  await first.waitForTimeout(400)
  expect(await api.titles(f)).toEqual(['Inner'])
  expect(await barTitles(first)).toEqual(['F', 'A', 'C', 'B'])
})

test('a page under a bookmark drag sees its types but not its token', async () => {
  launched = await launchApp()
  app = launched.app
  const ui = await browserUi(app)
  await clickMenuItem(app, 'toggle-bookmarks-bar')
  await visitIn(ui, 'dainamo://bookmarks/')
  const page = await tabPage(app, 'dainamo://bookmarks/')
  const api = bookmarksApi(page)
  const { bar } = await api.roots()
  const a = await api.add(bar, 'A')
  await api.add(bar, 'B')
  await expect.poll(() => barTitles(ui)).toEqual(['A', 'B'])
  // What any document under the drag can read during `dragover` (a web page's listener would
  // see the same), and the data the drop gets.
  await ui.evaluate(() => {
    const seen = window as unknown as {
      __started?: string
      __over?: { types: string[]; data: string }[]
      __dropped?: string
    }
    seen.__over = []
    window.addEventListener('dragstart', (event) => {
      seen.__started = event.dataTransfer?.getData('application/x-dainamo-bookmark-drag') ?? ''
    })
    window.addEventListener(
      'dragover',
      (event) => {
        seen.__over?.push({
          types: [...(event.dataTransfer?.types ?? [])],
          data: event.dataTransfer?.getData('application/x-dainamo-bookmark-drag') ?? '',
        })
      },
      true,
    )
    window.addEventListener(
      'drop',
      (event) => {
        seen.__dropped = event.dataTransfer?.getData('application/x-dainamo-bookmark-drag') ?? ''
      },
      true,
    )
  })
  // A real (Playwright-driven, Chromium) drag of A past B on the bar.
  const from = await ui.locator(barItem(a)).boundingBox()
  const to = await ui.getByTestId('bookmarks-bar-item').nth(1).boundingBox()
  if (from === null || to === null) throw new Error('no bar items')
  await ui.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await ui.mouse.down()
  await ui.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 })
  await ui.mouse.move(to.x + to.width - 3, to.y + to.height / 2, { steps: 8 })
  await ui.mouse.up()
  await expect.poll(() => barTitles(ui)).toEqual(['B', 'A'])
  const seen = await ui.evaluate(() => {
    const record = window as unknown as {
      __started?: string
      __over?: { types: string[]; data: string }[]
      __dropped?: string
    }
    return { started: record.__started, over: record.__over ?? [], dropped: record.__dropped }
  })
  const token = seen.started ?? ''
  expect(token).toMatch(UUID)
  expect(seen.over.length).toBeGreaterThan(0)
  for (const event of seen.over) {
    expect(event.types).toContain(BOOKMARK_TYPE)
    expect(event.data).toBe('')
    for (const type of event.types) expect(type).not.toContain(token)
  }
  // The drop itself can read it (that is how another window's bar names the drag).
  expect(seen.dropped).toBe(token)
})

test('a tab dragged over the bar shows no marker while another window is in front of it', async () => {
  launched = await launchApp()
  app = launched.app
  const ui = await browserUi(app)
  await clickMenuItem(app, 'toggle-bookmarks-bar')
  await expect(ui.getByTestId('bookmarks-bar')).toBeVisible()
  // A second tab (the first is dragged), and something on the bar.
  await ui.evaluate(() => window.dainamo.tabs.create())
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await visitIn(ui, 'dainamo://bookmarks/')
  const page = await tabPage(app, 'dainamo://bookmarks/')
  const api = bookmarksApi(page)
  const { bar } = await api.roots()
  await api.add(bar, 'A')
  await expect.poll(() => barTitles(ui)).toEqual(['A'])

  // A second window, in front, covering the right part of the first one (its bar included).
  await clickMenuItem(app, 'new-window')
  const front = await newBrowserUi(app, [ui])
  const firstId = await windowIdOf(app, ui)
  const frontId = await windowIdOf(app, front)
  const content = await app.evaluate(
    ({ BrowserWindow }, [back, top]) => {
      const behind = BrowserWindow.fromId(back)
      const inFront = BrowserWindow.fromId(top)
      if (behind === null || inFront === null) throw new Error('no windows')
      behind.setContentBounds({ x: 40, y: 60, width: 1000, height: 640 })
      const bounds = behind.getContentBounds()
      inFront.setContentBounds({ x: bounds.x + 500, y: bounds.y, width: 600, height: 500 })
      // Most recently focused: the topmost window (the windows may lack the OS focus here).
      inFront.emit('focus')
      return bounds
    },
    [firstId, frontId] as const,
  )
  const barBox = await ui.getByTestId('bookmarks-bar').boundingBox()
  if (barBox === null) throw new Error('no bar')
  const barY = barBox.y + barBox.height / 2
  const stubCursor = (x: number) =>
    app.evaluate(
      ({ screen }, point) => {
        screen.getCursorScreenPoint = () => point
      },
      { x: content.x + x, y: content.y + Math.round(barY) },
    )

  // Over the bar where the front window covers it: no marker (the release would go to that
  // window, as D7's drop).
  const tab = await ui.getByTestId('tab').first().boundingBox()
  if (tab === null) throw new Error('no tab')
  const start = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 }
  await stubCursor(700)
  await ui.mouse.move(start.x, start.y)
  await ui.mouse.down()
  await ui.mouse.move(start.x + 10, start.y + 10, { steps: 3 })
  // The press can give the back window the real OS focus when the app is frontmost (it varies
  // with what else runs on the desktop): put the front window back on top of the focus order.
  await app.evaluate(({ BrowserWindow }, top) => {
    BrowserWindow.fromId(top)?.emit('focus')
  }, frontId)
  await ui.mouse.move(700, barY, { steps: 10 })
  await ui.waitForTimeout(400)
  await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toHaveCount(0)
  await expect(ui.getByTestId('bookmarks-bar')).not.toHaveAttribute('data-drop')

  // Where nothing covers it: the marker shows.
  await stubCursor(300)
  await ui.mouse.move(300, barY, { steps: 4 })
  await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toBeVisible()
  // And it goes again once the pointer is back under the front window.
  await stubCursor(700)
  await ui.mouse.move(700, barY, { steps: 4 })
  await expect(ui.getByTestId('bookmarks-bar-drop-marker')).toHaveCount(0)
  await ui.keyboard.press('Escape')
  await ui.mouse.up()
  expect((await tabsState(ui)).tabs).toHaveLength(2)
  expect(await barTitles(ui)).toEqual(['A'])
})
