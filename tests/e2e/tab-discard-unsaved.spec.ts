import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { tabPage } from './support/pages'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { runInTabWithUrl, tabsState } from './support/tabs'

/**
 * Tab discarding never loses state the page considers unsaved (D-081, D-082): a page whose
 * `beforeunload` objects is kept and stays usable, a page with form input changed by mouse
 * only is kept, a clean page is still discarded, and pages that hang or do not answer do not
 * block discarding others. Low memory is simulated by stubbing `process.getSystemMemoryInfo`
 * in main; checks run through the main-only test hook, as in tab-memory-mute.spec.ts.
 */

let fixtures: FixtureServer
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page

/** Form pages run no script at all: the check runs in its own world regardless. */
const STRICT_CSP = { 'Content-Security-Policy': "default-src 'none'; frame-src 'self'" }

/** Controls left as they loaded, some with defaults their types sanitize. */
const FORM = `
  <p id="text">A form</p>
  <input id="box" type="checkbox">
  <select id="pick"><option>one</option><option>two</option></select>
  <input type="range" min="0" max="10">
  <input type="color">
  <input type="number" value="3">
  <input type="text" value="kept">
  <textarea>note</textarea>
  <iframe src="/inner"></iframe>`

const formPage = (title: string) => ({
  body: `<!doctype html><title>${title}</title>${FORM}`,
  type: 'text/html',
  headers: STRICT_CSP,
})

/** A page whose beforeunload handler asks to stay; it counts the times it was asked. */
const GUARD = `<!doctype html><title>Guard</title>
<button id="more">more</button><output id="count">0</output>
<script>
  window.asked = 0
  addEventListener('beforeunload', (event) => {
    window.asked += 1
    event.preventDefault()
    event.returnValue = ''
  })
  document.getElementById('more').addEventListener('click', () => {
    const count = document.getElementById('count')
    count.textContent = String(Number(count.textContent) + 1)
  })
</script>`

/** A page whose beforeunload handler runs for 8 s, then asks to stay. */
const HANG = `<!doctype html><title>Hang</title><script>
  window.asked = 0
  addEventListener('beforeunload', (event) => {
    window.asked += 1
    const end = Date.now() + 8000
    while (Date.now() < end) {}
    event.preventDefault()
  })
</script>`

const check = (minutesLater = 0) =>
  app.evaluate((_electron, minutes) => {
    const hook = (globalThis as { __dainamoTabDiscarder?: { check(at?: number): Promise<number> } })
      .__dainamoTabDiscarder
    if (hook === undefined) throw new Error('no discard hook')
    return hook.check(Date.now() + minutes * 60_000)
  }, minutesLater)

/** Low memory (100 MB free of 16 GB) from now on; dialogs main would show are counted. */
const lowMemory = () =>
  app.evaluate(({ dialog }) => {
    process.getSystemMemoryInfo = () => ({
      total: 16 * 1024 * 1024,
      free: 100 * 1024,
      available: 100 * 1024,
      fileBacked: 0,
      purgeable: 0,
      swapTotal: 0,
      swapFree: 0,
    })
    const shown: string[] = []
    ;(globalThis as { __dialogs?: string[] }).__dialogs = shown
    dialog.showMessageBox = () => {
      shown.push('showMessageBox')
      return Promise.resolve({ response: 0, checkboxChecked: false })
    }
    dialog.showMessageBoxSync = () => {
      shown.push('showMessageBoxSync')
      return 0
    }
  })

const dialogsAndWindows = () =>
  app.evaluate(({ BrowserWindow }) => ({
    dialogs: (globalThis as { __dialogs?: string[] }).__dialogs ?? [],
    windows: BrowserWindow.getAllWindows().length,
  }))

const tabWith = async (url: string) => {
  const tab = (await tabsState(ui)).tabs.find((candidate) => candidate.url === url)
  if (tab === undefined) throw new Error(`no tab at ${url}`)
  return tab
}

const loaded = (url: string) =>
  expect
    .poll(async () => {
      const tab = (await tabsState(ui)).tabs.find((t) => t.url === url)
      return tab !== undefined && !tab.isLoading
    })
    .toBe(true)

/** Opens `url` in a new active tab and waits for it to load. */
const open = async (url: string) => {
  await ui.evaluate((target) => window.dainamo.tabs.create({ url: target, active: true }), url)
  await loaded(url)
}

const activate = async (url: string) => {
  const { id } = await tabWith(url)
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), id)
  await expect.poll(async () => (await tabsState(ui)).activeTabId).toBe(id)
}

/** Each tab's path (with its host when it is not 127.0.0.1) and whether it is discarded. */
const discardedTabs = async () =>
  Object.fromEntries(
    (await tabsState(ui)).tabs.map((tab) => {
      const url = new URL(tab.url)
      const name = url.hostname === '127.0.0.1' ? url.pathname : `${url.hostname}${url.pathname}`
      return [name, tab.isDiscarded]
    }),
  )

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/guard': GUARD,
    '/hang': HANG,
    '/busy': '<!doctype html><title>Busy</title><p>busy</p>',
    '/checked': formPage('Checked'),
    '/framed': formPage('Framed'),
    '/picked': formPage('Picked'),
    '/clean': formPage('Clean'),
    '/clean2': formPage('Clean again'),
    '/inner': {
      body: '<!doctype html><title>Inner</title><input id="inner-box" type="checkbox">',
      type: 'text/html',
      headers: STRICT_CSP,
    },
    '/filler': '<!doctype html><title>Filler</title>',
    '/last': '<!doctype html><title>Last</title>',
    '/idle': GUARD,
    '/area': formPage('Area'),
    '/ranged': formPage('Ranged'),
    '/coloured': formPage('Coloured'),
    '/shadow': {
      body: `<!doctype html><title>Shadow</title>
        <div id="host"><template shadowrootmode="open"><input value="a"></template></div>`,
      type: 'text/html',
      headers: STRICT_CSP,
    },
  })
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).not.toHaveCount(0)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

test('pages that would lose state are kept and stay usable; clean pages are discarded', async () => {
  const url = (path: string) => fixtures.url(path)
  // The first tab: a page whose beforeunload asks to stay, used (a click) before.
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    first.id,
    url('/guard'),
  ] as const)
  await loaded(url('/guard'))
  const guard = await tabPage(app, url('/guard'))
  await guard.locator('#more').click()
  await expect(guard.locator('#count')).toHaveText('1')

  // Forms changed with the mouse only: a checkbox, one in a same-origin frame, a select.
  await open(url('/checked'))
  await (await tabPage(app, url('/checked'))).locator('#box').click()
  await open(url('/framed'))
  await (await tabPage(app, url('/framed'))).frameLocator('iframe').locator('#inner-box').click()
  await open(url('/picked'))
  // A native select popup cannot be driven; Playwright picks the option without key events.
  await (await tabPage(app, url('/picked'))).locator('#pick').selectOption('two')
  // A clean form the user only clicked around in.
  await open(url('/clean'))
  await (await tabPage(app, url('/clean'))).locator('#text').click()
  await open(url('/filler'))
  await open(url('/last'))
  const before = await dialogsAndWindows()
  await lowMemory()
  // Three tries per check: the guard refuses, two forms hold input.
  expect(await check(11)).toBe(0)
  // The select holds input; the clean form goes.
  expect(await check(11)).toBe(1)
  // Nothing left: the filler is the tab just left, /last is active.
  expect(await check(11)).toBe(0)
  expect(await discardedTabs()).toEqual({
    '/guard': false,
    '/checked': false,
    '/framed': false,
    '/picked': false,
    '/clean': true,
    '/filler': false,
    '/last': false,
  })
  // The guard was asked once, showed no dialog, and its page is untouched.
  expect(await runInTabWithUrl<number>(app, url('/guard'), 'window.asked')).toBe(1)
  expect(await dialogsAndWindows()).toEqual({ ...before, dialogs: [] })

  // Same-document navigations (a single-page app's pushState) keep the hold: the page is
  // not asked again.
  await runInTabWithUrl(
    app,
    url('/guard'),
    `history.pushState(null, '', '/guard?step'); history.pushState(null, '', '/guard')`,
  )
  expect(await check(11)).toBe(0)
  expect(await runInTabWithUrl<number>(app, url('/guard'), 'window.asked')).toBe(1)

  // A page that navigates is asked again: its new document has no input.
  const checked = await tabWith(url('/checked'))
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    checked.id,
    url('/clean2'),
  ] as const)
  await loaded(url('/clean2'))
  expect(await check(11)).toBe(1)
  expect((await discardedTabs())['/clean2']).toBe(true)

  // The kept page is the same live page: its count is still 1, and it still works.
  await activate(url('/guard'))
  await expect(guard.locator('#count')).toHaveText('1')
  await guard.locator('#more').click()
  await expect(guard.locator('#count')).toHaveText('2')
  // Activating it ended the hold: once in the background again, it is asked again and
  // refuses again.
  await activate(url('/filler'))
  await activate(url('/last'))
  expect(await check(25)).toBe(0)
  expect(await runInTabWithUrl<number>(app, url('/guard'), 'window.asked')).toBe(2)
  expect((await discardedTabs())['/guard']).toBe(false)
  await expect(guard.locator('#count')).toHaveText('2')
  expect((await dialogsAndWindows()).dialogs).toEqual([])
})

test('a page that hangs in beforeunload or does not answer does not block discarding others', async () => {
  test.setTimeout(60_000)
  // Two sites, so a busy page never blocks the renderer process of the next page asked.
  const local = (path: string) => fixtures.url(path).replace('127.0.0.1', 'localhost')
  const busy = local('/busy')
  const clean = fixtures.url('/clean')
  const hang = fixtures.url('/hang')
  const other = local('/clean2')
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    first.id,
    busy,
  ] as const)
  await loaded(busy)
  for (const target of [clean, hang, other, fixtures.url('/filler'), fixtures.url('/last')]) {
    await open(target)
  }
  await lowMemory()

  // The busy page computes for 4 s (in a task of its own, which background throttling does
  // not delay), so the input check gets no answer within its 2 s: kept for now.
  await runInTabWithUrl(
    app,
    busy,
    `{
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        const end = Date.now() + 4000
        while (Date.now() < end) {}
      }
      channel.port2.postMessage(0)
    }`,
  )
  let started = Date.now()
  expect(await check(11)).toBe(1)
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(await discardedTabs()).toEqual({
    'localhost/busy': false,
    '/clean': true,
    '/hang': false,
    'localhost/clean2': false,
    '/filler': false,
    '/last': false,
  })

  // The hanging page's beforeunload runs for 8 s. Chromium would end it after about 1 s,
  // but not while a debugger (Playwright) is attached; the check stops waiting after 5 s
  // and discards the next tab.
  started = Date.now()
  expect(await check(11)).toBe(1)
  expect(Date.now() - started).toBeLessThan(12_000)
  expect(await discardedTabs()).toEqual({
    'localhost/busy': false,
    '/clean': true,
    '/hang': false,
    'localhost/clean2': true,
    '/filler': false,
    '/last': false,
  })
  // When the handler ends it objects, but the user never acted on the page (Chrome's
  // gesture rule, D-081): the objection is overruled and the page goes.
  await expect.poll(async () => (await discardedTabs())['/hang'], { timeout: 10_000 }).toBe(true)
  // Ten minutes later the busy page is asked again, answers, and goes.
  expect(await check(25)).toBe(1)
  expect(await discardedTabs()).toEqual({
    'localhost/busy': true,
    '/clean': true,
    '/hang': true,
    'localhost/clean2': true,
    '/filler': false,
    '/last': false,
  })
  expect((await dialogsAndWindows()).dialogs).toEqual([])
})

test('an objection from a page the user never acted on is overruled; one they used is kept', async () => {
  const url = (path: string) => fixtures.url(path)
  const local = (path: string) => url(path).replace('127.0.0.1', 'localhost')
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  // The first tab objects to unloading but was never used.
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    first.id,
    url('/idle'),
  ] as const)
  await loaded(url('/idle'))
  // The second objects too and was clicked.
  await open(url('/guard'))
  await (await tabPage(app, url('/guard'))).locator('#more').click()
  await open(local('/filler'))
  await open(local('/last'))
  await lowMemory()
  expect(await check(11)).toBe(1)
  expect(await check(11)).toBe(0)
  expect(await discardedTabs()).toEqual({
    '/idle': true,
    '/guard': false,
    'localhost/filler': false,
    'localhost/last': false,
  })
  expect(await runInTabWithUrl<number>(app, url('/guard'), 'window.asked')).toBe(1)
  expect((await dialogsAndWindows()).dialogs).toEqual([])
})

test('text in a textarea or a shadow root, a moved range or colour keeps the page', async () => {
  const url = (path: string) => fixtures.url(path)
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    first.id,
    url('/area'),
  ] as const)
  await loaded(url('/area'))
  for (const path of ['/shadow', '/ranged', '/coloured', '/clean', '/filler', '/last']) {
    await open(url(path))
  }
  // Changed by script, as a page restoring a draft would (no input events).
  await runInTabWithUrl(app, url('/area'), `document.querySelector('textarea').value = 'changed'`)
  await runInTabWithUrl(
    app,
    url('/shadow'),
    `document.getElementById('host').shadowRoot.querySelector('input').value = 'b'`,
  )
  await runInTabWithUrl(app, url('/ranged'), `document.querySelector('[type=range]').value = '8'`)
  await runInTabWithUrl(
    app,
    url('/coloured'),
    `document.querySelector('[type=color]').value = '#ff8800'`,
  )
  await lowMemory()
  expect(await check(11)).toBe(0)
  expect(await check(11)).toBe(1)
  expect(await discardedTabs()).toEqual({
    '/area': false,
    '/shadow': false,
    '/ranged': false,
    '/coloured': false,
    '/clean': true,
    '/filler': false,
    '/last': false,
  })
})

/**
 * Starts discarding the first tab, a page whose beforeunload runs for 8 s (Playwright's
 * debugger keeps Chromium from ending it), and returns while that is pending. Other pages
 * are on another site, so the busy renderer process does not hold them up.
 */
const pendingUnload = async () => {
  const local = (path: string) => fixtures.url(path).replace('127.0.0.1', 'localhost')
  const hang = fixtures.url('/hang')
  const [first] = (await tabsState(ui)).tabs
  if (first === undefined) throw new Error('no tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    first.id,
    hang,
  ] as const)
  await loaded(hang)
  for (const path of ['/clean', '/filler', '/last']) await open(local(path))
  await lowMemory()
  const checked = check(11)
  // The input check answers at once; the unload then waits on the handler.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  return { id: first.id, checked }
}

test('closing a tab whose unload is pending ends it; discarding goes on with the next tab', async () => {
  const { id, checked } = await pendingUnload()
  const started = Date.now()
  await ui.evaluate((tabId) => window.dainamo.tabs.close(tabId), id)
  // The closed tab is not counted as discarded: the next one is.
  expect(await checked).toBe(1)
  expect(Date.now() - started).toBeLessThan(3000)
  expect(await discardedTabs()).toEqual({
    'localhost/clean': true,
    'localhost/filler': false,
    'localhost/last': false,
  })
})

test('a page that crashes while its unload is pending ends it and can be reloaded', async () => {
  const { id, checked } = await pendingUnload()
  const started = Date.now()
  await app.evaluate(({ webContents }, target) => {
    webContents
      .getAllWebContents()
      .find((contents) => contents.getURL() === target)
      ?.forcefullyCrashRenderer()
  }, fixtures.url('/hang'))
  expect(await checked).toBe(1)
  expect(Date.now() - started).toBeLessThan(3000)
  expect((await discardedTabs())['localhost/clean']).toBe(true)
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), id)
  await ui.evaluate((tabId) => window.dainamo.tabs.reload(tabId), id)
  await loaded(fixtures.url('/hang'))
  expect(await runInTabWithUrl<string>(app, fixtures.url('/hang'), 'document.title')).toBe('Hang')
})

test('a tab activated or moved while its unload is pending ends up live and shown', async () => {
  test.setTimeout(45_000)
  const { id, checked } = await pendingUnload()
  const pageContents = await app.evaluate(
    ({ webContents }, target) =>
      webContents.getAllWebContents().find((contents) => contents.getURL() === target)?.id ?? -1,
    fixtures.url('/hang'),
  )
  await ui.evaluate((tabId) => window.dainamo.tabs.move(tabId, 2), id)
  await ui.evaluate((tabId) => window.dainamo.tabs.activate(tabId), id)
  // The 5 s wait ends; the check goes on with the next tab.
  expect(await checked).toBe(1)
  // The handler ends (an objection from a page the user never used): the page goes, and
  // as the shown tab it loads again at once.
  await expect
    .poll(
      () =>
        app.evaluate(
          ({ webContents }, contentsId) => webContents.fromId(contentsId)?.isDestroyed() ?? true,
          pageContents,
        ),
      { timeout: 15_000 },
    )
    .toBe(true)
  await expect
    .poll(
      async () => {
        const state = await tabsState(ui)
        const tab = state.tabs.find((candidate) => candidate.id === id)
        return {
          active: state.activeTabId === id,
          index: state.tabs.findIndex((candidate) => candidate.id === id),
          discarded: tab?.isDiscarded,
          loading: tab?.isLoading,
        }
      },
      { timeout: 15_000 },
    )
    .toEqual({ active: true, index: 2, discarded: false, loading: false })
  expect(await runInTabWithUrl<number>(app, fixtures.url('/hang'), 'window.asked')).toBe(0)
})
