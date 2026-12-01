import { readFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer, type FixtureReply } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { runInActiveTab, tabsState } from './support/tabs'

const USER = 'alice-e2e-user'
const PASSWORD = 'pw-e2e-Zq81-secret'
const BASIC = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`

/** 401 with a Basic challenge unless the request carries the fixture's credentials. */
const protectedPage =
  (body: string) =>
  (request: IncomingMessage): FixtureReply =>
    request.headers.authorization === BASIC
      ? body
      : {
          status: 401,
          body: '<!doctype html><title>Denied</title><p>401: the server says no</p>',
          type: 'text/html; charset=utf-8',
          headers: { 'WWW-Authenticate': 'Basic realm="Fixture\t\t realm"' },
        }

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
/** The fixture server under a second origin (localhost instead of 127.0.0.1). */
let otherOrigin: string

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/auth': protectedPage('<!doctype html><title>Signed in</title><p>welcome</p>'),
    '/auth-image': protectedPage('not really an image'),
    '/plain': '<!doctype html><title>Plain</title><p>plain</p>',
    '/embeds': '<!doctype html><title>Embeds</title><p>embeds</p>',
    // A link on this site that leads to another site, which asks for a password.
    '/to-other': () => ({
      status: 302,
      body: '',
      type: 'text/plain',
      headers: { Location: `${otherOrigin}/auth` },
    }),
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

const prompt = () => ui.getByTestId('auth-prompt')
const signIn = () => ui.getByTestId('auth-sign-in')
const settle = () => new Promise((resolve) => setTimeout(resolve, 400))

const activeTab = async () => {
  const state = await tabsState(ui)
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return tab
}

/** Starts loading `url` in the active tab (without waiting for it: it may wait for us). */
const navigate = async (url: string) => {
  const tab = await activeTab()
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    url,
  ] as const)
}

const visit = async (url: string) => {
  await navigate(url)
  await expect.poll(async () => (await activeTab()).url).toBe(url)
  await expect.poll(async () => (await activeTab()).isLoading).toBe(false)
}

const pageTitle = () => runInActiveTab<string>(app, 'document.title')

/** Fills the prompt and submits it once Sign in accepts input. */
const answer = async (user: string, password: string) => {
  await ui.getByTestId('auth-username').fill(user)
  await ui.getByTestId('auth-password').fill(password)
  await expect(signIn()).toHaveAttribute('data-armed', 'true')
  await signIn().click()
}

const logText = () => readFile(join(launched.userDataDir, 'logs', 'main.log'), 'utf8')

/** The browser UI element with the keyboard focus, by test id. */
const focused = () => ui.evaluate(() => document.activeElement?.getAttribute('data-testid'))

/** Requests that carried credentials. */
const signedRequests = () => fixtures.requests.filter((r) => r.headers.authorization !== undefined)

/**
 * Whether the active tab's page reports the keyboard focus. The e2e window may not have the
 * OS focus, so `isFocused()` is not reliable there: tests set what main sees.
 */
const setPageFocus = (focusedNow: boolean) =>
  app.evaluate(({ BrowserWindow }, value) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    const contents = (child as Electron.WebContentsView | undefined)?.webContents
    if (contents === undefined) throw new Error('no attached tab view')
    contents.isFocused = () => value
  }, focusedNow)

/** Runs `script` in the main frame of the tab showing `url` (without waiting for loads). */
const runInPage = (url: string, script: string) =>
  app.evaluate(
    async ({ webContents }, { pageUrl, code }) => {
      const page = webContents.getAllWebContents().find((c) => c.getURL() === pageUrl)
      if (page === undefined) throw new Error('no such page')
      return await page.mainFrame.executeJavaScript(code)
    },
    { pageUrl: url, code: script },
  )

test('a site that needs a password: the prompt names it; wrong, then right credentials', async () => {
  // The page has the keyboard as it loads (as after Enter in the address bar).
  await setPageFocus(true)
  await navigate(fixtures.url('/auth'))
  await expect(prompt()).toBeVisible()
  await expect(prompt()).toHaveAttribute('data-kind', 'server')
  // Asked over the site's committed 401 page: the address bar shows who asks.
  expect(await pageTitle()).toBe('Denied')
  expect((await activeTab()).url).toBe(fixtures.url('/auth'))
  await expect(ui.getByTestId('auth-retry')).toHaveCount(0)
  // Loopback http counts as secure (no warning); plain http elsewhere is unit tested.
  await expect(ui.getByTestId('auth-insecure')).toHaveCount(0)
  await expect(ui.getByTestId('auth-origin')).toHaveText(fixtures.origin)
  // The realm is the server's text, cleaned (one line) and attributed to it.
  await expect(ui.getByTestId('auth-realm')).toContainText('The site says: “Fixture realm”')
  await expect(ui.getByTestId('auth-password')).toHaveAttribute('type', 'password')
  await expect(ui.getByTestId('auth-password')).toHaveAttribute('autocomplete', 'off')
  // The prompt takes the keyboard focus, in its user name field.
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('auth-username')

  // Sign in ignores a click right after the prompt appears (clickjacking): a raw mouse click,
  // with no actionability wait, like a user already clicking at that spot.
  await ui.getByTestId('auth-username').fill(USER)
  await ui.getByTestId('auth-password').fill(PASSWORD)
  await expect(signIn()).toHaveAttribute('data-armed', 'false')
  const box = await signIn().boundingBox()
  if (box === null) throw new Error('Sign in has no box')
  await ui.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await ui.getByTestId('auth-password').press('Enter')
  await settle()
  await expect(prompt()).toBeVisible()
  expect(fixtures.requests.filter((r) => r.path === '/auth' && r.headers.authorization)).toEqual([])

  // Wrong credentials: the server challenges again and the prompt comes back, empty.
  await answer(USER, 'wrong')
  await expect
    .poll(() => fixtures.requests.filter((r) => r.headers.authorization !== undefined).length)
    .toBe(1)
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('auth-username')).toHaveValue('')
  await expect(ui.getByTestId('auth-retry')).toHaveText('Wrong user name or password.')
  // What the user sent was refused: the prompt keeps the keyboard.
  await expect.poll(focused).toBe('auth-username')

  await answer(USER, PASSWORD)
  await expect(prompt()).toHaveCount(0)
  await expect.poll(pageTitle).toBe('Signed in')
  expect((await activeTab()).url).toBe(fixtures.url('/auth'))

  // Never written to the log, in any form.
  const log = await logText()
  expect(log).toContain('showing a sign-in prompt')
  for (const secret of [USER, PASSWORD, BASIC.slice(6)]) expect(log).not.toContain(secret)
})

test('Cancel leaves the server’s 401 page', async () => {
  await navigate(fixtures.url('/auth'))
  await expect(prompt()).toBeVisible()
  await ui.getByTestId('auth-cancel').click()
  await expect(prompt()).toHaveCount(0)
  await expect.poll(pageTitle).toBe('Denied')
  expect((await activeTab()).url).toBe(fixtures.url('/auth'))
  await settle()
  expect(signedRequests()).toEqual([])
})

test('a link to another site that asks: the address bar and page are that site’s', async () => {
  await visit(fixtures.url('/plain'))
  await navigate(fixtures.url('/to-other'))
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('auth-origin')).toHaveText(otherOrigin)
  // Not the page the user came from: the redirect target's 401 page, under its own URL.
  expect((await activeTab()).url).toBe(`${otherOrigin}/auth`)
  await expect(ui.getByTestId('address-bar')).toHaveValue(/^localhost:\d+\/auth$/)
  expect(await pageTitle()).toBe('Denied')

  // Signing in reloads that page with the credentials, which go to that site only.
  await answer(USER, PASSWORD)
  await expect.poll(pageTitle).toBe('Signed in')
  expect((await activeTab()).url).toBe(`${otherOrigin}/auth`)
  expect(signedRequests().map((request) => request.headers.host)).toEqual([
    new URL(otherOrigin).host,
  ])
})

test('the prompt never takes the keyboard from the address bar', async () => {
  await visit(fixtures.url('/plain'))
  const bar = ui.getByTestId('address-bar')
  await bar.click()
  await setPageFocus(false)
  await bar.fill('typed')
  await ui.keyboard.press('End')
  // The page asks while the user types in the address bar (it saw the blur).
  await runInPage(fixtures.url('/plain'), `void fetch('/auth-image'); 1`)
  await expect(prompt()).toBeVisible()
  await expect(signIn()).toHaveAttribute('data-armed', 'true')
  await ui.keyboard.type('-more')
  await expect(bar).toHaveValue('typed-more')
  await expect(ui.getByTestId('auth-username')).toHaveValue('')
  expect(await focused()).toBe('address-bar')
  expect(signedRequests()).toEqual([])
})

test('a prompt that took the focus from the page sends nothing until the user engages', async () => {
  await visit(fixtures.url('/plain'))
  // The page has the keyboard (loading a URL gives it the focus); then it asks.
  await setPageFocus(true)
  const status = runInPage(
    fixtures.url('/plain'),
    `fetch('/auth-image').then((response) => response.status)`,
  )
  await expect(prompt()).toBeVisible()
  await expect.poll(focused).toBe('auth-username')
  await expect(prompt()).toHaveAttribute('data-engaged', 'false')
  // Enter, even after the delay, does nothing before the user engages with the prompt.
  await expect(signIn()).toHaveAttribute('data-armed', 'true')
  await ui.keyboard.press('Enter')
  await settle()
  await expect(prompt()).toBeVisible()
  expect(signedRequests()).toEqual([])
  // Typing in it does.
  await ui.keyboard.type(USER)
  await expect(prompt()).toHaveAttribute('data-engaged', 'true')
  await ui.keyboard.press('Tab')
  await ui.keyboard.type(PASSWORD)
  await ui.keyboard.press('Enter')
  expect(await status).toBe(200)
})

test('cross-origin subresources and frames never prompt; same-origin ones do', async () => {
  // A page on another origin embeds the protected URLs as an image, an iframe and a script.
  await visit(`${otherOrigin}/embeds`)
  await runInActiveTab(
    app,
    `(() => {
      const image = document.createElement('img')
      image.src = ${JSON.stringify(fixtures.url('/auth-image'))}
      const frame = document.createElement('iframe')
      frame.src = ${JSON.stringify(fixtures.url('/auth'))}
      const script = document.createElement('script')
      script.src = ${JSON.stringify(fixtures.url('/auth-image?script'))}
      document.body.append(image, frame, script)
    })()`,
  )
  await expect
    .poll(
      () =>
        new Set(
          fixtures.requests
            .map((request) => request.path)
            .filter((path) => path !== '/favicon.ico'),
        ),
    )
    .toEqual(new Set(['/embeds', '/auth-image', '/auth']))
  await expect
    .poll(() => fixtures.requests.filter((request) => request.path === '/auth-image').length)
    .toBe(2)
  await settle()
  await expect(prompt()).toHaveCount(0)
  // The iframe got the 401 body.
  await expect
    .poll(() =>
      app.evaluate(({ webContents }, url) => {
        const frames = webContents.getAllWebContents().flatMap((c) => c.mainFrame.framesInSubtree)
        return frames.some((frame) => frame.url === url)
      }, fixtures.url('/auth')),
    )
    .toBe(true)

  // The same request from the protected site's own page prompts.
  await visit(fixtures.url('/plain'))
  await runInActiveTab(
    app,
    `window.status401 = fetch('/auth-image').then((r) => r.status); 'started'`,
  )
  await expect(prompt()).toBeVisible()
  await expect(ui.getByTestId('auth-origin')).toHaveText(fixtures.origin)
  await ui.getByTestId('auth-cancel').click()
  expect(await runInActiveTab(app, 'window.status401')).toBe(401)
})

test('the prompt goes away when the tab navigates, and when it closes', async () => {
  await navigate(fixtures.url('/auth'))
  await expect(prompt()).toBeVisible()
  await visit(fixtures.url('/plain'))
  await expect(prompt()).toHaveCount(0)
  expect(await pageTitle()).toBe('Plain')

  // A second tab with a prompt, closed while it shows: the first tab is unaffected.
  await ui.evaluate((url) => window.dainamo.tabs.create({ url }), fixtures.url('/auth'))
  await expect(prompt()).toBeVisible()
  const second = await activeTab()
  await ui.evaluate((id) => window.dainamo.tabs.close(id), second.id)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  await expect(prompt()).toHaveCount(0)
  expect(await pageTitle()).toBe('Plain')
})

test('one prompt per tab, and only the browser UI can answer it', async () => {
  // Web pages have no bridge at all.
  await visit(fixtures.url('/plain'))
  expect(await runInActiveTab(app, 'typeof window.dainamo')).toBe('undefined')

  await navigate(fixtures.url('/auth'))
  await expect(prompt()).toBeVisible()
  const id = Number(await prompt().getAttribute('data-request-id'))
  expect(id).toBeGreaterThan(0)

  const tab = await activeTab()

  // The 401 page (same origin) asks too while the prompt is up: its challenge is cancelled
  // at once (it gets the 401), and the prompt stays the first one.
  expect(
    await runInPage(
      fixtures.url('/auth'),
      `fetch('/auth-image').then((response) => response.status)`,
    ),
  ).toBe(401)
  await expect(prompt()).toHaveAttribute('data-request-id', String(id))

  // An answer for another prompt id is ignored; the right one signs in.
  await ui.evaluate(
    ([tabId, requestId, user, password]) =>
      window.dainamo.auth.resolveRequest(tabId, requestId, { username: user, password }),
    [tab.id, id + 1000, USER, PASSWORD] as const,
  )
  await settle()
  await expect(prompt()).toBeVisible()
  await ui.evaluate(
    ([tabId, requestId, user, password]) =>
      window.dainamo.auth.resolveRequest(tabId, requestId, { username: user, password }),
    [tab.id, id, USER, PASSWORD] as const,
  )
  await expect.poll(pageTitle).toBe('Signed in')
})

test('a proxy that needs a password is named as the proxy', async () => {
  const proxy = await FixtureServer.start({
    '/page': (request: IncomingMessage): FixtureReply =>
      request.headers['proxy-authorization'] === BASIC
        ? '<!doctype html><title>Through the proxy</title><p>proxied</p>'
        : {
            status: 407,
            body: 'proxy says no',
            type: 'text/plain',
            headers: { 'Proxy-Authenticate': 'Basic realm="Fixture proxy"' },
          },
  })
  try {
    const port = new URL(proxy.origin).port
    await app.evaluate(async ({ session }, proxyPort) => {
      await session.fromPartition('persist:browsing').setProxy({
        proxyRules: `http=127.0.0.1:${proxyPort}`,
        // Loopback is bypassed by default; this test's proxy is local.
        proxyBypassRules: '<-loopback>',
      })
    }, port)
    await navigate('http://proxied.example/page')
    await expect(prompt()).toBeVisible()
    await expect(prompt()).toHaveAttribute('data-kind', 'proxy')
    await expect(ui.getByTestId('auth-origin')).toHaveText(`127.0.0.1:${port}`)
    await expect(prompt()).toContainText('The proxy')
    await expect(ui.getByTestId('auth-realm')).toContainText('It says: “Fixture proxy”')
    await answer(USER, PASSWORD)
    await expect.poll(pageTitle).toBe('Through the proxy')
  } finally {
    await proxy.stop()
  }
})
