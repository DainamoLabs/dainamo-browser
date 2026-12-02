import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInActiveTab, tabsState } from './support/tabs'

/**
 * Local network access (D-060, D-061). Both fixture servers listen on 127.0.0.1; the app is
 * told to treat `site`'s exact origin as a public website (`DAINAMO_E2E_PUBLIC_ORIGINS`,
 * honoured by unpackaged builds only), so `site` plays a public site and `device` a device
 * on the local network. `thirdParty` (the same server as `site`, reached as `localhost`) is
 * listed as public too and plays a cross-origin embed.
 */
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let device: FixtureServer
let site: FixtureServer
let thirdParty: string

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

/** The public page: helpers that report how each kind of request ended. */
const SITE_PAGE = `<!doctype html><title>Public site</title><p>public</p>
<form id="post" method="post"><input name="x" value="1"></form>
<script>
  window.get = (url) =>
    fetch(url, { cache: 'no-store' }).then((r) => r.text().then((t) => 'ok ' + t), () => 'failed')
  window.image = (url) =>
    new Promise((resolve) => {
      const img = new Image()
      img.onload = () => resolve('loaded')
      img.onerror = () => resolve('failed')
      img.src = url + '?' + Math.random()
    })
  window.candidates = async () => {
    const pc = new RTCPeerConnection()
    pc.createDataChannel('probe')
    const found = []
    const done = new Promise((resolve) => {
      pc.onicecandidate = (event) => (event.candidate ? found.push(event.candidate.candidate) : resolve())
      setTimeout(resolve, 4000)
    })
    await pc.setLocalDescription(await pc.createOffer())
    await done
    pc.close()
    return found
  }
  // Results that frames report with postMessage.
  window.frameResults = []
  addEventListener('message', (event) => window.frameResults.push(String(event.data)))
  window.embed = (src) => {
    const frame = document.createElement('iframe')
    frame.src = src
    document.body.append(frame)
  }
</script>`

/** A frame that fetches the URL in its fragment and reports the outcome to its parent. */
const FETCHING_FRAME = `<!doctype html><title>Embed</title><script>
  fetch(decodeURIComponent(location.hash.slice(1)), { cache: 'no-store' }).then(
    (r) => r.text().then((t) => parent.postMessage('ok ' + t, '*')),
    () => parent.postMessage('failed', '*'),
  )
</script>`

/**
 * A page on the local network embedding an opaque (sandboxed srcdoc) frame, as a third-party
 * script on a local development server could: its requests carry the initiator "null".
 */
const localPageWithOpaqueFrame = (target: string) => `<!doctype html><title>Local app</title>
<script>
  window.frameResults = []
  addEventListener('message', (event) => window.frameResults.push(String(event.data)))
</script>
<iframe sandbox="allow-scripts" srcdoc="${`<script>fetch('${target}', { cache: 'no-store' }).then((r) => r.text().then((t) => parent.postMessage('ok ' + t, '*')), () => parent.postMessage('failed', '*'))</script>`.replaceAll('"', '&quot;')}"></iframe>`

test.beforeEach(async () => {
  device = await FixtureServer.start({
    '/data': { body: 'device data', type: 'text/plain', headers: CORS },
    '/more': { body: 'more data', type: 'text/plain', headers: CORS },
    // Not `/pixel.gif?…` or `/dot.gif?…`: EasyPrivacy (on in every test, D15) blocks those.
    '/image.gif': { body: GIF, type: 'image/gif', headers: CORS },
    '/post': '<!doctype html><title>Posted</title>',
    '/admin': '<!doctype html><title>Router admin</title><p>admin</p>',
  })
  site = await FixtureServer.start({
    '/app': SITE_PAGE,
    '/frame': FETCHING_FRAME,
    '/redirect': {
      body: '',
      type: 'text/plain',
      status: 302,
      headers: { Location: device.url('/data'), ...CORS },
    },
  })
  thirdParty = site.origin.replace('127.0.0.1', 'localhost')
  launched = await launchApp({
    env: { DAINAMO_E2E_PUBLIC_ORIGINS: `${site.origin},${thirdParty}` },
  })
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
})

test.afterEach(async () => {
  await launched.close()
  await site.stop()
  await device.stop()
})

const prompt = () => ui.getByTestId('permission-prompt')
const allow = () => ui.getByTestId('permission-allow')
const block = () => ui.getByTestId('permission-block')
const reached = (path: string) => device.requests.filter((request) => request.path === path).length

const activeTab = async () => {
  const state = await tabsState(ui)
  return state.tabs.find((tab) => tab.id === state.activeTabId)
}

/** Loads `url` in the active tab as the browser does for typed addresses, and waits. */
const visit = async (url: string) => {
  const tab = await activeTab()
  if (tab === undefined) throw new Error('no active tab')
  await ui.evaluate(([id, target]) => window.dainamo.tabs.navigate(id, target), [
    tab.id,
    url,
  ] as const)
  await expect
    .poll(async () => {
      const current = await activeTab()
      return current?.isLoading === false ? current.url : null
    })
    .toBe(url)
}

const storedDecisions = () => {
  const db = new DatabaseSync(join(launched.userDataDir, 'profile', 'dainamo.db'), {
    readOnly: true,
  })
  try {
    return db
      .prepare("SELECT origin, decision FROM site_permissions WHERE permission = 'local-network'")
      .all()
      .map((row) => ({ ...row }))
  } finally {
    db.close()
  }
}

test('a public site reaches the local network only after the user allows it', async () => {
  await visit(site.url('/app'))

  // The first request waits for the answer; nothing reaches the device meanwhile.
  await runInActiveTab(app, `window.first = get(${JSON.stringify(device.url('/data'))}); 1`)
  await expect(prompt()).toBeVisible()
  await expect(prompt()).toHaveAttribute('data-permissions', 'local-network')
  await expect(ui.getByTestId('permission-origin')).toHaveText(site.origin)
  await expect(prompt()).toContainText('wants to connect to devices on your local network')
  // Requests made while the prompt shows are refused at once, images and redirects included.
  expect(await runInActiveTab(app, `get(${JSON.stringify(device.url('/more'))})`)).toBe('failed')
  expect(await runInActiveTab(app, `image(${JSON.stringify(device.url('/image.gif'))})`)).toBe(
    'failed',
  )
  expect(reached('/data') + reached('/more') + reached('/image.gif')).toBe(0)

  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.first')).toBe('ok device data')
  expect(reached('/data')).toBe(1)
  expect(storedDecisions()).toEqual([{ origin: site.origin, decision: 'allow' }])

  // Allowed from now on, for every kind of request, without asking again.
  expect(await runInActiveTab(app, `get(${JSON.stringify(device.url('/more'))})`)).toBe(
    'ok more data',
  )
  expect(await runInActiveTab(app, `image(${JSON.stringify(device.url('/image.gif'))})`)).toBe(
    'loaded',
  )
  expect(await runInActiveTab(app, `get(${JSON.stringify(site.url('/redirect'))})`)).toBe(
    'ok device data',
  )
  await expect(prompt()).toHaveCount(0)

  // Revoked in Settings → Privacy: the site is asked again on its next page load.
  await clickMenuItem(app, 'show-settings')
  const settings = await tabPage(app, 'dainamo://settings/')
  await settings.getByTestId('settings-nav-privacy').click()
  const row = settings.locator(
    `[data-testid="site-permission"][data-permission="local-network"][data-origin="${site.origin}"]`,
  )
  await expect(row).toContainText('Local network')
  await row.getByTestId('site-permission-remove').click()
  await expect(row).toHaveCount(0)
  expect(storedDecisions()).toEqual([])
  await ui.evaluate(async () => {
    const state = await window.dainamo.tabs.getState()
    const settingsTab = state.tabs.find((tab) => tab.url.startsWith('dainamo://settings'))
    if (settingsTab !== undefined) await window.dainamo.tabs.close(settingsTab.id)
  })
  await visit(site.url('/app'))

  // Block: refused now and remembered, with no further prompts.
  await runInActiveTab(app, `window.second = get(${JSON.stringify(device.url('/data'))}); 1`)
  await expect(prompt()).toBeVisible()
  await block().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.second')).toBe('failed')
  expect(storedDecisions()).toEqual([{ origin: site.origin, decision: 'block' }])
  await visit(site.url('/app'))
  const before = reached('/data')
  expect(await runInActiveTab(app, `get(${JSON.stringify(device.url('/data'))})`)).toBe('failed')
  expect(await runInActiveTab(app, `get(${JSON.stringify(site.url('/redirect'))})`)).toBe('failed')
  expect(await runInActiveTab(app, `image(${JSON.stringify(device.url('/image.gif'))})`)).toBe(
    'failed',
  )
  await expect(prompt()).toHaveCount(0)
  expect(reached('/data')).toBe(before)
})

test('a cross-origin frame is refused without a prompt; the site’s own iframe asks', async () => {
  await visit(site.url('/app'))
  // A third-party embed (another public origin) probing the local network: no prompt, the
  // site's name is never borrowed.
  await runInActiveTab(
    app,
    `embed(${JSON.stringify(`${thirdParty}/frame#${encodeURIComponent(device.url('/data'))}`)}); 1`,
  )
  await expect.poll(() => runInActiveTab<string[]>(app, 'window.frameResults')).toEqual(['failed'])
  await expect(prompt()).toHaveCount(0)
  expect(reached('/data')).toBe(0)

  // An iframe the site itself points at the local network asks like any other request.
  await runInActiveTab(app, `embed(${JSON.stringify(device.url('/admin'))}); 1`)
  await expect(prompt()).toBeVisible()
  await block().click()
  await expect(prompt()).toHaveCount(0)
  expect(reached('/admin')).toBe(0)
})

test('a form post into the local network is refused; top-level GETs are not', async () => {
  await visit(site.url('/app'))
  // A form post from the public page is refused without a prompt (the page is leaving).
  await runInActiveTab(
    app,
    `document.getElementById('post').action = ${JSON.stringify(device.url('/post'))}; document.getElementById('post').submit(); 1`,
  )
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(reached('/post')).toBe(0)
  await expect(prompt()).toHaveCount(0)

  // A top-level GET navigation (a link) reaches the device: the user sees where they are.
  await visit(site.url('/app'))
  await runInActiveTab(app, `location.href = ${JSON.stringify(device.url('/admin'))}; 1`)
  await expect.poll(async () => (await activeTab())?.url).toBe(device.url('/admin'))
  expect(reached('/admin')).toBe(1)
})

test('another prompt showing does not use up the page’s one local network prompt', async () => {
  await visit(site.url('/app'))
  // A notification prompt is showing: the local network request fails at once.
  await runInActiveTab(app, 'Notification.requestPermission(); 1')
  await expect(prompt()).toHaveAttribute('data-permissions', 'notifications')
  expect(await runInActiveTab(app, `get(${JSON.stringify(device.url('/data'))})`)).toBe('failed')
  await expect(prompt()).toHaveAttribute('data-permissions', 'notifications')
  await block().click()
  await expect(prompt()).toHaveCount(0)
  // Once it is answered, the same page load can still ask for the local network.
  await runInActiveTab(app, `window.later = get(${JSON.stringify(device.url('/data'))}); 1`)
  await expect(prompt()).toHaveAttribute('data-permissions', 'local-network')
  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  expect(await runInActiveTab(app, 'window.later')).toBe('ok device data')
})

test('typed local addresses load, and local pages reach the local network', async () => {
  // Typed (browser-initiated) navigations are never gated.
  await visit(device.url('/admin'))
  expect(reached('/admin')).toBe(1)
  // A page served from a local address may fetch another local origin without a prompt.
  const otherLocal = device.url('/data').replace('127.0.0.1', 'localhost')
  expect(
    await runInActiveTab(
      app,
      `fetch(${JSON.stringify(otherLocal)}).then((r) => r.text(), () => 'failed')`,
    ),
  ).toBe('device data')
  await expect(prompt()).toHaveCount(0)
})

test('an opaque frame on a local page cannot borrow the page’s access', async () => {
  // On a local page, a sandboxed srcdoc frame's requests carry the initiator "null".
  const local = await FixtureServer.start({
    '/app': localPageWithOpaqueFrame(device.url('/data')),
  })
  try {
    await visit(local.url('/app'))
    await expect
      .poll(() => runInActiveTab<string[]>(app, 'window.frameResults'))
      .toEqual(['failed'])
    await expect(prompt()).toHaveCount(0)
    expect(reached('/data')).toBe(0)
  } finally {
    await local.stop()
  }
})

test('WebRTC reveals no local addresses to pages', async () => {
  await visit(site.url('/app'))
  const policy = await app.evaluate(({ webContents }, url) => {
    const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === url)
    return tab?.getWebRTCIPHandlingPolicy()
  }, site.url('/app'))
  expect(policy).toBe('default_public_interface_only')
  const candidates = await runInActiveTab<string[]>(app, 'candidates()')
  // No host candidates at all (no STUN server here, so no server-reflexive ones either).
  // Note: on a machine with no LAN interface this would pass even without the policy; the
  // policy itself is checked above.
  expect(candidates.filter((candidate) => candidate.includes(' typ host'))).toEqual([])
})
