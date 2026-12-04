import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { ChromeBridge } from '../../src/shared/bridge/chrome-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, projectRoot, type LaunchedApp } from './support/launch'
import { ProbeWindow } from './support/probe-window'

let launched: LaunchedApp

test.beforeEach(async () => {
  launched = await launchApp()
})

test.afterEach(async () => {
  await launched.close()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 500))

test.describe('browser UI renderer', () => {
  test('is context-isolated with no Node access', async () => {
    const page = await browserUi(launched.app)
    const globals = await page.evaluate(() => {
      const bridge = (window as unknown as { dainamo: ChromeBridge }).dainamo
      return {
        require: typeof (globalThis as Record<string, unknown>).require,
        process: typeof (globalThis as Record<string, unknown>).process,
        // contextBridge throws unless contextIsolation is on, so a bridge proves isolation.
        bridgeFrozen: Object.isFrozen(bridge),
        bridgeKeys: Object.keys(bridge).sort(),
        bookmarkKeys: Object.keys(bridge.bookmarks).sort(),
        tabKeys: Object.keys(bridge.tabs).sort(),
        groupKeys: Object.keys(bridge.tabGroups).sort(),
        chatKeys: Object.keys(bridge.chat).sort(),
      }
    })
    // Typed methods only (D5): the bar opens bookmarks by id, never by a URL it sends; drops
    // name a bookmark, a tab or a link that main checks (D-075), or a bookmark drag's token
    // that main registered for the bar or the bookmarks page (D-084).
    expect(globals.bookmarkKeys).toEqual([
      'bookmarkTab',
      'dragEnd',
      'dragStart',
      'drop',
      'getBar',
      'getFolders',
      'move',
      'onBarChanged',
      'onEditRequest',
      'open',
      'remove',
      'rename',
      'showContextMenu',
      'showFolderMenu',
      'showOverflow',
      'update',
    ])
    expect(globals.tabKeys).toContain('setMuted')
    expect(globals.tabKeys).not.toContain('setPinned')
    // D7: dragging and groups are typed intents; main follows the pointer itself (D-065).
    expect(globals.tabKeys).toEqual(
      expect.arrayContaining([
        'dragCancel',
        'dragDetach',
        'dragDrop',
        'onDragEnded',
        'onDragMarker',
        'onDragOverOwnWindow',
        'setStripLayout',
      ]),
    )
    expect(globals.groupKeys).toEqual(['move', 'onEdit', 'showContextMenu', 'update'])
    // P2-2: the chat is typed intents on the window's own conversation; links open by a URL
    // main checks again (http(s) only, D-117). P2-3: page actions carry no page content: main
    // reads the window's own active tab (D-120). P3-1: saved conversations by their ids
    // (regular windows only; main refuses a private one). P3-2: tabs by id, of the sender
    // window only (main reads them itself); the tab list is built by main. P3-3: research
    // names attachments; a citation names an answer and a source number, never a URL.
    expect(globals.chatKeys).toEqual([
      'attachPage',
      'attachTabList',
      'attachTabs',
      'cancelSend',
      'confirmSend',
      'copyText',
      'deleteConversation',
      'getState',
      'listConversations',
      'listModels',
      'listTabs',
      'newChat',
      'onConversationsChanged',
      'onDelta',
      'onFocusInput',
      'onNotice',
      'onStateChanged',
      'openCitation',
      'openConversation',
      'openLink',
      'openSettings',
      'openSource',
      'regenerate',
      'removeAttachment',
      'renameConversation',
      'research',
      'selectModel',
      'send',
      'stop',
      'summarizePage',
    ])
    expect({
      require: globals.require,
      process: globals.process,
      bridgeFrozen: globals.bridgeFrozen,
      bridgeKeys: globals.bridgeKeys,
    }).toEqual({
      require: 'undefined',
      process: 'undefined',
      bridgeFrozen: true,
      bridgeKeys: [
        'adblock',
        'ai',
        'app',
        'auth',
        'bookmarks',
        'browser',
        'chat',
        'downloads',
        'find',
        'layout',
        'passwords',
        'permissions',
        'platform',
        'screenShare',
        'search',
        'sidebar',
        'suggestions',
        'tabGroups',
        'tabOrganizer',
        'tabs',
        'versions',
        'window',
      ],
    })
  })

  test('runs in OS-sandboxed processes', async () => {
    await browserUi(launched.app)
    // Nothing turned the sandbox off for the whole app (Playwright would on Linux, D-091).
    expect(
      await launched.app.evaluate(({ app }) => [
        app.commandLine.hasSwitch('no-sandbox'),
        app.commandLine.hasSwitch('no-zygote-sandbox'),
      ]),
    ).toEqual([false, false])
    const renderers = await launched.app.evaluate(({ app }) =>
      app.getAppMetrics().filter((metric) => metric.type === 'Tab'),
    )
    expect(renderers.length).toBeGreaterThan(0)
    if (process.platform !== 'linux') {
      for (const renderer of renderers) expect(renderer.sandboxed).toBe(true)
      return
    }
    // ProcessMetric.sandboxed is only reported on macOS and Windows. On Linux the kernel
    // tells: a sandboxed renderer is confined by seccomp-bpf (`Seccomp: 2`) and has a PID
    // namespace of its own (`NSpid` lists its id in each namespace), which both layer-1
    // sandboxes (user namespaces, or the SUID helper) set up. With --no-sandbox (which
    // Playwright used to add) renderers kept seccomp-bpf but shared the browser's PID
    // namespace: observed on CI, and how this check found it.
    for (const renderer of renderers) {
      const status = await readFile(`/proc/${renderer.pid}/status`, 'utf8')
      const field = (name: string) => new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(status)?.[1]
      expect(field('Seccomp')?.trim()).toBe('2')
      expect(field('NSpid')?.trim().split(/\s+/).length).toBeGreaterThan(1)
    }
  })

  test('enforces the production CSP from the protocol response header', async () => {
    const page = await browserUi(launched.app)
    const headers = await launched.app.evaluate(async ({ session }) => {
      const response = await session.defaultSession.fetch('dainamo://ui/')
      return Object.fromEntries(response.headers.entries())
    })
    expect(headers['content-security-policy']).toContain("default-src 'none'")
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['cross-origin-resource-policy']).toBe('same-origin')

    const inlineScriptRan = await page.evaluate(() => {
      // A text node sidesteps the Trusted Types sink, so this checks script-src itself.
      const script = document.createElement('script')
      script.append(document.createTextNode('window.__inlineRan = true'))
      document.head.append(script)
      return (window as unknown as { __inlineRan?: boolean }).__inlineRan === true
    })
    expect(inlineScriptRan).toBe(false)
  })

  test('rejects HTML injection sinks via Trusted Types', async () => {
    const page = await browserUi(launched.app)
    const outcome = await page.evaluate(() => {
      const probe = document.createElement('div')
      try {
        probe.innerHTML = '<b>injected</b>'
        return 'allowed'
      } catch {
        return 'blocked'
      }
    })
    expect(outcome).toBe('blocked')
  })

  test('cannot navigate away or open windows', async () => {
    const page = await browserUi(launched.app)
    await page.evaluate(() => {
      window.location.href = 'dainamo://newtab/'
    })
    await settle()
    expect(page.url()).toBe('dainamo://ui/')

    const opened = await page.evaluate(() => window.open('about:blank') !== null)
    expect(opened).toBe(false)
    const windowCount = await launched.app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    )
    expect(windowCount).toBe(1)
  })
})

test.describe('dainamo:// protocol', () => {
  /** Loads a URL as a top-level document in the given session and reports what rendered. */
  const loadIn = (which: 'default' | 'browsing', url: string) =>
    launched.app.evaluate(
      async ({ BrowserWindow }, { which, url }) => {
        const win = new BrowserWindow({
          show: false,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            ...(which === 'browsing' && { partition: 'persist:browsing' }),
          },
        })
        try {
          await win.loadURL(url).catch(() => undefined)
          // React renders after the load event: wait (up to 5 s) for the app's first render
          // or the "Not found" page, whichever the response was, before looking.
          const state = (await win.webContents.executeJavaScript(
            `new Promise((resolve) => {
              const started = Date.now()
              const look = () => {
                const body = document.body ? document.body.innerText.slice(0, 200) : ''
                // Rendered by React, so the page's scripts loaded through the request gate.
                const hasApp = (document.querySelector('#root')?.childElementCount ?? 0) > 0
                const notFound = body.includes('Not found')
                if (hasApp || notFound || Date.now() - started > 5000) resolve({ hasApp, notFound })
                else setTimeout(look, 25)
              }
              look()
            })`,
          )) as { hasApp: boolean; notFound: boolean }
          return state
        } finally {
          win.destroy()
        }
      },
      { which, url },
    )

  test('serves each zone only from its own session', async () => {
    await browserUi(launched.app)
    expect(await loadIn('browsing', 'dainamo://newtab/')).toEqual({ hasApp: true, notFound: false })
    expect(await loadIn('browsing', 'dainamo://settings/search')).toEqual({
      hasApp: true,
      notFound: false,
    })
    expect(await loadIn('browsing', 'dainamo://ui/')).toEqual({ hasApp: false, notFound: true })
    expect(await loadIn('default', 'dainamo://newtab/')).toEqual({ hasApp: false, notFound: true })
    expect(await loadIn('browsing', 'dainamo://unknown/')).toEqual({
      hasApp: false,
      notFound: true,
    })
  })

  test('refuses path traversal', async () => {
    await browserUi(launched.app)
    for (const url of [
      'dainamo://ui/assets/../../main/index.js',
      'dainamo://ui/assets/%2e%2e%2f%2e%2e%2fmain%2findex.js',
      'dainamo://ui/../package.json',
    ]) {
      const status = await launched.app.evaluate(async ({ session }, target) => {
        // The default session has no request gate (it hosts no web content).
        const response = await session.defaultSession.fetch(target)
        return response.status
      }, url)
      expect(status, url).toBe(404)
    }
  })

  test('main-process requests to internal pages in the browsing session are gated too', async () => {
    await browserUi(launched.app)
    const outcome = await launched.app.evaluate(async ({ session }) => {
      try {
        await session.fromPartition('persist:browsing').fetch('dainamo://newtab/')
        return 'served'
      } catch (error) {
        return String(error)
      }
    })
    // Frameless requests (workers, net requests) are indistinguishable from web content.
    expect(outcome).toContain('ERR_BLOCKED_BY_CLIENT')
  })
})

test.describe('internal pages and IPC sender policy', () => {
  test('internal preload exposes an API only on dainamo:// pages', async () => {
    await browserUi(launched.app)
    const probe = await ProbeWindow.open(launched.app)

    await probe.load('dainamo://settings/')
    expect(await probe.run<string>('typeof window.dainamo')).toBe('object')

    await probe.load('data:text/html,<p>web content</p>')
    expect(await probe.run<string>('typeof window.dainamo')).toBe('undefined')
  })

  test('main process rejects IPC from contents that are not registered tabs', async () => {
    await browserUi(launched.app)
    const probe = await ProbeWindow.open(launched.app)
    await probe.load('dainamo://settings/')

    const outcome = await probe.run<string>(
      'window.dainamo.app.getInfo().then(() => "allowed", (error) => error.message)',
    )
    expect(outcome).toContain('[forbidden]')
  })

  test('web content cannot navigate to internal pages or local files', async () => {
    await browserUi(launched.app)
    const probe = await ProbeWindow.open(launched.app)
    const webPage = 'data:text/html,<p>web content</p>'

    for (const target of ['dainamo://settings/', 'file:///etc/hosts']) {
      await probe.load(webPage)
      await probe.run(`location.href = ${JSON.stringify(target)}; null`)
      await settle()
      expect(await probe.url(), target).toBe(webPage)
    }
  })
})

test.describe('web content and internal resources', () => {
  let fixtures: FixtureServer

  test.afterEach(async () => {
    await fixtures.stop()
  })

  test('a website cannot embed or probe dainamo:// resources', async () => {
    const html = await readFile(
      join(projectRoot, 'out', 'renderer', 'internal', 'index.html'),
      'utf8',
    )
    const stylesheet = /href="(\/assets\/[^"]+\.css)"/.exec(html)?.[1]
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
    if (stylesheet === undefined || script === undefined) throw new Error('built assets not found')

    fixtures = await FixtureServer.start({ '/': '<!doctype html><title>web</title><p>web</p>' })
    await browserUi(launched.app)
    const probe = await ProbeWindow.open(launched.app)
    await probe.load(fixtures.url('/'))

    const results = await probe.run<Record<string, string>>(`
      (async () => {
        const attempt = (element) => new Promise((resolve) => {
          element.onload = () => resolve('loaded')
          element.onerror = () => resolve('blocked')
          document.head.append(element)
        })
        const link = Object.assign(document.createElement('link'), {
          rel: 'stylesheet', href: 'dainamo://newtab${stylesheet}' })
        const existing = Object.assign(document.createElement('script'), {
          src: 'dainamo://newtab${script}' })
        const image = document.createElement('img')
        const frame = Object.assign(document.createElement('iframe'), {
          src: 'dainamo://settings/' })
        document.body.append(frame)
        await new Promise((r) => setTimeout(r, 300))
        let frameUrl
        try { frameUrl = frame.contentWindow.location.href } catch { frameUrl = 'cross-origin' }
        return {
          stylesheet: await attempt(link),
          script: await attempt(existing),
          image: await new Promise((resolve) => {
            image.onload = () => resolve('loaded')
            image.onerror = () => resolve('blocked')
            image.src = 'dainamo://newtab${stylesheet}'
          }),
          frameUrl,
        }
      })()
    `)
    expect(results.stylesheet).toBe('blocked')
    expect(results.script).toBe('blocked')
    expect(results.image).toBe('blocked')
    expect(results.frameUrl).not.toContain('dainamo://')
  })
})
