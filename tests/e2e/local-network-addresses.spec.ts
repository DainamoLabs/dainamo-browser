import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { runInActiveTab, tabsState } from './support/tabs'

/**
 * Local network access by resolved and connected address (D-078). Every fixture listens on
 * 127.0.0.1. `site` plays a public website (`DAINAMO_E2E_PUBLIC_ORIGINS`). Chromium's
 * `--host-resolver-rules` maps test host names, which are public by name, to 127.0.0.1:
 *
 * - `rebind.test` resolves to 127.0.0.1: a public DNS record pointing into the local network.
 * - `rebound.test` also connects to 127.0.0.1, but the app's pre-connection lookup is told it
 *   is public (`DAINAMO_E2E_REBINDING_HOSTS`, unpackaged builds only): the first answer of a
 *   DNS rebinding attack, so only the connected-address check can catch it.
 * - `intranet.test` plays an intranet site under a public-looking name.
 *
 * `--no-proxy-server` keeps a proxy configured on the test machine from changing the result
 * (proxied requests are not resolved, by design). `--unsafely-treat-insecure-origin-as-secure`
 * lets the plain-http intranet fixture register a service worker.
 */
let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let device: FixtureServer
let site: FixtureServer
let intranet: FixtureServer
let sockets: Server
let upgrades: number

const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }

const HELPERS = `<script>
  window.get = (url) =>
    fetch(url, { cache: 'no-store' }).then((r) => r.text().then((t) => 'ok ' + t), () => 'failed')
  window.socket = (url) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url)
      ws.onopen = () => { ws.close(); resolve('open') }
      ws.onerror = () => resolve('error')
    })
</script>`

/**
 * A service worker that answers navigations under /served/ itself (no network response), as
 * one a site registered while its name pointed at the attacker could (D-079).
 */
const SERVICE_WORKER = `
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate' && new URL(event.request.url).pathname.startsWith('/served/')) {
    event.respondWith(new Response(${JSON.stringify(`<!doctype html><title>Served</title>${HELPERS}`)}, {
      headers: { 'Content-Type': 'text/html' },
    }))
  }
})`

/** The same host and path as `url`, under another host name (and the same port). */
const renamed = (url: string, host: string) => {
  const parsed = new URL(url)
  parsed.hostname = host
  return parsed.toString()
}

test.beforeEach(async () => {
  device = await FixtureServer.start({
    '/data': { body: 'device data', type: 'text/plain', headers: CORS },
    '/more': { body: 'more data', type: 'text/plain', headers: CORS },
  })
  site = await FixtureServer.start({
    '/app': `<!doctype html><title>Public site</title><p>public</p>${HELPERS}`,
  })
  intranet = await FixtureServer.start({
    '/app': `<!doctype html><title>Intranet</title><p>intranet</p>${HELPERS}`,
    '/own': { body: 'own data', type: 'text/plain', headers: CORS },
    '/sw.js': { body: SERVICE_WORKER, type: 'text/javascript', headers: CORS },
  })
  // A WebSocket endpoint that completes handshakes (and counts them).
  upgrades = 0
  sockets = createServer((_request, response) => response.writeHead(404).end())
  sockets.on('upgrade', (request, socket) => {
    upgrades += 1
    const key = String(request.headers['sec-websocket-key'])
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.end(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
  })
  await new Promise<void>((resolve) => sockets.listen(0, '127.0.0.1', resolve))

  launched = await launchApp({
    env: {
      DAINAMO_E2E_PUBLIC_ORIGINS: site.origin,
      DAINAMO_E2E_REBINDING_HOSTS: 'rebound.test',
    },
    args: [
      '--host-resolver-rules=MAP rebind.test 127.0.0.1, MAP rebound.test 127.0.0.1, MAP intranet.test 127.0.0.1',
      '--no-proxy-server',
      `--unsafely-treat-insecure-origin-as-secure=${renamed(intranet.origin, 'intranet.test').replace(/\/$/, '')}`,
    ],
  })
  app = launched.app
  ui = await browserUi(app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
})

test.afterEach(async () => {
  await launched.close()
  sockets.closeAllConnections()
  await new Promise<void>((resolve) => {
    sockets.close(() => {
      resolve()
    })
  })
  await site.stop()
  await intranet.stop()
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

test('a public name that resolves to loopback asks first; nothing is sent before Allow', async () => {
  const data = renamed(device.url('/data'), 'rebind.test')
  await visit(site.url('/app'))
  await runInActiveTab(app, `window.first = get(${JSON.stringify(data)}); 1`)
  await expect(prompt()).toBeVisible()
  await expect(prompt()).toHaveAttribute('data-permissions', 'local-network')
  await expect(ui.getByTestId('permission-origin')).toHaveText(site.origin)
  // The lookup said loopback: the request is held before it leaves.
  expect(reached('/data')).toBe(0)
  expect(
    await runInActiveTab(
      app,
      `get(${JSON.stringify(renamed(device.url('/more'), 'rebind.test'))})`,
    ),
  ).toBe('failed')
  expect(reached('/more')).toBe(0)

  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.first')).toBe('ok device data')
  expect(reached('/data')).toBe(1)
})

test('Block refuses a name that resolves to loopback without sending it, WebSockets too', async () => {
  const data = renamed(device.url('/data'), 'rebind.test')
  const { port } = sockets.address() as AddressInfo
  await visit(site.url('/app'))
  await runInActiveTab(app, `window.first = get(${JSON.stringify(data)}); 1`)
  await expect(prompt()).toBeVisible()
  await block().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.first')).toBe('failed')
  expect(reached('/data')).toBe(0)
  // Remembered: a WebSocket to a name on this machine is refused before its handshake.
  expect(await runInActiveTab(app, `socket('ws://rebind.test:${port}/socket')`)).toBe('error')
  expect(upgrades).toBe(0)
  await expect(prompt()).toHaveCount(0)
})

test('DNS rebinding: a response from a local address under a public name is held for the answer', async () => {
  const data = renamed(device.url('/data'), 'rebound.test')
  await visit(site.url('/app'))
  // The lookup before the request said public, so the request was sent...
  await runInActiveTab(app, `window.first = get(${JSON.stringify(data)}); 1`)
  await expect(prompt()).toBeVisible()
  await expect(prompt()).toHaveAttribute('data-permissions', 'local-network')
  await expect.poll(() => reached('/data')).toBe(1)
  // ...but its response came from 127.0.0.1: the page has not seen it.
  expect(
    await runInActiveTab(
      app,
      'Promise.race([window.first, new Promise((r) => setTimeout(() => r("pending"), 300))])',
    ),
  ).toBe('pending')
  await block().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.first')).toBe('failed')
  // Remembered: refused at once from now on.
  expect(await runInActiveTab(app, `get(${JSON.stringify(data)})`)).toBe('failed')
})

test('DNS rebinding: Allow lets the held response through', async () => {
  const data = renamed(device.url('/data'), 'rebound.test')
  await visit(site.url('/app'))
  await runInActiveTab(app, `window.first = get(${JSON.stringify(data)}); 1`)
  await expect(prompt()).toBeVisible()
  await expect(allow()).toHaveAttribute('data-armed', 'true')
  await allow().click()
  await expect(prompt()).toHaveCount(0)
  expect(await runInActiveTab(app, 'window.first')).toBe('ok device data')
})

test('an intranet site under a public name is a local page: no prompt for its requests', async () => {
  await visit(renamed(intranet.url('/app'), 'intranet.test'))
  expect(
    await runInActiveTab(
      app,
      `get(${JSON.stringify(renamed(intranet.url('/own'), 'intranet.test'))})`,
    ),
  ).toBe('ok own data')
  expect(
    await runInActiveTab(
      app,
      `get(${JSON.stringify(renamed(device.url('/data'), 'rebind.test'))})`,
    ),
  ).toBe('ok device data')
  expect(await runInActiveTab(app, `get(${JSON.stringify(device.url('/more'))})`)).toBe(
    'ok more data',
  )
  await expect(prompt()).toHaveCount(0)
})

test('a document a service worker serves does not inherit its origin’s local status', async () => {
  const page = renamed(intranet.url('/app'), 'intranet.test')
  const lan = JSON.stringify(device.url('/data'))
  await visit(page)
  // Served from 127.0.0.1: a local page, which reaches the local network.
  expect(await runInActiveTab(app, `get(${lan})`)).toBe('ok device data')
  expect(
    await runInActiveTab(
      app,
      // Waits for this registration's worker to activate (its scope does not cover this page,
      // so navigator.serviceWorker.ready would never settle).
      `navigator.serviceWorker.register('/sw.js', { scope: '/served/' }).then(
        (registration) =>
          new Promise((resolve) => {
            const worker = registration.installing || registration.waiting || registration.active
            if (worker.state === 'activated') resolve('ready')
            worker.addEventListener('statechange', () => {
              if (worker.state === 'activated') resolve('ready')
            })
          }),
        (error) => 'failed ' + error,
      )`,
    ),
  ).toBe('ready')
  // The worker, not the network, answers this document: whose code it runs is unknown.
  await visit(renamed(intranet.url('/served/page'), 'intranet.test'))
  expect(await runInActiveTab(app, 'document.title')).toBe('Served')
  expect(await runInActiveTab(app, `get(${lan})`)).toBe('failed')
  expect(reached('/data')).toBe(1)
})
