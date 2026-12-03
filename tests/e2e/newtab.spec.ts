import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'
import { runInActiveTab, runInTabWithUrl, tabsState } from './support/tabs'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const NEW_TAB = 'dainamo://newtab/'

let profile: string
let files: string
let fixtures: FixtureServer
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
  files = await mkdtemp(join(tmpdir(), 'dainamo-e2e-files-'))
  fixtures = await FixtureServer.start({
    '/one': '<!doctype html><title>First page</title><p>one</p>',
    '/search': '<!doctype html><title>Fixture search</title><p>results</p>',
    '/iconpage': '<!doctype html><title>Icon page</title><link rel="icon" href="/icon.png">',
    '/icon.png': { body: PNG, type: 'image/png' },
  })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
  await rm(files, { recursive: true, force: true })
})

interface Session {
  readonly launched: LaunchedApp
  readonly ui: Page
  /** The first tab, on the new-tab page. */
  readonly page: Page
}

const launch = async (): Promise<Session> => {
  const launched = await launchApp({ userDataDir: profile })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  const page = await tabPage(launched.app, NEW_TAB)
  await expect(page.getByTestId('newtab')).toBeVisible()
  return { launched, ui, page }
}

const quit = async ({ launched }: Session) => {
  running.splice(running.indexOf(launched), 1)
  await launched.close()
}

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

const activeUrl = async (ui: Page) => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)?.url
}

const titles = (page: Page) => page.getByTestId('shortcut-title').allTextContents()

/** Makes the next native open-file dialog answer `path` (or cancel, for null). */
const stubOpenDialog = (app: ElectronApplication, path: string | null) =>
  app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () =>
      Promise.resolve(
        chosen === null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [chosen] },
      )
  }, path)

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

test('a fresh profile shows the logo, the default shortcuts as letter tiles and the feature cards', async () => {
  const { page, ui } = await launch()
  // New tabs still focus the address bar (M3); the page input is reachable by click or Tab.
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('address-bar')

  await expect(page.getByRole('heading', { name: 'Dainamo Browser' })).toBeVisible()
  await expect(page.getByText('AI-FIRST BROWSING')).toBeVisible()
  expect(await titles(page)).toEqual(['YouTube', 'GitHub', 'Reddit', 'X'])
  // Nothing is fetched to decorate the page: never-visited sites get letter tiles.
  await expect(page.getByTestId('shortcut-letter')).toHaveText(['Y', 'G', 'R', 'X'])
  await expect(page.getByTestId('shortcut-add')).toBeVisible()

  const cards = page.getByTestId('feature-card')
  await expect(cards).toHaveCount(4)
  await expect(cards.getByTestId('feature-card-title')).toHaveText([
    'Ask AI',
    'Research',
    'Automate',
    'Memory',
  ])
  // Ask AI works (P2-4); Research says it works in the AI sidebar (P3-3); the later phases
  // say so. Neither is interactive: nothing in them can take focus, and no WIP badge is left.
  await expect(page.getByTestId('feature-card-ask-ai')).toBeEnabled()
  await expect(page.getByTestId('feature-card-where')).toHaveText(['In the AI sidebar'])
  await expect(page.getByTestId('feature-card-later')).toHaveText(['Coming later', 'Coming later'])
  await expect(page.getByTestId('feature-cards')).not.toContainText('WIP')
  expect(
    await page
      .locator('[data-testid="feature-card"]:not([data-available="true"])')
      .evaluateAll(
        (later) =>
          later.flatMap((card) => [
            ...card.querySelectorAll('button, a, input, [tabindex]'),
            ...(card.matches('[tabindex]') ? [card] : []),
          ]).length,
      ),
  ).toBe(0)
  await expect(page.getByTestId('wallpaper')).toHaveCount(0)
})

test('Web / Ask AI mode, Enter hints, and navigating from the new-tab page', async () => {
  const first = await launch()
  await quit(first)
  storeSetting('search.engine', {
    kind: 'custom',
    name: 'Fixture',
    template: fixtures.url('/search?q=%s'),
  })
  const { launched, ui, page } = await launch()
  await launched.app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __opened?: string[] }).__opened = opened
    shell.openExternal = (url: string) => {
      opened.push(url)
      return Promise.resolve()
    }
  })

  const input = page.getByTestId('newtab-input')
  const hint = page.getByTestId('newtab-hint-text')
  await expect(page.getByTestId('newtab-search')).toHaveAttribute('data-mode', 'web')
  await expect(page.getByTestId('newtab-mode-web')).toHaveAttribute('aria-checked', 'true')
  await expect(hint).toHaveText('Search Fixture or go to an address')
  await input.fill('example.com')
  await expect(hint).toHaveText('Go to example.com')
  await input.fill('hello world')
  await expect(hint).toHaveText('Search Fixture')

  // Ask AI hands the question to the AI sidebar instead of navigating (newtab-ai.spec.ts
  // covers it with models); without a model it waits in the sidebar's input.
  await page.getByTestId('newtab-mode-ai').click()
  await expect(page.getByTestId('newtab-search')).toHaveAttribute('data-mode', 'ai')
  await expect(page.getByTestId('newtab-mode-ai')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('newtab-ai-no-model')).toBeVisible()
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  // Main takes questions only from a focused window; e2e windows may lack the OS focus.
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => true
  })
  await input.press('Enter')
  await expect(page.getByTestId('newtab-ai-note')).toHaveAttribute('data-outcome', 'no-model')
  await expect(ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect(ui.getByTestId('chat-input')).toHaveValue('hello world')
  expect(await activeUrl(ui)).toBe(NEW_TAB)

  // Unopenable input is refused by main, and the page says so.
  await page.getByTestId('newtab-mode-web').click()
  await input.fill('file:///etc/hosts')
  await input.press('Enter')
  await expect(page.getByTestId('newtab-error')).toHaveText('This address can’t be opened')
  // A typed external link opens its app directly, as from the address bar.
  await input.fill('mailto:someone@example.com')
  await input.press('Enter')
  await expect
    .poll(() => launched.app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []))
    .toEqual(['mailto:someone@example.com'])
  expect(await activeUrl(ui)).toBe(NEW_TAB)

  // A search goes to the configured engine, in this tab.
  await input.fill('hello world')
  await input.press('Enter')
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/search?q=hello%20world'))
  expect((await tabsState(ui)).tabs).toHaveLength(1)

  // A URL loads in the current tab, and back returns to the new-tab page.
  await ui.getByTestId('back-button').click()
  await expect.poll(() => activeUrl(ui)).toBe(NEW_TAB)
  const again = await tabPage(launched.app, NEW_TAB)
  await again.getByTestId('newtab-input').fill(fixtures.url('/one'))
  await again.getByTestId('newtab-input').press('Enter')
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/one'))
  expect((await tabsState(ui)).tabs).toHaveLength(1)
})

test('add, edit, reorder and remove shortcuts; they persist and open like links', async () => {
  const { launched, ui, page } = await launch()

  // Add: a non-web address is refused by the dialog, and by main if sent directly.
  await page.getByTestId('shortcut-add').click()
  const dialog = page.getByTestId('shortcut-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('shortcut-dialog-title').fill('Fixture')
  await dialog.getByTestId('shortcut-dialog-url').fill('javascript:alert(1)')
  await dialog.getByTestId('shortcut-dialog-save').click()
  await expect(dialog.getByTestId('shortcut-dialog-error')).toBeVisible()
  const direct = await page.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => 'allowed',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
    return [
      await outcome(bridge.shortcuts.add({ url: 'file:///etc/hosts', title: '' })),
      await outcome(bridge.shortcuts.add({ url: 'dainamo://settings/', title: '' })),
    ]
  })
  expect(direct).toEqual([
    expect.stringContaining('[invalid-request]'),
    expect.stringContaining('[invalid-request]'),
  ])
  await dialog.getByTestId('shortcut-dialog-url').fill(fixtures.url('/one'))
  await dialog.getByTestId('shortcut-dialog-save').click()
  await expect(dialog).toBeHidden()
  expect(await titles(page)).toEqual(['YouTube', 'GitHub', 'Reddit', 'X', 'Fixture'])

  // Edit the name, then move it left twice with the dialog's keyboard-accessible controls.
  const fixture = page.getByTestId('shortcut').last()
  await fixture.hover()
  await fixture.getByTestId('shortcut-edit').click()
  await expect(dialog.getByTestId('shortcut-dialog-position')).toHaveText('Position 5 of 5')
  await dialog.getByTestId('shortcut-move-left').click()
  await dialog.getByTestId('shortcut-move-left').click()
  await expect(dialog.getByTestId('shortcut-dialog-position')).toHaveText('Position 3 of 5')
  await dialog.getByTestId('shortcut-dialog-title').fill('My fixture')
  await dialog.getByTestId('shortcut-dialog-save').click()
  await expect(dialog).toBeHidden()
  expect(await titles(page)).toEqual(['YouTube', 'GitHub', 'My fixture', 'Reddit', 'X'])

  // Drag X onto YouTube.
  await page.getByTestId('shortcut').nth(4).dragTo(page.getByTestId('shortcut').nth(0))
  await expect.poll(() => titles(page)).toEqual(['X', 'YouTube', 'GitHub', 'My fixture', 'Reddit'])

  // A drag that did not start on this page (another window can drag any data type over it)
  // moves nothing, even if it carries a shortcut id.
  const moved = await page.evaluate(() => {
    const tiles = document.querySelectorAll('[data-testid="shortcut"]')
    const target = tiles[0]
    const last = tiles[tiles.length - 1]
    if (target === undefined || last === undefined) return 'no tiles'
    const data = new DataTransfer()
    data.setData('application/x-dainamo-shortcut', last.getAttribute('data-shortcut-id') ?? '')
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data })
    target.dispatchEvent(over)
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })
    target.dispatchEvent(drop)
    return over.defaultPrevented || drop.defaultPrevented ? 'accepted' : 'ignored'
  })
  expect(moved).toBe('ignored')
  await page.waitForTimeout(200)
  expect(await titles(page)).toEqual(['X', 'YouTube', 'GitHub', 'My fixture', 'Reddit'])

  // Remove GitHub.
  const github = page.getByTestId('shortcut').nth(2)
  await github.hover()
  await github.getByTestId('shortcut-edit').click()
  await dialog.getByTestId('shortcut-dialog-remove').click()
  await expect(dialog).toBeHidden()
  expect(await titles(page)).toEqual(['X', 'YouTube', 'My fixture', 'Reddit'])

  // Everything is stored in main.
  await page.reload()
  await expect.poll(() => titles(page)).toEqual(['X', 'YouTube', 'My fixture', 'Reddit'])

  // Cmd/Ctrl+click opens a background tab; a click opens in this tab.
  const link = page.getByTestId('shortcut-link').nth(2)
  await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toEqual([NEW_TAB, fixtures.url('/one')])
  expect(await activeUrl(ui)).toBe(NEW_TAB)
  await link.click()
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/one'))

  // Removing all of them leaves an empty list across a restart: defaults are installed once.
  await ui.evaluate(() => window.dainamo.tabs.create())
  const fresh = await tabPage(launched.app, NEW_TAB)
  await fresh.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    for (const { id } of await bridge.shortcuts.list()) await bridge.shortcuts.remove(id)
  })
  await quit({ launched, ui, page })
  const next = await launch()
  await expect(next.page.getByTestId('shortcut-add')).toBeVisible()
  await expect(next.page.getByTestId('shortcut')).toHaveCount(0)
})

test('shortcuts show the stored favicon of a visited page, and letter tiles otherwise', async () => {
  const { ui, page } = await launch()
  const iconPage = fixtures.url('/iconpage')
  await ui.evaluate((url) => window.dainamo.tabs.create({ url, active: false }), iconPage)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((t) => t.url === iconPage)?.favicon)
    .toMatch(/^data:image\/png;base64,/)

  await page.evaluate(async (url) => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    await bridge.shortcuts.add({ url, title: 'With icon' })
  }, iconPage)
  await page.reload()
  const tile = page.getByTestId('shortcut').filter({ hasText: 'With icon' })
  await expect(tile.getByTestId('shortcut-favicon')).toBeVisible()
  expect(
    await tile
      .getByTestId('shortcut-favicon')
      .evaluate((image) => (image as HTMLImageElement).naturalWidth),
  ).toBe(1)
  await expect(tile.getByTestId('shortcut-letter')).toHaveCount(0)
  await expect(
    page.getByTestId('shortcut').filter({ hasText: 'GitHub' }).getByTestId('shortcut-letter'),
  ).toHaveText('G')

  // Pointing a letter tile at the visited page shows its icon at once (no stale fallback).
  const github = page.getByTestId('shortcut').filter({ hasText: 'GitHub' })
  await github.hover()
  await github.getByTestId('shortcut-edit').click()
  await page.getByTestId('shortcut-dialog-url').fill(iconPage)
  await page.getByTestId('shortcut-dialog-save').click()
  await expect(github.getByTestId('shortcut-favicon')).toBeVisible()
  await expect(github.getByTestId('shortcut-letter')).toHaveCount(0)
})

test('customization toggles hide their sections and persist', async () => {
  const { launched, page } = await launch()
  await page.getByTestId('customize-button').click()
  const panel = page.getByTestId('customize-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('toggle-shortcuts')).toHaveAttribute('aria-checked', 'true')
  await expect(panel.getByTestId('toggle-ai')).toHaveAttribute('aria-checked', 'true')
  // Off by default, and there is no image to show yet.
  await expect(panel.getByTestId('toggle-wallpaper')).toHaveAttribute('aria-checked', 'false')
  await expect(panel.getByTestId('toggle-wallpaper')).toBeDisabled()

  await panel.getByTestId('toggle-shortcuts').click()
  await expect(page.getByTestId('shortcuts')).toHaveCount(0)
  await panel.getByTestId('toggle-ai').click()
  await expect(page.getByTestId('feature-cards')).toHaveCount(0)
  await expect(page.getByTestId('newtab-mode-ai')).toHaveCount(0)
  await expect(page.getByTestId('newtab-search')).toHaveAttribute('data-mode', 'web')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await page.reload()
  await expect(page.getByTestId('newtab-search')).toBeVisible()
  await expect(page.getByTestId('shortcuts')).toHaveCount(0)
  await expect(page.getByTestId('feature-cards')).toHaveCount(0)

  // …across restarts too, and turning them back on restores the sections.
  await quit({ launched, ui: page, page })
  const next = await launch()
  await expect(next.page.getByTestId('newtab-search')).toBeVisible()
  await expect(next.page.getByTestId('shortcuts')).toHaveCount(0)
  await next.page.getByTestId('customize-button').click()
  await next.page.getByTestId('toggle-shortcuts').click()
  await next.page.getByTestId('toggle-ai').click()
  await expect(next.page.getByTestId('shortcut')).toHaveCount(4)
  await expect(next.page.getByTestId('feature-card')).toHaveCount(4)
  await expect(next.page.getByTestId('newtab-mode-ai')).toBeVisible()
})

test('a chosen wallpaper is copied into the profile, survives a restart, hides and is removed', async () => {
  const wallpaperFile = join(profile, 'profile', 'wallpaper', 'image')
  const { launched, page } = await launch()
  await page.getByTestId('customize-button').click()
  const panel = page.getByTestId('customize-panel')

  // Cancelling the dialog changes nothing.
  await stubOpenDialog(launched.app, null)
  await panel.getByTestId('wallpaper-choose').click()
  await expect(panel.getByTestId('wallpaper-remove')).toHaveCount(0)

  // A file that only claims to be an image is refused by its bytes.
  const fake = join(files, 'fake.png')
  await writeFile(fake, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  await stubOpenDialog(launched.app, fake)
  await panel.getByTestId('wallpaper-choose').click()
  await expect(panel.getByTestId('wallpaper-message')).toContainText('not a PNG, JPEG, WebP')
  expect(await exists(wallpaperFile)).toBe(false)
  await expect(page.getByTestId('wallpaper')).toHaveCount(0)

  const image = join(files, 'photo.png')
  await writeFile(image, PNG)
  await stubOpenDialog(launched.app, image)
  await panel.getByTestId('wallpaper-choose').click()
  await expect(panel.getByTestId('wallpaper-remove')).toBeVisible()
  await expect(panel.getByTestId('toggle-wallpaper')).toHaveAttribute('aria-checked', 'true')
  const wallpaper = page.getByTestId('wallpaper')
  await expect(wallpaper).toBeVisible()
  await expect
    .poll(() => wallpaper.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBe(1)
  // A copy: the original can go away.
  await rm(image)
  expect(await exists(wallpaperFile)).toBe(true)

  // Served same-origin, locked down, never cached stale.
  const served = (query: string) =>
    page.evaluate(async (search) => {
      const response = await fetch(`/_wallpaper${search}`)
      return [
        response.status,
        response.headers.get('content-type'),
        response.headers.get('content-security-policy'),
        response.headers.get('cache-control'),
        response.headers.get('x-content-type-options'),
      ]
    }, query)
  expect(await served('')).toEqual([
    200,
    'image/png',
    "default-src 'none'; sandbox",
    'no-cache',
    'nosniff',
  ])
  // The current version's URL names these exact bytes and may be cached for good; a stale
  // version may not.
  const version = await page.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    return (await bridge.newTab.getPreferences()).wallpaper?.version ?? ''
  })
  expect(version).toMatch(/^[0-9a-f]{16}$/)
  await expect(wallpaper).toHaveAttribute('src', `/_wallpaper?v=${version}`)
  expect((await served(`?v=${version}`))[3]).toBe('private, max-age=31536000, immutable')
  expect((await served('?v=0000000000000000'))[3]).toBe('no-cache')

  await quit({ launched, ui: page, page })
  const next = await launch()
  await expect(next.page.getByTestId('wallpaper')).toBeVisible()

  // Hiding keeps the file; removing deletes it.
  await next.page.getByTestId('customize-button').click()
  await next.page.getByTestId('toggle-wallpaper').click()
  await expect(next.page.getByTestId('wallpaper')).toHaveCount(0)
  expect(await exists(wallpaperFile)).toBe(true)
  await next.page.getByTestId('wallpaper-remove').click()
  await expect(next.page.getByTestId('wallpaper-remove')).toHaveCount(0)
  expect(await exists(wallpaperFile)).toBe(false)
  await expect(next.page.getByTestId('toggle-wallpaper')).toBeDisabled()
})

test('web pages and other internal pages cannot use the new-tab APIs or read the wallpaper', async () => {
  const { launched, ui, page } = await launch()
  const image = join(files, 'photo.png')
  await writeFile(image, PNG)
  await stubOpenDialog(launched.app, image)
  await page.getByTestId('customize-button').click()
  await page.getByTestId('wallpaper-choose').click()
  await expect(page.getByTestId('wallpaper')).toBeVisible()

  /** Loads `<origin>/_wallpaper` as an image; resolves 'loaded' or 'error'. */
  const imageProbe = (origin: string) =>
    `new Promise((resolve) => {
      const image = new Image()
      image.onload = () => resolve('loaded')
      image.onerror = () => resolve('error')
      image.src = ${JSON.stringify(origin)} + '/_wallpaper'
    })`

  // A web page has no bridge, and cannot load or fetch the wallpaper.
  await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/one'))
  await expect.poll(() => activeUrl(ui)).toBe(fixtures.url('/one'))
  expect(await runInActiveTab(launched.app, 'typeof window.dainamo')).toBe('undefined')
  expect(await runInActiveTab(launched.app, imageProbe('dainamo://newtab'))).toBe('error')
  expect(
    await runInActiveTab(
      launched.app,
      `fetch('dainamo://newtab/_wallpaper').then(() => 'read', () => 'blocked')`,
    ),
  ).toBe('blocked')
  // The same probe loads from the new-tab page, so the web-page probe above is real.
  expect(await runInTabWithUrl(launched.app, NEW_TAB, imageProbe(''))).toBe('loaded')

  // Other internal pages are refused by main, and are not served the wallpaper.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://downloads/' }))
  const downloads = await tabPage(launched.app, 'dainamo://downloads/')
  // Nor can they load the new-tab page's image cross-host (their CSP allows only 'self'),
  // not even the settings page, which shares the customization channels (D-025).
  expect(
    await runInTabWithUrl(launched.app, 'dainamo://downloads/', imageProbe('dainamo://newtab')),
  ).toBe('error')
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/' }))
  await tabPage(launched.app, 'dainamo://settings/')
  expect(
    await runInTabWithUrl(launched.app, 'dainamo://settings/', imageProbe('dainamo://newtab')),
  ).toBe('error')
  const attempts = await downloads.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const outcome = (promise: Promise<unknown>) =>
      promise.then(
        () => 'allowed',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
    return {
      navigate: await outcome(bridge.newTab.navigate('example.com')),
      preferences: await outcome(bridge.newTab.getPreferences()),
      set: await outcome(bridge.newTab.setPreference('newTab.showWallpaper', false)),
      choose: await outcome(bridge.newTab.chooseWallpaper()),
      remove: await outcome(bridge.newTab.removeWallpaper()),
      list: await outcome(bridge.shortcuts.list()),
      add: await outcome(bridge.shortcuts.add({ url: 'https://a.example/', title: '' })),
      engine: await outcome(bridge.search.getEngine()),
      // Only dainamo://newtab serves the image; elsewhere the path is just a page route.
      wallpaper: (await fetch('/_wallpaper')).headers.get('content-type'),
    }
  })
  const { wallpaper, ...calls } = attempts
  for (const result of Object.values(calls)) expect(result).toContain('[forbidden]')
  expect(wallpaper).toBe('text/html; charset=utf-8')
})
