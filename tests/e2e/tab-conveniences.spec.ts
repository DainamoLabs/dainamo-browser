import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUiContentsId, PRIMARY, pressKey } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabsState } from './support/tabs'

let profile: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

const withDatabase = <T>(run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'))
  try {
    return run(db)
  } finally {
    db.close()
  }
}

/** Native menus cannot be clicked from Playwright: record each menu instead of showing it. */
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

const lastMenuIds = () =>
  app.evaluate(() =>
    ((globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)?.items ?? []).map((item) =>
      item.type === 'separator' ? '-' : item.id,
    ),
  )

/** Opens tab `index`'s menu and runs item `id`, as choosing it would. */
const tabMenu = async (index: number, id: string) => {
  const before = await menuCount()
  await ui.getByTestId('tab').nth(index).click({ button: 'right' })
  await expect.poll(menuCount).toBe(before + 1)
  await app.evaluate((_electron, itemId) => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    const item = menu?.items.find((candidate) => candidate.id === itemId)
    if (item === undefined) throw new Error(`no menu item ${itemId}`)
    const click = item.click as () => void
    click()
  }, id)
}

const start = async () => {
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).not.toHaveCount(0)
  await captureMenus(app)
}

const urls = async () => (await tabsState(ui)).tabs.map((tab) => tab.url)

/** Waits until main has the tabs at `expected` and the strip shows them in that order. */
const expectUrls = async (expected: readonly string[]) => {
  await expect.poll(urls).toEqual(expected)
  const ids = (await tabsState(ui)).tabs.map((tab) => String(tab.id))
  await expect
    .poll(() =>
      ui
        .getByTestId('tab')
        .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-tab-id'))),
    )
    .toEqual(ids)
}
const pinned = async () =>
  (await tabsState(ui)).tabs.filter((tab) => tab.isPinned).map((tab) => tab.url)

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start({
    '/a': '<!doctype html><title>Page A</title><p>a</p>',
    '/b': '<!doctype html><title>Page B</title><p>b</p>',
    '/c': '<!doctype html><title>Page C</title><p>c</p>',
    '/d': '<!doctype html><title>Page D</title><p>d</p>',
  })
  // Restore the session on start (the pinned tabs' persistence is tested across a restart).
  const first = await launchApp({ userDataDir: profile })
  await browserUi(first.app)
  await first.close()
  withDatabase((db) => {
    db.prepare(
      `INSERT INTO settings VALUES ('startup.behavior', '"restore"', 1)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run()
  })
  await start()
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
})

const openFour = async () => {
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    first.id,
    fixtures.url('/a'),
  ] as const)
  for (const path of ['/b', '/c', '/d']) {
    await ui.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      fixtures.url(path),
    )
  }
  await expectUrls(['/a', '/b', '/c', '/d'].map((path) => fixtures.url(path)))
}

test('pinned tabs stay left, compact, apart from others, and survive a restart', async () => {
  await openFour()
  const [a, b, c, d] = ['/a', '/b', '/c', '/d'].map((path) => fixtures.url(path)) as [
    string,
    string,
    string,
    string,
  ]

  // Pinning C moves it to the left, after the pinned tabs; it shows only its icon.
  await tabMenu(2, 'pin')
  await expectUrls([c, a, b, d])
  await expect.poll(pinned).toEqual([c])
  const tab = ui.locator('[data-testid="tab"][data-pinned="true"]')
  await expect(tab).toHaveCount(1)
  await expect(tab.getByTestId('tab-title')).toHaveCount(0)
  await expect(tab.getByTestId('tab-close')).toHaveCount(0)
  await expect(tab).toHaveAttribute('aria-label', 'Page C (pinned)')
  expect((await tab.boundingBox())?.width).toBe(40)

  await tabMenu(3, 'pin')
  await expectUrls([c, d, a, b])
  await expect(lastMenuIds()).resolves.toContain('pin')
  await tabMenu(0, 'unpin')
  // Unpinning puts the tab first among the unpinned ones.
  await expectUrls([d, c, a, b])
  await expect.poll(pinned).toEqual([d])

  // Pin by drag (D-064): a tab dropped before a pinned tab is pinned, one dropped after an
  // unpinned tab is not, and one dropped between the two keeps its state.
  const ids = (await tabsState(ui)).tabs.map((t) => t.id)
  await ui.evaluate((id) => window.dainamo.tabs.move(id, 0), ids[3] ?? 0)
  await expectUrls([b, d, c, a])
  await expect.poll(pinned).toEqual([b, d])
  await ui.evaluate((id) => window.dainamo.tabs.move(id, 2), ids[3] ?? 0)
  await expectUrls([d, c, b, a])
  await expect.poll(pinned).toEqual([d])
  await ui.evaluate((id) => window.dainamo.tabs.move(id, 1), ids[3] ?? 0)
  await expectUrls([d, b, c, a])
  await expect.poll(pinned).toEqual([d])

  // Close others and close to the right keep pinned tabs.
  await tabMenu(2, 'close-to-right')
  await expectUrls([d, b, c])
  await tabMenu(2, 'close-others')
  await expectUrls([d, c])

  // Cmd/Ctrl+1 counts the pinned tab: it selects it.
  await ui.evaluate((id) => window.dainamo.tabs.activate(id), ids[1] ?? 0)
  await pressKey(app, await browserUiContentsId(app), '1', [PRIMARY])
  await expect
    .poll(async () => {
      const state = await tabsState(ui)
      return state.tabs.find((t) => t.id === state.activeTabId)?.url
    })
    .toBe(d)

  // The pinned flag is saved with the session and restored.
  await expect
    .poll(() =>
      withDatabase(
        (db) =>
          db.prepare('SELECT pinned FROM session_tabs ORDER BY position').all() as {
            pinned: number
          }[],
      ).map((row) => row.pinned),
    )
    .toEqual([1, 0])
  await launched.close()
  await start()
  await expectUrls([d, c])
  await expect.poll(pinned).toEqual([d])

  // C is restored but not loaded yet (D is active): muting it is kept until it loads.
  const contentsOf = (url: string) =>
    app.evaluate(({ webContents }, target) => {
      const contents = webContents.getAllWebContents().find((wc) => wc.getURL() === target)
      return contents === undefined ? 'none' : contents.isAudioMuted()
    }, url)
  await expect(contentsOf(c)).resolves.toBe('none')
  await tabMenu(1, 'mute')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((t) => t.isMuted))
    .toEqual([false, true])
  await ui.evaluate(
    (id) => window.dainamo.tabs.activate(id),
    (await tabsState(ui)).tabs[1]?.id ?? 0,
  )
  await expect.poll(() => contentsOf(c)).toBe(true)

  // Closing a pinned tab works (Cmd/Ctrl+W too, D-055) and reopening it pins it again.
  await tabMenu(0, 'close')
  await expectUrls([c])
  await tabMenu(0, 'reopen-closed')
  await expect.poll(pinned).toEqual([d])
  await expectUrls([d, c])
})

test('a tab can be muted from its menu and unmuted with its speaker button', async () => {
  await openFour()
  const isMuted = (index: number) =>
    app.evaluate(
      ({ webContents }, url) => {
        const contents = webContents.getAllWebContents().find((wc) => wc.getURL() === url)
        return contents?.isAudioMuted()
      },
      fixtures.url(['/a', '/b', '/c', '/d'][index] ?? '/a'),
    )

  await expect(isMuted(1)).resolves.toBe(false)
  await tabMenu(1, 'mute')
  await expect.poll(() => isMuted(1)).toBe(true)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.isMuted))
    .toEqual([false, true, false, false])
  await ui.getByTestId('tab').nth(1).hover()
  await expect(ui.getByTestId('tab').nth(1)).toHaveAttribute('data-muted', 'true')
  await tabMenu(1, 'unmute')
  await expect.poll(() => isMuted(1)).toBe(false)

  // The speaker button (shown on audible or muted tabs) toggles it too.
  await tabMenu(2, 'mute')
  await expect.poll(() => isMuted(2)).toBe(true)
  const speaker = ui.getByTestId('tab').nth(2).getByTestId('tab-audio')
  await expect(speaker).toHaveAttribute('aria-label', 'Unmute tab')
  await speaker.click()
  await expect.poll(() => isMuted(2)).toBe(false)
  await expect(ui.getByTestId('tab').nth(2).getByTestId('tab-audio')).toHaveCount(0)
  // The speaker click did not select the tab.
  const state = await tabsState(ui)
  expect(state.tabs.findIndex((t) => t.id === state.activeTabId)).toBe(0)

  // A bad payload is refused by main.
  const refused = await ui.evaluate(() =>
    (window.dainamo.tabs.setMuted as (id: unknown, muted: unknown) => Promise<void>)(1, 'yes').then(
      () => 'allowed',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    ),
  )
  expect(refused).toContain('[invalid-request]')
})
