import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { tabPage } from './support/pages'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabsState } from './support/tabs'
import { readProfile } from './support/windows'

/**
 * Tab discarding under memory pressure (D-066) and per-site mute (D-067). Low memory is
 * simulated by stubbing `process.getSystemMemoryInfo` in main; the check runs through a
 * main-only hook (`app.evaluate`, unpackaged builds only), never IPC.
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

const tabs = async () =>
  (await tabsState(ui)).tabs.map((tab) => ({
    path: tab.url.startsWith('http') ? new URL(tab.url).pathname : tab.url,
    discarded: tab.isDiscarded,
    muted: tab.isMuted,
  }))

const open = async (path: string, active = true) => {
  await ui.evaluate(([url, isActive]) => window.dainamo.tabs.create({ url, active: isActive }), [
    fixtures.url(path),
    active,
  ] as const)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.some((tab) => tab.url === fixtures.url(path)))
    .toBe(true)
}

/** Runs a discard check, as if `minutesLater` minutes from now (tabs age in the background). */
const check = (minutesLater = 0) =>
  app.evaluate((_electron, minutes) => {
    const hook = (globalThis as { __dainamoTabDiscarder?: { check(at?: number): Promise<number> } })
      .__dainamoTabDiscarder
    if (hook === undefined) throw new Error('no discard hook')
    return hook.check(Date.now() + minutes * 60_000)
  }, minutesLater)

/** Low memory (100 MB free of 16 GB) from now on. */
const lowMemory = () =>
  app.evaluate(() => {
    process.getSystemMemoryInfo = () => ({
      total: 16 * 1024 * 1024,
      free: 100 * 1024,
      available: 100 * 1024,
      fileBacked: 0,
      purgeable: 0,
      swapTotal: 0,
      swapFree: 0,
    })
  })

const loaded = (path: string) =>
  expect
    .poll(async () => {
      const tab = (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url(path))
      return tab !== undefined && !tab.isLoading
    })
    .toBe(true)

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start(
    Object.fromEntries(
      ['a', 'a2', 'p', 's', 't', 'b', 'c', 'm', 'm2'].map((name) => [
        `/${name}`,
        `<!doctype html><title>Page ${name}</title><p>${name}</p><input id="field">`,
      ]),
    ),
  )
  await start()
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
})

test('low memory discards the least recently used background tabs; they reload with their history', async () => {
  // A tab with back history, a pinned one, one playing sound, one typed into, a plain one
  // (the tab the user just left) and the active one.
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    first.id,
    fixtures.url('/a'),
  ] as const)
  await loaded('/a')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    first.id,
    fixtures.url('/a2'),
  ] as const)
  await loaded('/a2')
  for (const path of ['/p', '/s', '/t']) {
    await open(path)
    await loaded(path)
  }
  // Typed into: its form input would be lost.
  const typed = await tabPage(app, fixtures.url('/t'))
  await typed.locator('#field').click()
  await typed.keyboard.type('draft')
  for (const path of ['/b', '/c']) {
    await open(path)
    await loaded(path)
  }
  await tabMenu(1, 'pin')
  // Playing sound (as Chromium reports it; the fixture has no audio).
  await app.evaluate(({ webContents }, url) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === url)
    if (contents === undefined) throw new Error('no /s tab')
    contents.emit('audio-state-changed', { audible: true })
  }, fixtures.url('/s'))
  await expect
    .poll(
      async () => (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url('/s'))?.isAudible,
    )
    .toBe(true)

  // Plenty of memory: nothing is discarded.
  expect(await check(60)).toBe(0)
  await lowMemory()
  // Low memory, but every tab was in use within the last ten minutes.
  expect(await check()).toBe(0)
  expect(await check(9)).toBe(0)
  // Later: one tab per check, least recently used first.
  expect(await check(11)).toBe(1)
  // The pinned, the audible, the typed-into, the just-left and the active tab stay.
  expect(await check(11)).toBe(0)
  await expect.poll(tabs).toEqual([
    { path: '/p', discarded: false, muted: false },
    { path: '/a2', discarded: true, muted: false },
    { path: '/s', discarded: false, muted: false },
    { path: '/t', discarded: false, muted: false },
    { path: '/b', discarded: false, muted: false },
    { path: '/c', discarded: false, muted: false },
  ])
  // The user moves on to /s: /c is the tab just left now, and /b's turn has come.
  const s = (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url('/s'))
  if (s === undefined) throw new Error('no /s tab')
  await ui.evaluate((id) => window.dainamo.tabs.activate(id), s.id)
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(s.id)
  expect(await check(11)).toBe(1)
  expect(await check(11)).toBe(0)
  await expect(ui.locator('[data-testid="tab"][data-discarded="true"]')).toHaveCount(2)
  const pages = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((contents) => contents.getURL()),
  )
  expect(pages).not.toContain(fixtures.url('/a2'))
  expect(pages).not.toContain(fixtures.url('/b'))
  expect(pages).toContain(fixtures.url('/t'))

  // Turned off in Settings → Performance: nothing more is discarded.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/performance' }))
  const settings = await tabPage(app, 'dainamo://settings/performance')
  const toggle = settings.getByTestId('discard-tabs')
  await expect(toggle).toBeChecked()
  if (SHOTS !== undefined) await settings.screenshot({ path: `${SHOTS}/settings-performance.png` })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  // The /c tab is in the background now.
  expect(await check(60)).toBe(0)

  // Reactivated, a discarded tab loads its page again, with its back history.
  const discarded = (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url('/a2'))
  if (discarded === undefined) throw new Error('no /a2 tab')
  await ui.evaluate((id) => window.dainamo.tabs.activate(id), discarded.id)
  await loaded('/a2')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((t) => t.id === discarded.id))
    .toMatchObject({ isDiscarded: false, canGoBack: true })
  await ui.evaluate((id) => window.dainamo.tabs.goBack(id), discarded.id)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((t) => t.id === discarded.id)?.url)
    .toBe(fixtures.url('/a'))
})

test('muting a site mutes its tabs now and later, persists, and is undone in Settings', async () => {
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    first.id,
    fixtures.url('/m'),
  ] as const)
  await loaded('/m')
  // A tab of another site (another origin: localhost instead of 127.0.0.1).
  const other = fixtures.url('/c').replace('127.0.0.1', 'localhost')
  await ui.evaluate((url) => window.dainamo.tabs.create({ url, active: false }), other)

  await tabMenu(0, 'mute-site')
  await expect.poll(async () => (await tabs())[0]?.muted).toBe(true)
  // A new tab of the site is muted from its first page; the other site is not.
  await open('/m2', false)
  await loaded('/m2')
  await expect.poll(tabs).toEqual([
    { path: '/m', discarded: false, muted: true },
    { path: '/c', discarded: false, muted: false },
    { path: '/m2', discarded: false, muted: true },
  ])
  const audioMuted = (url: string) =>
    app.evaluate(
      ({ webContents }, target) =>
        webContents
          .getAllWebContents()
          .find((contents) => contents.getURL() === target)
          ?.isAudioMuted(),
      url,
    )
  expect(await audioMuted(fixtures.url('/m2'))).toBe(true)

  // Discarded, the site's tab shows muted; unmuting the site unmutes it, also once it loads
  // again. The other site's tab, muted by the user, stays muted when it loads.
  await tabMenu(1, 'mute')
  await lowMemory()
  expect(await check(11)).toBe(1)
  expect(await check(11)).toBe(1)
  await expect.poll(tabs).toEqual([
    { path: '/m', discarded: false, muted: true },
    { path: '/c', discarded: true, muted: true },
    { path: '/m2', discarded: true, muted: true },
  ])
  await tabMenu(0, 'unmute-site')
  await expect.poll(tabs).toEqual([
    { path: '/m', discarded: false, muted: false },
    { path: '/c', discarded: true, muted: true },
    { path: '/m2', discarded: true, muted: false },
  ])
  for (const url of [other, fixtures.url('/m2')]) {
    const tab = (await tabsState(ui)).tabs.find((t) => t.url === url)
    if (tab === undefined) throw new Error(`no ${url} tab`)
    await ui.evaluate((id) => window.dainamo.tabs.activate(id), tab.id)
    await expect
      .poll(async () => (await tabsState(ui)).tabs.find((t) => t.id === tab.id)?.isLoading)
      .toBe(false)
  }
  await expect.poll(() => audioMuted(other)).toBe(true)
  await expect.poll(() => audioMuted(fixtures.url('/m2'))).toBe(false)
  await expect.poll(tabs).toEqual([
    { path: '/m', discarded: false, muted: false },
    { path: '/c', discarded: false, muted: true },
    { path: '/m2', discarded: false, muted: false },
  ])
  // Muted again for the rest of the test.
  await tabMenu(0, 'mute-site')
  await expect.poll(async () => (await tabs())[2]?.muted).toBe(true)
  // The site is muted, not the tab: the tab menu offers to unmute the site.
  const origin = new URL(fixtures.url('/m')).origin
  const stored = () =>
    readProfile(profile, (db) => db.prepare('SELECT origin FROM muted_sites').all())
  await expect.poll(stored).toEqual([{ origin }])

  // Kept across a restart.
  await launched.close()
  await start()
  await ui.evaluate((url) => window.dainamo.tabs.create({ url, active: false }), fixtures.url('/m'))
  await loaded('/m')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url('/m'))?.isMuted)
    .toBe(true)

  // Settings → Privacy lists it; removing it unmutes the site's tabs.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/privacy' }))
  const settings = await tabPage(app, 'dainamo://settings/privacy')
  const row = settings.getByTestId('muted-site')
  await expect(row).toHaveAttribute('data-origin', origin)
  if (SHOTS !== undefined) {
    await settings.getByTestId('muted-sites').screenshot({ path: `${SHOTS}/muted-sites.png` })
  }
  await row.getByTestId('muted-site-remove').click()
  await expect(settings.getByTestId('muted-sites-empty')).toBeVisible()
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((t) => t.url === fixtures.url('/m'))?.isMuted)
    .toBe(false)
  await expect.poll(stored).toEqual([])
})
