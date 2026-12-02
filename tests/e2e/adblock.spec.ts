import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'
import { activeTabContentsId } from './support/keyboard'
import { readProfile, storeSetting } from './support/windows'

/**
 * Ad and tracker blocking (D15, D-095 to D-099). Every fixture listens on 127.0.0.1;
 * `--host-resolver-rules` gives it test host names. The engine is built from
 * `DAINAMO_E2E_FILTER_RULES` (unpackaged builds only, D-099) instead of the bundled lists, so
 * the tests name their own trackers:
 *
 * - `news.test` plays a news site; `tracker.test` a tracker it embeds (script and pixel);
 * - `news.test##.site-ad` and `##.generic-ad` hide elements with CSS;
 * - the fixture's own origin plays a public site (`DAINAMO_E2E_PUBLIC_ORIGINS`) for the local
 *   network gate, which must still prompt with blocking on; `device.test` a device on this
 *   machine, and `local-tracker.test` a listed host on this machine that is blocked before
 *   the gate could ask.
 */
const RULES = [
  '||tracker.test^',
  '||local-tracker.test^',
  'news.test##.site-ad',
  '##.generic-ad',
  '##[data-testid="settings-section-privacy"]',
].join('\n')

const HOSTS = ['news.test', 'tracker.test', 'local-tracker.test', 'device.test']

let server: FixtureServer
let port: string
let profileDir: string
let launched: LaunchedApp | null = null
let app: ElectronApplication
let ui: Page

const url = (host: string, path: string) => `http://${host}:${port}${path}`

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

const NEWS_PAGE = () => `<!doctype html><title>News</title>
<p id="story">story</p>
<div class="site-ad" id="site-ad">site ad</div>
<div class="generic-ad" id="generic-ad">generic ad</div>
<script src="${url('tracker.test', '/tracker.js')}"></script>
<img src="${url('tracker.test', '/pixel.gif')}" alt="">`

const HELPERS = `<script>
  window.get = (url) =>
    fetch(url, { cache: 'no-store' }).then((r) => r.text().then((t) => 'ok ' + t), () => 'failed')
</script>`

test.beforeAll(async () => {
  server = await FixtureServer.start({
    '/news': () => NEWS_PAGE(),
    '/plain': '<!doctype html><title>Plain</title><p>no trackers</p>',
    '/tracker.js': { body: 'window.tracked = true', type: 'text/javascript' },
    '/pixel.gif': { body: 'GIF89a', type: 'image/gif' },
    '/landing': '<!doctype html><title>Tracker landing</title><p id="landing">landing</p>',
    '/app': `<!doctype html><title>Public site</title>${HELPERS}`,
    '/data': { body: 'device data', type: 'text/plain', headers: CORS },
    '/blocked-data': { body: 'should not arrive', type: 'text/plain', headers: CORS },
    // A cookie of the browsing session on 127.0.0.1 (cookies ignore ports).
    '/set-cookie': {
      body: '<!doctype html><title>Cookie</title>',
      type: 'text/html',
      headers: { 'Set-Cookie': 'browsing=1; Path=/; Max-Age=3600' },
    },
    // An image and a download link on a listed host.
    '/links': () => `<!doctype html><title>Links</title>
      <img id="image" src="${url('tracker.test', '/menu-image.png')}" width="120" height="120"
        style="display:block">
      <a id="file" download href="${url('tracker.test', '/link-download.bin')}"
        style="display:block;width:200px;height:40px">file</a>`,
    '/menu-image.png': {
      body: 'not really a png',
      type: 'image/png',
      headers: { 'Content-Disposition': 'attachment; filename="menu.png"' },
    },
    '/link-download.bin': {
      body: 'link',
      type: 'application/octet-stream',
      headers: { 'Content-Disposition': 'attachment; filename="link.bin"' },
    },
  })
  port = new URL(server.origin).port
})

test.afterAll(async () => {
  await server.stop()
})

let requestsBefore = 0

test.beforeEach(async () => {
  requestsBefore = server.requests.length
  profileDir = await createProfileDir()
})

test.afterEach(async () => {
  await launched?.close()
  launched = null
  await rm(profileDir, { recursive: true, force: true })
})

async function start(env: Record<string, string> = {}) {
  launched = await launchApp({
    userDataDir: profileDir,
    env: {
      DAINAMO_E2E_FILTER_RULES: RULES,
      DAINAMO_E2E_PUBLIC_ORIGINS: server.origin,
      ...env,
    },
    args: [
      `--host-resolver-rules=${HOSTS.map((host) => `MAP ${host} 127.0.0.1`).join(', ')}`,
      '--no-proxy-server',
    ],
  })
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
}

async function restart(env: Record<string, string> = {}) {
  await launched?.app.close()
  launched = null
  await start(env)
}

const activeTab = async () => {
  const state = await tabsState(ui)
  const tab = state.tabs.find((candidate) => candidate.id === state.activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return tab
}

/** Loads `target` in the active tab as a typed address, and waits for the load. */
async function visit(target: string) {
  const tab = await activeTab()
  await ui.evaluate(([id, address]) => window.dainamo.tabs.navigate(id, address), [
    tab.id,
    target,
  ] as const)
  await expect
    .poll(async () => {
      const current = await activeTab()
      return current.isLoading ? null : current.url
    })
    .toBe(target)
}

/** Requests for `path` the fixture received during this test (it serves every test). */
const reached = (path: string) =>
  server.requests.slice(requestsBefore).filter((request) => request.path === path).length
const shield = () => ui.getByTestId('adblock-shield')
const hidden = (id: string) =>
  runInActiveTab<string>(app, `getComputedStyle(document.getElementById('${id}')).display`)

test('blocks and counts a tracker script and pixel, and hides listed elements', async () => {
  await start()
  await visit(url('news.test', '/news'))
  await expect(shield()).toHaveAttribute('data-status', 'on')
  await expect(shield()).toHaveAttribute('data-blocked', '2')
  await expect(ui.getByTestId('adblock-count')).toHaveText('2')
  expect(reached('/tracker.js')).toBe(0)
  expect(reached('/pixel.gif')).toBe(0)
  expect(await runInActiveTab(app, 'window.tracked === true')).toBe(false)

  // Element hiding: the site's rule and a generic one, CSS only.
  await expect.poll(() => hidden('site-ad')).toBe('none')
  await expect.poll(() => hidden('generic-ad')).toBe('none')
  expect(await hidden('story')).toBe('block')

  // The panel shows the count; the count is reset by a navigation.
  await shield().click()
  await expect(ui.getByTestId('adblock-summary')).toHaveText(
    '2 ad and tracker requests blocked on this page.',
  )
  await expect(ui.getByTestId('adblock-site-switch')).toHaveAttribute('aria-checked', 'true')
  await ui.keyboard.press('Escape')
  await expect(ui.getByTestId('adblock-panel')).toHaveCount(0)
  await visit(url('news.test', '/plain'))
  await expect(shield()).toHaveAttribute('data-blocked', '0')
  await expect(ui.getByTestId('adblock-count')).toHaveCount(0)
})

test('a page on a listed host still opens when navigated to', async () => {
  await start()
  await visit(url('tracker.test', '/landing'))
  expect(reached('/landing')).toBe(1)
  expect(await runInActiveTab(app, 'document.getElementById("landing")?.textContent')).toBe(
    'landing',
  )
  // Its own requests are first-party: the shield counts nothing on it either.
  await expect(shield()).toHaveAttribute('data-status', 'on')
})

test('"Allow ads on this site" reloads the page with its ads, and persists across restarts', async () => {
  await start()
  await visit(url('news.test', '/news'))
  await expect(shield()).toHaveAttribute('data-blocked', '2')
  await shield().click()
  await ui.getByTestId('adblock-site-switch').click()
  await expect(shield()).toHaveAttribute('data-status', 'allowed')
  // The tab reloads by itself: now the tracker loads and nothing is hidden.
  await expect.poll(() => reached('/tracker.js')).toBe(1)
  await expect.poll(() => runInActiveTab(app, 'window.tracked === true')).toBe(true)
  expect(await hidden('site-ad')).toBe('block')
  expect(
    readProfile(profileDir, (db) => db.prepare('SELECT site FROM adblock_exceptions').all()),
  ).toEqual([{ site: 'news.test' }])

  await restart()
  await visit(url('news.test', '/news'))
  await expect(shield()).toHaveAttribute('data-status', 'allowed')
  await expect.poll(() => reached('/tracker.js')).toBe(2)
  expect(await hidden('generic-ad')).toBe('block')

  // Settings lists the exception; removing it blocks again.
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/privacy' }))
  const settings = await tabPage(app, 'dainamo://settings/privacy')
  const row = settings.getByTestId('adblock-exception')
  await expect(row).toHaveAttribute('data-site', 'news.test')
  await settings.getByTestId('adblock-exception-remove').click()
  await expect(settings.getByTestId('adblock-exceptions-empty')).toBeVisible()
  expect(
    readProfile(profileDir, (db) => db.prepare('SELECT site FROM adblock_exceptions').all()),
  ).toEqual([])
})

test('the global switch in Settings turns blocking off', async () => {
  await start()
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/privacy' }))
  const settings = await tabPage(app, 'dainamo://settings/privacy')
  const enabled = settings.getByTestId('adblock-enabled')
  await expect(enabled).toHaveAttribute('aria-checked', 'true')
  // A generic rule naming the privacy section does not reach internal pages.
  await expect(settings.getByTestId('settings-section-privacy')).toBeVisible()
  await expect(settings.getByTestId('adblock-lists')).toContainText('(test rules)')
  // The shield is not shown on internal pages.
  await expect(shield()).toHaveCount(0)
  await enabled.click()
  await expect(enabled).toHaveAttribute('aria-checked', 'false')

  await visit(url('news.test', '/news'))
  await expect(shield()).toHaveAttribute('data-status', 'off')
  await expect.poll(() => reached('/tracker.js')).toBe(1)
  expect(await hidden('site-ad')).toBe('block')
  await shield().click()
  await expect(ui.getByTestId('adblock-summary')).toHaveText(
    'Ad and tracker blocking is turned off in Settings.',
  )
  await expect(ui.getByTestId('adblock-site-switch')).toBeDisabled()
})

test('the local network gate still asks with blocking on; a listed local host is blocked first', async () => {
  await start()
  await visit(`${server.origin}/app`)
  // A listed host on this machine: blocked before the gate could prompt, never reached.
  expect(
    await runInActiveTab(app, `get(${JSON.stringify(url('local-tracker.test', '/blocked-data'))})`),
  ).toBe('failed')
  expect(reached('/blocked-data')).toBe(0)
  await expect(ui.getByTestId('permission-prompt')).toHaveCount(0)
  await expect(shield()).toHaveAttribute('data-blocked', '1')

  // Anything else on this machine still asks first.
  await runInActiveTab(app, `window.first = get(${JSON.stringify(url('device.test', '/data'))}); 1`)
  await expect(ui.getByTestId('permission-prompt')).toBeVisible()
  expect(reached('/data')).toBe(0)
  await expect(ui.getByTestId('permission-allow')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('permission-allow').click()
  expect(await runInActiveTab(app, 'window.first')).toBe('ok device data')
})

test('downloads the user starts from a listed host are not blocked', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'dainamo-e2e-adblock-downloads-'))
  try {
    // Downloads go to a folder of the test's own, not the user's.
    await start()
    await launched?.app.close()
    launched = null
    storeSetting(profileDir, 'downloads.directory', folder)
    await start()
    // Native menus cannot be clicked from Playwright: record them instead of showing them.
    await app.evaluate(({ Menu }) => {
      const shown: Electron.Menu[] = []
      ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
      Menu.prototype.popup = function popup(this: Electron.Menu) {
        shown.push(this)
      }
    })
    await visit(url('news.test', '/links'))
    // The page's own image request is blocked.
    await expect(shield()).toHaveAttribute('data-blocked', '1')
    expect(reached('/menu-image.png')).toBe(0)

    const contentsId = await activeTabContentsId(app)
    const mouse = (selector: string, button: 'left' | 'right') =>
      runInActiveTab<{ x: number; y: number }>(
        app,
        `(() => {
          const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
          return { x: Math.round(box.left + 20), y: Math.round(box.top + box.height / 2) }
        })()`,
      ).then((point) =>
        app.evaluate(
          ({ webContents }, { id, x, y, which }) => {
            const contents = webContents.fromId(id)
            if (contents === undefined) throw new Error(`no webContents ${String(id)}`)
            contents.sendInputEvent({ type: 'mouseDown', x, y, button: which, clickCount: 1 })
            contents.sendInputEvent({ type: 'mouseUp', x, y, button: which, clickCount: 1 })
          },
          { id: contentsId, ...point, which: button },
        ),
      )

    // "Save Image" (webContents.downloadURL, a request without an initiator).
    await mouse('#image', 'right')
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0),
      )
      .toBe(1)
    await app.evaluate(() => {
      const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
      const item = menu?.items.find((candidate) => candidate.id === 'save-image')
      if (item === undefined) throw new Error('no Save Image item')
      // Typed as Function in Electron's typings.
      const click = item.click as () => void
      click()
    })
    await expect.poll(async () => (await readdir(folder)).sort()).toEqual(['menu.png'])

    // A click on a download link to another site: a top-level request that becomes a download.
    await mouse('#file', 'left')
    await expect.poll(async () => (await readdir(folder)).sort()).toEqual(['link.bin', 'menu.png'])
    expect(reached('/menu-image.png')).toBe(1)
    expect(reached('/link-download.bin')).toBe(1)
    // Neither counts as blocked.
    await expect(shield()).toHaveAttribute('data-blocked', '1')
  } finally {
    await launched?.close()
    launched = null
    await rm(folder, { recursive: true, force: true })
  }
})

test('list updates download the lists from their URLs and switch to them', async () => {
  const list = (title: string, rule: string) =>
    [
      '[Adblock Plus 2.0]',
      `! Title: ${title}`,
      '! Version: 203001010000',
      rule,
      ...Array.from({ length: 12 }, (_, i) => `||filler-${title.toLowerCase()}-${String(i)}.test^`),
      '',
    ].join('\n')
  const lists = await FixtureServer.start({
    // Sets a cookie, which the next list request must not send back.
    '/easylist.txt': {
      body: list('EasyList', 'news.test##.site-ad'),
      type: 'text/plain',
      headers: { 'Set-Cookie': 'listprobe=1; Path=/; Max-Age=3600' },
    },
    '/easyprivacy.txt': { body: list('EasyPrivacy', '||tracker.test^'), type: 'text/plain' },
  })
  try {
    // Without test rules: the bundled lists load first.
    await start({
      DAINAMO_E2E_FILTER_RULES: '',
      DAINAMO_E2E_FILTER_LIST_URLS: `easylist=${lists.origin}/easylist.txt,easyprivacy=${lists.origin}/easyprivacy.txt`,
    })
    // The browsing session has a cookie for 127.0.0.1, where the lists are served.
    await visit(`${server.origin}/set-cookie`)
    expect(await runInActiveTab(app, 'document.cookie')).toContain('browsing=1')
    await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/privacy' }))
    const settings = await tabPage(app, 'dainamo://settings/privacy')
    await expect(settings.getByTestId('adblock-lists')).toContainText('(included with Dainamo)')
    expect(lists.requests).toHaveLength(0)
    await settings.getByTestId('adblock-update-lists').click()
    // Checked a few seconds after the switch: both lists, nothing else, no cookies.
    await expect
      .poll(() => settings.getByTestId('adblock-lists').textContent(), { timeout: 20_000 })
      .toContain('(downloaded)')
    await expect(settings.getByTestId('adblock-lists')).toContainText('EasyList 203001010000')
    await expect(settings.getByTestId('adblock-last-check')).toContainText('lists updated')
    expect(lists.requests.map((request) => request.path)).toEqual([
      '/easylist.txt',
      '/easyprivacy.txt',
    ])
    // Neither the browsing cookie nor the one the first list set is sent.
    expect(lists.requests.map((request) => request.headers.cookie)).toEqual([undefined, undefined])

    await visit(url('news.test', '/news'))
    await expect(shield()).toHaveAttribute('data-blocked', '2')
    expect(reached('/tracker.js')).toBe(0)
    await expect.poll(() => hidden('site-ad')).toBe('none')

    // The next start loads the downloaded engine, and does not download again within a day.
    await restart({
      DAINAMO_E2E_FILTER_RULES: '',
      DAINAMO_E2E_FILTER_LIST_URLS: `easylist=${lists.origin}/easylist.txt,easyprivacy=${lists.origin}/easyprivacy.txt`,
    })
    await visit(url('news.test', '/news'))
    await expect(shield()).toHaveAttribute('data-blocked', '2')
    expect(lists.requests).toHaveLength(2)
  } finally {
    await lists.stop()
  }
})
