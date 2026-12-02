import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply } from './support/fixture-server'
import { clickMenuItem, tabPage } from './support/pages'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { browserUis, newBrowserUi, readProfile, visitIn } from './support/windows'

const USER = 'alice-e2e'
const SECRET = 'pw-e2e-Kq72-secret'
const BASIC = `Basic ${Buffer.from(`${USER}:${SECRET}`).toString('base64')}`

const loginForm = (action: string) => `<!doctype html><title>Sign in</title>
<form action="${action}" method="post">
  <input id="user" name="user" autocomplete="username">
  <input id="pw" name="pw" type="password" autocomplete="current-password">
  <button id="go">Sign in</button>
</form>`

/** A single-page app: the form goes away after sign-in, with no navigation. */
const SPA = `<!doctype html><title>App</title>
<form id="form">
  <input id="user" autocomplete="username">
  <input id="pw" type="password">
  <button id="go">Sign in</button>
</form>
<script>
  document.getElementById('form').addEventListener('submit', (event) => {
    event.preventDefault()
    setTimeout(() => {
      document.getElementById('form').remove()
      document.title = 'Signed in'
    }, 100)
  })
</script>`

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
/** The fixture server under another origin (localhost instead of 127.0.0.1). */
let otherOrigin: string
let scratch: string

/** `none`: a machine without OS re-authentication (Windows, Linux, a Mac without Touch ID). */
const launch = async (reauth: 'allow' | 'deny' | 'none' = 'allow') => {
  launched = await launchApp({
    env: { DAINAMO_E2E_FAKE_SAFE_STORAGE: '1', DAINAMO_E2E_REAUTH: reauth },
  })
  app = launched.app
  ui = await browserUi(app)
}

test.beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'dainamo-e2e-passwords-'))
  fixtures = await FixtureServer.start({
    '/login': loginForm('/welcome'),
    '/login-fails': loginForm('/denied'),
    // A refused sign-in answered with 200 and the form again, as many sites do.
    '/login-fails-200': loginForm('/login-again'),
    '/login-again': loginForm('/welcome').replace('<form', '<p>Wrong password.</p><form'),
    // The site's URL, but an opaque origin: its script is not the site's (D-106). A
    // single-page sign-in: a navigation from an opaque origin to 127.0.0.1 would be blocked
    // (a POST into the local network, D-061).
    '/sandboxed': {
      body: SPA,
      type: 'text/html; charset=utf-8',
      headers: { 'Content-Security-Policy': 'sandbox allow-forms allow-scripts' },
    },
    '/welcome': '<!doctype html><title>Welcome</title><p>signed in</p>',
    '/denied': { status: 403, body: '<title>Denied</title>', type: 'text/html' },
    '/spa': SPA,
    '/framed': () =>
      `<!doctype html><title>Framed</title><iframe id="frame" src="${otherOrigin}/login" width="400" height="200"></iframe>`,
    '/auth': (request: IncomingMessage): FixtureReply =>
      request.headers.authorization === BASIC
        ? '<!doctype html><title>Signed in</title><p>welcome</p>'
        : {
            status: 401,
            body: '<!doctype html><title>Denied</title>',
            type: 'text/html; charset=utf-8',
            headers: { 'WWW-Authenticate': 'Basic realm="Fixture"' },
          },
  })
  otherOrigin = fixtures.origin.replace('127.0.0.1', 'localhost')
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
  await rm(scratch, { recursive: true, force: true })
})

const offer = () => ui.getByTestId('login-offer')
const settle = (ms = 2_500) => new Promise((resolve) => setTimeout(resolve, ms))

/** Rows in the profile's logins table (as stored: encrypted blobs). */
const storedLogins = () =>
  readProfile(launched.userDataDir, (db) =>
    db.prepare('SELECT origin, username_encrypted, password_encrypted FROM logins').all(),
  )

/** Signs in on the active tab's login page, as the user would. */
const signIn = async (url: string, user = USER, password = SECRET) => {
  await visitIn(ui, url)
  const page = await tabPage(app, url)
  await page.locator('#user').fill(user)
  await page.locator('#pw').fill(password)
  await page.locator('#go').click()
  return page
}

const saveOffer = async () => {
  await expect(offer()).toBeVisible()
  await expect(ui.getByTestId('login-offer-save')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('login-offer-save').click()
  await expect(offer()).toHaveCount(0)
}

const activeTabId = () =>
  ui.evaluate(async () => {
    const id = (await window.dainamo.tabs.getState()).activeTabId
    if (id === null) throw new Error('no active tab')
    return id
  })

const openPasswordsPage = async () => {
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://passwords/' }))
  const page = await tabPage(app, 'dainamo://passwords/')
  await expect(page.getByTestId('passwords-reauth')).toBeVisible()
  return page
}

const pageApi = (page: Page) => ({
  list: () =>
    page.evaluate(() =>
      (window as unknown as { dainamo: InternalBridge }).dainamo.passwords.list(),
    ),
})

/** Imports `csv` through dainamo://passwords (the open dialog stubbed). */
const importCsv = async (page: Page, csv: string) => {
  const file = join(scratch, `import-${String(Date.now())}.csv`)
  await writeFile(file, csv)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] })
  }, file)
  await page.getByTestId('passwords-import').click()
  await expect(page.getByTestId('passwords-notice')).toContainText('Imported')
}

test('a sign-in is offered, saved encrypted, and filled from the key on the next visit', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await expect(offer()).toHaveAttribute('data-kind', 'save')
  await expect(ui.getByTestId('login-offer-username')).toHaveText(USER)
  await expect(ui.getByTestId('login-offer-origin')).toHaveText(fixtures.origin)
  // The browser UI never holds the password.
  expect(await ui.content()).not.toContain(SECRET)
  await saveOffer()

  const rows = storedLogins()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ origin: fixtures.origin })
  expect(Buffer.from(rows[0]?.password_encrypted as Uint8Array).toString('utf8')).not.toContain(
    SECRET,
  )

  // Next visit: nothing is filled until the user picks a login from the key.
  await visitIn(ui, fixtures.url('/login'))
  const page = await tabPage(app, fixtures.url('/login'))
  await settle(1_000)
  expect(await page.locator('#pw').inputValue()).toBe('')
  await ui.getByTestId('login-key').click()
  await expect(ui.getByTestId('login-chooser-account')).toHaveText(USER)
  await ui.getByTestId('login-chooser-account').click()
  await expect(ui.getByTestId('login-chooser')).toHaveCount(0)
  await expect(page.locator('#user')).toHaveValue(USER)
  await expect(page.locator('#pw')).toHaveValue(SECRET)

  // Signing in with it again offers nothing (it is saved).
  await page.locator('#go').click()
  await settle()
  await expect(offer()).toHaveCount(0)
})

test('a single-page sign-in is captured; a refused one and a site never to save are not', async () => {
  await launch()
  await signIn(fixtures.url('/spa'))
  await expect(offer()).toBeVisible({ timeout: 10_000 })
  await expect(ui.getByTestId('login-offer-username')).toHaveText(USER)
  await ui.getByTestId('login-offer-dismiss').click()
  await expect(offer()).toHaveCount(0)

  // An error status after submitting: no offer.
  await signIn(fixtures.url('/login-fails'))
  await settle()
  await expect(offer()).toHaveCount(0)

  // Never for this site is remembered.
  await signIn(fixtures.url('/login'))
  await expect(offer()).toBeVisible()
  await ui.getByTestId('login-offer-never').click()
  await signIn(fixtures.url('/login'), 'bob', 'another-pw')
  await settle()
  await expect(offer()).toHaveCount(0)
  expect(storedLogins()).toHaveLength(0)
  const page = await openPasswordsPage()
  await expect(page.getByTestId('never-saved-row')).toHaveText(fixtures.origin)
})

test('a private window never offers to save, but fills on request', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await saveOffer()

  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const regular = ui
  ui = await newBrowserUi(app, known)
  await signIn(fixtures.url('/login'), 'private-user', 'private-pw')
  await settle()
  await expect(offer()).toHaveCount(0)
  expect(storedLogins()).toHaveLength(1)

  await visitIn(ui, fixtures.url('/login'))
  const page = await tabPage(app, fixtures.url('/login'))
  await ui.getByTestId('login-key').click()
  await ui.getByTestId('login-chooser-account').click()
  await expect(page.locator('#pw')).toHaveValue(SECRET)
  // A private window writes nothing to the profile, not even the use count (D-051).
  await settle(1_000)
  expect(
    readProfile(launched.userDataDir, (db) =>
      db.prepare('SELECT times_used, last_used_at FROM logins').all(),
    ),
  ).toEqual([{ times_used: 0, last_used_at: null }])
  ui = regular
})

test('a cross-origin frame is never filled nor captured', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await saveOffer()

  await visitIn(ui, fixtures.url('/framed'))
  await expect(ui.getByTestId('login-key')).toBeVisible()
  await ui.getByTestId('login-key').click()
  await ui.getByTestId('login-chooser-account').click()
  await expect(ui.getByTestId('login-chooser-outcome')).toContainText('No password field')
  const framed = await tabPage(app, fixtures.url('/framed'))
  const frame = framed.frameLocator('#frame')
  await expect(frame.locator('#pw')).toHaveValue('')
  await expect(frame.locator('#user')).toHaveValue('')
  await ui.getByTestId('login-chooser-close').click()

  // A sign-in inside the other origin's frame is not the page's login.
  await frame.locator('#user').fill('framed-user')
  await frame.locator('#pw').fill('framed-pw')
  await frame.locator('#go').click()
  await settle()
  await expect(offer()).toHaveCount(0)
})

test('a page in a CSP sandbox is neither filled nor captured, though its URL is the site', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await saveOffer()
  const [login] = readProfile(launched.userDataDir, (db) =>
    db.prepare('SELECT id FROM logins').all(),
  )

  await visitIn(ui, fixtures.url('/sandboxed'))
  const page = await tabPage(app, fixtures.url('/sandboxed'))
  expect(await page.evaluate(() => self.origin)).toBe('null')
  await settle(500)
  await expect(ui.getByTestId('login-key')).toHaveCount(0)
  const tabId = await activeTabId()
  expect(
    await ui.evaluate(([tab, id]) => window.dainamo.passwords.fill(tab, id), [
      tabId,
      Number(login?.id ?? -1),
    ] as const),
  ).toEqual({ outcome: 'refused' })
  expect(await page.locator('#pw').inputValue()).toBe('')

  // A sign-in from it is not offered (the /spa test shows the same sign-in offered when the
  // page has its site's origin).
  await page.locator('#user').fill('sandboxed-user')
  await page.locator('#pw').fill('sandboxed-pw')
  await page.locator('#go').click()
  await expect(page).toHaveTitle('Signed in')
  await settle(6_000)
  await expect(offer()).toHaveCount(0)
})

test('a refused sign-in answered with 200 and the form again offers no update', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await saveOffer()
  const before = storedLogins()

  const page = await signIn(fixtures.url('/login-fails-200'), USER, 'a-wrong-password')
  await expect(page).toHaveTitle('Sign in')
  await expect(page.getByText('Wrong password.')).toBeVisible()
  await settle()
  await expect(offer()).toHaveCount(0)
  expect(storedLogins()).toEqual(before)

  // The same form leading to a page without one is a sign-in that worked.
  await page.locator('#user').fill(USER)
  await page.locator('#pw').fill('a-new-password')
  await page.locator('#go').click()
  await expect(offer()).toHaveAttribute('data-kind', 'update')
})

test('an https login is never filled into the http page of the same host', async () => {
  await launch()
  const page = await openPasswordsPage()
  const httpsOrigin = fixtures.origin.replace('http:', 'https:')
  await importCsv(page, `name,url,username,password,note\nx,${httpsOrigin}/,${USER},${SECRET},\n`)
  const [login] = await pageApi(page).list()
  expect(login?.origin).toBe(httpsOrigin)

  await visitIn(ui, fixtures.url('/login'))
  const site = await tabPage(app, fixtures.url('/login'))
  await settle(500)
  await expect(ui.getByTestId('login-key')).toHaveCount(0)
  const tabId = await activeTabId()
  expect(
    await ui.evaluate(([tab, id]) => window.dainamo.passwords.fill(tab, id), [
      tabId,
      login?.id ?? -1,
    ] as const),
  ).toEqual({ outcome: 'refused' })
  expect(await site.locator('#pw').inputValue()).toBe('')
})

test('dainamo://passwords lists, reveals, edits, deletes, exports and imports', async () => {
  await launch()
  await signIn(fixtures.url('/login'))
  await saveOffer()
  const page = await openPasswordsPage()
  await expect(page.getByTestId('passwords-reauth')).toContainText('simulated')
  const row = page.getByTestId('password-row')
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('password-origin')).toHaveText(fixtures.origin)
  await expect(row.getByTestId('password-username')).toHaveText(USER)
  await expect(row.getByTestId('password-value')).not.toContainText(SECRET)
  await row.getByTestId('password-reveal').click()
  await expect(row.getByTestId('password-value')).toHaveText(SECRET)

  // A copied password is marked for clipboard managers and history to leave out (D-107).
  await row.getByTestId('password-copy').click()
  await expect(page.getByTestId('passwords-notice')).toContainText('Password copied')
  const clip = await app.evaluate(async ({ clipboard }) => ({
    text: await clipboard.readText(),
    types: (await clipboard.read()).flatMap((item) => item.types),
  }))
  expect(clip.text).toBe(SECRET)
  const marker = {
    darwin: 'org.nspasteboard.ConcealedType',
    win32: 'ExcludeClipboardContentFromMonitorProcessing',
    linux: 'x-kde-passwordManagerHint',
  }[process.platform as 'darwin' | 'win32' | 'linux']
  expect(clip.types).toContain(`electron application/osclipboard;format="${marker}"`)

  await row.getByTestId('password-edit').click()
  await row.getByTestId('password-edit-username').fill('renamed')
  await row.getByTestId('password-edit-password').fill('new-secret')
  await row.getByTestId('password-edit-save').click()
  await expect(row.getByTestId('password-username')).toHaveText('renamed')

  // Export (after the warning), then import into an emptied list: a round trip.
  const target = join(scratch, 'export.csv')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path })
  }, target)
  await page.getByTestId('passwords-export').click()
  await expect(page.getByTestId('passwords-export-warning')).toBeVisible()
  await page.getByTestId('passwords-export-confirm').click()
  await expect(page.getByTestId('passwords-notice')).toHaveText('Exported 1 password.')
  const csv = await readFile(target, 'utf8')
  expect(csv).toBe(
    `name,url,username,password,note\r\n${fixtures.origin.replace('http://', '')},${fixtures.origin}/,renamed,new-secret,\r\n`,
  )

  await row.getByTestId('password-delete').click()
  await row.getByTestId('password-delete-confirm').click()
  await expect(row).toHaveCount(0)
  await expect(page.getByTestId('passwords-empty')).toBeVisible()

  await importCsv(page, csv)
  await expect(page.getByTestId('passwords-notice')).toHaveText('Imported 1 password.')
  await expect(page.getByTestId('password-username')).toHaveText('renamed')
  // Hostile rows are skipped, the rest imported.
  await importCsv(
    page,
    `url,username,password\njavascript:alert(1),x,y\n${otherOrigin}/,"a,""b",p\n`,
  )
  await expect(page.getByTestId('passwords-notice')).toHaveText(
    'Imported 1 password. 1 row skipped as invalid.',
  )
  await page.getByTestId('passwords-search').fill('a,"b')
  await expect(page.getByTestId('password-row')).toHaveCount(1)
  await expect(page.getByTestId('password-origin')).toHaveText(otherOrigin)
})

test('without OS re-authentication, an export must be confirmed by typing "export"', async () => {
  await launch('none')
  await signIn(fixtures.url('/login'))
  await saveOffer()
  const page = await openPasswordsPage()
  await expect(page.getByTestId('passwords-reauth')).toContainText('type "export"')
  const target = join(scratch, 'typed.csv')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path })
  }, target)
  await page.getByTestId('passwords-export').click()
  const confirm = page.getByTestId('passwords-export-confirm')
  await expect(confirm).toBeDisabled()
  await page.getByTestId('passwords-export-typed').fill('expor')
  await expect(confirm).toBeDisabled()
  await page.getByTestId('passwords-export-typed').press('Enter')
  await expect(page.getByTestId('passwords-notice')).toHaveCount(0)
  await page.getByTestId('passwords-export-typed').fill('export')
  await confirm.click()
  await expect(page.getByTestId('passwords-notice')).toHaveText('Exported 1 password.')
  expect(await readFile(target, 'utf8')).toContain(SECRET)
})

test('a password stays hidden when re-authentication fails', async () => {
  await launch('deny')
  await signIn(fixtures.url('/login'))
  await saveOffer()
  const page = await openPasswordsPage()
  const row = page.getByTestId('password-row')
  await row.getByTestId('password-reveal').click()
  await expect(page.getByTestId('passwords-notice')).toContainText('not verified')
  await expect(row.getByTestId('password-value')).not.toContainText(SECRET)
  await page.getByTestId('passwords-export').click()
  await page.getByTestId('passwords-export-confirm').click()
  await expect(page.getByTestId('passwords-notice')).toContainText('not verified')
})

test('an HTTP sign-in is offered for saving, then prefilled (the user still signs in)', async () => {
  await launch()
  const tabId = await activeTabId()
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    tabId,
    fixtures.url('/auth'),
  ] as const)
  await expect(ui.getByTestId('auth-prompt')).toBeVisible()
  await ui.getByTestId('auth-username').fill(USER)
  await ui.getByTestId('auth-password').fill(SECRET)
  await expect(ui.getByTestId('auth-sign-in')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('auth-sign-in').click()
  await expect(offer()).toBeVisible()
  await expect(ui.getByTestId('login-offer-username')).toHaveText(USER)
  await saveOffer()
  expect(storedLogins()).toHaveLength(1)

  // Forget the HTTP credentials, and ask again: the saved login is offered, not sent.
  await app.evaluate(async ({ webContents }) => {
    for (const contents of webContents.getAllWebContents()) await contents.session.clearAuthCache()
  })
  const before = fixtures.requests.length
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    tabId,
    fixtures.url('/auth'),
  ] as const)
  await expect(ui.getByTestId('auth-prompt')).toBeVisible()
  await expect(ui.getByTestId('auth-username')).toHaveValue(USER)
  await expect(ui.getByTestId('auth-password')).toHaveAttribute('data-saved', 'true')
  await expect(ui.getByTestId('auth-password')).toHaveValue('')
  await settle(1_000)
  expect(
    fixtures.requests.slice(before).filter((r) => r.headers.authorization !== undefined),
  ).toHaveLength(0)
  await expect(ui.getByTestId('auth-sign-in')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('auth-sign-in').click()
  await expect(ui.getByTestId('auth-prompt')).toHaveCount(0)
  await expect
    .poll(() => fixtures.requests.slice(before).some((r) => r.headers.authorization === BASIC))
    .toBe(true)
})
