import type { Session } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { setupBrowsingSession, type BrowsingSessionKind } from './browsing-session-setup'

// internal-protocol.ts imports `net` and `protocol` at module level; the setup never uses them.
vi.mock('electron', () => ({ net: {}, protocol: {} }))

type Handler = (...args: unknown[]) => unknown

/** A session that records what was installed on it. */
function fakeSession() {
  const installed = new Map<string, Handler | string | null>()
  const listeners = new Map<string, Handler>()
  const record =
    (name: string) =>
    (value: Handler | string | null): void => {
      installed.set(name, value)
    }
  const session = {
    setPermissionRequestHandler: record('permission-request'),
    setPermissionCheckHandler: record('permission-check'),
    setDevicePermissionHandler: record('device-permission'),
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
    },
    on: (event: string, listener: Handler) => {
      listeners.set(event, listener)
    },
    off: (event: string, listener: Handler) => {
      if (listeners.get(event) === listener) listeners.delete(event)
    },
  }
  return { session: session as unknown as Session, installed, listeners }
}

const setup = (kind: BrowsingSessionKind) => {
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
    platform: 'linux',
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
      'permission-check',
      'permission-request',
      'protocol:dainamo',
      'request-gate',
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

  it('gates internal resources and local network requests in both kinds of session', () => {
    for (const kind of ['regular', 'private'] as const) {
      const { installed } = setup(kind)
      const gate = installed.get('request-gate') as Handler
      const answer = (details: Record<string, unknown>) => {
        const callback = vi.fn()
        gate({ method: 'GET', ...details }, callback)
        return callback.mock.calls[0]?.[0] as unknown
      }
      // A web page loading an internal resource.
      expect(
        answer({
          url: 'dainamo://settings/index.js',
          resourceType: 'script',
          frame: { url: 'https://evil.example/' },
        }),
      ).toEqual({ cancel: true })
      // A public site's worker probing the local network (no tab to ask in).
      expect(
        answer({
          url: 'http://192.168.1.1/admin',
          resourceType: 'xhr',
          initiatorOrigin: 'https://evil.example',
        }),
      ).toEqual({ cancel: true })
      // Public targets and browser-initiated navigations pass.
      expect(
        answer({
          url: 'https://example.com/',
          resourceType: 'xhr',
          initiatorOrigin: 'https://evil.example',
        }),
      ).toEqual({})
      expect(answer({ url: 'http://192.168.1.1/', resourceType: 'mainFrame' })).toEqual({})
    }
  })

  it('removes what it installed', () => {
    const { installed, listeners, dispose } = setup('private')
    dispose()
    expect(installed.has('protocol:dainamo')).toBe(false)
    expect(installed.has('request-gate')).toBe(false)
    expect(listeners.size).toBe(0)
    // Permissions fall back to deny-all (tabs may still be closing).
    const request = installed.get('permission-request') as Handler
    const callback = vi.fn()
    request(null, 'notifications', callback)
    expect(callback).toHaveBeenCalledWith(false)
  })
})
