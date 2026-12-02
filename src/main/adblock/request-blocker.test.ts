import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import { FiltersEngine } from '@ghostery/adblocker'
import { buildEngine, HIDING_DECLARATION } from './engine-file'
import {
  COSMETIC_WORLD_ID,
  cosmeticCss,
  createAdBlocker,
  decideRequest,
  MAX_DOM_TOKENS,
  parseDomTokens,
  type BlockableRequest,
  type BlockerContents,
  type DecisionContext,
} from './request-blocker'

const engine = buildEngine([
  '||ads.example^',
  '||tracker.example^$third-party',
  '@@||ads.example/allowed.js',
  '||redirected.example/x.js$redirect=noopjs',
  'site.example##.site-ad',
  '##.generic-ad',
  '###generic-id',
  'site.example##+js(set-constant, x, 1)',
])

/** The review's hostile rules (D-098), as in engine-file.test.ts. */
const HOSTILE_STYLE_RULE =
  'example.com##body:style(color:red } input[value^="a"]{background:url(https://evil/a)} x{y:z)'
const HOSTILE_SELECTOR_RULE = 'example.com##a{} input[value^=b]{background:url(https://evil/b)} b'

const context = (overrides: Partial<DecisionContext> = {}): DecisionContext => ({
  engine,
  enabled: true,
  isAllowed: () => false,
  ...overrides,
})

type Listener = () => void

function fakeContents(url = 'https://site.example/page', id = 7) {
  const listeners = new Map<string, Set<Listener>>()
  const contents = {
    id,
    url,
    destroyed: false,
    getURL: () => contents.url,
    isDestroyed: () => contents.destroyed,
    on: (event: string, listener: Listener) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return contents
    },
    off: (event: string, listener: Listener) => {
      listeners.get(event)?.delete(listener)
      return contents
    },
    insertCSS: vi.fn<BlockerContents['insertCSS']>(() => Promise.resolve('key')),
    executeJavaScriptInIsolatedWorld: vi.fn<BlockerContents['executeJavaScriptInIsolatedWorld']>(
      () => Promise.resolve({ classes: ['generic-ad', 'other'], ids: ['generic-id'], hrefs: [] }),
    ),
    emit: (event: string) => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener()
    },
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  }
  return contents
}

const request = (overrides: Partial<BlockableRequest> = {}): BlockableRequest => ({
  url: 'https://ads.example/ad.js',
  resourceType: 'script',
  initiatorOrigin: 'https://site.example',
  ...overrides,
})

describe('decideRequest (D-095)', () => {
  it('blocks subresources and subframes the lists name', () => {
    expect(decideRequest(request(), context())).toMatchObject({ block: true })
    expect(decideRequest(request({ resourceType: 'subFrame' }), context())).toMatchObject({
      block: true,
    })
    expect(
      decideRequest(
        request({ url: 'https://ads.example/p.gif', resourceType: 'image' }),
        context(),
      ),
    ).toMatchObject({ block: true, filter: '||ads.example^' })
    // A $redirect rule blocks: no replacement resources are shipped.
    expect(
      decideRequest(request({ url: 'https://redirected.example/x.js' }), context()),
    ).toMatchObject({ block: true })
  })

  it('lets through what the lists do not name, exceptions and first-party rules', () => {
    expect(decideRequest(request({ url: 'https://cdn.example/app.js' }), context())).toEqual({
      block: false,
    })
    expect(decideRequest(request({ url: 'https://ads.example/allowed.js' }), context())).toEqual({
      block: false,
    })
    expect(
      decideRequest(
        request({
          url: 'https://tracker.example/t.js',
          initiatorOrigin: 'https://tracker.example',
        }),
        context(),
      ),
    ).toEqual({ block: false })
    expect(
      decideRequest(request({ url: 'https://tracker.example/t.js' }), context()),
    ).toMatchObject({
      block: true,
    })
  })

  it.each([
    ['a top-level navigation', { resourceType: 'mainFrame' }, 'top-level'],
    ['a non-web URL', { url: 'data:text/javascript,1' }, 'not-web'],
    ['a request the browser started', { initiatorOrigin: undefined }, 'browser'],
    ['a dainamo: page', { initiatorOrigin: 'dainamo://newtab' }, 'internal'],
    [
      'the PDF viewer',
      { initiatorOrigin: 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai' },
      'internal',
    ],
  ] as const)('never blocks %s', (_, overrides, skipped) => {
    const { initiatorOrigin, ...rest } = { ...request(), ...overrides }
    const shaped: BlockableRequest =
      initiatorOrigin === undefined ? rest : { ...rest, initiatorOrigin }
    expect(decideRequest(shaped, context())).toEqual({ block: false, skipped })
  })

  it('never blocks what an internal page shown in the tab loads', () => {
    const contents = fakeContents('dainamo://settings/')
    expect(
      decideRequest(request({ initiatorOrigin: 'null', webContents: contents }), context()),
    ).toEqual({ block: false, skipped: 'internal' })
  })

  it('blocks what a web page asks for while the tab still shows a dainamo: page', () => {
    // The next page's subresources can arrive before main hears of its commit.
    const contents = fakeContents('dainamo://newtab/')
    expect(decideRequest(request({ webContents: contents }), context())).toMatchObject({
      block: true,
    })
  })

  it('blocks nothing when off, on an allowed site or without an engine', () => {
    expect(decideRequest(request(), context({ enabled: false }))).toEqual({
      block: false,
      skipped: 'disabled',
    })
    const isAllowed = vi.fn((site: string) => site === 'site.example')
    expect(decideRequest(request({ webContents: fakeContents() }), context({ isAllowed }))).toEqual(
      { block: false, skipped: 'site-allowed' },
    )
    // The tab's page decides, not the frame that asked.
    expect(
      decideRequest(
        request({ initiatorOrigin: 'https://frame.example', webContents: fakeContents() }),
        context({ isAllowed }),
      ),
    ).toEqual({ block: false, skipped: 'site-allowed' })
    expect(decideRequest(request(), context({ engine: null }))).toEqual({
      block: false,
      skipped: 'no-engine',
    })
  })

  it('lets through a download the user asked the tab for (Save Image), and only that', () => {
    const isUserDownload = vi.fn((url: string) => url === 'https://ads.example/ad.js')
    // Electron gives the browser's own download request the page's origin and type `other`.
    expect(decideRequest(request({ resourceType: 'other' }), context({ isUserDownload }))).toEqual({
      block: false,
      skipped: 'user-download',
    })
    // The page's own requests for that URL, or the browser's for another, are still blocked.
    expect(decideRequest(request(), context({ isUserDownload }))).toMatchObject({ block: true })
    expect(
      decideRequest(
        request({ resourceType: 'other', url: 'https://ads.example/other.js' }),
        context({ isUserDownload }),
      ),
    ).toMatchObject({ block: true })
  })

  it('matches an opaque initiator against the tab page', () => {
    const verdict = decideRequest(
      request({ initiatorOrigin: 'null', webContents: fakeContents() }),
      context(),
    )
    expect(verdict).toMatchObject({ block: true })
  })
})

describe('element hiding (D-098)', () => {
  it('gives the site rules and generic DOM rules as CSS, never scriptlets', () => {
    const site = cosmeticCss(engine, 'https://site.example/', null, true)
    expect(site).toContain('.site-ad')
    expect(site).not.toContain('set-constant')
    const generic = cosmeticCss(
      engine,
      'https://site.example/',
      { classes: ['generic-ad'], ids: ['generic-id'], hrefs: [] },
      false,
    )
    expect(generic).toContain('.generic-ad')
    expect(generic).toContain('#generic-id')
    expect(cosmeticCss(engine, 'https://other.example/', null, true)).not.toContain('.site-ad')
  })

  it('only ever outputs display:none rules, even from an engine holding hostile rules', () => {
    // FiltersEngine.parse keeps what buildEngine drops: main's own check must still hold.
    const unsafe = FiltersEngine.parse(
      [HOSTILE_STYLE_RULE, HOSTILE_SELECTOR_RULE, 'example.com##.fine', '##div[data-ad]'].join(
        '\n',
      ),
    )
    const css = cosmeticCss(unsafe, 'https://example.com/', null, true)
    expect(css).not.toContain('url(')
    expect(css).not.toContain('evil')
    expect(css).not.toContain('color')
    const rules = css.split('\n').join(' ').split(HIDING_DECLARATION).slice(0, -1)
    expect(rules.join(' ')).toContain('.fine')
    expect(rules.join(' ')).toContain('div[data-ad]')
    for (const selectors of rules) expect(selectors).not.toMatch(/[{};@]/)
    expect(css.trim().endsWith(HIDING_DECLARATION)).toBe(true)
  })

  it('checks what the page collector returns', () => {
    expect(parseDomTokens({ classes: ['a'], ids: [], hrefs: ['/x'] })).toEqual({
      classes: ['a'],
      ids: [],
      hrefs: ['/x'],
    })
    for (const bad of [
      null,
      'x',
      { classes: ['a'], ids: [] },
      { classes: [1], ids: [], hrefs: [] },
      { classes: Array.from({ length: MAX_DOM_TOKENS + 1 }, () => 'a'), ids: [], hrefs: [] },
      { classes: ['x'.repeat(201)], ids: [], hrefs: [] },
    ]) {
      expect(parseDomTokens(bad)).toBeNull()
    }
  })
})

describe('createAdBlocker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const setup = (
    overrides: { enabled?: boolean; allowed?: string[]; loading?: Promise<void> | null } = {},
  ) => {
    const onCountChanged = vi.fn()
    const log = testLogger()
    let loading = overrides.loading ?? null
    const blocker = createAdBlocker({
      engine: () => engine,
      loading: () => loading,
      enabled: () => overrides.enabled ?? true,
      isAllowed: (_kind, site) => (overrides.allowed ?? []).includes(site),
      onCountChanged,
      log,
      notifyMs: 100,
    })
    return {
      blocker,
      onCountChanged,
      log,
      setLoading: (value: Promise<void> | null) => {
        loading = value
      },
    }
  }

  const check = (blocker: ReturnType<typeof setup>['blocker'], req: BlockableRequest) => {
    const done = vi.fn()
    blocker.forSession('regular').check(req, done)
    return done
  }

  it('counts blocked requests per tab, notifies throttled and resets on navigation', () => {
    const { blocker, onCountChanged } = setup()
    const contents = fakeContents()
    for (let i = 0; i < 3; i += 1) {
      expect(check(blocker, request({ webContents: contents }))).toHaveBeenCalledWith(true)
    }
    expect(
      check(blocker, request({ url: 'https://cdn.example/a.js', webContents: contents })),
    ).toHaveBeenCalledWith(false)
    expect(blocker.blockedCount(contents.id)).toBe(3)
    expect(onCountChanged).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(onCountChanged).toHaveBeenCalledTimes(1)
    expect(onCountChanged).toHaveBeenCalledWith(contents.id)

    contents.emit('did-navigate')
    expect(blocker.blockedCount(contents.id)).toBe(0)
    expect(onCountChanged).toHaveBeenCalledTimes(2)
    expect(blocker.blockedCount(99)).toBe(0)
  })

  it('counts blocks after the next page response for that page, whatever the commit order', () => {
    const { blocker, onCountChanged } = setup()
    const session = blocker.forSession('regular')
    const contents = fakeContents()
    check(blocker, request({ webContents: contents }))
    expect(blocker.blockedCount(contents.id)).toBe(1)
    // A redirect is not the next page yet.
    session.responseStarted({ resourceType: 'mainFrame', statusCode: 302, webContents: contents })
    check(blocker, request({ webContents: contents }))
    expect(blocker.blockedCount(contents.id)).toBe(2)
    // The next page's response arrived: its subresources may be requested before the commit
    // is heard of, and the old page's last requests count for it too.
    session.responseStarted({ resourceType: 'mainFrame', statusCode: 200, webContents: contents })
    check(blocker, request({ webContents: contents }))
    check(blocker, request({ webContents: contents }))
    expect(blocker.blockedCount(contents.id)).toBe(2)
    onCountChanged.mockClear()
    contents.emit('did-navigate')
    expect(blocker.blockedCount(contents.id)).toBe(2)
    expect(onCountChanged).toHaveBeenCalledWith(contents.id)
    // Later blocks add to the committed page.
    check(blocker, request({ webContents: contents }))
    expect(blocker.blockedCount(contents.id)).toBe(3)
    // Subresponses and other tabs' responses change nothing.
    session.responseStarted({ resourceType: 'subFrame', statusCode: 200, webContents: contents })
    contents.emit('did-navigate')
    expect(blocker.blockedCount(contents.id)).toBe(0)
  })

  it('gives blocks back to the shown page when the next one never commits', () => {
    const { blocker } = setup()
    const session = blocker.forSession('regular')
    const contents = fakeContents()
    check(blocker, request({ webContents: contents }))
    session.responseStarted({ resourceType: 'mainFrame', statusCode: 200, webContents: contents })
    check(blocker, request({ webContents: contents }))
    // A download or a 204: loading stops without a commit.
    contents.emit('did-stop-loading')
    expect(blocker.blockedCount(contents.id)).toBe(2)
    // A second response before any commit also keeps the first one's blocks.
    session.responseStarted({ resourceType: 'mainFrame', statusCode: 200, webContents: contents })
    check(blocker, request({ webContents: contents }))
    session.responseStarted({ resourceType: 'mainFrame', statusCode: 200, webContents: contents })
    check(blocker, request({ webContents: contents }))
    contents.emit('did-navigate')
    expect(blocker.blockedCount(contents.id)).toBe(1)
  })

  it('stops following a tab when it closes, and every tab on dispose', () => {
    const { blocker } = setup()
    const closing = fakeContents('https://site.example/', 1)
    const open = fakeContents('https://site.example/', 2)
    check(blocker, request({ webContents: closing }))
    check(blocker, request({ webContents: open }))
    expect(closing.listenerCount()).toBe(5)
    closing.emit('destroyed')
    expect(closing.listenerCount()).toBe(0)
    expect(blocker.blockedCount(1)).toBe(0)
    blocker.dispose()
    expect(open.listenerCount()).toBe(0)
  })

  it('holds requests until the first engine load ends, but never top-level navigations', async () => {
    let finish: () => void = () => undefined
    const loading = new Promise<void>((resolve) => {
      finish = resolve
    })
    const { blocker, setLoading } = setup({ loading })
    const held = check(blocker, request())
    const navigation = check(blocker, request({ resourceType: 'mainFrame' }))
    expect(navigation).toHaveBeenCalledWith(false)
    expect(held).not.toHaveBeenCalled()
    setLoading(null)
    finish()
    await vi.runAllTimersAsync()
    expect(held).toHaveBeenCalledWith(true)
  })

  it('lets requests through when deciding throws, logging once', () => {
    const log = testLogger()
    const blocker = createAdBlocker({
      engine: () => {
        throw new Error('broken')
      },
      loading: () => null,
      enabled: () => true,
      isAllowed: () => false,
      onCountChanged: vi.fn(),
      log,
    })
    for (let i = 0; i < 2; i += 1) {
      const done = vi.fn()
      blocker.forSession('regular').check(request(), done)
      expect(done).toHaveBeenCalledWith(false)
    }
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  it('asks exceptions of the request session kind', () => {
    const isAllowed = vi.fn(() => true)
    const blocker = createAdBlocker({
      engine: () => engine,
      loading: () => null,
      enabled: () => true,
      isAllowed,
      onCountChanged: vi.fn(),
      log: testLogger(),
    })
    const done = vi.fn()
    blocker.forSession('private').check(request({ webContents: fakeContents() }), done)
    expect(done).toHaveBeenCalledWith(false)
    expect(isAllowed).toHaveBeenCalledWith('private', 'site.example')
  })

  it('hides elements with CSS on dom-ready and after the load, in an isolated world', async () => {
    vi.useRealTimers()
    const { blocker } = setup()
    const contents = fakeContents()
    check(blocker, request({ webContents: contents }))
    contents.emit('dom-ready')
    await vi.waitFor(() => {
      expect(contents.insertCSS).toHaveBeenCalledTimes(2)
    })
    const [[siteCss, options], [domCss]] = contents.insertCSS.mock.calls as [
      [string, { cssOrigin: string }],
      [string],
    ]
    expect(options).toEqual({ cssOrigin: 'user' })
    expect(siteCss).toContain('.site-ad')
    expect(domCss).toContain('.generic-ad')
    expect(contents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(COSMETIC_WORLD_ID, [
      { code: expect.stringContaining('querySelectorAll') as string },
    ])
  })

  it('hides nothing when off, on an allowed site or on a page that is not a web page', async () => {
    vi.useRealTimers()
    const cases: [{ enabled?: boolean; allowed?: string[] }, string][] = [
      [{ enabled: false }, 'https://site.example/'],
      [{ allowed: ['site.example'] }, 'https://site.example/'],
      [{}, 'file:///tmp/page.html'],
    ]
    for (const [options, url] of cases) {
      const { blocker } = setup(options)
      const contents = fakeContents(url)
      check(blocker, request({ webContents: contents }))
      contents.emit('dom-ready')
      contents.emit('did-finish-load')
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(contents.insertCSS).not.toHaveBeenCalled()
      expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    }
  })

  it('drops the DOM answer when the page changed meanwhile', async () => {
    vi.useRealTimers()
    const { blocker } = setup()
    const contents = fakeContents()
    contents.executeJavaScriptInIsolatedWorld.mockImplementation(() => {
      contents.url = 'https://elsewhere.example/'
      return Promise.resolve({ classes: ['generic-ad'], ids: [], hrefs: [] })
    })
    check(blocker, request({ webContents: contents }))
    contents.emit('did-finish-load')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(contents.insertCSS).not.toHaveBeenCalled()
  })
})

// Typed against Electron's surface: the fake must stay assignable to what the blocker reads.
export const fakeContentsShape: BlockerContents = fakeContents()
