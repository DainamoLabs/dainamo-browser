import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { activeTabContentsId } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { printCalls, stubPrinting } from './support/print-stub'
import { runInActiveTab, tabsState } from './support/tabs'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let profile: string
let folder: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

/** Writes a setting into the profile database (the app must not be running). */
const storeSetting = (key: string, value: unknown) => {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    db.prepare(
      `INSERT INTO settings VALUES (?, ?, 1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run(key, JSON.stringify(value))
  } finally {
    db.close()
  }
}

test.beforeEach(async () => {
  profile = await createProfileDir()
  folder = await mkdtemp(join(tmpdir(), 'dainamo-e2e-menu-downloads-'))
  fixtures = await FixtureServer.start({
    '/links': `<!doctype html><title>Links</title>
      <style>a, img, p, input, textarea { display: block; margin: 8px; font: 16px sans-serif }</style>
      <a id="web" href="/target">a web link</a>
      <a id="js" href="javascript:alert(1)">a script link</a>
      <a id="internal" href="dainamo://settings/">an internal link</a>
      <a id="file" href="file:///etc/passwd">a file link</a>
      <p id="text">cheap flights to lisbon</p>
      <img id="image" src="/cat.png" width="80" height="80">
      <input id="field" value="some text">
      <div style="height: 400px"></div>
      <script>
        // A page that tries to spend the download budget the moment a menu opens.
        addEventListener('contextmenu', () => {
          if (location.search !== '?greedy') return
          for (let i = 0; i < 4; i += 1) {
            const link = document.createElement('a')
            link.href = '/files/junk'
            link.download = ''
            document.body.append(link)
            link.click()
          }
        })
      </script>`,
    '/target': '<!doctype html><title>Target</title><p>target</p><div style="height:200px"></div>',
    '/other': '<!doctype html><title>Other</title><p>other</p>',
    '/search': '<!doctype html><title>Fixture search</title><p>results</p>',
    '/cat.png': { body: PNG, type: 'image/png' },
    '/files/junk': {
      body: 'junk',
      type: 'application/octet-stream',
      headers: { 'Content-Disposition': 'attachment; filename="junk.bin"' },
    },
  })
  // A first run creates the profile; the settings are written before the real run.
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  storeSetting('search.engine', {
    kind: 'custom',
    name: 'Fixture & Co',
    template: fixtures.url('/search?q=%s'),
  })
  storeSetting('downloads.directory', folder)
  launched = await launchApp({ userDataDir: profile })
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
  await rm(profile, { recursive: true, force: true })
  await rm(folder, { recursive: true, force: true })
})

interface ShownItem {
  readonly id: string | null
  readonly label: string
  readonly enabled: boolean
}

const menuCount = () =>
  app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0)

/** The items of the last menu shown (separators as '-'). */
const lastMenu = () =>
  app.evaluate((): ShownItem[] => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    return (menu?.items ?? []).map((item) =>
      item.type === 'separator'
        ? { id: '-', label: '', enabled: false }
        : { id: item.id, label: item.label, enabled: item.enabled },
    )
  })

const ids = (items: readonly ShownItem[]) => items.map((item) => item.id)
/**
 * The ids of the menu's first group. A right click on text selects the word under it on
 * macOS, which adds the selection's group (Copy, Search) further down.
 */
const firstGroup = (items: readonly ShownItem[]) => {
  const all = ids(items)
  const end = all.indexOf('-')
  return end === -1 ? all : all.slice(0, end)
}

/** Runs an item of the last menu shown, as choosing it would. */
const choose = (id: string) =>
  app.evaluate((_electron, itemId) => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    const item = menu?.items.find((candidate) => candidate.id === itemId)
    if (item === undefined) throw new Error(`no menu item ${itemId}`)
    // Typed as Function in Electron's typings.
    const click = item.click as () => void
    click()
  }, id)

/** Right-clicks the middle of `selector` in the active tab, the way the OS delivers it. */
const rightClick = async (selector: string) => {
  const before = await menuCount()
  const point = await runInActiveTab<{ x: number; y: number }>(
    app,
    `(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: Math.round(box.left + Math.min(box.width / 2, 20)), y: Math.round(box.top + box.height / 2) }
    })()`,
  )
  const contentsId = await activeTabContentsId(app)
  await app.evaluate(
    ({ webContents }, { id, x, y }) => {
      const contents = webContents.fromId(id)
      if (contents === undefined) throw new Error(`no webContents ${id}`)
      contents.sendInputEvent({ type: 'mouseDown', x, y, button: 'right', clickCount: 1 })
      contents.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 })
    },
    { id: contentsId, ...point },
  )
  await expect.poll(menuCount).toBe(before + 1)
  return lastMenu()
}

const activeTab = async () => {
  const state = await tabsState(ui)
  const index = state.tabs.findIndex((candidate) => candidate.id === state.activeTabId)
  const tab = state.tabs[index]
  if (tab === undefined) throw new Error('no active tab')
  return { tab, index, tabs: state.tabs }
}

const visit = async (path: string) => {
  const { tab } = await activeTab()
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    tab.id,
    fixtures.url(path),
  ] as const)
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url(path))
  await expect.poll(async () => (await activeTab()).tab.isLoading).toBe(false)
}

/** Keeps the user's clipboard around a test that writes to it. */
const withClipboard = async (run: () => Promise<void>) => {
  const saved = await app.evaluate(({ clipboard }) => clipboard.readText())
  try {
    await run()
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved)
  }
}

/** The page's own downloads that completed (partial files excluded). */
const junkIn = async (dir: string) =>
  (await readdir(dir)).filter((name) => name.startsWith('junk') && !name.endsWith('-partial'))

const clipboardText = () => app.evaluate(({ clipboard }) => clipboard.readText())

// Unpackaged e2e runs show Inspect last (development only).
const INSPECT = ['-', 'inspect']

test('links: open in a background tab to the right, copy, and never open unsafe targets', async () => {
  await visit('/links')
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'about:blank', active: false }))
  await expect(ui.getByTestId('tab')).toHaveCount(2)

  const menu = await rightClick('#web')
  expect(firstGroup(menu)).toEqual(['open-link', 'copy-link'])
  expect(ids(menu).slice(-2)).toEqual(INSPECT)
  await choose('open-link')
  await expect.poll(async () => (await activeTab()).tabs.length).toBe(3)
  const { tab, index, tabs } = await activeTab()
  // Next to the page's tab, in the background.
  expect(tab.url).toBe(fixtures.url('/links'))
  expect(index).toBe(0)
  await expect.poll(async () => (await tabsState(ui)).tabs[1]?.url).toBe(fixtures.url('/target'))
  expect(tabs[2]?.url).toBe('about:blank')

  for (const selector of ['#js', '#internal', '#file']) {
    expect(firstGroup(await rightClick(selector)), selector).toEqual(['copy-link'])
  }

  await withClipboard(async () => {
    await rightClick('#web')
    await choose('copy-link')
    await expect.poll(clipboardText).toBe(fixtures.url('/target'))
    // Copying is fine for links the menu will not open: it is only text.
    await rightClick('#internal')
    await choose('copy-link')
    await expect.poll(clipboardText).toBe('dainamo://settings/')
    // Chromium itself hands main a script link as about:blank#blocked.
    await rightClick('#js')
    await choose('copy-link')
    await expect.poll(clipboardText).toBe('about:blank#blocked')
  })
})

test('images: open, save through the download pipeline (despite a greedy page), copy', async () => {
  await visit('/links?greedy')
  const menu = await rightClick('#image')
  expect(ids(menu)).toEqual([
    'open-image',
    'save-image',
    'copy-image',
    'copy-image-address',
    ...INSPECT,
  ])
  expect(menu.find((item) => item.id === 'save-image')?.label).toBe('Save Image')

  // The page's contextmenu listener has started downloads and spent the tab's budget by now.
  await expect.poll(async () => (await junkIn(folder)).length).toBe(3)
  await choose('save-image')
  // Saved by the download pipeline into the configured folder, not refused by the budget.
  await expect.poll(async () => (await readdir(folder)).includes('cat.png')).toBe(true)
  expect(await readFile(join(folder, 'cat.png'))).toEqual(PNG)
  // The page got no more downloads out of it.
  expect(await junkIn(folder)).toHaveLength(3)

  await rightClick('#image')
  await choose('open-image')
  await expect.poll(async () => (await activeTab()).tabs[1]?.url).toBe(fixtures.url('/cat.png'))
  expect((await activeTab()).index).toBe(0)

  await withClipboard(async () => {
    await rightClick('#image')
    await choose('copy-image-address')
    await expect.poll(clipboardText).toBe(fixtures.url('/cat.png'))
    await rightClick('#image')
    await choose('copy-image')
    await expect
      .poll(() =>
        app.evaluate(async ({ clipboard }) =>
          (await clipboard.read()).flatMap((item) => item.types),
        ),
      )
      .toContain('image/png')
  })
})

test('selections: copy and search the configured engine in a background tab', async () => {
  await visit('/links')
  await runInActiveTab(app, `getSelection().selectAllChildren(document.getElementById('text'))`)
  const menu = await rightClick('#text')
  // P2-3: the selection's AI actions sit in a submenu of their own (D-123).
  expect(ids(menu)).toEqual(['copy', '-', 'search', '-', 'ai-selection', ...INSPECT])
  // The engine's name and the selection are page or user text: '&' is escaped for the menu.
  expect(menu.find((item) => item.id === 'search')?.label).toBe(
    'Search Fixture && Co for “cheap flights to lisbon”',
  )
  await choose('search')
  await expect.poll(async () => (await activeTab()).tabs.length).toBe(2)
  await expect
    .poll(() => fixtures.requests.find((request) => request.path === '/search') !== undefined)
    .toBe(true)
  await expect
    .poll(async () => (await activeTab()).tabs[1]?.url)
    .toBe(fixtures.url('/search?q=cheap%20flights%20to%20lisbon'))
  expect((await activeTab()).index).toBe(0)

  await withClipboard(async () => {
    await rightClick('#text')
    await choose('copy')
    await expect.poll(clipboardText).toBe('cheap flights to lisbon')
  })
})

test('fields: edit commands follow the edit flags', async () => {
  await visit('/links')
  await runInActiveTab(app, `document.getElementById('field').focus()`)
  const menu = await rightClick('#field')
  expect(ids(menu).slice(0, 8)).toEqual([
    'undo',
    'redo',
    '-',
    'cut',
    'copy',
    'paste',
    'paste-and-match-style',
    'select-all',
  ])
  expect(ids(menu).slice(-2)).toEqual(INSPECT)
  expect(menu.find((item) => item.id === 'select-all')?.enabled).toBe(true)
  expect(menu.find((item) => item.id === 'undo')?.enabled).toBe(false)
  await choose('select-all')
  await expect
    .poll(() =>
      runInActiveTab(
        app,
        `(() => { const f = document.getElementById('field'); return [f.selectionStart, f.selectionEnd] })()`,
      ),
    )
    .toEqual([0, 9])

  // Spell checking is on in every session on macOS only (D-038). Elsewhere it is off; that
  // Windows and Linux then start no dictionary download is not verified.
  const spelling = await app.evaluate(({ session }) => [
    session.defaultSession.isSpellCheckerEnabled(),
    session.fromPartition('persist:browsing').isSpellCheckerEnabled(),
  ])
  expect(spelling).toEqual(process.platform === 'darwin' ? [true, true] : [false, false])
  // Spelling suggestions (macOS only, D-038) are covered by unit tests of the menu builder:
  // in the test environment Chromium reported no misspelled words at all, even in a bare
  // Electron window, so the OS spell checker could not be exercised end to end.
})

test('the page menu: back, forward, reload, and nothing runs on a page that changed', async () => {
  await stubPrinting(app)
  await visit('/other')
  await visit('/links')
  const menu = await rightClick('div')
  expect(ids(menu)).toEqual([
    'back',
    'forward',
    'reload',
    '-',
    'print',
    '-',
    'ai-summarize',
    ...INSPECT,
  ])
  expect(menu.map((item) => item.enabled).slice(0, 3)).toEqual([true, false, true])

  // The menu was opened on /links; by the time Reload is chosen the tab shows /target.
  const reloadsOf = (path: string) => fixtures.requests.filter((r) => r.path === path).length
  await visit('/target')
  const before = reloadsOf('/target')
  await choose('reload')
  await choose('print')
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(reloadsOf('/target')).toBe(before)
  expect(await printCalls(app)).toEqual([])

  // On the page it was opened for, Back works.
  await rightClick('div')
  await choose('back')
  await expect.poll(async () => (await activeTab()).tab.url).toBe(fixtures.url('/links'))
})

test('the browser UI: an edit menu for its fields, and the tab strip menu', async () => {
  await ui.getByTestId('address-bar').click({ button: 'right' })
  await expect.poll(menuCount).toBe(1)
  expect(ids(await lastMenu())).toEqual([
    'undo',
    'redo',
    '-',
    'cut',
    'copy',
    'paste',
    'paste-and-match-style',
    'select-all',
  ])

  // Four tabs; close the ones right of the second, then all others.
  await visit('/links')
  for (const path of ['/other', '/target', '/search']) {
    await ui.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      fixtures.url(path),
    )
  }
  await expect(ui.getByTestId('tab')).toHaveCount(4)
  await ui.getByTestId('tab').nth(1).click({ button: 'right' })
  await expect.poll(menuCount).toBe(2)
  const strip = await lastMenu()
  expect(ids(strip)).toEqual([
    'new-tab-to-right',
    // D7: groups (no other group yet, so no "Add Tab to Group") and per-site mute.
    'new-group',
    // P3-4 (D-150): asks the default model to group the window's ungrouped tabs.
    'organize-tabs',
    '-',
    'reload',
    'duplicate',
    'move-to-new-window',
    'pin',
    'mute',
    'mute-site',
    '-',
    'close',
    'close-others',
    'close-to-right',
    '-',
    'reopen-closed',
  ])
  // Right-clicking a tab does not select it.
  expect((await activeTab()).index).toBe(0)
  await choose('close-to-right')
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  // A background tab reports its URL once its first navigation starts (slower on CI).
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toEqual([fixtures.url('/links'), fixtures.url('/other')])

  await ui.getByTestId('tab').nth(1).click({ button: 'right' })
  await expect.poll(menuCount).toBe(3)
  await choose('duplicate')
  await expect(ui.getByTestId('tab')).toHaveCount(3)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toEqual([fixtures.url('/links'), fixtures.url('/other'), fixtures.url('/other')])

  await ui.getByTestId('tab').nth(0).click({ button: 'right' })
  await expect.poll(menuCount).toBe(4)
  await choose('close-others')
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  expect((await tabsState(ui)).tabs[0]?.url).toBe(fixtures.url('/links'))

  await ui.getByTestId('tab').nth(0).click({ button: 'right' })
  await expect.poll(menuCount).toBe(5)
  expect((await lastMenu()).find((item) => item.id === 'reopen-closed')?.enabled).toBe(true)
  await choose('reopen-closed')
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await ui.getByTestId('tab').nth(0).click({ button: 'right' })
  await expect.poll(menuCount).toBe(6)
  await choose('new-tab-to-right')
  await expect(ui.getByTestId('tab')).toHaveCount(3)
  await expect.poll(async () => (await tabsState(ui)).tabs[1]?.url).toBe('dainamo://newtab/')
})
