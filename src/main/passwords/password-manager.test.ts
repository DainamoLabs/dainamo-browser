import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthRequest, LoginTabState } from '@shared/ipc/contract'
import { createLoginRepository } from '../storage/login-repository'
import { openTestDatabase, testLogger } from '../storage/testing'
import { createTestCipher } from './login-cipher'
import { createLoginStore } from './login-store'
import { LOGIN_FORM_SHOWN_SCRIPT } from './page-scripts'
import { fakeDocument, runPageScript } from './page-testing'
import { createPasswordManager, type PasswordFiles } from './password-manager'
import type { Reauthenticator } from './reauth'

const SECRET = 'correct horse battery staple'

/** A tab's webContents: events by hand, page scripts answered by `answer`. */
class FakeContents extends EventEmitter {
  readonly id = 11
  url = 'https://a.example/login'
  /** The main frame's origin when it differs from the URL's ("null": a sandboxed page). */
  opaqueOrigin: string | null = null
  destroyed = false
  answer: (code: string) => unknown = () => null
  readonly scripts: string[] = []
  isDestroyed = () => this.destroyed
  getURL = () => this.url
  get mainFrame() {
    return { origin: this.opaqueOrigin ?? new URL(this.url).origin }
  }
  executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[]): Promise<unknown> {
    const code = scripts[0]?.code ?? ''
    this.scripts.push(code)
    return Promise.resolve(this.answer(code))
  }
}

const isTake = (code: string) => code.includes('state.pending = null')
const isFill = (code: string) => code.includes('const PASSWORD =')
const isFormCheck = (code: string) => code === LOGIN_FORM_SHOWN_SCRIPT
/** A navigation the page started (a form submit): Electron names the initiating frame. */
const PAGE_STARTED = { isMainFrame: true, isSameDocument: false, initiator: {} }
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

async function setup(options: { isPrivate?: boolean; reauthOk?: boolean } = {}) {
  const repository = createLoginRepository(openTestDatabase())
  const log = testLogger()
  const store = await createLoginStore({ repository, cipher: createTestCipher(), log })
  const contents = new FakeContents()
  const states: LoginTabState[] = []
  let authRequest: AuthRequest | null = null
  const resolveAuth = vi.fn()
  const clipboard = {
    text: '',
    concealed: false,
    writeText: vi.fn((text: string) => {
      clipboard.text = text
      clipboard.concealed = false
      return Promise.resolve()
    }),
    writeConcealed: vi.fn((text: string) => {
      clipboard.text = text
      clipboard.concealed = true
      return Promise.resolve()
    }),
    readText: () => Promise.resolve(clipboard.text),
    clear: vi.fn(() => {
      clipboard.text = ''
    }),
  }
  const authenticate = vi.fn(() => Promise.resolve(options.reauthOk ?? true))
  const reauth: Reauthenticator = { kind: 'test', authenticate }
  const files: PasswordFiles = {
    chooseExportPath: () => Promise.resolve('cancelled'),
    chooseImportPath: () => Promise.resolve('cancelled'),
    writePrivateFile: () => Promise.resolve(),
    readTextFile: () => Promise.resolve('unreadable'),
  }
  const manager = createPasswordManager({
    store,
    reauth,
    locate: (id) =>
      id === contents.id ? { tabId: 1, uiId: 7, isPrivate: options.isPrivate ?? false } : undefined,
    tabIn: (uiId, tabId) =>
      uiId === 7 && tabId === 1
        ? {
            contentsId: contents.id,
            isPrivate: options.isPrivate ?? false,
            authRequest: () => authRequest,
            resolveAuth,
          }
        : undefined,
    offerToSave: () => true,
    emitTab: (_uiId, state) => states.push(state),
    emitChanged: () => undefined,
    clipboard,
    files,
    log,
    clipboardClearMs: 50,
  })
  manager.attach(contents)
  const lastOffer = () => states.at(-1)?.offer ?? null
  /**
   * The user submits `login` on the page, which navigates and commits with `status`; the
   * next page loads and shows a sign-in form again if `formShown`.
   */
  const signIn = async (username: string, password: string, status = 200, formShown = false) => {
    contents.scripts.length = 0
    contents.answer = (code) => {
      if (isTake(code)) {
        return { origin: 'https://a.example', username, password, isNew: false, gone: false }
      }
      return isFormCheck(code) ? formShown : null
    }
    contents.emit('did-start-navigation', PAGE_STARTED)
    await vi.waitFor(() => {
      expect(contents.scripts.some(isTake)).toBe(true)
    })
    await tick()
    contents.url = 'https://a.example/home'
    contents.emit('did-navigate', {}, contents.url, status)
    contents.emit('did-finish-load')
    await tick(20)
  }
  return {
    store,
    manager,
    contents,
    states,
    log,
    clipboard,
    authenticate,
    resolveAuth,
    lastOffer,
    signIn,
    setAuthRequest: (request: AuthRequest | null) => {
      authRequest = request
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('offering to save (D-105)', () => {
  it('offers a login that worked, without its password, and saves it on Save', async () => {
    const { manager, store, signIn, lastOffer, states } = await setup()
    await signIn('alice', SECRET)
    const offer = lastOffer()
    expect(offer).toMatchObject({ kind: 'save', origin: 'https://a.example', username: 'alice' })
    expect(JSON.stringify(states)).not.toContain(SECRET)
    expect(await manager.resolveOffer(7, 1, offer?.id ?? -1, 'save')).toBe(true)
    expect(store.hasLogins('https://a.example')).toBe(true)
    expect(states.at(-1)).toMatchObject({ hasLogins: true, offer: null })
    // The same login again is only counted as used.
    await signIn('alice', SECRET)
    expect(lastOffer()).toBeNull()
    // Another password: an update.
    await signIn('alice', 'changed')
    expect(lastOffer()).toMatchObject({ kind: 'update' })
  })

  it('offers nothing when the page answered with an error status', async () => {
    const { signIn, lastOffer } = await setup()
    await signIn('alice', SECRET, 401)
    expect(lastOffer()).toBeNull()
  })

  it('never offers in a private window', async () => {
    const { signIn, lastOffer, contents } = await setup({ isPrivate: true })
    contents.emit('dom-ready')
    await signIn('alice', SECRET).catch(() => undefined)
    expect(lastOffer()).toBeNull()
    expect(contents.scripts).toEqual([])
  })

  it('respects Never for the site', async () => {
    const { manager, store, signIn, lastOffer } = await setup()
    await signIn('alice', SECRET)
    expect(await manager.resolveOffer(7, 1, lastOffer()?.id ?? -1, 'never')).toBe(true)
    expect(await store.isNeverSaved('https://a.example')).toBe(true)
    await signIn('bob', SECRET)
    expect(lastOffer()).toBeNull()
    expect(store.hasLogins('https://a.example')).toBe(false)
  })

  it('ignores an answer from a document of another origin', async () => {
    const { contents, lastOffer } = await setup()
    contents.answer = (code) =>
      isTake(code)
        ? {
            origin: 'https://evil.example',
            username: 'a',
            password: 'p',
            isNew: false,
            gone: false,
          }
        : null
    contents.emit('did-start-navigation', PAGE_STARTED)
    await tick(10)
    expect(contents.scripts.some(isTake)).toBe(true)
    contents.url = 'https://a.example/home'
    contents.emit('did-navigate', {}, contents.url, 200)
    contents.emit('did-finish-load')
    await tick(10)
    expect(lastOffer()).toBeNull()
  })

  it('treats a sign-in form shown again after a 200 as a failed sign-in (no Update)', async () => {
    const { manager, store, signIn, lastOffer, contents } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    await signIn('alice', 'a typo', 200, true)
    expect(contents.scripts.some(isFormCheck)).toBe(true)
    expect(lastOffer()).toBeNull()
    expect((await store.secret((await store.list())[0]?.id ?? -1))?.password).toBe(SECRET)
    // A page without the form: the sign-in worked.
    await signIn('alice', 'new password', 200, false)
    expect(lastOffer()).toMatchObject({ kind: 'update' })
    expect(await manager.resolveOffer(7, 1, lastOffer()?.id ?? -1, 'dismiss')).toBe(true)
  })

  it('offers nothing when the form check cannot answer, or the tab moved on meanwhile', async () => {
    const { signIn, lastOffer, contents } = await setup()
    contents.answer = () => null
    await signIn('alice', SECRET, 200, null as unknown as boolean)
    expect(lastOffer()).toBeNull()
  })

  it('takes nothing from a navigation the browser started (typed, reload, back)', async () => {
    const { contents, lastOffer } = await setup()
    const login = {
      origin: 'https://a.example',
      username: 'u',
      password: 'typed',
      isNew: false,
      gone: false,
    }
    // The user typed a password, and the page was peeked when they paused.
    contents.answer = () => login
    contents.emit('input-event', {}, { type: 'mouseDown' })
    await vi.waitFor(() => {
      expect(contents.scripts.length).toBeGreaterThan(0)
    })
    await tick()
    contents.scripts.length = 0
    contents.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      initiator: null,
    })
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await tick(10)
    expect(contents.scripts.some(isTake)).toBe(false)
    contents.answer = (code) => (isFormCheck(code) ? false : null)
    contents.url = 'https://a.example/home'
    contents.emit('did-navigate', {}, contents.url, 200)
    contents.emit('did-finish-load')
    await tick(20)
    expect(lastOffer()).toBeNull()
  })

  it('forgets a peeked or submitted login after its time, without a navigation', async () => {
    vi.useFakeTimers()
    const { contents, lastOffer } = await setup()
    const login = {
      origin: 'https://a.example',
      username: 'u',
      password: 'p',
      isNew: false,
      gone: false,
    }
    contents.answer = (code) => (isTake(code) ? null : isFormCheck(code) ? false : login)
    contents.emit('input-event', {}, { type: 'mouseDown' })
    await vi.advanceTimersByTimeAsync(10)
    // Past PEEK_FALLBACK_MS the peek no longer stands for the login at a navigation.
    await vi.advanceTimersByTimeAsync(10_001)
    contents.emit('did-start-navigation', PAGE_STARTED)
    await vi.advanceTimersByTimeAsync(10)
    contents.url = 'https://a.example/home'
    contents.emit('did-navigate', {}, contents.url, 200)
    contents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(10)
    expect(lastOffer()).toBeNull()

    // A submitted login whose page never commits is forgotten after SUBMITTED_TTL_MS.
    contents.answer = (code) => (isTake(code) ? login : isFormCheck(code) ? false : null)
    contents.emit('did-start-navigation', PAGE_STARTED)
    await vi.advanceTimersByTimeAsync(30_001)
    contents.emit('did-navigate', {}, contents.url, 200)
    contents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(10)
    expect(lastOffer()).toBeNull()
  })

  it('neither captures nor fills on a page whose origin is opaque (CSP sandbox)', async () => {
    const { manager, store, contents, signIn, lastOffer } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    contents.opaqueOrigin = 'null'
    const [login] = await store.list()
    contents.answer = (code) => (isFill(code) ? 'filled' : null)
    expect(await manager.accounts(7, 1)).toMatchObject({ origin: null, accounts: [] })
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('refused')
    contents.emit('dom-ready')
    contents.emit('input-event', {}, { type: 'mouseDown' })
    await tick(10)
    expect(contents.scripts).toEqual([])
    await signIn('alice', 'other').catch(() => undefined)
    expect(lastOffer()).toBeNull()
  })

  it('refuses a stale or foreign offer id', async () => {
    const { manager, signIn, lastOffer, store } = await setup()
    await signIn('alice', SECRET)
    const id = lastOffer()?.id ?? -1
    expect(await manager.resolveOffer(7, 1, id + 1000, 'save')).toBe(false)
    expect(await manager.resolveOffer(8, 1, id, 'save')).toBe(false)
    expect(store.hasLogins('https://a.example')).toBe(false)
  })
})

describe('filling (D-106)', () => {
  it('fills only a login of exactly the page origin, and only when asked', async () => {
    const { manager, store, contents } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    await store.save('http://a.example', 'plain', 'http-pw')
    await store.save('https://sub.a.example', 'sub', 'sub-pw')
    await store.save('https://a.example:8443', 'port', 'port-pw')
    const ids = Object.fromEntries((await store.list()).map((login) => [login.username, login.id]))

    // Page events alone never run a fill script (no fill without the user's action).
    contents.emit('dom-ready')
    contents.emit('did-finish-load')
    contents.emit('input-event', {}, { type: 'mouseUp' })
    contents.emit('did-navigate', {}, contents.url, 200)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(contents.scripts.some(isFill)).toBe(false)

    expect(await manager.accounts(7, 1)).toEqual({
      origin: 'https://a.example',
      insecure: false,
      accounts: [{ id: ids.alice, username: 'alice' }],
    })
    for (const other of ['plain', 'sub', 'port']) {
      expect(await manager.fill(7, 1, ids[other] ?? -1)).toBe('refused')
    }
    expect(contents.scripts.some(isFill)).toBe(false)

    contents.answer = (code) => (isFill(code) ? 'filled' : null)
    expect(await manager.fill(7, 1, ids.alice ?? -1)).toBe('filled')
    const fills = contents.scripts.filter(isFill)
    expect(fills).toHaveLength(1)
    expect(fills[0]).toContain('const ORIGIN = "https://a.example"')
    expect((await store.list()).find((login) => login.id === ids.alice)?.timesUsed).toBe(1)
  })

  it('counts no use in a private window (it writes nothing, D-051)', async () => {
    const { manager, store, contents, setAuthRequest } = await setup({ isPrivate: true })
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    contents.answer = (code) => (isFill(code) ? 'filled' : null)
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('filled')
    setAuthRequest({
      id: 5,
      kind: 'server',
      origin: 'https://a.example',
      realm: 'r',
      retry: false,
      insecure: false,
      takeFocus: false,
    })
    expect(await manager.authSignIn(7, 1, 5, login?.id ?? -1)).toBe(true)
    expect(await store.list()).toMatchObject([{ timesUsed: 0, lastUsedAt: null }])
  })

  it('never fills an https login into the http page of the same host', async () => {
    const { manager, store, contents } = await setup()
    contents.url = 'http://a.example/login'
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    expect(await manager.accounts(7, 1)).toMatchObject({ origin: 'http://a.example', accounts: [] })
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('refused')
    expect(contents.scripts.some(isFill)).toBe(false)
  })

  it('refuses when the page committed another origin between the check and the fill (the real script)', async () => {
    const { manager, store, contents } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    // Electron runs the script in whatever document is there when it runs.
    const run = (origin: string) => {
      const document = fakeDocument({ origin, inputs: ['email', 'password'] })
      contents.answer = (code) => {
        contents.url = `${origin}/`
        return runPageScript(code, document)
      }
      return document
    }
    const evil = run('https://evil.example')
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('refused')
    expect(evil.inputs.map((input) => input.value)).toEqual(['', ''])
    expect((await store.list())[0]?.timesUsed).toBe(0)

    // The same script fills the login's own page.
    contents.url = 'https://a.example/login'
    const own = run('https://a.example')
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('filled')
    expect(own.inputs.map((input) => input.value)).toEqual(['alice', SECRET])
  })

  it('reports a page without a password field, and a page that moved', async () => {
    const { manager, store, contents } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    contents.answer = () => 'no-field'
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('no-field')
    contents.answer = () => 'wrong-origin'
    expect(await manager.fill(7, 1, login?.id ?? -1)).toBe('refused')
  })
})

describe('HTTP sign-in prompts', () => {
  const request: AuthRequest = {
    id: 5,
    kind: 'server',
    origin: 'https://a.example',
    realm: 'r',
    retry: false,
    insecure: false,
    takeFocus: false,
  }

  it('offers the saved login of the exact origin and signs in with it in main', async () => {
    const { manager, store, setAuthRequest, resolveAuth } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    await store.save('https://b.example', 'bob', 'b-pw')
    const ids = Object.fromEntries((await store.list()).map((login) => [login.username, login.id]))
    setAuthRequest(request)
    expect(await manager.authSaved(7, 1, 5)).toEqual({ id: ids.alice, username: 'alice' })
    expect(await manager.authSaved(7, 1, 6)).toBeNull()
    expect(await manager.authSignIn(7, 1, 5, ids.bob ?? -1)).toBe(false)
    expect(resolveAuth).not.toHaveBeenCalled()
    expect(await manager.authSignIn(7, 1, 5, ids.alice ?? -1)).toBe(true)
    expect(resolveAuth).toHaveBeenCalledWith(5, { username: 'alice', password: SECRET })
  })

  it('never answers a proxy prompt with a saved login', async () => {
    const { manager, store, setAuthRequest } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    setAuthRequest({ ...request, kind: 'proxy' })
    expect(await manager.authSaved(7, 1, 5)).toBeNull()
  })

  it('offers typed credentials once the page they were for loads', async () => {
    const { manager, contents, lastOffer } = await setup()
    manager.authAnswered(contents.id, request, { username: 'carol', password: SECRET })
    contents.emit('did-navigate', {}, 'https://a.example/', 401)
    expect(lastOffer()).toBeNull()
    manager.authAnswered(contents.id, request, { username: 'carol', password: SECRET })
    contents.emit('did-navigate', {}, 'https://a.example/', 200)
    await vi.waitFor(() => {
      expect(lastOffer()).toMatchObject({ username: 'carol', origin: 'https://a.example' })
    })
  })
})

describe('managing (D-107)', () => {
  it('reveals and copies only after re-authentication', async () => {
    const denied = await setup({ reauthOk: false })
    await denied.store.save('https://a.example', 'alice', SECRET)
    const [login] = await denied.store.list()
    expect(await denied.manager.reveal(3, login?.id ?? -1)).toEqual({ outcome: 'denied' })
    expect(await denied.manager.copy(3, login?.id ?? -1)).toBe('denied')
    expect(denied.clipboard.writeText).not.toHaveBeenCalled()

    const allowed = await setup()
    await allowed.store.save('https://a.example', 'alice', SECRET)
    const [saved] = await allowed.store.list()
    expect(await allowed.manager.reveal(3, saved?.id ?? -1)).toEqual({
      outcome: 'revealed',
      password: SECRET,
    })
    // Within a minute the same page is not asked again.
    expect(await allowed.manager.reveal(3, saved?.id ?? -1)).toMatchObject({ outcome: 'revealed' })
    expect(allowed.authenticate).toHaveBeenCalledTimes(1)
    expect(await allowed.manager.reveal(3, 9999)).toEqual({ outcome: 'missing' })
  })

  it('clears a copied password from the clipboard, but never anything else', async () => {
    const { manager, store, clipboard } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    expect(await manager.copy(3, login?.id ?? -1)).toBe('copied')
    expect(clipboard.text).toBe(SECRET)
    expect(clipboard.concealed).toBe(true)
    await vi.waitFor(() => {
      expect(clipboard.clear).toHaveBeenCalledTimes(1)
    })
    expect(clipboard.text).toBe('')

    expect(await manager.copy(3, login?.id ?? -1)).toBe('copied')
    clipboard.text = 'something the user copied since'
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(clipboard.clear).toHaveBeenCalledTimes(1)
    expect(clipboard.text).toBe('something the user copied since')
  })

  it('still copies, unmarked, if the OS refuses the concealed marker', async () => {
    const { manager, store, clipboard, log } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    clipboard.writeConcealed.mockRejectedValueOnce(new Error('format refused'))
    expect(await manager.copy(3, login?.id ?? -1)).toBe('copied')
    expect(clipboard).toMatchObject({ text: SECRET, concealed: false })
    expect(log.warn).toHaveBeenCalledWith(
      'could not mark a copied password as concealed',
      expect.anything(),
    )
  })

  it('clears a copied password on quit', async () => {
    const { manager, store, clipboard } = await setup()
    await store.save('https://a.example', 'alice', SECRET)
    const [login] = await store.list()
    await manager.copy(3, login?.id ?? -1)
    await manager.dispose()
    expect(clipboard.text).toBe('')
  })

  it('never logs a password', async () => {
    const { manager, store, signIn, lastOffer, log } = await setup()
    await signIn('alice', SECRET)
    await manager.resolveOffer(7, 1, lastOffer()?.id ?? -1, 'save')
    const [login] = await store.list()
    await manager.reveal(3, login?.id ?? -1)
    await manager.copy(3, login?.id ?? -1)
    await manager.fill(7, 1, login?.id ?? -1)
    await manager.dispose()
    const logged = JSON.stringify([
      log.debug.mock.calls,
      log.info.mock.calls,
      log.warn.mock.calls,
      log.error.mock.calls,
    ])
    expect(logged).not.toContain(SECRET)
    expect(logged).not.toContain('alice')
  })
})
