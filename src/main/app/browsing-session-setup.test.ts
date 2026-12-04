import type { Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { setupBrowsingSession, type BrowsingSessionKind } from './browsing-session-setup'
import { COOKIE_WARM_UP_URL } from './cookie-store-warm-up'

// internal-protocol.ts imports `net` and `protocol` at module level; the setup never uses them.
vi.mock('electron', () => ({ net: {}, protocol: {} }))

type Handler = (...args: unknown[]) => unknown

/** A session that records what was installed on it. */
function fakeSession() {
  const installed = new Map<string, Handler | string | null>()
  const listeners = new Map<string, Handler>()
  const cookieLookups: unknown[] = []
  const record =
    (name: string) =>
    (value: Handler | string | null): void => {
      installed.set(name, value)
    }
  const session = {
    setPermissionRequestHandler: record('permission-request'),
    setPermissionCheckHandler: record('permission-check'),
    setDevicePermissionHandler: record('device-permission'),
    setDisplayMediaRequestHandler: record('display-media'),
    setUserAgent: record('user-agent'),
    setSpellCheckerEnabled: (enabled: boolean) => {
      installed.set('spellcheck', enabled ? 'on' : 'off')
    },
    setSpellCheckerLanguages: (languages: string[]) => {
      installed.set('spellcheck-languages', languages.join(','))
    },
    setSpellCheckerDictionaryDownloadURL: record('dictionary-url'),
    protocol: {
      handle: (scheme: string, handler: Handler) => {
        installed.set(`protocol:${scheme}`, handler)
      },
      unhandle: (scheme: string) => {
        installed.delete(`protocol:${scheme}`)
      },
    },
    webRequest: {
      // Called with a listener only (every request) or with a filter first.
      onBeforeRequest: (filterOrListener: unknown, listener?: Handler) => {
        if (filterOrListener === null) installed.delete('request-gate')
        else installed.set('request-gate', listener ?? (filterOrListener as Handler))
      },
      onHeadersReceived: (filterOrListener: unknown, listener?: Handler) => {
        if (filterOrListener === null) installed.delete('response-gate')
        else installed.set('response-gate', listener ?? (filterOrListener as Handler))
      },
    },
    // Host names resolve publicly, except one that a public DNS record points at the LAN.
    cookies: {
      get: (filter: unknown) => {
        cookieLookups.push(filter)
        return Promise.resolve([])
      },
    },
    resolveProxy: () => Promise.resolve('DIRECT'),
    resolveHost: (host: string) =>
      Promise.resolve({
        endpoints: [{ address: host === 'printer.example' ? '192.168.1.40' : '93.184.215.14' }],
      }),
    on: (event: string, listener: Handler) => {
      listeners.set(event, listener)
    },
    off: (event: string, listener: Handler) => {
      if (listeners.get(event) === listener) listeners.delete(event)
    },
  }
  return { session: session as unknown as Session, installed, listeners, cookieLookups }
}

const setup = (kind: BrowsingSessionKind, platform: NodeJS.Platform = 'linux') => {
  const fake = fakeSession()
  const handle = vi.fn(() => true)
  const dispose = setupBrowsingSession(fake.session, {
    kind,
    permissions: {
      decisions: { decision: () => undefined, remember: vi.fn() },
      tabOf: () => undefined,
      log: testLogger(),
    },
    userAgent: 'Mozilla/5.0 Test',
    platform,
    protocol: {
      rendererDir: '/nowhere',
      devServerOrigin: undefined,
      log: testLogger(),
      favicons: {
        iconForPage: () =>
          Promise.resolve({ mimeType: 'image/png', data: Buffer.from([1]), fetchedAt: 0 }),
      },
      wallpaper: { read: () => Promise.resolve(null) },
    },
    downloads: { handle },
    log: testLogger(),
    sessionLog: testLogger(),
  })
  return { ...fake, handle, dispose }
}

describe('setupBrowsingSession', () => {
  it('gives a private session every protection the regular one gets', () => {
    const regular = setup('regular')
    const privateOne = setup('private')
    const protections = (installed: Map<string, unknown>) => [...installed.keys()].sort()
    expect(protections(regular.installed)).toEqual([
      'device-permission',
      'dictionary-url',
      'display-media',
      'permission-check',
      'permission-request',
      'protocol:dainamo',
      'request-gate',
      'response-gate',
      'spellcheck',
      'spellcheck-languages',
      'user-agent',
    ])
    expect(protections(privateOne.installed)).toEqual(protections(regular.installed))
    expect(privateOne.installed.get('user-agent')).toBe('Mozilla/5.0 Test')
    expect(privateOne.installed.get('spellcheck')).toBe('off')
    expect([...privateOne.listeners.keys()]).toEqual(['will-download'])
    expect([...regular.listeners.keys()]).toEqual(['will-download'])
  })

  it("starts opening the regular session's cookie database on Windows only", () => {
    expect(setup('regular', 'win32').cookieLookups).toEqual([{ url: COOKIE_WARM_UP_URL }])
    // macOS and Linux may ask the Keychain or keyring for its key: opened on first use there.
    expect(setup('regular', 'darwin').cookieLookups).toEqual([])
    expect(setup('regular', 'linux').cookieLookups).toEqual([])
    // A private session keeps its cookies in memory.
    expect(setup('private', 'win32').cookieLookups).toEqual([])
  })

  it('hands downloads to the manager and cancels the ones it refuses', () => {
    const { listeners, handle } = setup('private')
    const preventDefault = vi.fn()
    const item = {}
    handle.mockReturnValueOnce(false)
    listeners.get('will-download')?.({ preventDefault }, item, { id: 7 })
    expect(handle).toHaveBeenCalledWith(item, 7)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    listeners.get('will-download')?.({ preventDefault }, item, undefined)
    expect(handle).toHaveBeenLastCalledWith(item, undefined)
    expect(preventDefault).toHaveBeenCalledTimes(1)
  })

  it('serves only the new-tab and downloads pages in a private session', async () => {
    const status = async (kind: BrowsingSessionKind, host: string) => {
      const { installed } = setup(kind)
      const handler = installed.get('protocol:dainamo') as (request: Request) => Promise<Response>
      const url = `dainamo://${host}/_favicon?url=${encodeURIComponent('https://a.test/')}`
      return (await handler(new Request(url))).status
    }
    // The favicon endpoint answers on every internal host the session serves.
    expect(await status('regular', 'settings')).toBe(200)
    expect(await status('regular', 'history')).toBe(200)
    expect(await status('private', 'newtab')).toBe(200)
    expect(await status('private', 'downloads')).toBe(200)
    expect(await status('private', 'settings')).toBe(404)
    expect(await status('private', 'history')).toBe(404)
    expect(await status('private', 'bookmarks')).toBe(404)
  })

  it('gates internal resources and local network requests in both kinds of session', async () => {
    for (const kind of ['regular', 'private'] as const) {
      const { installed } = setup(kind)
      const gate = installed.get('request-gate') as Handler
      const responses = installed.get('response-gate') as Handler
      const answerWith = async (listener: Handler, details: Record<string, unknown>) => {
        const callback = vi.fn()
        listener({ method: 'GET', ...details }, callback)
        // Public host names are resolved first (D-078).
        await vi.waitFor(() => {
          expect(callback).toHaveBeenCalled()
        })
        return callback.mock.calls[0]?.[0] as unknown
      }
      const answer = (details: Record<string, unknown>) => answerWith(gate, details)
      // A web page loading an internal resource.
      expect(
        await answer({
          url: 'dainamo://settings/index.js',
          resourceType: 'script',
          frame: { url: 'https://evil.example/' },
        }),
      ).toEqual({ cancel: true })
      // A public site's worker probing the local network (no tab to ask in).
      expect(
        await answer({
          url: 'http://192.168.1.1/admin',
          resourceType: 'xhr',
          initiatorOrigin: 'https://evil.example',
        }),
      ).toEqual({ cancel: true })
      // ... also through a public name that resolves to a LAN address.
      expect(
        await answer({
          url: 'http://printer.example/',
          resourceType: 'xhr',
          initiatorOrigin: 'https://evil.example',
        }),
      ).toEqual({ cancel: true })
      // Public targets and browser-initiated navigations pass.
      expect(
        await answer({
          url: 'https://example.com/',
          resourceType: 'xhr',
          initiatorOrigin: 'https://evil.example',
        }),
      ).toEqual({})
      expect(await answer({ url: 'http://192.168.1.1/', resourceType: 'mainFrame' })).toEqual({})
      // A response from a local address under a public name (rebinding) is cancelled.
      const response = {
        resourceType: 'xhr',
        initiatorOrigin: 'https://evil.example',
        statusCode: 200,
      }
      expect(
        await answerWith(responses, { ...response, url: 'https://example.com/', ip: '127.0.0.1' }),
      ).toEqual({ cancel: true })
      expect(
        await answerWith(responses, {
          ...response,
          url: 'https://example.com/',
          ip: '93.184.215.14',
        }),
      ).toEqual({})
    }
  })

  it('subscribes to network changes when asked, and unsubscribes on dispose', () => {
    const fake = fakeSession()
    const unsubscribe = vi.fn()
    const subscribe = vi.fn<(listener: () => void) => () => void>(() => unsubscribe)
    const dispose = setupBrowsingSession(fake.session, {
      kind: 'private',
      permissions: {
        decisions: { decision: () => undefined, remember: vi.fn() },
        tabOf: () => undefined,
        log: testLogger(),
      },
      userAgent: 'Mozilla/5.0 Test',
      platform: 'linux',
      protocol: {
        rendererDir: '/nowhere',
        devServerOrigin: undefined,
        log: testLogger(),
        favicons: { iconForPage: () => Promise.resolve(null) },
        wallpaper: { read: () => Promise.resolve(null) },
      },
      onNetworkChange: subscribe,
      downloads: { handle: vi.fn(() => true) },
      log: testLogger(),
      sessionLog: testLogger(),
    })
    expect(subscribe).toHaveBeenCalledTimes(1)
    // A network change drops remembered proxy routes; nothing else to observe here.
    subscribe.mock.calls[0]?.[0]()
    dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('removes what it installed', () => {
    const { installed, listeners, dispose } = setup('private')
    dispose()
    expect(installed.has('protocol:dainamo')).toBe(false)
    expect(installed.has('request-gate')).toBe(false)
    expect(installed.has('response-gate')).toBe(false)
    expect(listeners.size).toBe(0)
    // Permissions fall back to deny-all (tabs may still be closing).
    const request = installed.get('permission-request') as Handler
    const callback = vi.fn()
    request(null, 'notifications', callback)
    expect(callback).toHaveBeenCalledWith(false)
    // No display-media handler is left: a page's getDisplayMedia() fails (D-156).
    expect(installed.get('display-media')).toBeNull()
  })
})
