import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUiContentsId, PRIMARY, pressKey } from './support/keyboard'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { attachedViews, tabsState } from './support/tabs'

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
let scratch: string

test.beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'dainamo-e2e-bookmarks-')))
  fixtures = await FixtureServer.start({
    '/a': '<!doctype html><title>Page A</title><p>a</p>',
    '/b': '<!doctype html><title>Page B</title><p>b</p>',
    '/c': '<!doctype html><title>Page C</title><p>c</p>',
    '/d': '<!doctype html><title>Page D</title><p>d</p>',
  })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  // Native menus cannot be clicked from Playwright: record each menu instead of showing it.
  await app.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(scratch, { recursive: true, force: true })
})

interface MenuEntry {
  readonly id: string
  readonly label: string
  readonly submenu: readonly MenuEntry[]
}

const menuCount = () =>
  app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0)

/** The last native menu shown, with submenus (separators as '-'). */
const lastMenu = () =>
  app.evaluate((): MenuEntry[] => {
    const describe = (menu: Electron.Menu | undefined): MenuEntry[] =>
      (menu?.items ?? []).map((item) => ({
        id: item.type === 'separator' ? '-' : item.id,
        label: item.label,
        submenu: describe(item.submenu ?? undefined),
      }))
    return describe((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1))
  })

/** Runs an item (at any depth) of the last menu shown, as choosing it would. */
const choose = (id: string) =>
  app.evaluate((_electron, itemId) => {
    const find = (menu: Electron.Menu | null | undefined): Electron.MenuItem | undefined => {
      for (const item of menu?.items ?? []) {
        if (item.id === itemId) return item
        const nested = find(item.submenu)
        if (nested !== undefined) return nested
      }
      return undefined
    }
    const item = find((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1))
    if (item === undefined) throw new Error(`no menu item ${itemId}`)
    const click = item.click as () => void
    click()
  }, id)

/** Opens dainamo://bookmarks in a new tab and returns its page. */
const openBookmarksPage = async () => {
  await clickMenuItem(app, 'show-bookmarks')
  const page = await tabPage(app, 'dainamo://bookmarks/')
  await expect(page.getByTestId('bookmark-folder-tree')).toBeVisible()
  return page
}

const api = (page: Page) => ({
  roots: () =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const folders = await bridge.bookmarks.getFolders()
      const id = (root: string) => folders.find((folder) => folder.root === root)?.id ?? 0
      return { bar: id('bar'), other: id('other') }
    }),
  add: (parentId: number, url: string, title: string) =>
    page.evaluate(
      async ([parent, href, name]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.bookmarks.add(parent, href, name)).id
      },
      [parentId, url, title] as const,
    ),
  folder: (parentId: number, title: string) =>
    page.evaluate(
      async ([parent, name]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.bookmarks.createFolder(parent, name)).id
      },
      [parentId, title] as const,
    ),
  /** An add or move that should fail; resolves to its error message. */
  refused: (call: 'add' | 'move', first: number, second: number | string) =>
    page.evaluate(
      async ([name, x, y]) => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        const attempt =
          name === 'add'
            ? bridge.bookmarks.add(x, String(y), 'x')
            : bridge.bookmarks.move(x, Number(y), 0)
        return attempt.then(
          () => 'allowed',
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        )
      },
      [call, first, second] as const,
    ),
  count: () =>
    page.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      return (await bridge.bookmarks.list()).length
    }),
})

const titles = (page: Page) => page.getByTestId('bookmark-entry-title').allTextContents()

test('folders on the bookmarks page: create, move, reorder, rename and delete', async () => {
  const page = await openBookmarksPage()
  const bookmarks = api(page)
  const { bar } = await bookmarks.roots()
  await bookmarks.add(bar, fixtures.url('/a'), 'A')
  await bookmarks.add(bar, fixtures.url('/b'), 'B')
  await bookmarks.add(bar, fixtures.url('/c'), 'C')
  // Only web pages can be bookmarks, whatever the page sends.
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'dainamo://settings/']) {
    expect(await bookmarks.refused('add', bar, url)).toContain('[invalid-request]')
  }
  await page.reload()
  await expect.poll(() => titles(page)).toEqual(['A', 'B', 'C'])
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText('Bookmarks bar')

  // A new folder, at the end of the bar.
  await page.getByTestId('bookmark-new-folder').click()
  await page.getByTestId('folder-name-input').fill('Work')
  await page.getByTestId('folder-name-save').click()
  await expect.poll(() => titles(page)).toEqual(['A', 'B', 'C', 'Work'])
  const work = page.locator('[data-testid="bookmark-entry"][data-kind="folder"]')
  const workId = Number(await work.getAttribute('data-bookmark-id'))

  // Move to… (the keyboard path): A into Work.
  const entry = (title: string) =>
    page.getByTestId('bookmark-entry').filter({
      has: page.getByTestId('bookmark-entry-title').getByText(title, { exact: true }),
    })
  await entry('A').hover()
  await entry('A').getByTestId('bookmark-entry-move').click()
  await page.getByTestId('move-target').selectOption(String(workId))
  await page.getByTestId('move-confirm').click()
  await expect.poll(() => titles(page)).toEqual(['B', 'C', 'Work'])

  // Alt+Down moves a row down and keeps the focus on it.
  await entry('B').getByTestId('bookmark-entry-link').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(() => titles(page)).toEqual(['C', 'B', 'Work'])
  await expect(entry('B').getByTestId('bookmark-entry-link')).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(() => titles(page)).toEqual(['B', 'C', 'Work'])

  // Drag and drop: C onto the middle of the Work row goes into it.
  await entry('C').dragTo(work)
  await expect.poll(() => titles(page)).toEqual(['B', 'Work'])

  // Work holds A and C; rename it from its own view.
  await page
    .locator(`[data-testid="bookmark-folder-tree-item"][data-folder-id="${workId}"]`)
    .click()
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText('Work')
  await expect.poll(() => titles(page)).toEqual(['A', 'C'])
  await page.getByTestId('bookmark-folder-rename').click()
  await page.getByTestId('folder-name-input').fill('Projects')
  await page.getByTestId('folder-name-save').click()
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText('Projects')

  // A folder cannot go inside itself; roots cannot be moved or deleted.
  const inner = await bookmarks.folder(workId, 'Inner')
  expect(await bookmarks.refused('move', workId, inner)).toContain('[invalid-request]')
  expect(await bookmarks.refused('move', bar, workId)).toContain('[invalid-request]')
  await page.evaluate(
    (id) => (window as unknown as { dainamo: InternalBridge }).dainamo.bookmarks.remove(id),
    bar,
  )
  expect((await bookmarks.roots()).bar).toBe(bar)

  // Deleting a folder that is not empty asks first, with what it holds.
  await page.getByTestId('bookmark-folder-delete').click()
  const dialog = page.getByTestId('delete-folder-dialog')
  await expect(dialog).toContainText('2 bookmarks and 1 folder')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(await bookmarks.count()).toBe(3)
  await page.getByTestId('bookmark-folder-delete').click()
  await page.getByTestId('delete-folder-confirm').click()
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText('Bookmarks bar')
  await expect.poll(() => titles(page)).toEqual(['B'])
  expect(await bookmarks.count()).toBe(1)
})

test('the bookmarks bar: toggle, page bounds, opening items, folder and item menus', async () => {
  await expect(ui.getByTestId('bookmarks-bar')).toHaveCount(0)
  const viewTop = async () => (await attachedViews(app))[0]?.bounds.y ?? -1
  const hiddenTop = await viewTop()

  // Cmd/Ctrl+Shift+B shows the bar in the window; the page moves down to make room.
  await pressKey(app, await browserUiContentsId(app), 'B', [PRIMARY, 'shift'])
  await expect(ui.getByTestId('bookmarks-bar')).toBeVisible()
  await expect.poll(viewTop).toBe(hiddenTop + 32)

  const page = await openBookmarksPage()
  const bookmarks = api(page)
  const { bar } = await bookmarks.roots()
  const a = await bookmarks.add(bar, fixtures.url('/a'), 'Bar A & co')
  const folder = await bookmarks.folder(bar, 'Folder')
  const b = await bookmarks.add(folder, fixtures.url('/b'), 'In folder B')
  const nested = await bookmarks.folder(folder, 'Nested')
  const c = await bookmarks.add(nested, fixtures.url('/c'), 'Deep C')
  // Back to the first tab; the bar follows bookmark changes.
  await ui.getByTestId('tab').first().click()
  const items = ui.getByTestId('bookmarks-bar-item')
  await expect(items).toHaveText(['Bar A & co', 'Folder'])

  const activeUrl = async () => {
    const state = await tabsState(ui)
    return state.tabs.find((tab) => tab.id === state.activeTabId)?.url
  }

  // A click opens the bookmark in this tab; Cmd/Ctrl+click in a background tab.
  await items.first().click()
  await expect.poll(activeUrl).toBe(fixtures.url('/a'))
  const before = (await tabsState(ui)).tabs.length
  await items.first().click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(before + 1)
  expect(await activeUrl()).toBe(fixtures.url('/a'))

  // A folder opens a native menu with its bookmarks and subfolders.
  let shown = await menuCount()
  await items.nth(1).click()
  await expect.poll(menuCount).toBe(shown + 1)
  expect(await lastMenu()).toEqual([
    { id: `bookmark-${b}`, label: 'In folder B', submenu: [] },
    {
      id: `folder-${nested}`,
      label: 'Nested',
      submenu: [{ id: `bookmark-${c}`, label: 'Deep C', submenu: [] }],
    },
  ])
  await choose(`bookmark-${c}`)
  await expect.poll(activeUrl).toBe(fixtures.url('/c'))

  // Main opens bookmarks by id, web pages only: a folder id is refused.
  const refused = await ui.evaluate(
    (id) =>
      window.dainamo.bookmarks.open(id, 'current').then(
        () => 'allowed',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    folder,
  )
  expect(refused).toContain('[invalid-request]')

  // Right click: the item's menu; Edit… opens the editor bar.
  shown = await menuCount()
  await items.first().click({ button: 'right' })
  await expect.poll(menuCount).toBe(shown + 1)
  expect((await lastMenu()).map((item) => item.id)).toEqual([
    'bookmark-open',
    'bookmark-open-new-tab',
    '-',
    'bookmark-edit',
    'bookmark-delete',
    '-',
    'bookmark-manager',
    'bookmarks-bar-hide',
  ])
  await choose('bookmark-edit')
  const editor = ui.getByTestId('bar-item-editor')
  await expect(editor).toBeVisible()
  await expect(editor.getByTestId('bar-item-url')).toHaveValue(fixtures.url('/a'))
  await editor.getByTestId('bar-item-url').fill('javascript:alert(1)')
  await editor.getByTestId('bar-item-save').click()
  await expect(editor.getByRole('alert')).toBeVisible()
  await editor.getByTestId('bar-item-url').fill(fixtures.url('/d'))
  await editor.getByTestId('bar-item-title').fill('Renamed D')
  await editor.getByTestId('bar-item-title').press('Enter')
  await expect(editor).toBeHidden()
  await expect(items.first()).toHaveText('Renamed D')
  await items.first().click()
  await expect.poll(activeUrl).toBe(fixtures.url('/d'))
  expect(a).toBeGreaterThan(0)

  // Many bookmarks: the ones that do not fit are behind "»", in a native menu.
  const many: number[] = []
  for (let i = 0; i < 40; i += 1) {
    many.push(await bookmarks.add(bar, fixtures.url(`/b?${i}`), `Long bookmark title ${i}`))
  }
  await expect(items).toHaveCount(42)
  const overflow = ui.getByTestId('bookmarks-bar-overflow')
  await expect(overflow).toBeVisible()
  const hidden = await items.evaluateAll(
    (elements) =>
      elements.filter((element) => element.getAttribute('aria-hidden') === 'true').length,
  )
  expect(hidden).toBeGreaterThan(0)
  shown = await menuCount()
  await overflow.click()
  await expect.poll(menuCount).toBe(shown + 1)
  const rest = await lastMenu()
  expect(rest).toHaveLength(hidden)
  expect(rest.at(-1)?.id).toBe(`bookmark-${many.at(-1)}`)

  // Hiding from the item menu: the page gets its room back.
  shown = await menuCount()
  await items.first().click({ button: 'right' })
  await expect.poll(menuCount).toBe(shown + 1)
  await choose('bookmarks-bar-hide')
  await expect(ui.getByTestId('bookmarks-bar')).toHaveCount(0)
  await expect.poll(viewTop).toBe(hiddenTop)
})

const NETSCAPE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<DL><p>
  <DT><H3>Reading &amp; more</H3>
  <DL><p>
    <DT><A HREF="https://read.example/" ICON="data:image/png;base64,AAAA">Read &lt;this&gt;</A>
    <DT><A HREF="javascript:alert(document.cookie)">Bookmarklet</A>
  </DL><p>
  <DT><A HREF="https://top.example/">Top</A>
  <DT><A HREF="file:///etc/passwd">Local file</A>
</DL><p>
`

const today = () => {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

test('import and export bookmark files, and import from Google Chrome', async () => {
  const page = await openBookmarksPage()
  const source = join(scratch, 'import.html')
  await writeFile(source, NETSCAPE)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, source)

  await page.getByTestId('bookmarks-import').click()
  const notice = page.getByTestId('bookmarks-notice')
  await expect(notice).toHaveText(
    `Imported 2 bookmarks and 1 folder into “Imported (${today()})” on the bookmarks bar. Left out 2 items that were not web pages.`,
  )
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText(`Imported (${today()})`)
  await expect.poll(() => titles(page)).toEqual(['Reading & more', 'Top'])
  await page.getByTestId('bookmark-entry').first().getByTestId('bookmark-entry-link').click()
  await expect.poll(() => titles(page)).toEqual(['Read <this>'])

  // Export: the file main writes where the (stubbed) save dialog says.
  const target = join(scratch, 'export.html')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path })
  }, target)
  await page.getByTestId('bookmarks-export').click()
  await expect(notice).toHaveText('Exported 2 bookmarks.')
  const exported = await readFile(target, 'utf8')
  expect(exported).toContain('<H3')
  expect(exported).toContain('Reading &amp; more')
  expect(exported).toContain('HREF="https://read.example/"')
  expect(exported).not.toMatch(/javascript:|file:|ICON=/i)

  // The exported file imports back to the same structure.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, target)
  await page.getByTestId('bookmarks-import').click()
  // Both roots come back as folders (Other bookmarks is exported even when empty, as Chrome
  // does), holding the earlier import as it was.
  await expect(notice).toContainText('Imported 2 bookmarks and 4 folders')
  await expect.poll(() => titles(page)).toEqual(['Bookmarks bar', 'Other bookmarks'])
  await page.getByTestId('bookmark-entry').first().getByTestId('bookmark-entry-link').click()
  await expect.poll(() => titles(page)).toEqual([`Imported (${today()})`])
  await page.getByTestId('bookmark-entry').first().getByTestId('bookmark-entry-link').click()
  await expect.poll(() => titles(page)).toEqual(['Reading & more', 'Top'])

  // Cancelling the dialog changes nothing.
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: true, filePaths: [] })
  })
  const count = await api(page).count()
  await page.getByTestId('bookmarks-import').click()
  await expect(page.getByTestId('bookmarks-import')).toBeEnabled()
  expect(await api(page).count()).toBe(count)

  // Chrome: a profile under a temporary home folder (main reads HOME on each use).
  const home = join(scratch, 'home')
  const chrome =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      : process.platform === 'win32'
        ? join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data')
        : join(home, '.config', 'google-chrome')
  await mkdir(join(chrome, 'Default'), { recursive: true })
  await writeFile(
    join(chrome, 'Local State'),
    JSON.stringify({ profile: { info_cache: { Default: { name: 'Work person' } } } }),
  )
  await writeFile(
    join(chrome, 'Default', 'Bookmarks'),
    JSON.stringify({
      roots: {
        bookmark_bar: {
          type: 'folder',
          name: 'Bookmarks bar',
          children: [
            { type: 'url', name: 'From Chrome', url: 'https://chrome.example/' },
            { type: 'url', name: 'Script', url: 'javascript:void(0)' },
          ],
        },
        other: { type: 'folder', name: 'Other bookmarks', children: [] },
      },
    }),
  )
  await app.evaluate((_electron, dir) => {
    process.env.HOME = dir
    process.env.USERPROFILE = dir
    process.env.LOCALAPPDATA = `${dir}\\AppData\\Local`
    delete process.env.XDG_CONFIG_HOME
  }, home)
  await page.getByTestId('bookmarks-import-chrome').click()
  const chromeDialog = page.getByTestId('chrome-import-dialog')
  await expect(chromeDialog.getByTestId('chrome-import-profile')).toHaveText('Work person')
  await chromeDialog.getByTestId('chrome-import-confirm').click()
  await expect(notice).toHaveText(
    `Imported 1 bookmark and 1 folder into “Imported from Chrome (${today()})” on the bookmarks bar. Left out 1 item that was not a web page.`,
  )
  await expect(page.getByTestId('bookmark-folder-title')).toHaveText(
    `Imported from Chrome (${today()})`,
  )
  await expect.poll(() => titles(page)).toEqual(['Bookmarks bar'])

  // Only listed profiles, by name: never a path.
  const outcome = await page.evaluate(() =>
    (window as unknown as { dainamo: InternalBridge }).dainamo.bookmarks.importChrome('../Default'),
  )
  expect(outcome).toEqual({ outcome: 'not-found' })
})

test('a big folder is listed a page at a time, with "Show more"', async () => {
  const page = await openBookmarksPage()
  const { other } = await api(page).roots()
  await page.evaluate(
    async ([parent, base]) => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      for (let index = 0; index < 505; index += 1) {
        await bridge.bookmarks.add(parent, `${base}?n=${String(index)}`, `Row ${String(index)}`)
      }
    },
    [other, fixtures.url('/a')] as const,
  )
  await page
    .locator(`[data-testid="bookmark-folder-tree-item"][data-folder-id="${String(other)}"]`)
    .click()
  const rows = page.getByTestId('bookmark-entry')
  await expect(rows).toHaveCount(500)
  await expect(page.getByTestId('bookmarks-shown')).toHaveText('Showing 500 of 505')
  await page.getByTestId('bookmarks-show-more').click()
  await expect(rows).toHaveCount(505)
  await expect(rows.last().getByTestId('bookmark-entry-title')).toHaveText('Row 504')
  await expect(page.getByTestId('bookmarks-show-more')).toHaveCount(0)
})
