import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureRoute } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

/** A page that asks for the location when told to and records the outcome. */
const GEO: FixtureRoute = {
  body: `<!doctype html><title>Geo</title><p>Geo</p>
<script>
  window.geo = null
  window.askGeo = () => {
    window.geo = 'pending'
    navigator.geolocation.getCurrentPosition(
      (position) => { window.geo = 'ok ' + position.coords.latitude },
      (error) => { window.geo = 'error ' + error.code },
    )
  }
  window.geoState = () => navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state)
</script>`,
  type: 'text/html; charset=utf-8',
}

/** A service worker that reports its view of the notification permission. */
const SW_SCRIPT = `self.addEventListener('message', (event) => {
  event.source.postMessage(Notification.permission)
})`

const SW_PAGE: FixtureRoute = {
  body: `<!doctype html><title>Worker</title><p>Worker</p>
<script>
  window.workerPermission = async () => {
    const registration = await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
    return new Promise((resolve) => {
      navigator.serviceWorker.addEventListener('message', (event) => resolve(event.data), {
        once: true,
      })
      registration.active.postMessage('permission?')
    })
  }
</script>`,
  type: 'text/html; charset=utf-8',
}

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
/** The same server under a second origin. */
let otherOrigin: string

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/geo': GEO,
    '/plain': '<!doctype html><title>Plain</title><p>Plain</p>',
    '/slow': {
      body: '<!doctype html><title>Slow</title><p>Slow</p>',
      type: 'text/html; charset=utf-8',
      delayMs: 2_000,
    },
    '/sw': SW_PAGE,
    '/sw.js': {
      body: SW_SCRIPT,
      type: 'text/javascript; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    },
  })
  otherOrigin = fixtures.origin.replace('127.0.0.1', 'localhost')
  launched = await launchApp()
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

const prompt = () => ui.getByTestId('permission-prompt')
const allow = () => ui.getByTestId('permission-allow')
const block = () => ui.getByTestId('permission-block')

const activeUrl = async () => {
  const state = await tabsState(ui)
  return state.tabs.find((tab) => tab.id === state.activeTabId)?.url
}

/**
 * Loads `url` in the active tab and gives it a fixed location: the tests never depend on
 * the OS location service (no system prompt, no network).
 */
const visit = async (url: string) => {
  const state = await tabsState(ui)
  if (state.activeTabId === null) throw new Error('no active tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    state.activeTabId,
    url,
  ] as const)
  await expect.poll(activeUrl).toBe(url)
  await expect
    .poll(async () => {
      const tabs = await tabsState(ui)
      return tabs.tabs.find((tab) => tab.id === tabs.activeTabId)?.isLoading
    })
    .toBe(false)
  await app.evaluate(async ({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    const contents = (child as Electron.WebContentsView).webContents
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
    await contents.debugger.sendCommand('Emulation.setGeolocationOverride', {
      latitude: 51.5,
      longitude: -0.12,
      accuracy: 10,
    })
  })
}

const askGeo = () => runInActiveTab(app, 'window.askGeo()')
const geo = () => runInActiveTab<string | null>(app, 'window.geo')
const geoState = () => runInActiveTab<string>(app, 'window.geoState()')
const settle = () => new Promise((resolve) => setTimeout(resolve, 400))

const openPrivacySettings = async (): Promise<Page> => {
  await clickMenuItem(app, 'show-settings')
  const settings = await tabPage(app, 'dainamo://settings/')
  await settings.getByTestId('settings-nav-privacy').click()
  return settings
}

const storedDecisions = () => {
  const db = new DatabaseSync(join(launched.userDataDir, 'profile', 'dainamo.db'), {
    readOnly: true,
  })
  try {
    return db
      .prepare('SELECT origin, permission, decision FROM site_permissions ORDER BY origin')
      .all()
      .map((row) => ({ ...row }))
  } finally {
    db.close()
  }
}

test('geolocation: allow and block are asked once per site, remembered, and revocable', async () => {
  const site = fixtures.origin
  await visit(fixtures.url('/geo'))
  // Electron reports undecided permissions as denied (it has no "prompt" state).
  expect(await geoState()).toBe('denied')

  await askGeo()
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('permission-origin')).toHaveText(site)
  await expect(prompt()).toContainText('wants to know your location')
  await expect(prompt()).toHaveAttribute('data-permissions', 'geolocation')

  // Allow ignores a click right after the prompt appears (clickjacking).
  // A raw mouse click (no actionability wait), like a user already clicking at that spot.
  await expect(allow()).toHaveAttribute('data-armed', 'false')
  const box = await allow().boundingBox()
  if (box === null) throw new Error('Allow has no box')
  await ui.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await settle()
  await expect(prompt()).toBeVisible()
  expect(await geo()).toBe('pending')

  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  await expect(prompt()).toHaveCount(0)
  await expect.poll(geo).toBe('ok 51.5')
  expect(await geoState()).toBe('granted')
  expect(storedDecisions()).toEqual([
    { origin: site, permission: 'geolocation', decision: 'allow' },
  ])

  // Remembered: a reload asks nothing.
  await visit(fixtures.url('/geo'))
  expect(await geoState()).toBe('granted')
  await askGeo()
  await expect.poll(geo).toBe('ok 51.5')
  await expect(prompt()).toHaveCount(0)

  // Another origin is asked on its own; Block answers PERMISSION_DENIED and is remembered.
  await visit(`${otherOrigin}/geo`)
  await askGeo()
  await expect(ui.getByTestId('permission-origin')).toHaveText(otherOrigin)
  await block().click()
  await expect(prompt()).toHaveCount(0)
  await expect.poll(geo).toBe('error 1')
  expect(await geoState()).toBe('denied')
  await visit(`${otherOrigin}/geo`)
  await askGeo()
  await expect.poll(geo).toBe('error 1')
  await expect(prompt()).toHaveCount(0)

  // Settings lists both and can forget one: the site is asked again.
  const settings = await openPrivacySettings()
  const rows = settings.getByTestId('site-permission')
  await expect(rows).toHaveCount(2)
  const allowed = settings.locator(`[data-testid="site-permission"][data-origin="${site}"]`)
  await expect(allowed).toHaveAttribute('data-decision', 'allow')
  await expect(allowed).toContainText('Allowed')
  await expect(allowed).toContainText('Location')
  await expect(
    settings.locator(`[data-testid="site-permission"][data-origin="${otherOrigin}"]`),
  ).toContainText('Blocked')
  await allowed.getByTestId('site-permission-remove').click()
  await expect(rows).toHaveCount(1)
  expect(storedDecisions()).toEqual([
    { origin: otherOrigin, permission: 'geolocation', decision: 'block' },
  ])

  await ui.locator('[data-testid="tab"]').first().click()
  await visit(fixtures.url('/geo'))
  expect(await geoState()).toBe('denied')
  await askGeo()
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('permission-origin')).toHaveText(site)
})

test('one prompt per tab, dropped on navigation, never remembered unanswered', async () => {
  await visit(fixtures.url('/geo'))
  await askGeo()
  await expect(prompt()).toBeVisible()

  // A different request while the prompt shows is refused at once; the prompt stays.
  const second = await runInActiveTab<string>(app, 'Notification.requestPermission()')
  expect(second).toBe('denied')
  await expect(prompt()).toHaveAttribute('data-permissions', 'geolocation')

  // Navigating drops it, without an answer being stored.
  await visit(fixtures.url('/plain'))
  await expect(prompt()).toHaveCount(0)
  expect(storedDecisions()).toEqual([])

  // So the site is asked again; notifications get their own prompt.
  await visit(fixtures.url('/geo'))
  await askGeo()
  await expect(prompt()).toBeVisible()
  await block().click()
  await expect.poll(geo).toBe('error 1')
  const notification = runInActiveTab<string>(app, 'Notification.requestPermission()')
  await expect(prompt()).toContainText('wants to show notifications')
  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  expect(await notification).toBe('granted')
  expect(await runInActiveTab(app, 'Notification.permission')).toBe('granted')
})

test('cross-origin frames, internal pages and the browser UI get no prompt', async () => {
  // A cross-origin iframe, even with allow="geolocation", is refused without a prompt.
  await visit(fixtures.url('/plain'))
  await runInActiveTab(
    app,
    `new Promise((resolve) => {
      const frame = document.createElement('iframe')
      frame.allow = 'geolocation'
      frame.src = ${JSON.stringify(`${otherOrigin}/geo`)}
      frame.onload = resolve
      document.body.append(frame)
    })`,
  )
  const framed = await app.evaluate(async ({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    const frame = (child as Electron.WebContentsView).webContents.mainFrame.frames[0]
    if (frame === undefined) throw new Error('no iframe')
    return (await frame.executeJavaScript(
      `new Promise((resolve) => navigator.geolocation.getCurrentPosition(
        () => resolve('ok'), (error) => resolve('error ' + error.code)))`,
      true,
    )) as string
  })
  expect(framed).toBe('error 1')
  await expect(prompt()).toHaveCount(0)

  // Internal pages are never asked about (and cannot list decisions unless they are settings).
  await ui.evaluate(() => window.dainamo.tabs.create())
  const newTab = await tabPage(app, 'dainamo://newtab/')
  const internal = await newTab.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const located = await new Promise<string>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        () => {
          resolve('ok')
        },
        (error) => {
          resolve(`error ${error.code}`)
        },
      )
    })
    const listed = await bridge.permissions.list().then(
      () => 'listed',
      (error: unknown) => String(error),
    )
    const revoked = await bridge.permissions.revoke('https://a.example', 'camera').then(
      () => 'revoked',
      (error: unknown) => String(error),
    )
    return { located, listed, revoked }
  })
  expect(internal.located).toBe('error 1')
  expect(internal.listed).toContain('[forbidden]')
  expect(internal.revoked).toContain('[forbidden]')
  await expect(prompt()).toHaveCount(0)

  // Neither is the browser UI.
  const uiLocated = await ui.evaluate(
    () =>
      new Promise<string>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          () => {
            resolve('ok')
          },
          (error) => {
            resolve(`error ${error.code}`)
          },
        )
      }),
  )
  expect(uiLocated).toBe('error 1')
  expect(storedDecisions()).toEqual([])
})

test('a long host is cut from the left in prompts, so its real end stays visible', async () => {
  const labels = ['a', 'b', 'c'].map((letter) => letter.repeat(60))
  const host = `accounts.google.com.${labels.join('.')}.localhost`
  const origin = fixtures.origin.replace('127.0.0.1', host)
  await visit(`${origin}/geo`)
  await askGeo()
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('permission-origin')).toHaveText(origin)
  await expect(prompt()).toContainText('wants to know your location')

  /** Which ends of the host the user can see in the prompt's origin `testId`. */
  const visibleEnds = (testId: string) =>
    ui.evaluate((id) => {
      const box = document.querySelector(`[data-testid="${id}"] [data-origin-host]`)
      const text = box?.querySelector('bdi')?.firstChild
      if (!(box instanceof HTMLElement) || !(text instanceof Text)) throw new Error('no host')
      const bounds = box.getBoundingClientRect()
      const rectOf = (start: number, end: number) => {
        const range = document.createRange()
        range.setStart(text, start)
        range.setEnd(text, end)
        return range.getBoundingClientRect()
      }
      const inside = (rect: DOMRect) =>
        rect.left >= bounds.left - 0.5 && rect.right <= bounds.right + 0.5
      return {
        clipped: box.scrollWidth > box.clientWidth,
        start: inside(rectOf(0, 'accounts'.length)),
        end: inside(rectOf(text.length - 'localhost'.length, text.length)),
      }
    }, testId)
  expect(await visibleEnds('permission-origin')).toEqual({ clipped: true, start: false, end: true })
  await block().click()
  await expect(prompt()).toHaveCount(0)

  // The external-app prompt shows its origin the same way.
  await runInActiveTab(
    app,
    `const link = document.createElement('a')
    link.href = 'mailto:someone@example.com'
    document.body.append(link)
    link.click()`,
  )
  await expect(ui.getByTestId('external-request-bar')).toBeVisible()
  await expect(ui.getByTestId('external-origin')).toHaveText(origin)
  expect(await visibleEnds('external-origin')).toEqual({ clipped: true, start: false, end: true })
  await ui.getByTestId('external-deny').click()
})

test('a prompt raised while the page is leaving goes away with it', async () => {
  await visit(fixtures.url('/geo'))
  // The navigation starts first; the leaving page asks while the next one is still loading.
  await runInActiveTab(app, `location.href = '/slow'; setTimeout(() => window.askGeo(), 200)`)
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('permission-origin')).toHaveText(fixtures.origin)
  await expect.poll(activeUrl).toBe(fixtures.url('/slow'))
  await expect
    .poll(async () => {
      const tabs = await tabsState(ui)
      return tabs.tabs.find((tab) => tab.id === tabs.activeTabId)?.isLoading
    })
    .toBe(false)
  await expect(prompt()).toHaveCount(0)
  expect(storedDecisions()).toEqual([])
})

test('a service worker sees the notification permission its site was given', async () => {
  await visit(fixtures.url('/sw'))
  expect(await runInActiveTab(app, 'window.workerPermission()')).toBe('denied')
  const asked = runInActiveTab<string>(app, 'Notification.requestPermission()')
  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  expect(await asked).toBe('granted')
  expect(await runInActiveTab(app, 'window.workerPermission()')).toBe('granted')
})
