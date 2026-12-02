import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { clickMenuItem, tabPage } from './support/pages'
import { browserUi, createProfileDir, killApp, launchApp, type LaunchedApp } from './support/launch'
import { runInTabWithUrl, tabsState } from './support/tabs'
import { browserUis, newBrowserUi, windowIdOf } from './support/windows'

/**
 * "Leave site?" (D-081): a page whose `beforeunload` objects keeps the user only if the user
 * acted on it (Chrome's gesture rule); then the user is asked, with Stay as the default.
 * Leave repeats the typed navigation, reload, Back, tab close, window close or quit. The
 * dialog is stubbed in main (`dialog.showMessageBox`) and its calls are counted.
 */

let profile: string
let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

/** A page that objects to every unload and counts clicks (its live state). */
const GUARD = `<!doctype html><title>Guard</title>
<button id="more">more</button><output id="count">0</output>
<script>
  addEventListener('beforeunload', (event) => {
    event.preventDefault()
    event.returnValue = ''
  })
  document.getElementById('more').addEventListener('click', () => {
    const count = document.getElementById('count')
    count.textContent = String(Number(count.textContent) + 1)
  })
</script>`

interface ShownDialog {
  readonly message: string
  readonly detail: string
  readonly buttons: readonly string[]
  readonly defaultId: number
  readonly cancelId: number
}

/** From now on the "Leave site?" box answers Leave or Stay without showing. */
const answer = (choice: 'leave' | 'stay') =>
  app.evaluate(
    ({ dialog }, response) => {
      const holder = globalThis as { __leaveDialogs?: ShownDialog[] }
      holder.__leaveDialogs ??= []
      const shown = holder.__leaveDialogs
      dialog.showMessageBox = ((_window: unknown, options: Electron.MessageBoxOptions) => {
        shown.push({
          message: options.message,
          detail: options.detail ?? '',
          buttons: options.buttons ?? [],
          defaultId: options.defaultId ?? -1,
          cancelId: options.cancelId ?? -1,
        })
        return Promise.resolve({ response, checkboxChecked: false })
      }) as typeof dialog.showMessageBox
    },
    choice === 'leave' ? 0 : 1,
  )

const dialogs = () =>
  app.evaluate(() => (globalThis as { __leaveDialogs?: ShownDialog[] }).__leaveDialogs ?? [])

const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

/**
 * Closes the first window (the one `ui` belongs to) while another window keeps the app
 * running: off macOS the app quits with its last window, and the dialogs and window count
 * are read from the running app afterwards. Resolves once only the other window is left.
 */
const closeFirstWindow = async () => {
  const firstId = await windowIdOf(app, ui)
  const known = browserUis(app)
  await clickMenuItem(app, 'new-window')
  await newBrowserUi(app, known)
  await app.evaluate(({ BrowserWindow }, id) => {
    BrowserWindow.fromId(id)?.close()
  }, firstId)
  await expect.poll(windowCount).toBe(1)
}

const start = async () => {
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).not.toHaveCount(0)
  await answer('stay')
}

const tabWith = async (url: string) => {
  const tab = (await tabsState(ui)).tabs.find((candidate) => candidate.url === url)
  if (tab === undefined) throw new Error(`no tab at ${url}`)
  return tab
}

const urlOf = async (id: number) =>
  (await tabsState(ui)).tabs.find((candidate) => candidate.id === id)?.url

const loaded = (url: string) =>
  expect
    .poll(async () => {
      const tab = (await tabsState(ui)).tabs.find((t) => t.url === url)
      return tab !== undefined && !tab.isLoading
    })
    .toBe(true)

/** Opens `url` in a new active tab and returns its id once it loaded. */
const open = async (url: string) => {
  await ui.evaluate((target) => window.dainamo.tabs.create({ url: target, active: true }), url)
  await loaded(url)
  return (await tabWith(url)).id
}

/** Opens the guard page and clicks in it: the user acted on it. */
const openUsedGuard = async (path = '/guard') => {
  const url = fixtures.url(path)
  const id = await open(url)
  const page = await tabPage(app, url)
  await page.locator('#more').click()
  await expect(page.locator('#count')).toHaveText('1')
  return { id, url, page }
}

test.beforeEach(async () => {
  profile = await createProfileDir()
  fixtures = await FixtureServer.start({
    '/guard': GUARD,
    '/guard2': GUARD,
    '/other-guard': GUARD,
    '/unhurried': slowPage(2000, false),
    '/leisurely': slowPage(1500, false),
    '/sluggish': slowPage(8000, true),
    '/next': '<!doctype html><title>Next</title><p>next</p>',
    '/other': '<!doctype html><title>Other</title><p>other</p>',
  })
  await start()
})

test.afterEach(async () => {
  // Quitting asks too: leave, so the app can quit.
  await answer('leave').catch(() => undefined)
  await launched.close()
  await fixtures.stop()
  await rm(profile, { recursive: true, force: true })
})

test('a page the user never acted on cannot keep them', async () => {
  const url = fixtures.url('/guard')
  // A typed address.
  const id = await open(url)
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    id,
    fixtures.url('/next'),
  ] as const)
  await expect.poll(() => urlOf(id)).toBe(fixtures.url('/next'))
  // A page with activation that did not come from the user (here a script run with a
  // gesture; before D-081's fix, a refused discard gave one) cannot keep them either.
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    id,
    url,
  ] as const)
  await loaded(url)
  expect(
    await app.evaluate(
      ({ webContents }, target) =>
        webContents
          .getAllWebContents()
          .find((contents) => contents.getURL() === target)
          ?.executeJavaScript('navigator.userActivation.hasBeenActive', true),
      url,
    ),
  ).toBe(true)
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    id,
    fixtures.url('/other'),
  ] as const)
  await expect.poll(() => urlOf(id)).toBe(fixtures.url('/other'))
  // Closing its tab.
  const second = await open(url)
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), second)
  await expect.poll(async () => (await tabsState(ui)).tabs.some((t) => t.id === second)).toBe(false)
  // Closing its window.
  await open(url)
  await closeFirstWindow()
  expect(await dialogs()).toEqual([])
})

test('a page the user acted on asks before a typed address, Reload and Back', async () => {
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    first.id,
    fixtures.url('/next'),
  ] as const)
  await loaded(fixtures.url('/next'))
  const url = fixtures.url('/guard')
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    first.id,
    url,
  ] as const)
  await loaded(url)
  const page = await tabPage(app, url)
  await page.locator('#more').click()
  await expect(page.locator('#count')).toHaveText('1')

  // Stay: the page stays, live (its count is kept), after each action.
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    first.id,
    fixtures.url('/other'),
  ] as const)
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  await ui.evaluate((tabId) => window.dainamo.tabs.reload(tabId), first.id)
  await expect.poll(async () => (await dialogs()).length).toBe(2)
  await ui.evaluate((tabId) => window.dainamo.tabs.goBack(tabId), first.id)
  await expect.poll(async () => (await dialogs()).length).toBe(3)
  expect(await urlOf(first.id)).toBe(url)
  await expect(page.locator('#count')).toHaveText('1')
  await page.locator('#more').click()
  await expect(page.locator('#count')).toHaveText('2')
  // Fixed text, Stay as the default and the cancel answer.
  expect((await dialogs())[0]).toEqual({
    message: 'Leave site?',
    detail: 'Changes you made may not be saved.',
    buttons: ['Leave', 'Stay'],
    defaultId: 1,
    cancelId: 1,
  })

  // Leave: the typed address loads.
  await answer('leave')
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    first.id,
    fixtures.url('/other'),
  ] as const)
  await expect.poll(() => urlOf(first.id)).toBe(fixtures.url('/other'))
  expect(await dialogs()).toHaveLength(4)
})

test('closing a tab or its window asks a page the user acted on; Stay keeps it', async () => {
  const guard = await openUsedGuard()
  // A background tab is shown before the question.
  await open(fixtures.url('/next'))
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), guard.id)
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  expect((await tabsState(ui)).activeTabId).toBe(guard.id)
  await expect(guard.page.locator('#count')).toHaveText('1')

  // Closing the window: Stay keeps the window and the live page.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close()
  })
  await expect.poll(async () => (await dialogs()).length).toBe(2)
  expect(await windowCount()).toBe(1)
  await expect(guard.page.locator('#count')).toHaveText('1')
  await guard.page.locator('#more').click()
  await expect(guard.page.locator('#count')).toHaveText('2')

  // Leave closes the tab, and it can be reopened.
  await answer('leave')
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), guard.id)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.some((t) => t.id === guard.id))
    .toBe(false)
  expect(await dialogs()).toHaveLength(3)
  await clickMenuItem(app, 'reopen-closed-tab')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.some((t) => t.url === guard.url))
    .toBe(true)

  // Leave closes the window.
  await answer('stay')
  const again = await openUsedGuard('/guard2')
  await answer('leave')
  await closeFirstWindow()
  expect((await dialogs()).length).toBeGreaterThanOrEqual(4)
  expect(again.id).toBeGreaterThan(0)
})

test('quitting asks once per page; Stay cancels the quit and the session is still saved', async () => {
  // Continue where you left off, so the session can be checked after the quit.
  const settingsId = await open('dainamo://settings/startup')
  const settings = await tabPage(app, 'dainamo://settings/startup')
  await settings.getByTestId('startup-restore').check()
  await expect
    .poll(() =>
      settings.evaluate(async () => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.settings.getAll())['startup.behavior']
      }),
    )
    .toBe('restore')
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), settingsId)
  const guard = await openUsedGuard()

  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit()
  })
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  // Stay: still running, the page still live.
  expect(await windowCount()).toBe(1)
  await expect(guard.page.locator('#count')).toHaveText('1')
  expect(await runInTabWithUrl<string>(app, guard.url, 'document.title')).toBe('Guard')

  // Later changes are still saved: a tab opened after the cancelled quit is restored.
  await open(fixtures.url('/other'))
  await answer('leave')
  await launched.close()
  await start()
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toEqual(expect.arrayContaining([fixtures.url('/guard'), fixtures.url('/other')]))
})

/** A guard whose first `beforeunload` computes for `ms` first (objecting or not). */
const slowPage = (ms: number, objects: boolean) => `<!doctype html><title>Slow</title>
<button id="more">more</button><output id="count">0</output>
<script>
  let slow = true
  addEventListener('beforeunload', (event) => {
    if (slow) {
      slow = false
      const end = Date.now() + ${ms}
      while (Date.now() < end) {}
    }
    if (${objects}) {
      event.preventDefault()
      event.returnValue = ''
    }
  })
  document.getElementById('more').addEventListener('click', () => {
    const count = document.getElementById('count')
    count.textContent = String(Number(count.textContent) + 1)
  })
</script>`

/**
 * From now on each "Leave site?" box waits for `reply()`. Records each one (and the most
 * shown at once) in `__leaveDialogs` / `__leaveMostOpen`.
 */
const answerLater = () =>
  app.evaluate(({ dialog }) => {
    const holder = globalThis as {
      __leaveDialogs?: ShownDialog[]
      __leaveReplies?: ((response: number) => void)[]
      __leaveOpen?: number
      __leaveMostOpen?: number
    }
    holder.__leaveDialogs ??= []
    holder.__leaveReplies = []
    holder.__leaveOpen = 0
    holder.__leaveMostOpen = 0
    const shown = holder.__leaveDialogs
    const replies = holder.__leaveReplies
    dialog.showMessageBox = ((_window: unknown, options: Electron.MessageBoxOptions) => {
      shown.push({
        message: options.message,
        detail: options.detail ?? '',
        buttons: options.buttons ?? [],
        defaultId: options.defaultId ?? -1,
        cancelId: options.cancelId ?? -1,
      })
      holder.__leaveOpen = (holder.__leaveOpen ?? 0) + 1
      holder.__leaveMostOpen = Math.max(holder.__leaveMostOpen ?? 0, holder.__leaveOpen)
      return new Promise((resolve) => {
        replies.push((response) => {
          holder.__leaveOpen = (holder.__leaveOpen ?? 1) - 1
          resolve({ response, checkboxChecked: false })
        })
      })
    }) as typeof dialog.showMessageBox
  })

/** Answers the oldest waiting "Leave site?" box. */
const reply = (choice: 'leave' | 'stay') =>
  app.evaluate(
    (_electron, response) => {
      const next = (
        globalThis as { __leaveReplies?: ((r: number) => void)[] }
      ).__leaveReplies?.shift()
      if (next === undefined) throw new Error('no Leave site? box is waiting')
      next(response)
    },
    choice === 'leave' ? 0 : 1,
  )

const mostDialogsAtOnce = () =>
  app.evaluate(() => (globalThis as { __leaveMostOpen?: number }).__leaveMostOpen ?? 0)

/** Turns on "Continue where you left off" from the settings page, then closes that tab. */
const chooseRestore = async () => {
  const settingsId = await open('dainamo://settings/startup')
  const settings = await tabPage(app, 'dainamo://settings/startup')
  await settings.getByTestId('startup-restore').check()
  await expect
    .poll(() =>
      settings.evaluate(async () => {
        const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
        return (await bridge.settings.getAll())['startup.behavior']
      }),
    )
    .toBe('restore')
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), settingsId)
}

/** The URLs of every window's tabs. */
const restoredUrls = async () => {
  const urls: string[] = []
  for (const page of browserUis(app)) urls.push(...(await tabsState(page)).tabs.map((t) => t.url))
  return urls
}

test('Cmd+W on a page the user never used closes it without asking', async () => {
  const url = fixtures.url('/guard')
  const id = await open(url)
  await open(fixtures.url('/next'))
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), id)
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(id)
  // The key presses a real Cmd+W (Ctrl+W) makes, as main sees them: the modifier alone
  // reaches the page; the shortcut itself is consumed by the shortcut dispatcher (D-030).
  // sendInputEvent goes through `before-input-event` and `input-event` like real keys, but
  // never reaches the native menu; Cmd+W is handled before the menu anyway.
  const modifier: 'meta' | 'control' = process.platform === 'darwin' ? 'meta' : 'control'
  await app.evaluate(
    ({ webContents }, { target, mod }) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === target)
      if (contents === undefined) throw new Error('no tab')
      const key = mod === 'meta' ? 'Meta' : 'Control'
      contents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers: [mod] })
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: [mod] })
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'W', modifiers: [mod] })
      contents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers: [] })
    },
    { target: url, mod: modifier },
  )
  await expect.poll(async () => (await tabsState(ui)).tabs.some((t) => t.id === id)).toBe(false)
  expect(await dialogs()).toEqual([])
})

test('one dialog at a time per window, about the tab on screen, with no fullscreen meanwhile', async () => {
  await answerLater()
  const guard = await openUsedGuard()
  const other = await openUsedGuard('/other-guard')
  // Closing the first tab asks; while that box is up, the window is closed too.
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), guard.id)
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  expect((await tabsState(ui)).activeTabId).toBe(guard.id)
  // Its beforeunload just ran (activation), but it may not go fullscreen while asked.
  expect(
    await runInTabWithUrl<string>(
      app,
      guard.url,
      `Promise.race([
        document.documentElement.requestFullscreen().then(() => 'granted', () => 'denied'),
        new Promise((resolve) => setTimeout(() => resolve(document.fullscreenElement === null ? 'denied' : 'granted'), 1000)),
      ])`,
    ),
  ).toBe('denied')
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close()
  })
  // The window's own questions wait for the first answer.
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(await dialogs()).toHaveLength(1)
  await reply('stay')
  // Then the window asks about each page, showing it right before its box.
  await expect.poll(async () => (await dialogs()).length).toBe(2)
  expect((await tabsState(ui)).activeTabId).toBe(guard.id)
  await reply('leave')
  await expect.poll(async () => (await dialogs()).length).toBe(3)
  expect((await tabsState(ui)).activeTabId).toBe(other.id)
  await reply('stay')
  expect(await mostDialogsAtOnce()).toBe(1)
  expect(await windowCount()).toBe(1)
  await expect(other.page.locator('#count')).toHaveText('1')
})

test('a tab being closed is not unloaded again by a window close that is then cancelled', async () => {
  await answerLater()
  // Its first beforeunload computes for 2 s and lets go.
  const slow = await openUsedGuard('/unhurried')
  const guard = await openUsedGuard()
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), slow.id)
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close()
  })
  await expect.poll(async () => (await dialogs()).length, { timeout: 10_000 }).toBe(1)
  expect((await tabsState(ui)).activeTabId).toBe(guard.id)
  await reply('stay')
  // The tab the user closed is gone, not back as an unloaded tab.
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.id), { timeout: 10_000 })
    .toEqual(expect.not.arrayContaining([slow.id]))
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect((await tabsState(ui)).tabs.some((tab) => tab.id === slow.id)).toBe(false)
  expect(await windowCount()).toBe(1)
})

test('when the active tab finishes closing, a tab still closing is not shown next', async () => {
  const first = (await tabsState(ui)).tabs[0]
  if (first === undefined) throw new Error('no tab')
  // Two pages the user used, whose first beforeunload computes for 1.5 s (one renderer
  // process: the second waits for the first) and lets go.
  const a = await openUsedGuard('/unhurried')
  const c = await openUsedGuard('/leisurely')
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), a.id)
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(a.id)
  await ui.evaluate(() => {
    const seen: number[] = []
    ;(window as unknown as { __active: number[] }).__active = seen
    window.dainamo.tabs.onStateChanged((state) => {
      if (state.activeTabId !== null) seen.push(state.activeTabId)
    })
  })
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), a.id)
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), c.id)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.id), { timeout: 15_000 })
    .toEqual([first.id])
  const active = await ui.evaluate(() => (window as unknown as { __active: number[] }).__active)
  expect(active).not.toContain(c.id)
  expect(await dialogs()).toEqual([])
})

test('Reload on a tab whose discard is still waiting on its page asks "Leave site?"', async () => {
  test.setTimeout(60_000)
  // The first tab: a page the user used whose first beforeunload computes for 8 s, then
  // objects (Playwright's debugger keeps Chromium from ending it after 1 s).
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  const url = fixtures.url('/sluggish')
  await ui.evaluate(([tabId, target]) => window.dainamo.tabs.navigate(tabId, target), [
    first.id,
    url,
  ] as const)
  await loaded(url)
  const page = await tabPage(app, url)
  await page.locator('#more').click()
  await expect(page.locator('#count')).toHaveText('1')
  const local = (path: string) => fixtures.url(path).replace('127.0.0.1', 'localhost')
  for (const path of ['/next', '/other', '/last']) await open(local(path))
  // Low memory: the first tab is picked and its beforeunload starts.
  await app.evaluate(() => {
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
  const checked = app.evaluate(() => {
    const hook = (globalThis as { __dainamoTabDiscarder?: { check(at?: number): Promise<number> } })
      .__dainamoTabDiscarder
    if (hook === undefined) throw new Error('no discard hook')
    return hook.check(Date.now() + 11 * 60_000)
  })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  // The user comes back to it and reloads it.
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), first.id)
  await ui.evaluate((tabId) => window.dainamo.tabs.reload(tabId), first.id)
  // The discard no longer waits on the page.
  expect(await checked).toBe(1)
  // When the handler objects, the user is asked; Leave reloads the page.
  await answer('leave')
  await expect.poll(async () => (await dialogs()).length, { timeout: 15_000 }).toBe(1)
  await expect
    .poll(() => runInTabWithUrl<string>(app, url, 'document.getElementById("count").textContent'), {
      timeout: 15_000,
    })
    .toBe('0')
  expect((await tabsState(ui)).tabs.find((tab) => tab.id === first.id)?.isDiscarded).toBe(false)
})

test('quitting asks every window, including one used meanwhile; Stay keeps the session saving', async () => {
  await chooseRestore()
  await answerLater()
  const guard = await openUsedGuard()
  await clickMenuItem(app, 'new-window')
  const second = await newBrowserUi(app, [ui])
  await expect(second.getByTestId('tab')).toHaveCount(1)
  await second.evaluate(
    (target) => window.dainamo.tabs.create({ url: target, active: true }),
    fixtures.url('/other-guard'),
  )
  const page2 = await tabPage(app, fixtures.url('/other-guard'))

  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit()
  })
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  // While the first window asks, the user acts in the second.
  await page2.locator('#more').click()
  await expect(page2.locator('#count')).toHaveText('1')
  await reply('leave')
  // The second window is asked too before anything quits.
  await expect.poll(async () => (await dialogs()).length).toBe(2)
  await reply('stay')
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(await windowCount()).toBe(2)
  await expect(page2.locator('#count')).toHaveText('1')
  // The first window shows its tab again.
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((tab) => tab.id === guard.id)?.isDiscarded)
    .toBe(false)

  // The session still saves: a tab opened now is restored after the next quit.
  await ui.evaluate(
    (target) => window.dainamo.tabs.create({ url: target, active: true }),
    fixtures.url('/other'),
  )
  await loaded(fixtures.url('/other'))
  await answer('leave')
  await launched.close()
  await start()
  await expect.poll(restoredUrls).toEqual(expect.arrayContaining([fixtures.url('/other')]))
})

test('a held quit has already saved the session when the process is killed', async () => {
  await chooseRestore()
  await answerLater()
  await openUsedGuard()
  await ui.evaluate(
    (target) => window.dainamo.tabs.create({ url: target, active: false }),
    fixtures.url('/other'),
  )
  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit()
  })
  await expect.poll(async () => (await dialogs()).length).toBe(1)
  // SIGTERM followed by the session manager's SIGKILL, or a crash: no more chances to save.
  await killApp(app)
  await start()
  await expect
    .poll(restoredUrls)
    .toEqual(expect.arrayContaining([fixtures.url('/guard'), fixtures.url('/other')]))
})

for (const trigger of ['powerMonitor shutdown', 'Windows session-end'] as const) {
  test(`the system ending the session (${trigger}) quits without asking, after saving`, async () => {
    await chooseRestore()
    await answerLater()
    await openUsedGuard()
    await ui.evaluate(
      (target) => window.dainamo.tabs.create({ url: target, active: false }),
      fixtures.url('/other'),
    )
    const exited = app.waitForEvent('close')
    await app.evaluate(({ BrowserWindow, powerMonitor }, kind) => {
      if (kind === 'powerMonitor shutdown') powerMonitor.emit('shutdown')
      else BrowserWindow.getAllWindows()[0]?.emit('session-end', { reasons: ['logoff'] })
    }, trigger)
    // A box would wait for an answer forever: the app quitting shows none was shown.
    await exited
    await start()
    await expect
      .poll(restoredUrls)
      .toEqual(expect.arrayContaining([fixtures.url('/guard'), fixtures.url('/other')]))
  })
}
